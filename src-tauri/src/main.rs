#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs::{self, File, OpenOptions};
use std::io::Read;
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::menu::{Menu, MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Manager, RunEvent, WebviewWindowBuilder};

const REQUIRED_PYTHON_IMPORTS: &str =
    "import fastapi, uvicorn, aiohttp, serial, multipart, pydantic, websockets";
const TRAY_ID: &str = "workbench-tray";

struct EngineProcess(Arc<Mutex<Option<Child>>>);

fn generate_auth_token() -> String {
    let mut bytes = [0u8; 32];
    let filled_from_urandom = File::open("/dev/urandom")
        .and_then(|mut f| f.read_exact(&mut bytes))
        .is_ok();

    if !filled_from_urandom {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos() as u64)
            .unwrap_or(0x9e37_79b9_7f4a_7c15);
        let mut state = nanos ^ ((std::process::id() as u64) << 32) ^ 0xa076_1d64_78bd_642f;
        for chunk in bytes.chunks_mut(8) {
            state = state.wrapping_add(0x9e37_79b9_7f4a_7c15);
            let mut z = state;
            z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
            z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
            z ^= z >> 31;
            chunk.copy_from_slice(&z.to_le_bytes());
        }
    }

    let mut hex = String::with_capacity(64);
    for b in bytes {
        hex.push_str(&format!("{b:02x}"));
    }
    hex
}

fn is_engine_running() -> bool {
    let addr: SocketAddr = "127.0.0.1:8765".parse().expect("valid loopback addr");
    TcpStream::connect_timeout(&addr, Duration::from_millis(250)).is_ok()
}

fn app_support_data_dir() -> PathBuf {
    if let Ok(home) = std::env::var("HOME") {
        let dir = PathBuf::from(home)
            .join("Library")
            .join("Application Support")
            .join("AppleDFU Workbench");
        let _ = fs::create_dir_all(&dir);
        return dir;
    }
    std::env::temp_dir().join("AppleDFU Workbench")
}

fn engine_log_path() -> PathBuf {
    let dir = if let Ok(home) = std::env::var("HOME") {
        PathBuf::from(home)
            .join("Library")
            .join("Logs")
            .join("AppleDFU Workbench")
    } else {
        std::env::temp_dir().join("AppleDFU Workbench")
    };
    let _ = fs::create_dir_all(&dir);
    dir.join("engine.log")
}

fn open_engine_log_stdio() -> (Stdio, Stdio) {
    let log_path = engine_log_path();
    if let Ok(stdout_file) = OpenOptions::new().create(true).append(true).open(&log_path) {
        if let Ok(stderr_file) = stdout_file.try_clone() {
            return (Stdio::from(stdout_file), Stdio::from(stderr_file));
        }
        return (Stdio::from(stdout_file), Stdio::null());
    }
    (Stdio::null(), Stdio::null())
}

fn has_required_python_packages(python_bin: &Path) -> bool {
    if !python_bin.is_file() {
        return false;
    }
    Command::new(python_bin)
        .args(["-c", REQUIRED_PYTHON_IMPORTS])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

fn find_bundled_file(app: &tauri::AppHandle, rel: &str) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Ok(res_dir) = app.path().resource_dir() {
        candidates.push(res_dir.join(rel));
        candidates.push(res_dir.join("_up_").join(rel));
        if let Some(name) = Path::new(rel).file_name() {
            candidates.push(res_dir.join(name));
        }
    }

    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join(rel));
        if let Some(parent) = cwd.parent() {
            candidates.push(parent.join(rel));
        }
    }

    candidates.into_iter().find(|path| path.is_file())
}

fn resolve_python_binary(data_dir: &Path, script_path: &Path) -> PathBuf {
    let mut candidates = vec![data_dir.join("venv").join("bin").join("python")];

    if let Some(backend_dir) = script_path.parent() {
        candidates.push(backend_dir.join(".venv").join("bin").join("python"));
        if let Some(root) = backend_dir.parent() {
            candidates.push(root.join("venv").join("bin").join("python"));
            candidates.push(root.join(".venv").join("bin").join("python"));
        }
    }

    for sys_py in [
        "/opt/homebrew/opt/python@3.12/bin/python3.12",
        "/usr/local/opt/python@3.12/bin/python3.12",
        "/opt/homebrew/bin/python3",
        "/usr/local/bin/python3",
        "/usr/bin/python3",
    ] {
        candidates.push(PathBuf::from(sys_py));
    }

    candidates
        .into_iter()
        .find(|p| p.is_file())
        .unwrap_or_else(|| PathBuf::from("python3"))
}

fn bootstrap_and_launch_engine(
    app_handle: tauri::AppHandle,
    slot: Arc<Mutex<Option<Child>>>,
    auth_token: String,
) {
    std::thread::spawn(move || {
        if is_engine_running() {
            return;
        }

        let data_dir = app_support_data_dir();
        let path_env = format!(
            "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:{}",
            std::env::var("PATH").unwrap_or_default()
        );

        let bootstrap_script = find_bundled_file(&app_handle, "backend/bootstrap_runtime.sh");
        let venv_python = data_dir.join("venv").join("bin").join("python");

        if !has_required_python_packages(&venv_python) {
            if let Some(ref script) = bootstrap_script {
                let (stdout_cfg, stderr_cfg) = open_engine_log_stdio();
                let _ = Command::new("/bin/bash")
                    .arg(script)
                    .arg("--prepare-runtime")
                    .env("APPLEDFU_DATA_DIR", &data_dir)
                    .env("PATH", &path_env)
                    .stdin(Stdio::null())
                    .stdout(stdout_cfg)
                    .stderr(stderr_cfg)
                    .status();
            }
        }

        if let Some(script_path) = find_bundled_file(&app_handle, "backend/server.py") {
            let python_bin = resolve_python_binary(&data_dir, &script_path);
            let working_dir = script_path
                .parent()
                .and_then(|p| p.parent())
                .or_else(|| script_path.parent())
                .map(Path::to_path_buf);

            let (stdout_cfg, stderr_cfg) = open_engine_log_stdio();

            let mut cmd = Command::new(python_bin);
            cmd.arg(&script_path)
                .env("APPLEDFU_HOST", "127.0.0.1")
                .env("APPLEDFU_PORT", "8765")
                .env("APPLEDFU_DATA_DIR", &data_dir)
                .env("APPLEDFU_AUTH_TOKEN", &auth_token)
                .env("PATH", &path_env)
                .stdin(Stdio::null())
                .stdout(stdout_cfg)
                .stderr(stderr_cfg);

            if let Some(dir) = working_dir {
                cmd.current_dir(dir);
            }

            if let Ok(child) = cmd.spawn() {
                if let Ok(mut guard) = slot.lock() {
                    *guard = Some(child);
                }
            }
        }

        // Auto-install macOS USB/DFU helper tools in the background on first launch
        let tools_marker = data_dir.join(".tools_initialized_v1");
        if !tools_marker.is_file() {
            if let Some(script) = bootstrap_script {
                let (stdout_cfg, stderr_cfg) = open_engine_log_stdio();
                if let Ok(status) = Command::new("/bin/bash")
                    .arg(script)
                    .arg("--tools-only")
                    .env("APPLEDFU_DATA_DIR", &data_dir)
                    .env("PATH", &path_env)
                    .stdin(Stdio::null())
                    .stdout(stdout_cfg)
                    .stderr(stderr_cfg)
                    .status()
                {
                    if status.success() {
                        let _ = fs::write(&tools_marker, "ok\n");
                    }
                }
            }
        }
    });
}

fn stop_engine(state: &EngineProcess) {
    if let Ok(mut guard) = state.0.lock() {
        if let Some(mut child) = guard.take() {
            if matches!(child.try_wait(), Ok(Some(_))) {
                return;
            }

            // Send graceful SIGTERM so FastAPI lifespan closes cfgutil/UART handles cleanly
            let pid = child.id().to_string();
            let _ = Command::new("/bin/kill")
                .args(["-TERM", &pid])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();

            let deadline = Instant::now() + Duration::from_secs(3);
            while Instant::now() < deadline {
                if matches!(child.try_wait(), Ok(Some(_))) {
                    return;
                }
                std::thread::sleep(Duration::from_millis(50));
            }

            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

fn focus_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn dispatch_frontend_event(app: &tauri::AppHandle, js: &str) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.eval(js);
    }
}

fn build_app_menu(app: &tauri::AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let about_item = PredefinedMenuItem::about(app, Some("About AppleDFU Workbench"), None)?;
    let app_sep_1 = PredefinedMenuItem::separator(app)?;
    let hide_item = PredefinedMenuItem::hide(app, None)?;
    let hide_others_item = PredefinedMenuItem::hide_others(app, None)?;
    let show_all_item = PredefinedMenuItem::show_all(app, None)?;
    let app_sep_2 = PredefinedMenuItem::separator(app)?;
    let quit_item = PredefinedMenuItem::quit(app, None)?;

    let app_submenu = SubmenuBuilder::new(app, "AppleDFU Workbench")
        .items(&[
            &about_item,
            &app_sep_1,
            &hide_item,
            &hide_others_item,
            &show_all_item,
            &app_sep_2,
            &quit_item,
        ])
        .build()?;

    let undo_item = PredefinedMenuItem::undo(app, None)?;
    let redo_item = PredefinedMenuItem::redo(app, None)?;
    let edit_sep = PredefinedMenuItem::separator(app)?;
    let cut_item = PredefinedMenuItem::cut(app, None)?;
    let copy_item = PredefinedMenuItem::copy(app, None)?;
    let paste_item = PredefinedMenuItem::paste(app, None)?;
    let select_all_item = PredefinedMenuItem::select_all(app, None)?;

    let edit_submenu = SubmenuBuilder::new(app, "Edit")
        .items(&[
            &undo_item,
            &redo_item,
            &edit_sep,
            &cut_item,
            &copy_item,
            &paste_item,
            &select_all_item,
        ])
        .build()?;

    let cmd_palette_item = MenuItemBuilder::with_id("workbench-command-palette", "Command Palette...")
        .accelerator("CmdOrCtrl+K")
        .build(app)?;
    let rescan_usb_item = MenuItemBuilder::with_id("workbench-refresh-usb", "Rescan USB Targets")
        .accelerator("CmdOrCtrl+R")
        .build(app)?;
    let wb_sep = PredefinedMenuItem::separator(app)?;
    let abort_job_item = MenuItemBuilder::with_id("workbench-abort-job", "Abort Active Operation")
        .accelerator("CmdOrCtrl+.")
        .build(app)?;

    let workbench_submenu = SubmenuBuilder::new(app, "Workbench")
        .items(&[
            &cmd_palette_item,
            &rescan_usb_item,
            &wb_sep,
            &abort_job_item,
        ])
        .build()?;

    let nav_usb = MenuItemBuilder::with_id("nav-usb", "USB Targets")
        .accelerator("CmdOrCtrl+1")
        .build(app)?;
    let nav_info = MenuItemBuilder::with_id("nav-info", "Device Info")
        .accelerator("CmdOrCtrl+2")
        .build(app)?;
    let nav_dfu = MenuItemBuilder::with_id("nav-dfu", "DFU & Restore")
        .accelerator("CmdOrCtrl+3")
        .build(app)?;
    let nav_ipsw = MenuItemBuilder::with_id("nav-ipsw", "IPSW Firmware")
        .accelerator("CmdOrCtrl+4")
        .build(app)?;
    let nav_serial = MenuItemBuilder::with_id("nav-serial", "Serial Console")
        .accelerator("CmdOrCtrl+5")
        .build(app)?;
    let nav_logbook = MenuItemBuilder::with_id("nav-logbook", "Logbook")
        .accelerator("CmdOrCtrl+6")
        .build(app)?;
    let nav_guide = MenuItemBuilder::with_id("nav-guide", "Repair Guide")
        .accelerator("CmdOrCtrl+7")
        .build(app)?;

    let navigate_submenu = SubmenuBuilder::new(app, "Navigate")
        .items(&[
            &nav_usb,
            &nav_info,
            &nav_dfu,
            &nav_ipsw,
            &nav_serial,
            &nav_logbook,
            &nav_guide,
        ])
        .build()?;

    MenuBuilder::new(app)
        .items(&[
            &app_submenu,
            &edit_submenu,
            &workbench_submenu,
            &navigate_submenu,
        ])
        .build()
}

fn setup_tray_icon(app: &tauri::AppHandle) -> tauri::Result<()> {
    let open_item = MenuItemBuilder::with_id("tray-open", "Open AppleDFU Workbench").build(app)?;
    let palette_item =
        MenuItemBuilder::with_id("tray-command-palette", "Command Palette (⌘K)").build(app)?;
    let rescan_item =
        MenuItemBuilder::with_id("tray-refresh-usb", "Rescan USB Targets").build(app)?;
    let tray_sep = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItemBuilder::with_id("tray-quit", "Quit").build(app)?;

    let tray_menu = MenuBuilder::new(app)
        .items(&[&open_item, &palette_item, &rescan_item, &tray_sep, &quit_item])
        .build()?;

    let mut tray_builder = TrayIconBuilder::with_id(TRAY_ID)
        .title("DFU")
        .tooltip("AppleDFU Workbench — Ready")
        .menu(&tray_menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                focus_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        tray_builder = tray_builder.icon(icon);
    }

    tray_builder.build(app)?;
    Ok(())
}

fn handle_menu_event(app: &tauri::AppHandle, event_id: &str) {
    match event_id {
        "workbench-command-palette" | "tray-command-palette" => {
            focus_main_window(app);
            dispatch_frontend_event(
                app,
                "window.dispatchEvent(new CustomEvent('appledfu:command-palette'));",
            );
        }
        "workbench-refresh-usb" | "tray-refresh-usb" => {
            dispatch_frontend_event(
                app,
                "window.dispatchEvent(new CustomEvent('appledfu:refresh-usb'));",
            );
        }
        "workbench-abort-job" => {
            dispatch_frontend_event(
                app,
                "window.dispatchEvent(new CustomEvent('appledfu:abort-job'));",
            );
        }
        "nav-usb" => {
            dispatch_frontend_event(
                app,
                "window.dispatchEvent(new CustomEvent('appledfu:navigate', { detail: 'usb' }));",
            );
        }
        "nav-info" => {
            dispatch_frontend_event(
                app,
                "window.dispatchEvent(new CustomEvent('appledfu:navigate', { detail: 'info' }));",
            );
        }
        "nav-dfu" => {
            dispatch_frontend_event(
                app,
                "window.dispatchEvent(new CustomEvent('appledfu:navigate', { detail: 'dfu' }));",
            );
        }
        "nav-ipsw" => {
            dispatch_frontend_event(
                app,
                "window.dispatchEvent(new CustomEvent('appledfu:navigate', { detail: 'ipsw' }));",
            );
        }
        "nav-serial" => {
            dispatch_frontend_event(
                app,
                "window.dispatchEvent(new CustomEvent('appledfu:navigate', { detail: 'serial' }));",
            );
        }
        "nav-logbook" => {
            dispatch_frontend_event(
                app,
                "window.dispatchEvent(new CustomEvent('appledfu:navigate', { detail: 'logbook' }));",
            );
        }
        "nav-guide" => {
            dispatch_frontend_event(
                app,
                "window.dispatchEvent(new CustomEvent('appledfu:navigate', { detail: 'guide' }));",
            );
        }
        "tray-open" => {
            focus_main_window(app);
        }
        "tray-quit" => {
            app.exit(0);
        }
        _ => {}
    }
}

#[tauri::command]
fn update_tray_status(app: tauri::AppHandle, title: String, tooltip: Option<String>) {
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let next_title = if title.is_empty() {
            None
        } else {
            Some(title.as_str())
        };
        let _ = tray.set_title(next_title);

        if let Some(tip) = tooltip {
            let next_tip = if tip.is_empty() {
                None
            } else {
                Some(tip.as_str())
            };
            let _ = tray.set_tooltip(next_tip);
        }
    }
}

#[tauri::command]
fn send_native_notification(title: String, body: String) {
    #[cfg(target_os = "macos")]
    {
        std::thread::spawn(move || {
            let _ = Command::new("/usr/bin/osascript")
                .args([
                    "-e",
                    "on run argv",
                    "-e",
                    "display notification (item 2 of argv) with title (item 1 of argv)",
                    "-e",
                    "end run",
                    "--",
                ])
                .arg(&title)
                .arg(&body)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        });
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (title, body);
    }
}

fn main() {
    let slot = Arc::new(Mutex::new(None));
    let setup_slot = Arc::clone(&slot);
    let auth_token = generate_auth_token();
    let init_script = format!(
        "window.__APPLEDFU_DESKTOP__ = true; window.__APPLEDFU_RUNTIME__ = 'tauri'; window.__APPLEDFU_AUTH_TOKEN__ = \"{auth_token}\";"
    );
    let setup_init_script = init_script.clone();
    let page_load_init_script = init_script;
    let setup_token = auth_token;

    let app = tauri::Builder::default()
        .manage(EngineProcess(slot))
        .invoke_handler(tauri::generate_handler![
            update_tray_status,
            send_native_notification
        ])
        .on_menu_event(|app, event| {
            handle_menu_event(app, event.id().as_ref());
        })
        .on_page_load(move |webview, _payload| {
            let _ = webview.eval(&page_load_init_script);
        })
        .setup(move |app| {
            let menu = build_app_menu(app.handle())?;
            app.set_menu(menu)?;

            if let Err(err) = setup_tray_icon(app.handle()) {
                eprintln!("AppleDFU Workbench: tray icon initialization skipped: {err}");
            }

            if let Some(win_cfg) = app.config().app.windows.first() {
                WebviewWindowBuilder::from_config(app.handle(), win_cfg)?
                    .initialization_script(&setup_init_script)
                    .build()?;
            }
            bootstrap_and_launch_engine(app.handle().clone(), setup_slot, setup_token);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building AppleDFU Workbench");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            let state = app_handle.state::<EngineProcess>();
            stop_engine(&state);
        }
    });
}

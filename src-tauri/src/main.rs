#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs;
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{Manager, RunEvent};

struct EngineProcess(Arc<Mutex<Option<Child>>>);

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

fn bootstrap_and_launch_engine(app_handle: tauri::AppHandle, slot: Arc<Mutex<Option<Child>>>) {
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

        if !venv_python.is_file() {
            if let Some(ref script) = bootstrap_script {
                let _ = Command::new("/bin/bash")
                    .arg(script)
                    .arg("--prepare-runtime")
                    .env("APPLEDFU_DATA_DIR", &data_dir)
                    .env("PATH", &path_env)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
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

            let mut cmd = Command::new(python_bin);
            cmd.arg(&script_path)
                .env("APPLEDFU_HOST", "127.0.0.1")
                .env("APPLEDFU_PORT", "8765")
                .env("APPLEDFU_DATA_DIR", &data_dir)
                .env("PATH", &path_env)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null());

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
                if let Ok(status) = Command::new("/bin/bash")
                    .arg(script)
                    .arg("--tools-only")
                    .env("APPLEDFU_DATA_DIR", &data_dir)
                    .env("PATH", &path_env)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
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
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

fn main() {
    let slot = Arc::new(Mutex::new(None));
    let setup_slot = Arc::clone(&slot);

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(EngineProcess(slot))
        .setup(move |app| {
            bootstrap_and_launch_engine(app.handle().clone(), setup_slot);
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

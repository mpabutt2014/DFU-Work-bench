#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{Manager, RunEvent};

struct BridgeProcess(Mutex<Option<Child>>);

fn is_bridge_running() -> bool {
    let addr: SocketAddr = "127.0.0.1:8765".parse().expect("valid bridge socket addr");
    TcpStream::connect_timeout(&addr, Duration::from_millis(250)).is_ok()
}

fn find_bridge_script(app: &tauri::AppHandle) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("backend").join("server.py"));
        if let Some(parent) = cwd.parent() {
            candidates.push(parent.join("backend").join("server.py"));
        }
    }

    if let Ok(res_dir) = app.path().resource_dir() {
        candidates.push(res_dir.join("backend").join("server.py"));
        candidates.push(res_dir.join("server.py"));
        candidates.push(res_dir.join("_up_").join("backend").join("server.py"));
    }

    candidates.into_iter().find(|path| path.is_file())
}

fn resolve_python_binary(script_path: &Path) -> PathBuf {
    if let Some(backend_dir) = script_path.parent() {
        let backend_venv = backend_dir.join(".venv").join("bin").join("python");
        if backend_venv.is_file() {
            return backend_venv;
        }
        if let Some(project_root) = backend_dir.parent() {
            let root_venv = project_root.join(".venv").join("bin").join("python");
            if root_venv.is_file() {
                return root_venv;
            }
            let setup_venv = project_root.join("venv").join("bin").join("python");
            if setup_venv.is_file() {
                return setup_venv;
            }
        }
    }

    for candidate in ["/opt/homebrew/bin/python3", "/usr/local/bin/python3", "/usr/bin/python3"] {
        let path = PathBuf::from(candidate);
        if path.is_file() {
            return path;
        }
    }

    PathBuf::from("python3")
}

fn spawn_local_bridge(app: &tauri::AppHandle) -> Option<Child> {
    if is_bridge_running() {
        return None;
    }

    let script_path = find_bridge_script(app)?;
    let python_bin = resolve_python_binary(&script_path);
    let working_dir = script_path
        .parent()
        .and_then(|p| p.parent())
        .or_else(|| script_path.parent())
        .map(Path::to_path_buf);

    let mut cmd = Command::new(python_bin);
    cmd.arg(&script_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    if let Some(dir) = working_dir {
        cmd.current_dir(dir);
    }

    cmd.spawn().ok()
}

fn stop_local_bridge(state: &BridgeProcess) {
    if let Ok(mut guard) = state.0.lock() {
        if let Some(mut child) = guard.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(BridgeProcess(Mutex::new(None)))
        .setup(|app| {
            let handle = app.handle();
            if let Some(child) = spawn_local_bridge(handle) {
                let state = app.state::<BridgeProcess>();
                if let Ok(mut guard) = state.0.lock() {
                    *guard = Some(child);
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building AppleDFU Workbench");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            let state = app_handle.state::<BridgeProcess>();
            stop_local_bridge(&state);
        }
    });
}

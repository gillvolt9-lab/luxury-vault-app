// Native shell: starts the bundled local service (Node + SQLite) on a free
// loopback port, waits for it, then opens the window on it. The service is
// stopped when the app quits. Startup failures show a diagnostic screen.
use std::fs::{self, OpenOptions};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

struct Service(Mutex<Option<Child>>);

const PAGES: [(&str, &str); 16] = [
    ("Dashboard", "/"), ("Automated Channel Runner", "/runner"), ("Discover", "/discover"),
    ("Research & Fact-Check", "/research"), ("Script Studio", "/script"), ("Footage Intelligence", "/footage"),
    ("Asset Library", "/assets"), ("Video Editor", "/editor"), ("Voice & Captions", "/voice"),
    ("Render Queue", "/render"), ("Quality Control", "/qc"), ("Thumbnails & Metadata", "/publishing"),
    ("Publishing Calendar", "/calendar"), ("Published Videos", "/published"),
    ("Analytics & Growth", "/analytics"), ("Cloud & Local Workers", "/workers"),
];

fn free_port() -> std::io::Result<u16> {
    Ok(TcpListener::bind("127.0.0.1:0")?.local_addr()?.port())
}

/// Bundled Node first (self-contained app), then common install locations.
fn find_node(resources: &Path) -> Option<PathBuf> {
    let home = std::env::var("HOME").unwrap_or_default();
    let mut c = vec![resources.join("node/node"), "/opt/homebrew/bin/node".into(), "/usr/local/bin/node".into()];
    if let Ok(rd) = fs::read_dir(format!("{home}/.nvm/versions/node")) {
        let mut v: Vec<PathBuf> = rd.flatten().map(|e| e.path().join("bin/node")).collect();
        v.sort();
        c.extend(v.into_iter().rev());
    }
    c.into_iter().find(|p| p.exists())
}

fn wait_ready(port: u16, child: &mut Child, timeout: Duration) -> Result<(), String> {
    let start = Instant::now();
    while start.elapsed() < timeout {
        if let Ok(Some(status)) = child.try_wait() {
            return Err(format!("The local service exited during startup ({status})."));
        }
        if TcpStream::connect(("127.0.0.1", port)).is_ok() {
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(150));
    }
    Err("The local service did not become ready within 30 seconds.".into())
}

fn start_service(app: &AppHandle) -> Result<u16, String> {
    let res = app.path().resource_dir().map_err(|e| e.to_string())?;
    let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let logs = app.path().app_log_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&data).map_err(|e| e.to_string())?;
    fs::create_dir_all(&logs).map_err(|e| e.to_string())?;
    let log_file = logs.join("service.log");
    let node = find_node(&res).ok_or("Node.js 22.5+ was not found (bundled runtime missing).")?;
    let port = free_port().map_err(|e| e.to_string())?;
    let log = OpenOptions::new().create(true).append(true).open(&log_file).map_err(|e| e.to_string())?;
    let mut child = Command::new(&node)
        .arg(res.join("server/server.cjs"))
        .env("LV_PORT", port.to_string())
        .env("LV_HOST", "127.0.0.1")
        .env("LV_DATA_DIR", &data)
        .env("LV_UI_DIR", res.join("ui"))
        .env("LV_RESOURCES", &res)
        .env("LV_TEXTCARDS", res.join("bin/textcards"))
        .env("LV_LOG_FILE", &log_file)
        .env("NODE_NO_WARNINGS", "1")
        // Keep the service small: the heavy work (ffmpeg, voice model) runs in short-lived child processes.
        .env("NODE_OPTIONS", "--max-old-space-size=384")
        .stdout(Stdio::from(log.try_clone().map_err(|e| e.to_string())?))
        .stderr(Stdio::from(log))
        .spawn()
        .map_err(|e| format!("Could not start {}: {e}", node.display()))?;
    let ready = wait_ready(port, &mut child, Duration::from_secs(30));
    app.state::<Service>().0.lock().unwrap().replace(child);
    ready.map(|_| port)
}

fn error_page(msg: &str, log: &str) -> String {
    let esc = |s: &str| s.replace('&', "&amp;").replace('<', "&lt;");
    let html = format!(r#"<html><body style="margin:0;background:#070707;color:#ecebe7;font:14px -apple-system;display:grid;place-items:center;height:100vh">
<div style="max-width:560px"><div style="font-family:Didot,serif;font-size:28px;color:#ecc976">Luxury Vault couldn’t start</div>
<p style="color:#b4b2ad">{}</p><p style="color:#77756f;font-size:12px">Diagnostic log: <code>{}</code></p>
<p style="color:#77756f;font-size:12px">Quit and relaunch to retry. If it persists, check the log (Help → Show Service Log).</p></div></body></html>"#, esc(msg), esc(log));
    let enc: String = html.bytes().map(|b| match b { b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(), _ => format!("%{b:02X}") }).collect();
    format!("data:text/html;charset=utf-8,{enc}")
}

fn build_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let settings = MenuItem::with_id(app, "nav:/settings", "Settings…", true, Some("CmdOrCtrl+,"))?;
    let app_menu = Submenu::with_items(app, "Luxury Vault", true, &[
        &PredefinedMenuItem::about(app, Some("About Luxury Vault"), None)?,
        &PredefinedMenuItem::separator(app)?, &settings, &PredefinedMenuItem::separator(app)?,
        &PredefinedMenuItem::hide(app, None)?, &PredefinedMenuItem::hide_others(app, None)?,
        &PredefinedMenuItem::separator(app)?, &PredefinedMenuItem::quit(app, None)?,
    ])?;
    let edit = Submenu::with_items(app, "Edit", true, &[
        &PredefinedMenuItem::undo(app, None)?, &PredefinedMenuItem::redo(app, None)?, &PredefinedMenuItem::separator(app)?,
        &PredefinedMenuItem::cut(app, None)?, &PredefinedMenuItem::copy(app, None)?, &PredefinedMenuItem::paste(app, None)?,
        &PredefinedMenuItem::select_all(app, None)?,
    ])?;
    let go = Submenu::with_id(app, "go", "Go", true)?;
    for (i, (name, path)) in PAGES.iter().enumerate() {
        let accel = if i < 9 { Some(format!("CmdOrCtrl+{}", i + 1)) } else { None };
        go.append(&MenuItem::with_id(app, format!("nav:{path}"), *name, true, accel.as_deref())?)?;
    }
    let view = Submenu::with_items(app, "View", true, &[
        &MenuItem::with_id(app, "reload", "Reload", true, Some("CmdOrCtrl+R"))?,
        &MenuItem::with_id(app, "search", "Search…", true, Some("CmdOrCtrl+K"))?,
        &PredefinedMenuItem::separator(app)?, &PredefinedMenuItem::fullscreen(app, None)?,
    ])?;
    let window = Submenu::with_items(app, "Window", true, &[&PredefinedMenuItem::minimize(app, None)?, &PredefinedMenuItem::maximize(app, None)?, &PredefinedMenuItem::close_window(app, None)?])?;
    let help = Submenu::with_items(app, "Help", true, &[&MenuItem::with_id(app, "help", "Shortcuts & Help", true, Some("CmdOrCtrl+/"))?, &MenuItem::with_id(app, "logs", "Show Service Log", true, None::<&str>)?])?;
    Menu::with_items(app, &[&app_menu, &edit, &view, &go, &window, &help])
}

fn main_window(app: &AppHandle) -> Option<WebviewWindow> { app.get_webview_window("main") }

/// The page the window shows; kept so the window can be rebuilt after it was closed to free its memory.
struct PageUrl(Mutex<String>);

fn open_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let url = app.state::<PageUrl>().0.lock().unwrap().clone();
    WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url.parse().expect("valid url")))
        .title("Luxury Vault")
        .inner_size(1480.0, 920.0)
        .min_inner_size(1180.0, 720.0)
        .background_color(tauri::window::Color(7, 7, 7, 255))
        .build()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(Service(Mutex::new(None)))
        .manage(PageUrl(Mutex::new(String::new())))
        .setup(|app| {
            let handle = app.handle().clone();
            app.set_menu(build_menu(&handle)?)?;
            let url = match start_service(&handle) {
                Ok(port) => format!("http://127.0.0.1:{port}/"),
                Err(e) => {
                    let log = handle.path().app_log_dir().map(|p| p.join("service.log").display().to_string()).unwrap_or_default();
                    error_page(&e, &log)
                }
            };
            *handle.state::<PageUrl>().0.lock().unwrap() = url;
            open_window(&handle)?;
            Ok(())
        })
        .on_menu_event(|app, e| {
            let id = e.id().as_ref();
            let Some(w) = main_window(app) else { return };
            if let Some(path) = id.strip_prefix("nav:") {
                let _ = w.eval(&format!("window.location.assign({path:?})"));
            } else if id == "reload" {
                let _ = w.eval("window.location.reload()");
            } else if id == "search" {
                let _ = w.eval("window.dispatchEvent(new KeyboardEvent('keydown',{key:'k',metaKey:true}))");
            } else if id == "help" {
                let _ = w.eval("window.dispatchEvent(new CustomEvent('lv:help'))");
            } else if id == "logs" {
                if let Ok(dir) = app.path().app_log_dir() { let _ = Command::new("open").arg(dir).spawn(); }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building Luxury Vault")
        .run(|app, event| {
            // Closing the window frees the web view's memory but keeps the app and its service producing videos.
            // Quit (Cmd+Q) really stops it. Clicking the Dock icon opens the window again.
            if let RunEvent::ExitRequested { api, code, .. } = &event {
                if code.is_none() { api.prevent_exit(); }
            }
            if let RunEvent::Reopen { .. } = event {
                match main_window(app) { Some(w) => { let _ = w.show(); let _ = w.set_focus(); } None => { let _ = open_window(app); } }
            }
            if let RunEvent::Exit = event {
                if let Some(mut child) = app.state::<Service>().0.lock().unwrap().take() {
                    let _ = Command::new("kill").arg("-TERM").arg(child.id().to_string()).status();
                    let deadline = Instant::now() + Duration::from_secs(3);
                    while Instant::now() < deadline {
                        if let Ok(Some(_)) = child.try_wait() { return; }
                        std::thread::sleep(Duration::from_millis(100));
                    }
                    let _ = child.kill();
                }
            }
        });
}

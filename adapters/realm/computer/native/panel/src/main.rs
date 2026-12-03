//! The control panel of Reticle on Windows and Linux.
//!
//! The same panel page as the macOS `reticle-hud` (`../mac/hud-web`), in one transparent window that
//! covers the screen and stays over every other window. The page lays itself out in screen points,
//! as on macOS, and draws the pointer and its tip itself: there is no separate pointer window here.
//!
//! The protocol is the one of `reticle-hud`, so the realm drives both the same way:
//! - in, on stdin: one JSON object per line (`app`, `move`, `act`, `effect`, `event`, ...). Each is
//!   handed to the page as `window.reticleNative.receive(line)`.
//! - out, on stdout: one JSON object per line, for what the person did (`paused`, `stopped`,
//!   `done`, `control`, ...). The page posts them with the `post` command.
//!
//! A click must reach the application under the panel, except on the panel itself. The page says
//! where the panel is (`box`), and the shell lets the pointer through everywhere else.

use std::io::{BufRead, Write};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use tauri::{Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

/// Where the panel is on the page, in page points: x, y, width, height.
type Area = [f64; 4];

#[derive(Default)]
struct Shared {
    /// The page has loaded: a line sent before this would be lost.
    ready: bool,
    /// Lines that came before the page was ready.
    waiting: Vec<String>,
    /// The panel's area, from the page's last `box`.
    area: Option<Area>,
}

/// How often the shell asks where the pointer is, to let it through outside the panel.
const POINTER_POLL: Duration = Duration::from_millis(50);

fn say(line: &str) {
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{line}");
    let _ = out.flush();
}

/// Hand one line to the page, or keep it until the page is ready.
fn to_page(window: &WebviewWindow, shared: &Arc<Mutex<Shared>>, line: String) {
    let mut s = shared.lock().unwrap();
    if !s.ready {
        s.waiting.push(line);
        return;
    }
    drop(s);
    let _ = window.eval(&format!(
        "window.reticleNative && window.reticleNative.receive({line})"
    ));
}

/// What the page sends: a box to place the panel, or what the person did, for the realm.
#[tauri::command]
fn post(message: serde_json::Value, shared: tauri::State<Arc<Mutex<Shared>>>) {
    if let Some(area) = message.get("box").and_then(|b| b.as_array()) {
        let n: Vec<f64> = area.iter().filter_map(|v| v.as_f64()).collect();
        if n.len() == 4 {
            shared.lock().unwrap().area = Some([n[0], n[1], n[2], n[3]]);
        }
        return;
    }
    say(&message.to_string());
}

/// The window covers the work area of the primary screen: the screen without the taskbar or the
/// Dock. A panel at the bottom of the whole screen was drawn under the Dock and could not be seen.
fn cover_screen(window: &WebviewWindow) {
    if let Ok(Some(monitor)) = window.primary_monitor() {
        let area = monitor.work_area();
        let at: PhysicalPosition<i32> = area.position;
        let size: PhysicalSize<u32> = area.size;
        let _ = window.set_position(at);
        let _ = window.set_size(size);
    }
}

/// True when the pointer is over the panel's area.
fn over_panel(window: &WebviewWindow, area: Area) -> bool {
    let (Ok(cursor), Ok(at), Ok(scale)) = (
        window.cursor_position(),
        window.outer_position(),
        window.scale_factor(),
    ) else {
        return false;
    };
    // The page counts in points from the window's corner; the pointer is in pixels of the screen.
    let x = (cursor.x - f64::from(at.x)) / scale;
    let y = (cursor.y - f64::from(at.y)) / scale;
    let [ax, ay, aw, ah] = area;
    x >= ax && x <= ax + aw && y >= ay && y <= ay + ah
}

fn main() {
    // WebKitGTK's DMA-BUF renderer draws a blank page where there is no GPU for it: a virtual
    // display, a VM, some NVIDIA drivers. The panel page then never loaded on Linux in CI. The
    // renderer is turned off unless the person set the variable themselves.
    #[cfg(target_os = "linux")]
    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }
    if std::env::var_os("RETICLE_PANEL_DEBUG").is_some() {
        eprintln!("reticle-panel: start");
    }
    let shared = Arc::new(Mutex::new(Shared::default()));
    let for_load = shared.clone();
    tauri::Builder::default()
        .manage(shared.clone())
        .invoke_handler(tauri::generate_handler![post])
        .on_page_load(move |webview, payload| {
            // Called when the load starts and when it ends: before the end, the panel's script has
            // not run, and a line handed to the page then is lost.
            if std::env::var_os("RETICLE_PANEL_DEBUG").is_some() {
                eprintln!("reticle-panel: page load {:?} {}", payload.event(), payload.url());
            }
            if payload.event() != tauri::webview::PageLoadEvent::Finished {
                return;
            }
            let mut s = for_load.lock().unwrap();
            s.ready = true;
            let waiting = std::mem::take(&mut s.waiting);
            drop(s);
            for line in waiting {
                let _ = webview.eval(&format!(
                    "window.reticleNative && window.reticleNative.receive({line})"
                ));
            }
            if std::env::var_os("RETICLE_PANEL_DEBUG").is_some() {
                let _ = webview.eval(
                    "document.body.style.background='rgba(255,0,0,0.25)'; setTimeout(function(){ var b=document.body.innerHTML; window.__TAURI__.core.invoke('post', { message: { debug: { native: typeof window.reticleNative, w: innerWidth, h: innerHeight, nodes: document.body.querySelectorAll('*').length, cap: !!document.querySelector('.rh-capsule'), html: b.slice(0, 300) } } }) }, 1500)",
                );
            }
        })
        .setup(move |app| {
            // On macOS (where the shell is built and checked) it must not take the menu bar or the
            // keyboard from the application in front: an accessory, as reticle-hud is.
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            let window = app
                .get_webview_window("main")
                .expect("the panel window is in tauri.conf.json");
            cover_screen(&window);
            if std::env::var_os("RETICLE_PANEL_DEBUG").is_some() {
                eprintln!(
                    "reticle-panel: window at {:?} size {:?} visible {:?}",
                    window.outer_position(),
                    window.outer_size(),
                    window.is_visible()
                );
            }
            // Until the page says where the panel is, every click goes through.
            let _ = window.set_ignore_cursor_events(true);
            // The window starts visible (tauri.conf.json). A window that started hidden and was
            // shown later never reached the screen on macOS; this one is clear and lets every click
            // through, so being there before the first run costs nothing.

            // In: one line per message, from the realm.
            let for_lines = window.clone();
            let lines_shared = shared.clone();
            let handle = app.handle().clone();
            thread::spawn(move || {
                for line in std::io::stdin().lock().lines() {
                    let Ok(line) = line else { break };
                    // Only a JSON object is shown, and as data: a line that does not parse is dropped.
                    let Ok(value) = serde_json::from_str::<serde_json::Value>(&line) else {
                        continue;
                    };
                    if !value.is_object() {
                        continue;
                    }
                    to_page(&for_lines, &lines_shared, value.to_string());
                }
                // The realm is gone: so is its panel.
                handle.exit(0);
            });

            // The pointer goes through the window everywhere but over the panel.
            let for_pointer = window.clone();
            let pointer_shared = shared.clone();
            thread::spawn(move || {
                let mut passing = true;
                loop {
                    thread::sleep(POINTER_POLL);
                    let area = pointer_shared.lock().unwrap().area;
                    let over = area.is_some_and(|a| over_panel(&for_pointer, a));
                    if over == passing {
                        passing = !over;
                        let _ = for_pointer.set_ignore_cursor_events(passing);
                    }
                }
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("the panel runs");
}

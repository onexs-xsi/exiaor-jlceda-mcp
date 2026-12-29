//! Windows desktop host. All pages and assets are compiled into the program.
//! Only this local WebView receives the private, in-process tool bridge.
mod bridge;
mod picker;
mod queue;
pub(crate) mod shutdown;

use std::{io::IsTerminal, path::PathBuf, process::ExitCode};

use queue::{Queue, Workers};
use serde_json::Value;
use tao::{
    dpi::LogicalSize,
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder},
    platform::{run_return::EventLoopExtRunReturn, windows::WindowExtWindows},
    window::{Icon, WindowBuilder},
};
use windows_sys::Win32::{
    System::Console::{FreeConsole, GetConsoleProcessList},
    UI::WindowsAndMessaging::{MB_ICONERROR, MB_OK, MessageBoxW},
};
use wry::{NewWindowResponse, WebContext, WebViewBuilder, WebViewBuilderExtWindows};

use crate::NAME;

pub fn standalone() -> bool {
    let mut processes = [0; 2];
    // SAFETY: the buffer is writable for the entire declared length.
    let count = unsafe { GetConsoleProcessList(processes.as_mut_ptr(), 2) };
    count == 1 && std::io::stdout().is_terminal()
}

pub fn open() -> ExitCode {
    let own_console = standalone();
    if own_console {
        // SAFETY: relinquish only our own console association.
        unsafe { FreeConsole() };
    }
    match launch() {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            if own_console {
                let message = wide(
                    "中控台未能启动。请检查 Microsoft Edge WebView2 运行时和本机应用数据目录。仍可使用命令行或 MCP。",
                );
                let title = wide("JLCEDA MCP");
                // SAFETY: both strings are NUL terminated and live through the call.
                unsafe {
                    MessageBoxW(
                        std::ptr::null_mut(),
                        message.as_ptr(),
                        title.as_ptr(),
                        MB_OK | MB_ICONERROR,
                    );
                }
            } else {
                eprintln!("Cannot open the desktop console: {e}");
            }
            ExitCode::FAILURE
        }
    }
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

fn markup() -> String {
    use base64::{Engine, engine::general_purpose::STANDARD};
    use sha2::{Digest, Sha256};
    let js = [
        include_str!("console/descriptions.js"),
        include_str!("console/fields.js"),
        include_str!("console/board_results.js"),
        include_str!("console/board_compare.js"),
        include_str!("console/board_eco_native.js"),
        include_str!("console/board_eco.js"),
        include_str!("console/board_eco_review.js"),
        include_str!("console/eco_workflow.js"),
        include_str!("console/audit_results.js"),
        include_str!("console/drc_results.js"),
        include_str!("console/drc_archive.js"),
        include_str!("console/module_results.js"),
        include_str!("console/module_flow.js"),
        include_str!("console/connections.js"),
        include_str!("console/pcb_steps.js"),
        include_str!("console/route_pair.js"),
        include_str!("console/route_bundle.js"),
        include_str!("console/schematic_audit.js"),
        include_str!("console/schematic_drc.js"),
        include_str!("console/read_page.js"),
        include_str!("console/part_choices.js"),
        include_str!("console/wiring_choices.js"),
        include_str!("console/library_results.js"),
        include_str!("console/library_create.js"),
        include_str!("console/library_pattern.js"),
        include_str!("console/library_link.js"),
        include_str!("console/library_place.js"),
        include_str!("console/library_recheck.js"),
        include_str!("console/placement_check.js"),
        include_str!("console/design_evidence.js"),
        include_str!("console/substitution_batch.js"),
        include_str!("console/asset_results.js"),
        include_str!("console/asset_choices.js"),
        include_str!("console/map_model.js"),
        include_str!("console/map_links.js"),
        include_str!("console/map_view.js"),
        include_str!("console/desktop_results.js"),
        include_str!("console/desktop_choices.js"),
        include_str!("console/save_pages.js"),
        include_str!("console/export_choices.js"),
        include_str!("console/results.js"),
        include_str!("console/outcomes.js"),
        include_str!("console/tools.js"),
        include_str!("console/records.js"),
        include_str!("console/files.js"),
        include_str!("console/project.js"),
        include_str!("console/support.js"),
        include_str!("console/setup.js"),
        include_str!("console/update.js"),
        include_str!("console/tasks.js"),
        include_str!("console/desktop_mode.js"),
        include_str!("console/app.js"),
    ]
    .join("\n;\n")
    .replace("\r\n", "\n");
    let css = [
        include_str!("console/app.css"),
        include_str!("console/desktop_mode.css"),
        include_str!("console/tasks.css"),
        include_str!("console/tools.css"),
        include_str!("console/library_create.css"),
        include_str!("console/route_pair.css"),
        include_str!("console/results.css"),
        include_str!("console/outcomes.css"),
        include_str!("console/records.css"),
        include_str!("console/files.css"),
        include_str!("console/project.css"),
        include_str!("console/eco_workflow.css"),
        include_str!("console/map.css"),
        include_str!("console/support.css"),
    ]
    .join("\n");
    let digest = STANDARD.encode(Sha256::digest(js.as_bytes()));
    include_str!("console/index.html")
        .replace("__SCRIPT_HASH__", &digest)
        .replace("__CSS__", &css)
        .replace("__APP__", &js)
}

fn window_icon() -> Option<Icon> {
    let mut data = Vec::with_capacity(64 * 64 * 4);
    for y in 0..64i32 {
        for x in 0..64i32 {
            let round = (x - x.clamp(13, 50)).pow(2) + (y - y.clamp(13, 50)).pow(2) <= 169;
            let trace = [(18, 19, 44), (32, 19, 40), (46, 19, 44)]
                .iter()
                .any(|&(a, b, c)| {
                    ((a - 2)..=(a + 2)).contains(&x) && (b..=c).contains(&y)
                        || (x - a).pow(2) + (y - b).pow(2) <= 20
                })
                || ((18..=46).contains(&x) && (41..=45).contains(&y));
            let rgba = if !round {
                [0, 0, 0, 0]
            } else if trace {
                [242, 255, 250, 255]
            } else {
                [0, 115, 91, 255]
            };
            data.extend_from_slice(&rgba);
        }
    }
    Icon::from_rgba(data, 64, 64).ok()
}

enum EventMessage {
    Request(String),
    Response(Value),
    Pick(picker::Dialog),
}

// Never interpolate user data into executable JavaScript. Parse a quoted JSON
// string so keys such as __proto__ remain own data properties in the reply.
fn deliver(topic: &str, value: &Value) -> String {
    let encoded = Value::String(value.to_string());
    format!("window.{topic}(JSON.parse({encoded}))")
}

fn launch() -> Result<(), Box<dyn std::error::Error>> {
    let mut events = EventLoopBuilder::<EventMessage>::with_user_event().build();
    let mut width = 1320.;
    let mut height = 864.;
    if let Some(screen) = events.primary_monitor() {
        let size = screen.size().to_logical::<f64>(screen.scale_factor());
        width = (size.width * 0.9).clamp(780., width);
        height = (size.height * 0.87).clamp(560., height);
    }
    let window = WindowBuilder::new()
        .with_title("JLCEDA MCP · 中控台")
        .with_window_icon(window_icon())
        .with_inner_size(LogicalSize::new(width, height))
        .with_min_inner_size(LogicalSize::new(740., 520.))
        .with_visible(false)
        .build(&events)?;
    let data = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .ok_or("Missing local application data directory")?
        .join(NAME)
        .join("webview");
    let mut context = WebContext::new(Some(data));
    let sender = events.create_proxy();
    let web = WebViewBuilder::new_with_web_context(&mut context)
        .with_html(markup())
        .with_background_color((245, 247, 248, 255))
        .with_incognito(true)
        .with_devtools(false)
        .with_browser_extensions_enabled(false)
        .with_general_autofill_enabled(false)
        .with_default_context_menus(false)
        .with_browser_accelerator_keys(false)
        .with_navigation_handler({
            let initial = std::cell::Cell::new(true);
            move |url| {
                let first = initial.replace(false);
                first && (url == "about:blank" || url.starts_with("data:text/html"))
            }
        })
        .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
        .with_download_started_handler(|_, _| false)
        .with_ipc_handler(move |req| {
            let raw = req.into_body();
            let msg = if raw == "pick-file" {
                EventMessage::Pick(picker::Dialog::Project)
            } else if let Some(ext) = raw.strip_prefix("pick-input:") {
                EventMessage::Pick(picker::Dialog::Table(ext.to_owned()))
            } else if let Some(ext) = raw.strip_prefix("pick-output:") {
                EventMessage::Pick(picker::Dialog::Output(ext.to_owned()))
            } else {
                EventMessage::Request(raw)
            };
            let _ = sender.send_event(msg);
        })
        .build(&window)?;
    let replies = events.create_proxy();
    let workers =
        Workers::start(move |reply| replies.send_event(EventMessage::Response(reply)).is_ok())?;
    window.set_visible(true);
    window.set_focus();
    let mut queue = Queue::default();
    // Tell the window when the local queue accepts and dispatches a request.
    // Neither event is an acknowledgement by the EDA application.
    let progress = |seq, state: &str| {
        let value = serde_json::json!({"seq":seq,"state":state});
        let _ = web.evaluate_script(&deliver("receiveTask", &value));
    };
    let pump = |queue: &mut Queue| {
        for failure in queue.pump(|lane, request| {
            let seq = request.seq;
            let sent = workers.send(lane, request);
            if sent {
                progress(seq, "processing");
            }
            sent
        }) {
            let _ = web.evaluate_script(&deliver("receiveMcp", &failure));
        }
    };
    let mut closing = false;
    events.run_return(|event, _, flow| {
        *flow = ControlFlow::Wait;
        match event {
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                if queue.is_empty() {
                    *flow = ControlFlow::Exit;
                } else if queue.has_write() {
                    let _ = web.evaluate_script("window.consoleBusy()");
                } else {
                    closing = true;
                    let _ = web.evaluate_script("window.consoleClosing()");
                }
            }
            Event::UserEvent(EventMessage::Pick(_) | EventMessage::Request(_)) if closing => {}
            Event::UserEvent(EventMessage::Pick(dialog)) => {
                let result = picker::choose(window.hwnd(), dialog);
                let _ = web.evaluate_script(&deliver("receiveFile", &result));
            }
            Event::UserEvent(EventMessage::Request(raw)) => match queue.submit(&raw) {
                Ok(seq) => {
                    progress(seq, "queued");
                    pump(&mut queue);
                }
                Err(failure) => {
                    let _ = web.evaluate_script(&deliver("receiveMcp", &failure));
                }
            },
            // Lanes may finish out of order. Only a worker reply retires
            // its own running request, even on errors or during shutdown.
            Event::UserEvent(EventMessage::Response(result)) => {
                let Some(seq) = result["seq"].as_u64() else {
                    return;
                };
                let exit = queue.exiting(seq) && result["ok"] == true;
                if !queue.finish(seq) {
                    return;
                }
                if exit {
                    *flow = ControlFlow::Exit;
                    return;
                }
                if !closing {
                    let _ = web.evaluate_script(&deliver("receiveMcp", &result));
                }
                pump(&mut queue);
                if closing && queue.is_empty() {
                    *flow = ControlFlow::Exit;
                }
            }
            _ => (),
        }
    });
    workers.stop()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{Engine, engine::general_purpose::STANDARD};
    use serde_json::json;
    use sha2::{Digest, Sha256};

    #[test]
    fn embedded_page_has_one_script_bound_to_its_content() {
        let page = markup().replace("\r\n", "\n");
        let (head, body) = page.split_once("<script>").unwrap();
        let (script, tail) = body.split_once("</script>").unwrap();
        let digest = STANDARD.encode(Sha256::digest(script));
        assert!(head.contains(&format!("script-src 'sha256-{digest}'")));
        assert!(head.contains("default-src 'none'"));
        assert!(!head.contains("<script"));
        assert_eq!(tail.trim(), "</body></html>");
        assert!(page.len() < 2 * 1024 * 1024);
    }

    #[test]
    fn delivery_preserves_quotes_control_characters_and_arbitrary_keys() {
        let data = json!({"__proto__":{"answer":123},"id":"\n\");window.close();//\\🎛"});
        let script = deliver("receiveMcp", &data);
        let text = script
            .strip_prefix("window.receiveMcp(JSON.parse(")
            .unwrap()
            .strip_suffix("))")
            .unwrap();
        let text: String = serde_json::from_str(text).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&text).unwrap(), data);
    }
}

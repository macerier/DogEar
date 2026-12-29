//! For the end-to-end tests only: does to the window what OLE does while files are dragged over
//! it, by calling the drop target registered there, and feeds the loop of an outward drag with
//! the messages of a mouse. No mouse and no input desktop are needed.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

use tauri::{PhysicalPosition, WebviewWindow};

use crate::drag_out::data_object;
use windows::Win32::Foundation::{HWND, LPARAM, POINT, POINTL, WPARAM};
use windows::Win32::Graphics::Gdi::{ClientToScreen, ScreenToClient};
use windows::Win32::System::Diagnostics::Debug::ReadProcessMemory;
use windows::Win32::System::Ole::{IDropTarget, DROPEFFECT, DROPEFFECT_COPY, DROPEFFECT_MOVE};
use windows::Win32::System::SystemServices::{MK_LBUTTON, MODIFIERKEYS_FLAGS};
use windows::Win32::System::Threading::{
    GetCurrentProcess, GetCurrentProcessId, GetCurrentThreadId,
};
use windows::Win32::UI::WindowsAndMessaging::{
    ChildWindowFromPointEx, GetCursorPos, GetGUIThreadInfo, GetPropW, GetWindowThreadProcessId,
    PostMessageW, CWP_SKIPDISABLED, CWP_SKIPINVISIBLE, CWP_SKIPTRANSPARENT, GUITHREADINFO,
    WM_KEYDOWN, WM_LBUTTONUP, WM_MOUSEMOVE,
};
use windows_core::Interface;

/// What the window holds as its drop target: a pointer in the process that registered it, which
/// for the windows of the web view's browser may be this one too.
unsafe fn registered(window: HWND) -> Option<usize> {
    let property = GetPropW(window, windows::core::w!("OleDropTargetInterface"));
    (!property.is_invalid()).then_some(property.0 as usize)
}

/// The first field of a COM object, read without trusting the pointer.
unsafe fn vtable(object: usize) -> Option<usize> {
    let mut table = 0usize;
    ReadProcessMemory(
        GetCurrentProcess(),
        object as *const _,
        (&mut table as *mut usize).cast(),
        size_of::<usize>(),
        None,
    )
    .ok()
    .map(|()| table)
}

/// The target OLE would take: of the deepest window at the point, or of the nearest one above it.
/// It must be one of the targets the web view library registered, of which the one on its own
/// window, in this process, tells the kind.
unsafe fn target_at(top: HWND, point: POINT) -> Result<(IDropTarget, POINT), String> {
    let mut screen = point;
    let _ = ClientToScreen(top, &mut screen);
    let mut chain = vec![top];
    loop {
        let window = *chain.last().unwrap();
        let mut local = screen;
        let _ = ScreenToClient(window, &mut local);
        let flags = CWP_SKIPINVISIBLE | CWP_SKIPDISABLED | CWP_SKIPTRANSPARENT;
        let child = ChildWindowFromPointEx(window, local, flags);
        if child.is_invalid() || child == window {
            break;
        }
        chain.push(child);
    }
    let own = chain
        .iter()
        .find(|&&window| {
            let mut process = 0;
            GetWindowThreadProcessId(window, Some(&mut process));
            process == GetCurrentProcessId() && registered(window).is_some()
        })
        .and_then(|&window| registered(window))
        .ok_or("the web view has no drop target")?;
    let found = chain
        .iter()
        .rev()
        .find_map(|&window| registered(window))
        .ok_or("no drop target is registered there")?;
    if vtable(found).is_none() || vtable(found) != vtable(own) {
        return Err("a real drag there would reach a drop target that is not ours".into());
    }
    let pointer = found as *mut std::ffi::c_void;
    let target = IDropTarget::from_raw_borrowed(&pointer)
        .ok_or("no drop target")?
        .clone();
    Ok((target, screen))
}

/// `phase` is `enter`, `over`, `leave` or `drop`; `x` and `y` are physical pixels of the web view.
/// Resolves with whether the target says it would copy.
#[tauri::command]
pub async fn e2e_drag(
    window: WebviewWindow,
    phase: String,
    paths: Vec<String>,
    x: i32,
    y: i32,
) -> Result<bool, String> {
    let (done, answer) = mpsc::channel();
    window
        .with_webview(move |webview| {
            // SAFETY: on the UI thread, with the live windows of this process.
            let result = unsafe {
                (|| -> Result<bool, String> {
                    let mut top = Default::default();
                    let text = |e: windows_core::Error| e.to_string();
                    webview.controller().ParentWindow(&mut top).map_err(text)?;
                    // The same type from the older `windows-core` of the web view.
                    let top = HWND(top.0 as _);
                    let (target, screen) = target_at(top, POINT { x, y })?;
                    let at = POINTL {
                        x: screen.x,
                        y: screen.y,
                    };
                    let keys = MODIFIERKEYS_FLAGS(0);
                    let mut effect = DROPEFFECT(DROPEFFECT_COPY.0 | DROPEFFECT_MOVE.0);
                    match phase.as_str() {
                        "enter" => {
                            let data = data_object(&paths).map_err(text)?;
                            target.DragEnter(&data, keys, at, &mut effect)
                        }
                        "over" => target.DragOver(keys, at, &mut effect),
                        "leave" => target.DragLeave(),
                        _ => {
                            let data = data_object(&paths).map_err(text)?;
                            target.Drop(&data, keys, at, &mut effect)
                        }
                    }
                    .map_err(text)?;
                    Ok(effect == DROPEFFECT_COPY)
                })()
            };
            let _ = done.send(result);
        })
        .map_err(|e| e.to_string())?;
    crate::commands::blocking(move || answer.recv().map_err(|e| e.to_string())?).await?
}

/// How the pointer of the next outward drag ends.
struct Plan {
    hold: Duration,
    escape: bool,
}

static PLAN: Mutex<Option<Plan>> = Mutex::new(None);

/// Stops the posting when the drag loop has returned.
pub struct Driver(Arc<AtomicBool>);

impl Drop for Driver {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

/// On the thread of the window, just before its drag loop: feeds the loop what a held mouse
/// would, as messages posted to the window that has the capture.
pub fn drive() -> Option<Driver> {
    let plan = PLAN.lock().ok()?.take()?;
    // SAFETY: a plain call.
    let thread = unsafe { GetCurrentThreadId() };
    let over = Arc::new(AtomicBool::new(false));
    let seen = over.clone();
    std::thread::spawn(move || {
        let started = Instant::now();
        // The window was put under the corner of the screen. The point moves by a pixel each
        // time: the loop does not look again at one it has seen.
        let mut pixel = 0isize;
        while !seen.load(Ordering::Relaxed) && started.elapsed() < Duration::from_secs(20) {
            std::thread::sleep(Duration::from_millis(50));
            pixel ^= 1;
            let point = LPARAM(pixel << 16 | pixel);
            let mut info = GUITHREADINFO {
                cbSize: size_of::<GUITHREADINFO>() as u32,
                ..Default::default()
            };
            // SAFETY: the struct says its size; the posts carry no pointers.
            unsafe {
                if GetGUIThreadInfo(thread, &mut info).is_err() || info.hwndCapture.is_invalid() {
                    continue;
                }
                let to = Some(info.hwndCapture);
                let held = WPARAM(MK_LBUTTON.0 as usize);
                let _ = if started.elapsed() < plan.hold {
                    PostMessageW(to, WM_MOUSEMOVE, held, point)
                } else if plan.escape {
                    PostMessageW(to, WM_KEYDOWN, WPARAM(0x1B), LPARAM(1))
                } else {
                    PostMessageW(to, WM_LBUTTONUP, WPARAM(0), point)
                };
            }
        }
    });
    Some(Driver(over))
}

/// Arms the drive of the next outward drag towards `x`, `y`, physical pixels of the web view.
/// Only where there is no real pointer, as on a desktop that takes no input: false elsewhere,
/// and nothing is armed.
#[tauri::command]
pub async fn e2e_drag_pointer(
    window: WebviewWindow,
    x: i32,
    y: i32,
    hold_ms: u64,
    escape: bool,
) -> Result<bool, String> {
    let mut cursor = POINT::default();
    // SAFETY: a place for the answer.
    if unsafe { GetCursorPos(&mut cursor) }.is_ok() {
        return Ok(false);
    }
    // There is no pointer, so the loop looks at the corner of the screen: the window is moved
    // until the wanted point of the web view lies there.
    let corner = window.inner_position().map_err(|e| e.to_string())?;
    let outer = window.outer_position().map_err(|e| e.to_string())?;
    window
        .set_position(PhysicalPosition::new(
            outer.x - corner.x - x,
            outer.y - corner.y - y,
        ))
        .map_err(|e| e.to_string())?;
    *PLAN.lock().map_err(|e| e.to_string())? = Some(Plan {
        hold: Duration::from_millis(hold_ms),
        escape,
    });
    Ok(true)
}

//! Files dragged onto a window. The webview library registers its drop target on the windows the
//! web view has when it is made. Those that come later have none: the one that draws a window
//! opened by the page, and at times, in the main window too, those of the browser. A drag over one
//! could go to the browser's own target, of which the page hears nothing.

use tauri::WebviewWindow;
use windows::core::{w, BOOL};
use windows::Win32::Foundation::{HWND, LPARAM};
use windows::Win32::System::Ole::{IDropTarget, RegisterDragDrop};
use windows::Win32::System::Threading::GetCurrentProcessId;
use windows::Win32::UI::WindowsAndMessaging::{
    EnumChildWindows, GetPropW, GetWindowThreadProcessId,
};
use windows_core::Interface;

unsafe extern "system" fn collect(window: HWND, list: LPARAM) -> BOOL {
    // SAFETY: the list that `inside` passes, for the time of the call.
    unsafe { (*(list.0 as *mut Vec<HWND>)).push(window) };
    true.into()
}

fn inside(window: HWND) -> Vec<HWND> {
    let mut found: Vec<HWND> = Vec::new();
    let list = LPARAM(&mut found as *mut _ as isize);
    // SAFETY: a callback that only fills the list.
    let _ = unsafe { EnumChildWindows(Some(window), Some(collect), list) };
    found
}

/// The target the library registered on a window of this process: only such a pointer is one
/// that can be used here.
unsafe fn registered(window: HWND) -> Option<IDropTarget> {
    let mut process = 0;
    GetWindowThreadProcessId(window, Some(&mut process));
    if process != GetCurrentProcessId() {
        return None;
    }
    let property = GetPropW(window, w!("OleDropTargetInterface"));
    if property.is_invalid() {
        return None;
    }
    IDropTarget::from_raw_borrowed(&property.0).cloned()
}

/// Puts that target on every window inside that has none. To be called once the window draws.
pub fn cover(window: &WebviewWindow) -> tauri::Result<()> {
    let top = HWND(window.hwnd()?.0 as _);
    let top = top.0 as isize;
    window.run_on_main_thread(move || {
        let all = inside(HWND(top as _));
        // SAFETY: on the thread of the window, where OLE is initialised.
        unsafe {
            let Some(target) = all.iter().find_map(|&each| registered(each)) else {
                return;
            };
            for each in all {
                // Refused where there is one already.
                let _ = RegisterDragDrop(each, &target);
            }
        }
    })
}

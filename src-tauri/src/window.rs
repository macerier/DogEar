//! The main window: where it opens, what is remembered, when it appears, and what happens when
//! its web view dies. What the secondary ones share with it is here too.

use std::collections::HashSet;
use std::sync::atomic::Ordering;
use std::sync::Mutex;
use std::thread;
use std::time::Duration;

use dogear_core::model::WindowState;
use tauri::image::Image;
use tauri::webview::Color;
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Theme, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, Window, WindowEvent,
};
use uuid::Uuid;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2Settings3, COREWEBVIEW2_PROCESS_FAILED_KIND,
    COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
};
use webview2_com::ProcessFailedEventHandler;
use windows_core::Interface;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    IsZoomed, ShowWindow, SW_HIDE, SW_SHOWNOACTIVATE,
};

use crate::geometry::{self, Observation, Rect};
use crate::state::{self, lock, Shared};
use crate::work_windows::{self, Minimised};
use crate::{badge, close, instance::Location};

pub const LABEL: &str = "main";
/// Logical pixels. Beside the widest sidebar this still leaves the terminal 20 columns of the
/// default font.
const MIN: (f64, f64) = (720.0, 400.0);
pub const BACKGROUND: Color = Color(0x10, 0x11, 0x14, 0xff);
/// A page that never says it is ready still gets a window.
const SHOW_FALLBACK: Duration = Duration::from_secs(5);

/// Asked for by the end-to-end tests, so that their windows do not get in the way: off screen
/// and without taking the focus. Never in the shipped build.
pub fn in_background() -> bool {
    cfg!(feature = "e2e")
        && std::env::var_os("DOGEAR_E2E_BACKGROUND").is_some_and(|value| value == "1")
}

/// Creates the window hidden; [`show`] reveals it.
pub fn create(handle: &AppHandle, location: &Location) -> tauri::Result<()> {
    let mut builder = WebviewWindowBuilder::new(handle, LABEL, WebviewUrl::default())
        .title("DogEar")
        .inner_size(1200.0, 800.0)
        .min_inner_size(MIN.0, MIN.1)
        .center()
        .visible(false)
        .theme(Some(Theme::Dark))
        // For the right click that pastes; without it the page is asked for permission.
        .enable_clipboard_access()
        .background_color(BACKGROUND);
    let opener = handle.clone();
    builder =
        builder.on_new_window(move |url, features| work_windows::open(&opener, &url, features));
    if location.is_apart() {
        // Nothing of a custom state folder goes into the user's profile.
        builder = builder.data_directory(location.dir.join("webview"));
    }
    if in_background() {
        builder = builder.focused(false).skip_taskbar(true);
    }
    let window = builder.build()?;
    restore(handle, &window)?;
    harden(&window)?;
    survive(handle, &window)?;
    let handle = handle.clone();
    thread::spawn(move || {
        thread::sleep(SHOW_FALLBACK);
        show(&handle);
    });
    Ok(())
}

fn restore(handle: &AppHandle, window: &WebviewWindow) -> tauri::Result<()> {
    let app = handle.state::<Shared>();
    match app.store.read(|state| state.window.clone()) {
        Some(saved) => put(window, &saved, MIN),
        None => Ok(()),
    }
}

/// Puts a window that is not shown yet where it was, or as near as the monitors allow. `min` is in
/// logical pixels.
pub fn put(window: &WebviewWindow, saved: &WindowState, min: (f64, f64)) -> tauri::Result<()> {
    let primary = window.primary_monitor()?.map(|m| *m.position());
    let mut monitors = window.available_monitors()?;
    monitors.sort_by_key(|m| Some(*m.position()) != primary);
    let areas: Vec<Rect> = monitors
        .iter()
        .map(|monitor| {
            let area = monitor.work_area();
            Rect {
                x: area.position.x,
                y: area.position.y,
                width: area.size.width as i32,
                height: area.size.height as i32,
            }
        })
        .collect();
    let scale = window.scale_factor()?;
    let min = (
        (min.0 * scale).round() as i32,
        (min.1 * scale).round() as i32,
    );
    let Some(bounds) = geometry::place(saved, &areas, min) else {
        return Ok(());
    };
    window.set_position(PhysicalPosition::new(bounds.x, bounds.y))?;
    window.set_size(PhysicalSize::new(bounds.width as u32, bounds.height as u32))?;
    if saved.maximized {
        // Takes effect when the window is shown.
        window.maximize()?;
    }
    Ok(())
}

/// F5 or Ctrl+R outside a terminal would reload the page and end every terminal.
pub fn harden(window: &WebviewWindow) -> tauri::Result<()> {
    window.with_webview(|webview| {
        // SAFETY: COM calls on the UI thread, on the live web view of this window.
        let result = unsafe {
            (|| -> windows_core::Result<()> {
                let settings = webview.controller().CoreWebView2()?.Settings()?;
                settings
                    .cast::<ICoreWebView2Settings3>()?
                    .SetAreBrowserAcceleratorKeysEnabled(false)
            })()
        };
        if let Err(error) = result {
            eprintln!("cannot configure the web view: {error}");
        }
    })
}

/// One renderer draws all the windows, so only the main one answers for it: its new page has the
/// secondary ones made again.
fn survive(handle: &AppHandle, window: &WebviewWindow) -> tauri::Result<()> {
    let handle = handle.clone();
    window.with_webview(move |webview| {
        // SAFETY: COM calls on the UI thread, on the live web view of this window.
        let result = unsafe {
            (|| -> windows_core::Result<()> {
                let core = webview.controller().CoreWebView2()?;
                let failed = ProcessFailedEventHandler::create(Box::new(move |core, args| {
                    let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                    if let Some(args) = args {
                        args.ProcessFailedKind(&mut kind)?;
                    }
                    if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
                        // The new page's bootstrap ends the old terminals.
                        if let Some(core) = core {
                            core.Reload()?;
                        }
                    } else if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED {
                        // The web view cannot come back; do not leave terminals behind unseen.
                        let handle = handle.clone();
                        thread::spawn(move || state::exit(&handle));
                    }
                    Ok(())
                }));
                let mut token = 0;
                core.add_ProcessFailed(&failed, &mut token)
            })()
        };
        if let Err(error) = result {
            eprintln!("cannot watch the web view: {error}");
        }
    })
}

/// Shows the window, once. `true` when showing it maximises it, so that its size is yet to come.
pub fn show(handle: &AppHandle) -> bool {
    let app = handle.state::<Shared>();
    if app.leaving.load(Ordering::SeqCst) || app.shown.swap(true, Ordering::SeqCst) {
        return false;
    }
    let maximizes = !in_background()
        && app
            .store
            .read(|state| state.window.as_ref().is_some_and(|w| w.maximized));
    if let Some(window) = handle.get_webview_window(LABEL) {
        if in_background() {
            show_far_away(&window);
        } else {
            let _ = window.show();
            let _ = window.set_focus();
        }
        remember(&window.as_ref().window());
    }
    maximizes
}

/// See [`in_background`].
pub fn show_far_away(window: &WebviewWindow) {
    let _ = window.set_position(PhysicalPosition::new(-20_000, -20_000));
    if let Ok(hwnd) = window.hwnd() {
        // SAFETY: the handle of the window just looked up.
        unsafe { ShowWindow(hwnd.0, SW_SHOWNOACTIVATE) };
    }
}

/// The number of sessions that wait, in the title and over the taskbar icon; neither at zero.
pub fn set_badge(window: &WebviewWindow, waiting: u32, asking: bool) -> tauri::Result<()> {
    window.set_title(&badge::title(waiting))?;
    let size = badge::size(window.scale_factor()?);
    let image =
        (waiting > 0).then(|| Image::new_owned(badge::draw(waiting, asking, size), size, size));
    window.set_overlay_icon(image)
}

/// For an application on its way out. Hidden and not destroyed: they stay in the state, and the
/// page may still need them.
pub fn hide_all(handle: &AppHandle) {
    for window in handle.webview_windows().values() {
        hide(window);
    }
}

pub fn hide(window: &WebviewWindow) {
    let _ = window.hide();
    // Shown behind Tauri's back, so to Tauri there is nothing to hide.
    if in_background() {
        if let Ok(hwnd) = window.hwnd() {
            // SAFETY: the handle of the window just looked up.
            unsafe { ShowWindow(hwnd.0, SW_HIDE) };
        }
    }
}

/// A second instance was started.
pub fn bring_to_front(handle: &AppHandle) {
    if let Some(window) = handle.get_webview_window(LABEL) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Asked for by the page.
pub fn to_front(window: &WebviewWindow) -> tauri::Result<()> {
    if window.is_minimized()? {
        window.unminimize()?;
    }
    match in_background() {
        true => Ok(()),
        false => window.set_focus(),
    }
}

pub fn observe(window: &Window) -> Option<Observation> {
    let (Ok(hwnd), Ok(minimized), Ok(position), Ok(size)) = (
        window.hwnd(),
        window.is_minimized(),
        window.outer_position(),
        window.inner_size(),
    ) else {
        return None;
    };
    // Not `is_maximized`: the move that maximising causes arrives before Tauri has noted the
    // new state, and the maximised bounds would be remembered as the normal ones.
    // SAFETY: the handle of a window of this process; one that is gone is not maximised.
    let maximized = unsafe { IsZoomed(hwnd.0) } != 0;
    Some(Observation {
        minimized,
        maximized,
        bounds: Rect {
            x: position.x,
            y: position.y,
            width: size.width as i32,
            height: size.height as i32,
        },
    })
}

fn remember(window: &Window) {
    let Some(app) = window.try_state::<Shared>() else {
        return;
    };
    // Before it is shown the window reports where it is being put, not where it was left.
    if !app.shown.load(Ordering::SeqCst) || app.exiting.load(Ordering::SeqCst) {
        return;
    }
    let Some(seen) = observe(window) else {
        return;
    };
    let previous: Option<WindowState> = app.store.read(|state| state.window.clone());
    if let Some(next) = geometry::track(previous.as_ref(), seen) {
        let _ = app.change(|state| {
            state.set_window(Some(next));
            Ok::<_, ()>(())
        });
    }
}

/// The webview keeps calling a minimised window visible, so the page is told.
pub fn report_minimised(window: &Window, id: Option<Uuid>) {
    static MINIMISED: Mutex<Option<HashSet<Option<Uuid>>>> = Mutex::new(None);
    let Ok(minimised) = window.is_minimized() else {
        return;
    };
    let mut known = lock(&MINIMISED);
    let known = known.get_or_insert_default();
    let changed = match minimised {
        true => known.insert(id),
        false => known.remove(&id),
    };
    if changed {
        let about = Minimised {
            window: id,
            minimised,
        };
        let _ = window.emit("minimised", about);
    }
}

pub fn on_event(window: &Window, event: &WindowEvent) {
    if window.label() != LABEL {
        return work_windows::on_event(window, event);
    }
    match event {
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            close::requested(window.app_handle().clone());
        }
        WindowEvent::Moved(_) => remember(window),
        WindowEvent::Resized(_) => {
            report_minimised(window, None);
            remember(window);
        }
        _ => {}
    }
}

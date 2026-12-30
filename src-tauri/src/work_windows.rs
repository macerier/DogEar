//! The secondary windows. The state says which there are and what each shows; the page opens and
//! lets go of them until they match it, and draws in them from the main document. Here they are
//! made, placed, remembered, brought to the front and destroyed.

use std::collections::HashSet;
use std::sync::atomic::Ordering;
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use dogear_core::model::WindowState;
use dogear_core::{Snapshot, WindowTarget};
use serde::Serialize;
use tauri::webview::{NewWindowFeatures, NewWindowResponse};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Theme, Url, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder, Window, WindowEvent, Wry,
};
use uuid::Uuid;
use windows::Win32::Foundation::{HWND, POINT};
use windows::Win32::Graphics::Gdi::{ClientToScreen, ScreenToClient};
use windows::Win32::UI::WindowsAndMessaging::{GetAncestor, WindowFromPoint, GA_ROOT};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, GetWindowThreadProcessId, SetForegroundWindow,
};

use crate::commands::{Answer, Store};
use crate::geometry::{self, Rect};
use crate::state::{lock, Shared};
use crate::window::{self, in_background};
use crate::{drag_out, drop_in};

const PREFIX: &str = "window-";
/// Logical pixels: a pane of the smallest size, and some air.
const MIN: (f64, f64) = (360.0, 240.0);
/// Of one the user did not place, and how far it lies from the window its tab was in.
const NEW: (f64, f64) = (900.0, 600.0);
const BESIDE: f64 = 48.0;
/// Longest a closed window waits for the page to take its terminals out.
const LET_GO_MAX: Duration = Duration::from_secs(5);
/// How long the X of a window waits to see whether the application is asked to close too: "Close all
/// windows" on the taskbar, and whatever ends a program politely, asks every window in turn.
const HOLD: Duration = Duration::from_millis(250);
const DESTROY_MAX: Duration = Duration::from_secs(2);

/// Those on screen: until then a window reports where it is being put.
#[derive(Default)]
pub struct Shown(Mutex<HashSet<Uuid>>);

pub fn label_of(id: Uuid) -> String {
    format!("{PREFIX}{id}")
}

fn id_of(label: &str) -> Option<Uuid> {
    Uuid::parse_str(label.strip_prefix(PREFIX)?).ok()
}

fn get(handle: &AppHandle, id: Uuid) -> Answer<WebviewWindow> {
    let found = handle.get_webview_window(&label_of(id));
    found.ok_or_else(|| format!("the window is not open: {id}"))
}

/// The window the page asks for; it may ask for nothing else than `about:blank#<id>`.
fn asked_for(url: &Url) -> Option<Uuid> {
    let id = Uuid::parse_str(url.fragment()?).ok()?;
    (url.as_str() == format!("about:blank#{id}")).then_some(id)
}

/// What the main page gets from `window.open`. Made hidden; `window_ready` shows it.
pub fn open(handle: &AppHandle, url: &Url, features: NewWindowFeatures) -> NewWindowResponse<Wry> {
    let app = handle.state::<Shared>();
    if app.exiting.load(Ordering::SeqCst) {
        return NewWindowResponse::Deny;
    }
    let bounds = asked_for(url).and_then(|id| {
        let stored = |w: &&dogear_core::WorkWindow| w.id == id;
        let found = |s: &dogear_core::model::State| s.windows.iter().find(stored).cloned();
        Some((id, app.store.read(found)?.bounds))
    });
    let Some((id, bounds)) = bounds else {
        return NewWindowResponse::Deny;
    };
    match build(handle, id, &bounds, features) {
        Ok(window) => NewWindowResponse::Create { window },
        Err(error) => {
            eprintln!("cannot open a window: {error}");
            NewWindowResponse::Deny
        }
    }
}

fn build(
    handle: &AppHandle,
    id: Uuid,
    bounds: &WindowState,
    features: NewWindowFeatures,
) -> tauri::Result<WebviewWindow> {
    let blank = Url::parse("about:blank").expect("a valid address");
    let window = WebviewWindowBuilder::new(handle, label_of(id), WebviewUrl::External(blank))
        // The web view environment of the main window, without which it is not one page.
        .window_features(features)
        .title("DogEar")
        .inner_size(NEW.0, NEW.1)
        .min_inner_size(MIN.0, MIN.1)
        .visible(false)
        .focused(false)
        .skip_taskbar(in_background())
        .theme(Some(Theme::Dark))
        .enable_clipboard_access()
        .background_color(window::BACKGROUND)
        // It could call every command: nothing from outside is ever loaded here.
        .on_navigation(|url| url.scheme() == "about")
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .build()?;
    let ready = window::put(&window, bounds, MIN)
        .and_then(|()| window::harden(&window))
        .and_then(|()| drag_out::install(&window));
    if let Err(error) = ready {
        let _ = window.destroy();
        return Err(error);
    }
    Ok(window)
}

/// The page has the window: shows it. The answer is its inner size in physical pixels, which the
/// page may not have been told of yet. Refused once the application closes.
#[tauri::command]
pub async fn window_ready(
    handle: AppHandle,
    app: Store<'_>,
    id: Uuid,
    focus: bool,
) -> Answer<(u32, u32)> {
    const CLOSING: &str = "the application is closing";
    let window = get(&handle, id)?;
    if app.exiting.load(Ordering::SeqCst) {
        return Err(CLOSING.into());
    }
    lock(&handle.state::<Shown>().0).insert(id);
    let shown = || -> tauri::Result<(u32, u32)> {
        if in_background() {
            window::show_far_away(&window);
        } else {
            // SAFETY: a plain call without pointers.
            let before = unsafe { GetForegroundWindow() };
            let mut front = 0;
            // SAFETY: a handle that is none is refused, and nothing is written then.
            unsafe { GetWindowThreadProcessId(before, &mut front) };
            let focus = takes_keyboard(focus, front, std::process::id());
            window.show()?;
            if focus {
                window.set_focus()?;
            }
            // Answered by the UI thread, so the window is shown by now.
            window.inner_size()?;
            if !focus && !before.is_null() {
                // SAFETY: at worst a handle that is no longer a window, which is refused.
                unsafe { SetForegroundWindow(before) };
            }
        }
        let size = window.inner_size()?;
        Ok((size.width, size.height))
    };
    let size = shown().map_err(|e| e.to_string())?;
    // The others were hidden while this one was being shown.
    if app.leaving.load(Ordering::SeqCst) {
        window::hide(&window);
        return Err(CLOSING.into());
    }
    drop_in::cover(&window).map_err(|e| e.to_string())?;
    remember(&window.as_ref().window(), id);
    Ok(size)
}

/// Not when the user has gone to another program meanwhile. `front`: the process of the window in
/// front, 0 when none is.
fn takes_keyboard(asked: bool, front: u32, own: u32) -> bool {
    asked && (front == 0 || front == own)
}

/// To a window that is there or, with bounds, to a new one; without a target the new one lies
/// beside the window the tab is in.
#[tauri::command]
pub async fn tab_to_window(
    handle: AppHandle,
    app: Store<'_>,
    id: Uuid,
    target: Option<WindowTarget>,
) -> Answer<Snapshot> {
    let target = match target {
        Some(target) => target,
        None => WindowTarget::New(beside(&handle, app.store.read(|s| s.window_of(id)))),
    };
    let moved = app.change(|s| s.move_to_window(id, target).map(drop));
    moved.map_err(|e| e.to_string())
}

fn beside(handle: &AppHandle, from: Option<Uuid>) -> WindowState {
    let label = from.map_or(window::LABEL.into(), label_of);
    let window = handle.get_webview_window(&label);
    let scale = window.as_ref().and_then(|w| w.scale_factor().ok());
    let scale = scale.unwrap_or(1.0);
    let seen = window.and_then(|w| window::observe(&w.as_ref().window()));
    let (x, y) = seen
        .filter(|seen| !seen.minimized)
        .map_or((0, 0), |seen| (seen.bounds.x, seen.bounds.y));
    let px = |logical: f64| (logical * scale).round() as i32;
    WindowState {
        x: x + px(BESIDE),
        y: y + px(BESIDE),
        width: px(NEW.0),
        height: px(NEW.1),
        maximized: false,
    }
}

/// One of our windows under the pointer, and where in it: physical pixels of what it shows.
#[derive(Serialize, Debug, PartialEq)]
pub struct Under {
    /// `None` is the main window.
    pub window: Option<Uuid>,
    pub x: i32,
    pub y: i32,
}

fn hwnd_of(window: &WebviewWindow) -> Option<HWND> {
    Some(HWND(window.hwnd().ok()?.0 as _))
}

/// Of the window `from` (`None`: the main one).
fn window_of(handle: &AppHandle, from: Option<Uuid>) -> Answer<WebviewWindow> {
    match from {
        Some(id) => get(handle, id),
        None => handle
            .get_webview_window(window::LABEL)
            .ok_or_else(|| "the main window is gone".into()),
    }
}

/// The point of what `from` shows, in physical pixels, as a point of the screen.
fn on_screen(handle: &AppHandle, from: Option<Uuid>, x: i32, y: i32) -> Answer<POINT> {
    let source = hwnd_of(&window_of(handle, from)?).ok_or("the window has no handle")?;
    let mut point = POINT { x, y };
    // SAFETY: a place for the answer; a window that has gone is refused.
    if !unsafe { ClientToScreen(source, &mut point) }.as_bool() {
        return Err("the window is gone".into());
    }
    Ok(point)
}

/// Which of our windows a top level window is, if one of them.
fn ours(top: isize, windows: &[(isize, Option<Uuid>)]) -> Option<Option<Uuid>> {
    let found = windows.iter().find(|(handle, _)| *handle == top);
    found.map(|(_, id)| *id)
}

/// What a click at that point of the screen would reach, so that windows lie over each other as
/// the user sees them and another program's window over ours hides it.
fn under(handle: &AppHandle, point: POINT) -> Option<Under> {
    let windows: Vec<(isize, Option<Uuid>)> = handle
        .webview_windows()
        .iter()
        .filter(|(label, _)| *label == window::LABEL || id_of(label).is_some())
        .filter_map(|(label, window)| Some((hwnd_of(window)?.0 as isize, id_of(label))))
        .collect();
    // SAFETY: plain calls; no window there gives a null handle.
    let top = unsafe { GetAncestor(WindowFromPoint(point), GA_ROOT) };
    let window = ours(top.0 as isize, &windows)?;
    let mut local = point;
    // SAFETY: a place for the answer.
    let known = unsafe { ScreenToClient(top, &mut local) }.as_bool();
    known.then_some(Under {
        window,
        x: local.x,
        y: local.y,
    })
}

/// Where the pointer of a drag is, when it is over one of our windows. `x` and `y` are physical
/// pixels of what `from` shows, as its page heard them, also outside of it.
#[tauri::command]
pub async fn window_at(
    handle: AppHandle,
    from: Option<Uuid>,
    x: i32,
    y: i32,
) -> Answer<Option<Under>> {
    Ok(under(&handle, on_screen(&handle, from, x, y)?))
}

/// A tab let go over nothing of ours: a new window there, of `size` (logical pixels) or the
/// usual one. A window that holds nothing but this tab moves there instead.
#[tauri::command]
pub async fn tab_drop_outside(
    handle: AppHandle,
    app: Store<'_>,
    id: Uuid,
    from: Option<Uuid>,
    x: i32,
    y: i32,
    size: Option<(f64, f64)>,
) -> Answer<Snapshot> {
    let point = on_screen(&handle, from, x, y)?;
    let alone = app.store.read(|s| {
        let found = s.windows.iter().find(|w| w.tabs == [id]);
        found.map(|w| w.id)
    });
    let text = |e: tauri::Error| e.to_string();
    let monitor = match handle
        .monitor_from_point(point.x.into(), point.y.into())
        .map_err(text)?
    {
        Some(monitor) => monitor,
        None => handle
            .primary_monitor()
            .map_err(text)?
            .ok_or("there is no monitor")?,
    };
    let work = monitor.work_area();
    let area = Rect {
        x: work.position.x,
        y: work.position.y,
        width: work.size.width as i32,
        height: work.size.height as i32,
    };
    let place = |inner| {
        let at = (point.x, point.y);
        geometry::drop_at(at, inner, MIN, monitor.scale_factor(), area)
    };
    if let Some(window) = alone.and_then(|w| get(&handle, w).ok()) {
        if window.is_maximized().map_err(text)? {
            window.unmaximize().map_err(text)?;
        }
        let kept = window.inner_size().map_err(text)?;
        let kept = kept.to_logical::<f64>(window.scale_factor().map_err(text)?);
        let to = place((kept.width, kept.height));
        window
            .set_position(PhysicalPosition::new(to.x, to.y))
            .map_err(text)?;
        window
            .set_size(PhysicalSize::new(to.width as u32, to.height as u32))
            .map_err(text)?;
        return Ok(app.snapshot());
    }
    let to = place(size.unwrap_or(NEW));
    let bounds = WindowState {
        x: to.x,
        y: to.y,
        width: to.width,
        height: to.height,
        maximized: false,
    };
    let moved = app.change(|s| s.move_to_window(id, WindowTarget::New(bounds)).map(drop));
    moved.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn tab_to_main(app: Store<'_>, id: Uuid) -> Answer<Snapshot> {
    app.change(|s| s.move_to_main(id))
        .map_err(|e| e.to_string())
}

/// In the bar of its window, just before that tab or at the end.
#[tauri::command]
pub async fn window_tab_move(
    app: Store<'_>,
    id: Uuid,
    before_tab_id: Option<Uuid>,
) -> Answer<Snapshot> {
    app.change(|s| s.move_in_window(id, before_tab_id))
        .map_err(|e| e.to_string())
}

/// The tabs go back to the main window; the window itself goes with `window_destroy`. Not while the
/// application closes, when the page gives up a window it could not open.
#[tauri::command]
pub async fn window_close(app: Store<'_>, id: Uuid) -> Answer<Snapshot> {
    if app.exiting.load(Ordering::SeqCst) {
        return Ok(app.snapshot());
    }
    app.change(|s| s.close_window(id))
        .map_err(|e| e.to_string())
}

/// Once the page has taken everything out of it. No question and no event.
#[tauri::command]
pub async fn window_destroy(handle: AppHandle, id: Uuid) -> Answer<()> {
    lock(&handle.state::<Shown>().0).remove(&id);
    match get(&handle, id) {
        Ok(window) => window.destroy().map_err(|e| e.to_string()),
        Err(_) => Ok(()),
    }
}

/// Without an id, the main window.
#[tauri::command]
pub async fn window_focus(handle: AppHandle, id: Option<Uuid>) -> Answer<()> {
    let window = match id {
        Some(id) => get(&handle, id)?,
        None => handle
            .get_webview_window(window::LABEL)
            .ok_or("the main window is gone")?,
    };
    window::to_front(&window).map_err(|e| e.to_string())
}

/// Synchronous, so that a later title never loses to an earlier one.
#[tauri::command]
pub fn window_title(handle: AppHandle, id: Uuid, title: String) -> Answer<()> {
    get(&handle, id)?
        .set_title(&title)
        .map_err(|e| e.to_string())
}

/// For a page that starts anew: what the old one drew in them is dead. Waits until they are gone,
/// because it opens them again under the same names. Not for the UI thread.
pub fn destroy_all(handle: &AppHandle) {
    let open = || {
        let mut all = handle.webview_windows();
        all.retain(|label, _| id_of(label).is_some());
        all
    };
    let windows = open();
    if windows.is_empty() {
        return;
    }
    lock(&handle.state::<Shown>().0).clear();
    for window in windows.values() {
        let _ = window.destroy();
    }
    let deadline = Instant::now() + DESTROY_MAX;
    while !open().is_empty() && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(10));
    }
}

fn remember(window: &Window, id: Uuid) {
    let shown = window.try_state::<Shown>();
    if !shown.is_some_and(|shown| lock(&shown.0).contains(&id)) {
        return;
    }
    let (Some(app), Some(seen)) = (window.try_state::<Shared>(), window::observe(window)) else {
        return;
    };
    // The next start gets the windows as they were when that was decided.
    if app.exiting.load(Ordering::SeqCst) {
        return;
    }
    let previous = app.store.read(|state| {
        let found = state.windows.iter().find(|w| w.id == id);
        found.map(|w| w.bounds.clone())
    });
    // One that has just left the state.
    let Some(previous) = previous else { return };
    let previous = Some(previous).filter(|b| b.width > 0 && b.height > 0);
    if let Some(next) = geometry::track(previous.as_ref(), seen) {
        let _ = app.change(|state| state.set_window_bounds(id, next));
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Minimised {
    /// `None` is the main window.
    pub window: Option<Uuid>,
    pub minimised: bool,
}

/// The user closed the window. After [`HOLD`] the state lets go of it and the page follows, which
/// takes the terminals out and has it destroyed; a page that hangs must not keep it. When the
/// application is being closed, that decides about the window, which stays as it is.
fn close(handle: &AppHandle, id: Uuid) {
    let app = handle.state::<Shared>().inner().clone();
    if app.exiting.load(Ordering::SeqCst) {
        return;
    }
    let quiet = lock(&app.close).quiet();
    let handle = handle.clone();
    thread::spawn(move || {
        let Some(since) = quiet else {
            // To the question.
            if let Some(main) = handle.get_webview_window(window::LABEL) {
                let _ = window::to_front(&main);
            }
            return;
        };
        thread::sleep(HOLD);
        let closed = {
            // Kept, so that no request to close comes in between.
            let flow = lock(&app.close);
            if app.exiting.load(Ordering::SeqCst) || !flow.still_quiet(since) {
                return;
            }
            app.change(|s| s.close_window(id))
        };
        if let Ok(snapshot) = closed {
            let _ = handle.emit("snapshot", snapshot);
        }
        thread::sleep(LET_GO_MAX);
        if let Ok(window) = get(&handle, id) {
            let _ = window.destroy();
        }
    });
}

pub fn on_event(window: &Window, event: &WindowEvent) {
    let Some(id) = id_of(window.label()) else {
        return;
    };
    match event {
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            close(window.app_handle(), id);
        }
        WindowEvent::Moved(_) => remember(window, id),
        WindowEvent::Resized(_) => {
            window::report_minimised(window, Some(id));
            remember(window, id);
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_window_with_an_id_may_be_asked_for() {
        let id = Uuid::from_u128(7);
        let asked = |url: &str| asked_for(&Url::parse(url).unwrap());
        assert_eq!(asked(&format!("about:blank#{id}")), Some(id));
        for url in [
            "about:blank".to_string(),
            "about:blank#".into(),
            "about:blank#x".into(),
            format!("about:blank#{}", id.simple()),
            format!("about:blank?a#{id}"),
            format!("about:srcdoc#{id}"),
            format!("https://example.com/#{id}"),
            format!("http://tauri.localhost/#{id}"),
        ] {
            assert_eq!(asked(&url), None, "{url}");
        }
    }

    #[test]
    fn only_our_windows_are_found_under_the_pointer() {
        let id = Uuid::from_u128(7);
        let windows = [(10, None), (20, Some(id))];
        assert_eq!(ours(10, &windows), Some(None));
        assert_eq!(ours(20, &windows), Some(Some(id)));
        // Another program's window on top, or nothing at all.
        for other in [30, 0] {
            assert_eq!(ours(other, &windows), None);
        }
    }

    #[test]
    fn a_new_window_does_not_take_the_keyboard_from_another_program() {
        assert!(takes_keyboard(true, 5, 5));
        assert!(takes_keyboard(true, 0, 5));
        assert!(!takes_keyboard(true, 7, 5));
        assert!(!takes_keyboard(false, 5, 5));
    }

    #[test]
    fn the_label_carries_the_id() {
        let id = Uuid::from_u128(7);
        assert_eq!(id_of(&label_of(id)), Some(id));
        for label in [window::LABEL, "window-", "window-x"] {
            assert_eq!(id_of(label), None);
        }
    }

    #[test]
    fn a_target_is_named_as_the_page_sends_it() {
        let id = Uuid::from_u128(7);
        let read = |json: &str| serde_json::from_str::<Option<WindowTarget>>(json).unwrap();
        assert_eq!(read("null"), None);
        let there = format!(r#"{{"window":"{id}"}}"#);
        assert_eq!(read(&there), Some(WindowTarget::Window(id)));
        let new = r#"{"new":{"x":1,"y":2,"width":3,"height":4,"maximized":false}}"#;
        assert!(matches!(read(new), Some(WindowTarget::New(b)) if b.width == 3));
    }
}

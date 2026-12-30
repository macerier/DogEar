//! Files and folders dragged out of the window as ordinary files: copy only.
//!
//! The drag loop of OLE runs inside a subclass of the window, reached by a posted message. Run
//! through `run_on_main_thread` it would hold the events of the application, the output of the
//! terminals among them, until the button is released.

use std::path::{Component, Path};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{mpsc, Mutex};
use std::time::Duration;

use dogear_core::path_key;
use tauri::{AppHandle, Manager, State, WebviewWindow};
use uuid::Uuid;
use windows::core::{implement, BOOL, HRESULT, HSTRING};
use windows::Win32::Foundation::{
    DRAGDROP_S_CANCEL, DRAGDROP_S_DROP, DRAGDROP_S_USEDEFAULTCURSORS, HWND, LPARAM, LRESULT, S_OK,
    WPARAM,
};
use windows::Win32::System::Com::{CoTaskMemFree, IDataObject};
use windows::Win32::System::Ole::{IDropSource, IDropSource_Impl, DROPEFFECT, DROPEFFECT_COPY};
use windows::Win32::System::SystemServices::{MK_LBUTTON, MODIFIERKEYS_FLAGS};
use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON};
use windows::Win32::UI::Shell::Common::ITEMIDLIST;
use windows::Win32::UI::Shell::{
    BHID_DataObject, DefSubclassProc, SHCreateShellItemArrayFromIDLists, SHDoDragDrop,
    SHParseDisplayName, SetWindowSubclass,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetSystemMetrics, PostMessageW, SM_SWAPBUTTON, WM_APP,
};

use crate::commands::{blocking, Answer};
use crate::{window, work_windows};

const WM_DRAG_OUT: u32 = WM_APP + 0x44;

type Job = Box<dyn FnOnce(HWND) + Send>;
static JOB: Mutex<Option<Job>> = Mutex::new(None);
static BUSY: AtomicBool = AtomicBool::new(false);
/// How long the window may take to start on a job. No limit on the drag itself.
const START_LIMIT: Duration = Duration::from_secs(5);

/// The answer of the job in `JOB`, which says `None` when it starts. A window that goes after the
/// post and before it handles the message takes the message along: the job is then taken back.
fn outcome(said: mpsc::Receiver<Option<Answer<bool>>>, limit: Duration) -> Answer<bool> {
    let mut next = said.recv_timeout(limit);
    if next.is_err() {
        if JOB.lock().map_err(|e| e.to_string())?.take().is_some() {
            return Ok(false);
        }
        // Taken up just now.
        next = said.recv().map_err(Into::into);
    }
    loop {
        match next {
            Ok(Some(answer)) => return answer,
            Ok(None) => next = said.recv().map_err(Into::into),
            Err(_) => return Err("the drag did not run".into()),
        }
    }
}

/// On the thread of the window, once it exists.
pub fn install(window: &WebviewWindow) -> tauri::Result<()> {
    let window = HWND(window.hwnd()?.0 as _);
    // SAFETY: a live window of this thread and a procedure that lives as long as the process.
    unsafe {
        let _ = SetWindowSubclass(window, Some(subclass), 1, 0);
    }
    Ok(())
}

unsafe extern "system" fn subclass(
    window: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _id: usize,
    _data: usize,
) -> LRESULT {
    if message == WM_DRAG_OUT {
        let job = JOB.lock().ok().and_then(|mut job| job.take());
        if let Some(job) = job {
            job(window);
        }
        return LRESULT(0);
    }
    DefSubclassProc(window, message, wparam, lparam)
}

/// The data object the shell gives for these files, as Explorer would drag them.
///
/// # Safety
/// COM must be initialised on the calling thread.
pub unsafe fn data_object(paths: &[String]) -> windows::core::Result<IDataObject> {
    let mut ids: Vec<*const ITEMIDLIST> = Vec::new();
    let mut parsed = Ok(());
    for path in paths {
        let mut id = std::ptr::null_mut();
        parsed = SHParseDisplayName(&HSTRING::from(path.as_str()), None, &mut id, 0, None);
        if parsed.is_err() {
            break;
        }
        ids.push(id);
    }
    let object = parsed.and_then(|()| {
        SHCreateShellItemArrayFromIDLists(&ids)?.BindToHandler(None, &BHID_DataObject)
    });
    for id in ids {
        CoTaskMemFree(Some(id.cast()));
    }
    object
}

/// What the loop does when it asks. `first` is its first question: a button that is up by then
/// was released before the loop could see it, and nothing must land wherever the pointer is.
fn verdict(escape: bool, held: bool, first: bool) -> HRESULT {
    if escape || (!held && first) {
        DRAGDROP_S_CANCEL
    } else if held {
        S_OK
    } else {
        DRAGDROP_S_DROP
    }
}

#[implement(IDropSource)]
struct Source {
    asked: AtomicUsize,
}

impl IDropSource_Impl for Source_Impl {
    fn QueryContinueDrag(&self, escape: BOOL, keys: MODIFIERKEYS_FLAGS) -> HRESULT {
        let first = self.asked.fetch_add(1, Ordering::Relaxed) == 0;
        // Always the left one: the messages this comes from are already swapped for a user
        // who swapped the buttons.
        verdict(escape.as_bool(), keys.0 & MK_LBUTTON.0 != 0, first)
    }

    fn GiveFeedback(&self, _effect: DROPEFFECT) -> HRESULT {
        DRAGDROP_S_USEDEFAULTCURSORS
    }
}

/// `GetAsyncKeyState` tells of the buttons of the mouse itself, swapped or not.
fn swapped() -> bool {
    #[cfg(test)]
    if tests::SWAPPED.get() {
        return true;
    }
    // SAFETY: a plain call without pointers.
    unsafe { GetSystemMetrics(SM_SWAPBUTTON) != 0 }
}

fn button_held() -> bool {
    let button = if swapped() { VK_RBUTTON } else { VK_LBUTTON };
    // SAFETY: a plain call without pointers.
    unsafe { GetAsyncKeyState(i32::from(button.0)) as u16 & 0x8000 != 0 }
}

/// What `prepare` made, if the button was down before and still is after: the shell may take a
/// while, and a release in that time never reaches the loop.
fn while_held<T>(
    held: impl Fn() -> bool,
    prepare: impl FnOnce() -> Result<T, String>,
) -> Result<Option<T>, String> {
    if !held() {
        return Ok(None);
    }
    let made = prepare()?;
    Ok(held().then_some(made))
}

/// Runs on the thread of the window until the release. True when something took the files.
unsafe fn run(window: HWND, paths: &[String]) -> Result<bool, String> {
    // The tests have no real button; theirs is in the messages they post.
    #[cfg(feature = "e2e")]
    let driver = crate::e2e_drag::drive();
    #[cfg(feature = "e2e")]
    let held = || driver.is_some() || button_held();
    #[cfg(not(feature = "e2e"))]
    let held = button_held;
    let prepared = while_held(held, || data_object(paths).map_err(|e| e.to_string()))?;
    let Some(data) = prepared else {
        return Ok(false);
    };
    let source: IDropSource = Source {
        asked: AtomicUsize::new(0),
    }
    .into();
    let effect =
        SHDoDragDrop(Some(window), &data, &source, DROPEFFECT_COPY).map_err(|e| e.to_string())?;
    Ok(effect.0 != 0)
}

/// Only what the user can see in the application is offered: files and folders inside the folders
/// of the projects, and the files of tabs.
fn offered(paths: &[String], projects: &[String], tabs: &[String]) -> Result<(), String> {
    if paths.is_empty() {
        return Err("there is nothing to drag".into());
    }
    let roots: Vec<String> = projects
        .iter()
        .map(|root| path_key(root).trim_end_matches('\\').to_string() + "\\")
        .collect();
    let tabs: Vec<String> = tabs.iter().map(|path| path_key(path)).collect();
    for path in paths {
        let plain = Path::new(path);
        let climbs = plain
            .components()
            .any(|part| matches!(part, Component::ParentDir));
        if !plain.is_absolute() || climbs || dogear_files::exact_name(plain).is_err() {
            return Err(format!("cannot be dragged: {path}"));
        }
        let key = path_key(path);
        if !roots.iter().any(|root| key.starts_with(root)) && !tabs.contains(&key) {
            return Err(format!("not part of an open project: {path}"));
        }
    }
    Ok(())
}

/// One drag at a time.
struct Busy;

impl Busy {
    fn claim() -> Option<Busy> {
        (!BUSY.swap(true, Ordering::SeqCst)).then_some(Busy)
    }
}

impl Drop for Busy {
    fn drop(&mut self) {
        BUSY.store(false, Ordering::SeqCst);
    }
}

/// Resolves when the drag is over: true when the files were taken somewhere, false when it was
/// given up or the button was no longer held.
#[tauri::command]
pub async fn drag_out(
    handle: AppHandle,
    app: State<'_, crate::state::Shared>,
    paths: Vec<String>,
    from: Option<Uuid>,
) -> Answer<bool> {
    // The window the drag began in, which has the button.
    let label = from.map_or(window::LABEL.into(), work_windows::label_of);
    let window = handle
        .get_webview_window(&label)
        .ok_or("the window is gone")?;
    let (projects, tabs) = app.store.read(|state| {
        let projects: Vec<String> = state.projects.iter().map(|p| p.path.clone()).collect();
        let tabs: Vec<String> = state
            .projects
            .iter()
            .flat_map(|p| &p.tabs)
            .filter_map(|tab| Some(tab.file.as_ref()?.path.clone()))
            .collect();
        (projects, tabs)
    });
    offered(&paths, &projects, &tabs)?;
    let _busy = Busy::claim().ok_or("something is being dragged already")?;
    let paths = blocking(move || {
        for path in &paths {
            if std::fs::metadata(path).is_err() {
                return Err(format!("no longer on disk: {path}"));
            }
        }
        Ok(paths)
    })
    .await??;

    let (done, said) = mpsc::channel();
    let job: Job = Box::new(move |window| {
        let _ = done.send(None);
        // SAFETY: on the thread of the window, where OLE is initialised.
        let _ = done.send(Some(unsafe { run(window, &paths) }));
    });
    *JOB.lock().map_err(|e| e.to_string())? = Some(job);
    let main = HWND(window.hwnd().map_err(|e| e.to_string())?.0 as _);
    // SAFETY: a plain post to a window of this process.
    unsafe { PostMessageW(Some(main), WM_DRAG_OUT, WPARAM(0), LPARAM(0)) }
        .map_err(|e| e.to_string())?;
    blocking(move || outcome(said, START_LIMIT)).await?
}

#[cfg(test)]
mod tests {
    use super::*;

    thread_local! {
        /// Stands for a user with swapped buttons; the real setting is not to be touched.
        pub(super) static SWAPPED: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    }

    #[test]
    fn the_loop_is_told_of_the_left_button_whatever_the_buttons_are() {
        for swapped in [false, true] {
            SWAPPED.set(swapped);
            let source: IDropSource = Source {
                asked: AtomicUsize::new(0),
            }
            .into();
            // SAFETY: a call on our own object, without pointers.
            let answer = |keys| unsafe { source.QueryContinueDrag(false, keys) };
            assert_eq!(answer(MK_LBUTTON), S_OK, "swapped: {swapped}");
            assert_eq!(answer(MODIFIERKEYS_FLAGS(0)), DRAGDROP_S_DROP);
        }
        SWAPPED.set(false);
    }

    #[test]
    fn a_button_released_while_the_shell_works_starts_no_loop() {
        let down = std::cell::Cell::new(true);
        let release = || {
            down.set(false);
            Ok(1)
        };
        let after = while_held(|| down.get(), release);
        assert_eq!(after, Ok(None));
        down.set(true);
        assert_eq!(while_held(|| down.get(), || Ok(1)), Ok(Some(1)));
        let never = while_held(|| false, || Err::<(), _>("asked".into()));
        assert_eq!(never, Ok(None));
    }

    #[test]
    fn only_what_a_project_or_a_tab_shows_is_offered() {
        let projects = [r"C:\Work\Project".to_string()];
        let tabs = [r"D:\notes\a.txt".to_string()];
        let ask = |path: &str| offered(&[path.to_string()], &projects, &tabs);
        for inside in [
            r"C:\Work\Project\src",
            r"c:\work\project\src\a.rs",
            "C:/Work/Project/a.rs",
            r"d:\Notes\A.txt",
        ] {
            assert!(ask(inside).is_ok(), "{inside}");
        }
        for outside in [
            "",
            r"a.txt",
            r"C:\Work",
            r"C:\Work\Project",
            r"C:\Work\ProjectOther\a",
            r"C:\Work\Project\..\secret",
            r"C:\Work\Project\a.txt.",
            r"D:\notes\b.txt",
        ] {
            assert!(ask(outside).is_err(), "{outside}");
        }
        assert!(offered(&[], &projects, &tabs).is_err());
        let two = [
            r"C:\Work\Project\a".to_string(),
            r"C:\Windows\b".to_string(),
        ];
        assert!(offered(&two, &projects, &tabs).is_err(), "all or nothing");
    }

    #[test]
    fn the_whole_of_a_drive_can_be_a_project() {
        let projects = [r"E:\".to_string()];
        assert!(offered(&[r"E:\a.txt".to_string()], &projects, &[]).is_ok());
    }

    #[test]
    fn a_button_that_is_up_at_the_start_drops_nothing() {
        assert_eq!(verdict(false, false, true), DRAGDROP_S_CANCEL);
        assert_eq!(verdict(false, true, true), S_OK);
        assert_eq!(verdict(false, true, false), S_OK);
        assert_eq!(verdict(false, false, false), DRAGDROP_S_DROP);
        assert_eq!(verdict(true, true, false), DRAGDROP_S_CANCEL);
    }

    #[test]
    fn a_job_the_window_never_starts_is_taken_back() {
        let limit = Duration::from_millis(20);
        let (done, said) = mpsc::channel();
        *JOB.lock().unwrap() = Some(Box::new(move |_| {
            let _ = done.send(None);
        }));
        assert_eq!(outcome(said, limit), Ok(false));
        assert!(JOB.lock().unwrap().is_none());

        // One that did start may take longer than the limit.
        let (done, said) = mpsc::channel();
        let drag = std::thread::spawn(move || {
            done.send(None).unwrap();
            std::thread::sleep(limit * 4);
            done.send(Some(Ok(true))).unwrap();
        });
        assert_eq!(outcome(said, limit), Ok(true));
        drag.join().unwrap();
    }

    #[test]
    fn one_drag_at_a_time() {
        let first = Busy::claim().expect("free");
        assert!(Busy::claim().is_none());
        drop(first);
        assert!(Busy::claim().is_some());
    }
}

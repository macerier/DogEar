//! What the running application owns.

use std::collections::HashSet;
use std::ffi::OsString;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex, MutexGuard, Once, PoisonError, RwLock};
use std::thread;
use std::time::Duration;
use std::{convert::Infallible, path::PathBuf};

use dogear_claude::{events, record};
use dogear_core::model::{Profile, Settings, State, Tab};
use dogear_core::{
    clear_history, keep_history_of, load_settings, load_state, save_settings, LoadOutcome,
    LoadedSettings, LoadedState, Notice, SettingsError, Snapshot, StateLock, StateStore,
    StoreOptions, SETTINGS_FILE, STATE_FILE,
};
use dogear_pty::env::Sources;
use dogear_pty::PtyManager;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use uuid::Uuid;
use windows_sys::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_SHUTTINGDOWN};

use crate::appearance::{import_at_first_start, WtSettings};
use crate::claude::Claude;
use crate::close::CloseFlow;
use crate::commands::FOLDER_TIMEOUT;
use crate::folders::Folders;
use crate::history::History;
use crate::profiles;
use crate::sessions::{self, TabSession};
use crate::tracker::{self, Tracker};
use crate::whats_new;

/// Where the text not saved yet is kept, inside the state folder.
pub const DRAFTS_DIR: &str = "drafts";

/// One that stays is moved aside at the next start.
pub fn remove_draft(state_dir: &std::path::Path, tab: Uuid) {
    let _ = dogear_files::draft_delete(&state_dir.join(DRAFTS_DIR), &tab.to_string());
}

/// Longest the exit waits for the terminals; their job objects kill what is left anyway.
const TEARDOWN_MAX: Duration = Duration::from_secs(5);
/// How long the last save waits for a program that holds the state file.
const SAVE_PATIENCE: Duration = Duration::from_secs(3);

/// Tells page loads apart, so that a terminal asked for by a page that is gone does not start.
#[derive(Default)]
pub struct PageGate {
    loads: AtomicU64,
    /// Held for reading while a terminal starts, so that a reload can not miss one.
    starting: RwLock<()>,
}

impl PageGate {
    /// Never blocks.
    pub fn current(&self) -> u64 {
        self.loads.load(Ordering::SeqCst)
    }

    /// Runs `start` unless a newer page than `page` has loaded.
    pub fn if_current<T>(&self, page: u64, start: impl FnOnce() -> T) -> Option<T> {
        let _starting = self.starting.read().unwrap_or_else(PoisonError::into_inner);
        (self.current() == page).then(start)
    }

    /// A new page: waits for the starts in flight, then runs `clear`.
    pub fn next(&self, clear: impl FnOnce()) {
        self.loads.fetch_add(1, Ordering::SeqCst);
        let _starting = self
            .starting
            .write()
            .unwrap_or_else(PoisonError::into_inner);
        clear();
    }
}

/// Windows is shutting down or signing the user out.
pub fn session_ending() -> bool {
    // SAFETY: a plain call without pointers.
    unsafe { GetSystemMetrics(SM_SHUTTINGDOWN) != 0 }
}

/// The settings in use and the content of the file they came from.
struct SettingsInUse {
    settings: Arc<Settings>,
    content: Option<Vec<u8>>,
    /// `false` while defaults stand in for a file that was not understood.
    understood: bool,
}

pub enum SaveFailure {
    /// The file had been changed by someone else; this is what it holds now.
    Reloaded(Box<LoadedSettings>),
    Failed(SettingsError),
}

/// What loading says about a file that can not be understood, and what is said
/// instead when the settings in use stay.
const INVALID: &str = "settings_invalid";
pub const INVALID_KEPT: &str = "settings_invalid_kept";

/// Saves, or takes over what the file holds when it was changed meanwhile.
fn save_or_reload(
    folder: &std::path::Path,
    current: &mut SettingsInUse,
    settings: &Settings,
) -> Result<Settings, SaveFailure> {
    match save_settings(folder, settings, &mut current.content) {
        Ok(saved) => {
            current.settings = Arc::new(saved.clone());
            current.understood = true;
            Ok(saved)
        }
        Err(SettingsError::Changed) => {
            let mut loaded = load_settings(folder);
            // A file that can not be read now replaces nothing.
            if loaded.content.is_none() {
                return Err(SaveFailure::Failed(SettingsError::Changed));
            }
            // Neither does a broken one: the defaults it reads as would be saved next.
            if let Some(notice) = loaded.notices.iter_mut().find(|n| n.code == INVALID) {
                notice.code = INVALID_KEPT.into();
                loaded.settings = (*current.settings).clone();
            }
            // Kept settings are as well known as before.
            current.understood = match loaded.notices.iter().any(|n| n.code == INVALID_KEPT) {
                true => current.understood,
                false => loaded.understood(),
            };
            current.settings = Arc::new(loaded.settings.clone());
            current.content = loaded.content.clone();
            Err(SaveFailure::Reloaded(Box::new(loaded)))
        }
        Err(error) => Err(SaveFailure::Failed(error)),
    }
}

pub struct App {
    pub store: StateStore,
    /// Replaced as a whole when saved or loaded again; locked across the save.
    settings: Mutex<SettingsInUse>,
    pub claude: Claude,
    pub wt: WtSettings,
    pub tracker: Tracker,
    pub history: History,
    /// The environment the process was started with.
    pub inherited: Vec<(OsString, OsString)>,
    pub ptys: Arc<PtyManager>,
    pub folders: Folders,
    pub state_dir: PathBuf,
    pub close: Mutex<CloseFlow>,
    pub page: PageGate,
    /// The tabs whose next start attaches to their background session.
    pub attaching: Mutex<HashSet<Uuid>>,
    /// The window was shown.
    pub shown: AtomicBool,
    /// The windows are gone and the terminals are closing.
    pub leaving: AtomicBool,
    /// The exit has begun, though a question of it may still be on screen.
    pub exiting: AtomicBool,
    /// DogEar was started again meanwhile: it opens once this process has left.
    pub launch_again: AtomicBool,
    /// Problems to tell every page that loads.
    notices: Arc<Mutex<Vec<Notice>>>,
    exit: Once,
    _lock: StateLock,
}

pub type Shared = Arc<App>;

pub fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl App {
    /// `inherited` is the environment terminals start from; `claude_dir` is `--claude-dir`.
    pub fn load(
        handle: &AppHandle,
        state_dir: PathBuf,
        state_lock: StateLock,
        inherited: Vec<(OsString, OsString)>,
        claude_dir: Option<PathBuf>,
        wt: WtSettings,
        not_copied: Option<Notice>,
    ) -> Shared {
        let first_start = !state_dir.join(SETTINGS_FILE).exists();
        let mut settings = load_settings(&state_dir);
        // Before the page can ask for the settings.
        import_at_first_start(&state_dir, &wt, &mut settings);
        let used_before = state_dir.join(STATE_FILE).exists();
        let mut loaded = load_state(&state_dir);
        let understood = settings.understood();
        take_records(&state_dir, &settings.settings, understood, &mut loaded);
        // No terminal runs yet. What stays behind is removed another time.
        if understood {
            let _ = sessions::clean_up_files(&state_dir, &settings.settings);
        }
        let claude = Claude::new(claude_dir, &state_dir, &inherited);
        let environment = inherited.clone();
        let mut notices: Vec<Notice> = not_copied.into_iter().collect();
        notices.extend(settings.notices);
        notices.extend(loaded.notices.clone());
        if !loaded.saving_enabled {
            notices.push(Notice {
                code: "state_saving_disabled".into(),
                detail: "changes made now will be lost when the application closes".into(),
            });
        }
        let version = env!("CARGO_PKG_VERSION");
        if whats_new::note_due(&state_dir, version, used_before) {
            notices.push(Notice {
                code: "whats_new".into(),
                detail: version.into(),
            });
        }
        let notices = Arc::new(Mutex::new(notices));
        let (kept, events) = (notices.clone(), handle.clone());
        let store = StateStore::new(&state_dir, loaded, StoreOptions::default(), move |notice| {
            let _ = events.emit("notice", &notice);
            lock(&kept).push(notice);
        });
        let events = handle.clone();
        let folders = Folders::new(
            |path| std::path::Path::new(path).is_dir(),
            move || {
                if let Some(app) = events.try_state::<Shared>() {
                    let _ = events.emit("snapshot", app.publish());
                }
            },
        );
        let app = Arc::new(App {
            store,
            settings: Mutex::new(SettingsInUse {
                settings: Arc::new(settings.settings),
                content: settings.content,
                understood,
            }),
            claude,
            wt,
            tracker: Tracker::default(),
            history: History::new(!understood),
            inherited: environment,
            ptys: Arc::new(PtyManager::with_env_source(move || {
                Sources::with_inherited(inherited.clone())
            })),
            folders,
            state_dir,
            close: Mutex::default(),
            page: PageGate::default(),
            attaching: Mutex::default(),
            shown: AtomicBool::new(false),
            leaving: AtomicBool::new(false),
            exiting: AtomicBool::new(false),
            launch_again: AtomicBool::new(false),
            notices,
            exit: Once::new(),
            _lock: state_lock,
        });
        let early = app.clone();
        thread::spawn(move || early.claude.prepare(&early.ptys.environment(&[])));
        if first_start {
            let (app, handle) = (app.clone(), handle.clone());
            thread::spawn(move || profiles::add_found_shells(&app, &handle));
        }
        app
    }

    pub fn settings(&self) -> Arc<Settings> {
        lock(&self.settings).settings.clone()
    }

    /// Adds what `make` returns to the profiles, under the lock so that no
    /// save in between is lost. `None` when nothing was added.
    pub fn append_profiles(
        &self,
        make: impl FnOnce(&Settings) -> Vec<Profile>,
    ) -> Option<Arc<Settings>> {
        let mut current = lock(&self.settings);
        let added = Some(make(&current.settings)).filter(|added| !added.is_empty())?;
        if !current.understood {
            return None;
        }
        let mut next = (*current.settings).clone();
        next.profiles.extend(added);
        save_or_reload(&self.state_dir, &mut current, &next).ok()?;
        Some(current.settings.clone())
    }

    /// The settings, and whether they are what the file says.
    pub fn settings_in_use(&self) -> (Arc<Settings>, bool) {
        let current = lock(&self.settings);
        (current.settings.clone(), current.understood)
    }

    pub fn save_settings(&self, settings: &Settings) -> Result<Settings, SaveFailure> {
        let saved = save_or_reload(&self.state_dir, &mut lock(&self.settings), settings);
        // Switched off, here or in the file: what was saved goes.
        if !self.settings().save_terminal_history {
            let _ = self.history_clear();
        }
        // What later pages are told about the file is what holds now.
        let found = match &saved {
            Ok(_) => Vec::new(),
            Err(SaveFailure::Reloaded(loaded)) => loaded.notices.clone(),
            Err(SaveFailure::Failed(_)) => return saved,
        };
        let mut notices = lock(&self.notices);
        notices.retain(|n| !n.code.starts_with("settings_"));
        notices.extend(found);
        drop(notices);
        saved
    }

    /// Whether the tab runs something in a shell it was started with.
    pub fn is_busy_tab(&self, id: Uuid) -> bool {
        self.tracker.running(id) && !self.ptys.busy(&[id.to_string()]).is_empty()
    }

    /// The tab that has the session `id` in place of `tab_id`.
    pub fn session_holder(&self, tab_id: Uuid, id: &str) -> Option<Uuid> {
        let settings = self.settings();
        // A copy, so that the store is not held while processes are looked at.
        let state = self.store.read(State::clone);
        let record = |tab: &Tab| record::read(&self.state_dir, &tab.id.to_string());
        sessions::holder(
            &state,
            &settings,
            tab_id,
            |tab| sessions::comes_back_to(&self.claude.dir, tab, record(tab).as_ref(), id),
            |tab| self.is_busy_tab(tab),
            |tab| {
                self.foreign_folder(&state, tab, record(tab).as_ref())
                    .is_none()
            },
        )
    }

    /// The folder of the session the tab would resume, when it is another project's.
    pub fn foreign_folder(
        &self,
        state: &State,
        tab: &Tab,
        record: Option<&record::SessionRecord>,
    ) -> Option<String> {
        sessions::of_another_project(&self.claude.dir, state, tab, record, |folder| {
            self.folders.check(folder, FOLDER_TIMEOUT) == Some(true)
        })
    }

    pub fn project_folder(&self, tab_id: Uuid) -> Option<String> {
        self.store.read(|state| {
            state
                .projects
                .iter()
                .find(|project| project.tabs.iter().any(|tab| tab.id == tab_id))
                .map(|project| project.path.clone())
        })
    }

    pub fn tab(&self, id: Uuid) -> Option<Tab> {
        self.store.read(|state| {
            state
                .projects
                .iter()
                .flat_map(|project| &project.tabs)
                .find(|tab| tab.id == id)
                .cloned()
        })
    }

    /// The new snapshot, if the tab exists and holds something else.
    pub fn set_session(&self, tab_id: Uuid, session: &TabSession) -> Option<Snapshot> {
        if TabSession::of(&self.tab(tab_id)?) == *session {
            return None;
        }
        let TabSession {
            id,
            title,
            had_conversation,
        } = session.clone();
        self.change(|state| {
            state
                .set_tab_session(tab_id, id, title, had_conversation)
                .map(drop)
        })
        .ok()
    }

    /// A closed tab: no more tracking, no record, no events.
    pub fn forget_tab(&self, id: Uuid) {
        self.tracker.forget(id);
        self.history_remove(id);
        // A file that stays is removed at the next start.
        let _ = record::remove(&self.state_dir, &id.to_string());
        let _ = events::remove(&self.state_dir, &id.to_string());
        remove_draft(&self.state_dir, id);
    }

    pub fn notices(&self) -> Vec<Notice> {
        lock(&self.notices).clone()
    }

    pub fn snapshot(&self) -> Snapshot {
        self.store.snapshot(|path| self.folders.is_missing(path))
    }

    /// A snapshot with a new revision, for a change that is not in the stored state.
    fn publish(&self) -> Snapshot {
        match self.change(|_| Ok::<_, Infallible>(())) {
            Ok(snapshot) => snapshot,
            Err(never) => match never {},
        }
    }

    pub fn change<E>(&self, f: impl FnOnce(&mut State) -> Result<(), E>) -> Result<Snapshot, E> {
        self.store.mutate(|path| self.folders.is_missing(path), f)
    }

    pub fn terminal_tab_ids(&self) -> Vec<String> {
        self.store.read(|state| {
            state
                .terminal_tabs()
                .map(|tab| tab.id.to_string())
                .collect()
        })
    }

    /// A new page takes over: what the old one started would run unseen.
    pub fn reset_page(&self) {
        self.page.next(|| {
            // Before: what an old Claude writes as it leaves is not for the new page.
            self.tracker.clear();
            self.ptys.kill_all();
            self.tracker.clear();
            lock(&self.close).reset();
        });
    }

    /// Saves the state, then ends the terminals. The order matters: a hanging teardown must not
    /// cost the save.
    pub fn shutdown(self: &Arc<Self>) {
        self.exit.call_once(|| {
            self.ptys.refuse_starts();
            tracker::finish(self);
            self.history_end();
            // A failure is reported through the store; there is nobody left to tell.
            let _ = self.store.flush_patiently(SAVE_PATIENCE);
            let ptys = self.ptys.clone();
            let (done, wait) = mpsc::channel();
            thread::spawn(move || {
                ptys.kill_all();
                let _ = done.send(());
            });
            let _ = wait.recv_timeout(TEARDOWN_MAX);
        });
    }
}

/// Writes what is not saved yet. An error says why the state is not on disk.
pub fn persist(store: &StateStore) -> Result<(), String> {
    if !store.saving_enabled() {
        return Err("saving the state is switched off".into());
    }
    store.flush().map_err(|e| e.to_string())
}

/// Before the first snapshot: what the hook recorded while the application was away wins,
/// and the records of tabs that are gone are removed.
fn take_records(
    state_dir: &std::path::Path,
    settings: &Settings,
    understood: bool,
    loaded: &mut LoadedState,
) {
    // Only a state read as it was written tells which tabs are gone.
    let clean = loaded.outcome == LoadOutcome::Ok && !loaded.repaired && loaded.saving_enabled;
    if clean {
        let files = std::fs::read_dir(state_dir.join(record::SESSIONS_DIR))
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|entry| entry.file_name().into_string().ok());
        for tab in sessions::orphan_records(&loaded.state, files) {
            let _ = record::remove(state_dir, &tab);
            let _ = events::remove(state_dir, &tab);
        }
    }
    // After going back to an older version and forward again, the newer state may be put
    // back by hand: what its tabs kept stays for it.
    let prune = clean && !loaded.converted;
    if understood && !settings.save_terminal_history {
        let _ = clear_history(state_dir);
    } else if prune {
        let tabs: Vec<Uuid> = loaded.state.terminal_tabs().map(|t| t.id).collect();
        let _ = keep_history_of(state_dir, &tabs);
    }
    if prune {
        let files: Vec<String> = loaded.state.file_tabs().map(|t| t.id.to_string()).collect();
        // What could not be moved is tried again at the next start.
        let _ = dogear_files::drafts_prune(&state_dir.join(DRAFTS_DIR), &files);
    }
    let changed = sessions::reconcile(&mut loaded.state, settings, |tab| {
        record::read(state_dir, &tab.to_string())
    });
    // Makes the store save it.
    loaded.repaired |= changed;
}

/// Ends the application, asking first if the last changes can not be saved. Blocks; not for
/// the UI thread.
pub fn exit(handle: &AppHandle) {
    let app = handle.state::<Shared>().inner().clone();
    app.exiting.store(true, Ordering::SeqCst);
    app.ptys.refuse_starts();
    tracker::finish(&app);
    // While the terminals still run.
    app.history_flush(handle);
    while let Err(error) = app.store.flush_patiently(SAVE_PATIENCE) {
        if session_ending() || close_without_saving(handle, &error) {
            break;
        }
    }
    // The terminals get a moment to close; there is nothing left to see or to answer.
    app.leaving.store(true, Ordering::SeqCst);
    crate::window::hide_all(handle);
    app.shutdown();
    handle.exit(0);
}

/// `false` to try saving again, which is also what dismissing the dialog does.
fn close_without_saving(handle: &AppHandle, error: &std::io::Error) -> bool {
    let mut dialog = handle
        .dialog()
        .message(format!(
            "The latest changes could not be saved: {error}\nClose anyway and lose them?"
        ))
        .title("DogEar")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Close anyway".into(),
            "Retry".into(),
        ));
    if let Some(window) = handle.get_webview_window(crate::window::LABEL) {
        // The secondary ones may lie over it.
        let _ = crate::window::to_front(&window);
        dialog = dialog.parent(&window);
    }
    dialog.blocking_show()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_settings_file_not_understood_clears_no_history() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("settings.json");
        std::fs::write(
            &file,
            r#"{"version":3,"saveTerminalHistory":false,"scrollback":"x"}"#,
        )
        .unwrap();
        let settings = load_settings(dir.path());
        assert!(!settings.understood());
        let mut state = load_state(dir.path());
        let kept = dir.path().join("history").join("kept.ans");
        std::fs::create_dir_all(kept.parent().unwrap()).unwrap();
        std::fs::write(&kept, "text").unwrap();
        // Even were the defaults to say off, and the tabs of the file not known.
        state.repaired = true;
        let off = Settings {
            save_terminal_history: false,
            ..settings.settings
        };
        take_records(dir.path(), &off, false, &mut state);
        assert!(kept.exists());
        take_records(dir.path(), &off, true, &mut state);
        assert!(!kept.exists());
    }

    #[test]
    fn drafts_of_no_file_tab_are_moved_aside_only_after_a_clean_load() {
        let kept = "bbbbbbbb-0000-4000-8000-000000000001";
        let other = "bbbbbbbb-0000-4000-8000-000000000002";
        let state = format!(
            r#"{{"version":3,"activeProjectId":"{other}","projects":[{{"id":"{other}","name":"a","path":"C:\\a","activeTabId":"{kept}","tabs":[{{"id":"{kept}","cwd":"C:\\a","file":{{"path":"C:\\a\\x"}}}}]}}]}}"#
        );
        for (content, pruned) in [
            (Some(state.as_str()), true),
            (Some("{broken"), false),
            (Some(r#"{"version":99}"#), false),
            (None, false),
        ] {
            let dir = tempfile::tempdir().unwrap();
            if let Some(content) = content {
                std::fs::write(dir.path().join("state.json"), content).unwrap();
            }
            let drafts = dir.path().join(DRAFTS_DIR);
            std::fs::create_dir(&drafts).unwrap();
            for id in [kept, other] {
                std::fs::write(drafts.join(format!("{id}.json")), "{}").unwrap();
            }
            let mut loaded = load_state(dir.path());
            take_records(dir.path(), &Settings::default(), true, &mut loaded);
            assert!(drafts.join(format!("{kept}.json")).exists(), "{content:?}");
            let there = drafts.join(format!("{other}.json")).exists();
            assert_eq!(there, !pruned, "{content:?}");
        }
    }

    #[test]
    fn a_start_that_converted_an_old_state_keeps_drafts_and_histories() {
        let other = "bbbbbbbb-0000-4000-8000-000000000002";
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("state.json"),
            r#"{"version":2,"projects":[]}"#,
        )
        .unwrap();
        let draft = dir.path().join(DRAFTS_DIR).join(format!("{other}.json"));
        let history = dir.path().join("history").join(format!("{other}.ans"));
        for file in [&draft, &history] {
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, "{}").unwrap();
        }
        let mut loaded = load_state(dir.path());
        take_records(dir.path(), &Settings::default(), true, &mut loaded);
        assert!(draft.exists() && history.exists());
    }

    #[test]
    fn the_page_learns_when_the_state_can_not_be_saved() {
        let dir = tempfile::tempdir().unwrap();
        let store = |saving_enabled| {
            let mut loaded = load_state(dir.path());
            loaded.saving_enabled = saving_enabled;
            loaded.repaired = true;
            StateStore::new(dir.path(), loaded, StoreOptions::default(), |_| {})
        };
        assert!(persist(&store(false)).is_err());
        assert!(persist(&store(true)).is_ok());
        assert!(dir.path().join("state.json").is_file());
        std::fs::remove_file(dir.path().join("state.json")).unwrap();
        std::fs::create_dir(dir.path().join("state.json")).unwrap();
        let mut loaded = load_state(&dir.path().join("none"));
        loaded.repaired = true;
        let failing = StateStore::new(dir.path(), loaded, StoreOptions::default(), |_| {});
        assert!(persist(&failing).is_err());
    }

    #[test]
    fn a_save_over_a_file_changed_outside_takes_over_what_it_holds() {
        let dir = tempfile::tempdir().unwrap();
        let loaded = load_settings(dir.path());
        let mut current = SettingsInUse {
            settings: Arc::new(loaded.settings.clone()),
            content: loaded.content,
            understood: true,
        };
        let file = dir.path().join("settings.json");
        std::fs::write(&file, r#"{"version":3,"scrollback":11}"#).unwrap();
        let typed = Settings {
            scrollback: 22,
            ..loaded.settings
        };
        let failed = save_or_reload(dir.path(), &mut current, &typed);
        let Err(SaveFailure::Reloaded(found)) = failed else {
            panic!("saved over the file");
        };
        assert_eq!(found.settings.scrollback, 11);
        assert_eq!(current.settings.scrollback, 11);
        // Repeating the change works.
        assert!(save_or_reload(dir.path(), &mut current, &typed).is_ok());
        assert_eq!(current.settings.scrollback, 22);
    }

    #[test]
    fn a_file_broken_by_hand_does_not_replace_the_settings_in_use() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("settings.json");
        let mine = r#"{"version":3,"profiles":[{"id":"mine","name":"Mine","command":"run"}]}"#;
        std::fs::write(&file, mine).unwrap();
        let loaded = load_settings(dir.path());
        let mut current = SettingsInUse {
            settings: Arc::new(loaded.settings.clone()),
            content: loaded.content,
            understood: true,
        };
        std::fs::write(&file, "{oops").unwrap();
        let typed = Settings {
            scrollback: 22,
            ..loaded.settings
        };
        let failed = save_or_reload(dir.path(), &mut current, &typed);
        let Err(SaveFailure::Reloaded(found)) = failed else {
            panic!("saved over the file");
        };
        assert_eq!(std::fs::read(&file).unwrap(), b"{oops");
        let has_mine = |s: &Settings| s.profiles.iter().any(|p| p.id == "mine");
        assert!(has_mine(&found.settings) && has_mine(&current.settings));
        assert_eq!(found.notices[0].code, "settings_invalid_kept");
        // Repeating the change replaces the broken file, after a copy.
        assert!(save_or_reload(dir.path(), &mut current, &typed).is_ok());
        assert!(has_mine(&load_settings(dir.path()).settings));
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 2);
    }

    #[test]
    fn a_file_not_understood_counts_until_it_is_repaired_or_saved() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("settings.json");
        let start = || {
            std::fs::write(&file, "{oops").unwrap();
            let loaded = load_settings(dir.path());
            SettingsInUse {
                understood: loaded.understood(),
                settings: Arc::new(loaded.settings),
                content: loaded.content,
            }
        };
        // Saved over.
        let mut current = start();
        assert!(!current.understood);
        let typed = (*current.settings).clone();
        assert!(save_or_reload(dir.path(), &mut current, &typed).is_ok());
        assert!(current.understood);
        // Repaired by hand, then loaded by the save that finds it changed.
        let mut current = start();
        std::fs::write(&file, r#"{"version":3}"#).unwrap();
        assert!(save_or_reload(dir.path(), &mut current, &typed).is_err());
        assert!(current.understood);
        // Broken again in another way: the defaults stay, and stay unknown.
        let mut current = start();
        std::fs::write(&file, "{still").unwrap();
        assert!(save_or_reload(dir.path(), &mut current, &typed).is_err());
        assert!(!current.understood);
    }

    #[test]
    fn a_hanging_start_delays_the_reload_but_not_new_requests() {
        let gate = Arc::new(PageGate::default());
        let old = gate.current();
        let (started, hanging) = mpsc::channel();
        let (release, released) = mpsc::channel::<()>();
        let starting = gate.clone();
        let start = thread::spawn(move || {
            starting.if_current(old, move || {
                started.send(()).unwrap();
                released.recv_timeout(Duration::from_secs(10)).unwrap();
            })
        });
        hanging.recv().unwrap();
        let reloading = gate.clone();
        let (done, reloaded) = mpsc::channel();
        let reload = thread::spawn(move || reloading.next(|| done.send(()).unwrap()));
        while gate.current() == old {
            thread::yield_now();
        }
        // The reload waits for the start in flight; reading the page number does not.
        assert!(reloaded.recv_timeout(Duration::from_millis(100)).is_err());
        release.send(()).unwrap();
        assert!(start.join().unwrap().is_some());
        reload.join().unwrap();
        assert!(gate.if_current(old, || ()).is_none(), "that page is gone");
        assert!(gate.if_current(gate.current(), || ()).is_some());
    }
}

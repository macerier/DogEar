//! Saving the text of shell tabs, and asking the page for it before the application exits.

use std::collections::HashSet;
use std::sync::mpsc::{self, Sender};
use std::sync::Mutex;
use std::time::Duration;

use dogear_core::SavedHistory;
use dogear_core::{clear_history, end_history, load_history, remove_history, save_history};
use tauri::{AppHandle, Emitter};
use uuid::Uuid;

use crate::state::{lock, App};

/// Longest the exit waits for a page that may be frozen; the periodic saves are what remains.
const FLUSH_MAX: Duration = Duration::from_millis(1500);

#[derive(Default)]
pub struct History {
    /// Held across every change of the files, so that nothing is written for a tab that was
    /// just closed, or after saving was switched off.
    files: Mutex<Files>,
    flush: Mutex<Option<Sender<()>>>,
    /// The settings file could not be understood at the start: the user may have switched
    /// saving off there, so nothing is read, written or cleared in this run.
    settings_unknown: bool,
}

#[derive(Default)]
struct Files {
    /// The tabs saved in this run.
    saved: HashSet<Uuid>,
    /// Their file is there and could not be read: what it holds is not to be replaced.
    unread: HashSet<Uuid>,
}

impl History {
    pub fn new(settings_unknown: bool) -> Self {
        Self {
            settings_unknown,
            ..Self::default()
        }
    }

    /// The page has saved what it had to.
    pub fn flushed(&self) {
        if let Some(done) = lock(&self.flush).take() {
            let _ = done.send(());
        }
    }
}

impl App {
    fn history_on(&self) -> bool {
        !self.history.settings_unknown && self.settings().save_terminal_history
    }

    pub fn history_load(&self, tab: Uuid) -> Option<SavedHistory> {
        let mut files = lock(&self.history.files);
        if !self.history_on() {
            return None;
        }
        let loaded = load_history(&self.state_dir, tab);
        if loaded.is_err() {
            files.unread.insert(tab);
        } else {
            files.unread.remove(&tab);
        }
        loaded.ok().flatten()
    }

    pub fn history_save(&self, tab: Uuid, text: &[u8]) -> std::io::Result<()> {
        let mut files = lock(&self.history.files);
        if !self.history_on()
            || files.unread.contains(&tab)
            || self.tab(tab).is_none_or(|t| t.file.is_some())
        {
            return Ok(());
        }
        save_history(&self.state_dir, tab, text)?;
        files.saved.insert(tab);
        Ok(())
    }

    pub fn history_remove(&self, tab: Uuid) {
        let mut files = lock(&self.history.files);
        files.saved.remove(&tab);
        files.unread.remove(&tab);
        // A file that stays is removed at the next start.
        let _ = remove_history(&self.state_dir, tab);
    }

    pub fn history_clear(&self) -> std::io::Result<()> {
        let mut files = lock(&self.history.files);
        *files = Files::default();
        clear_history(&self.state_dir)
    }

    /// Has the page save what changed, and waits a short while for it. Not for the UI thread.
    pub fn history_flush(&self, handle: &AppHandle) {
        if !self.history_on() {
            return;
        }
        let (done, wait) = mpsc::channel();
        *lock(&self.history.flush) = Some(done);
        if handle.emit("history-flush", ()).is_ok() {
            let _ = wait.recv_timeout(FLUSH_MAX);
        }
    }

    /// The sessions that were saved end now: the date shown above the next one.
    pub fn history_end(&self) {
        for &tab in &lock(&self.history.files).saved {
            let _ = end_history(&self.state_dir, tab);
        }
    }
}

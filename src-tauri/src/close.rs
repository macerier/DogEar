//! Closing the window: at once when nothing runs and no file is open, otherwise after a
//! confirmation from the page, or from a native dialog when the page does not answer.

use std::thread;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use uuid::Uuid;

use crate::background_tabs;
use crate::commands::{busy_tabs, BusyTab};
use crate::state::{self, lock, Shared};

/// Time the page has to acknowledge the question.
const ACK_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Serialize, Clone)]
struct CloseRequested {
    busy: Vec<BusyTab>,
    behind: Vec<background_tabs::Listed>,
}

pub fn cancel(app: &Shared) {
    lock(&app.close).cancel();
}

/// The "Close" button of the page's dialog.
pub fn confirm_from_page(app: &Shared) -> bool {
    lock(&app.close).confirm_from_page()
}

/// The close button of the window.
pub fn requested(handle: AppHandle) {
    let app = handle.state::<Shared>().inner().clone();
    if !lock(&app.close).request() {
        return;
    }
    thread::spawn(move || {
        let busy = busy_tabs(&app, &app.terminal_tab_ids());
        let files = app.store.read(|state| state.file_tabs().next().is_some());
        let terminals: Vec<Uuid> = app
            .store
            .read(|state| state.terminal_tabs().map(|tab| tab.id).collect());
        let behind = background_tabs::listed(&app, &terminals);
        let working = behind.iter().any(|session| session.activity != "waiting");
        if !asks_the_page(&busy, files, working) {
            let confirmed = lock(&app.close).confirm();
            if confirmed {
                state::exit(&handle);
            }
            return;
        }
        let round = lock(&app.close).ask();
        let asked = CloseRequested {
            busy: busy.clone(),
            behind,
        };
        let _ = handle.emit("close-requested", asked);
        thread::sleep(ACK_TIMEOUT);
        let unanswered = lock(&app.close).timeout(round);
        if unanswered {
            ask_natively(&handle, &app, &busy, files);
        }
    });
}

/// Only the page knows whether a file has changes that are not saved. A background session
/// at work is asked about although nothing here would stop it.
fn asks_the_page(busy: &[BusyTab], file_tabs: bool, working_behind: bool) -> bool {
    !busy.is_empty() || file_tabs || working_behind
}

/// The question when the page does not answer.
fn native_question(busy: &[BusyTab], file_tabs: bool) -> String {
    let names: Vec<&str> = busy
        .iter()
        .flat_map(|tab| tab.processes.iter().map(String::as_str))
        .take(10)
        .collect();
    if names.is_empty() {
        return "The window is not responding, and unsaved changes to files may be lost.\n\
                Any background session of Claude Code keeps running.\n\
                Close anyway?"
            .into();
    }
    let unsaved = if file_tabs {
        "\nThe window is not responding, and unsaved changes to files may be lost."
    } else {
        ""
    };
    format!(
        "Terminals are still running: {}.{unsaved}\nAny background session of Claude Code keeps running.\n\
         Close and stop the terminals?",
        names.join(", ")
    )
}

fn ask_natively(handle: &AppHandle, app: &Shared, busy: &[BusyTab], file_tabs: bool) {
    let mut dialog = handle
        .dialog()
        .message(native_question(busy, file_tabs))
        .title("DogEar")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Close".into(),
            "Cancel".into(),
        ));
    if let Some(window) = handle.get_webview_window(crate::window::LABEL) {
        dialog = dialog.parent(&window);
    }
    if !dialog.blocking_show() {
        lock(&app.close).native_cancel();
        return;
    }
    let confirmed = lock(&app.close).confirm();
    if confirmed {
        state::exit(handle);
    }
}

#[derive(Debug, Default)]
pub struct CloseFlow {
    phase: Phase,
    rounds: u64,
    /// The page may still be showing its dialog.
    page_asked: bool,
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
enum Phase {
    #[default]
    Idle,
    /// Looking for busy terminals.
    Checking,
    /// The page was asked.
    Asking {
        round: u64,
        acked: bool,
    },
    /// The native dialog is open.
    Native,
    Closing,
}

impl CloseFlow {
    /// The user asked to close. `true` if the caller must now look for busy terminals.
    pub fn request(&mut self) -> bool {
        match self.phase {
            Phase::Idle | Phase::Asking { acked: true, .. } => {
                self.phase = Phase::Checking;
                true
            }
            _ => false,
        }
    }

    /// The page is about to be asked. The number identifies this question.
    pub fn ask(&mut self) -> u64 {
        self.rounds += 1;
        self.page_asked = true;
        self.phase = Phase::Asking {
            round: self.rounds,
            acked: false,
        };
        self.rounds
    }

    pub fn ack(&mut self) {
        if let Phase::Asking { acked, .. } = &mut self.phase {
            *acked = true;
        }
    }

    /// `true` if the page never acknowledged question `round`: show the native dialog.
    pub fn timeout(&mut self, round: u64) -> bool {
        let unanswered = self.phase
            == Phase::Asking {
                round,
                acked: false,
            };
        if unanswered {
            self.phase = Phase::Native;
        }
        unanswered
    }

    /// `true` if the application must now exit.
    pub fn confirm(&mut self) -> bool {
        let asked = !matches!(self.phase, Phase::Idle | Phase::Closing);
        if asked {
            self.phase = Phase::Closing;
        }
        asked
    }

    /// A "Close" in the page's dialog, which counts even after the native dialog, shown while
    /// the page hung, was dismissed. `true` if the application must now exit.
    pub fn confirm_from_page(&mut self) -> bool {
        let asked = self.page_asked && self.phase != Phase::Closing;
        if asked {
            self.phase = Phase::Closing;
        }
        asked
    }

    /// The page's dialog was dismissed.
    pub fn cancel(&mut self) {
        self.page_asked = false;
        self.native_cancel();
    }

    /// The native dialog was dismissed; the page's own may still be open.
    pub fn native_cancel(&mut self) {
        if self.phase != Phase::Closing {
            self.phase = Phase::Idle;
        }
    }

    /// The page was reloaded and the terminals are gone.
    pub fn reset(&mut self) {
        self.cancel()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_page_is_asked_about_processes_and_open_files() {
        let busy = [BusyTab {
            tab_id: "t".into(),
            processes: vec!["node.exe".into()],
        }];
        assert!(!asks_the_page(&[], false, false));
        assert!(asks_the_page(&busy, false, false));
        assert!(asks_the_page(&[], true, false));
        assert!(asks_the_page(&[], false, true));
        assert!(native_question(&busy, false).contains("node.exe"));
        assert!(!native_question(&busy, false).contains("unsaved"));
        let both = native_question(&busy, true);
        assert!(both.contains("node.exe") && both.contains("unsaved changes"));
        assert!(native_question(&[], true).contains("unsaved changes"));
    }

    #[test]
    fn nothing_busy_closes_once() {
        let mut flow = CloseFlow::default();
        assert!(flow.request());
        assert!(!flow.request());
        assert!(flow.confirm());
        assert!(!flow.confirm());
        assert!(!flow.request());
    }

    #[test]
    fn an_unanswered_question_falls_back_to_the_native_dialog() {
        let mut flow = CloseFlow::default();
        flow.request();
        let round = flow.ask();
        assert!(!flow.request());
        assert!(flow.timeout(round));
        assert!(!flow.request());
        flow.cancel();
        assert!(flow.request());
    }

    #[test]
    fn an_acknowledged_question_waits_for_the_user() {
        let mut flow = CloseFlow::default();
        flow.request();
        let round = flow.ask();
        flow.ack();
        assert!(!flow.timeout(round));
        flow.cancel();
        assert!(!flow.confirm(), "nothing is being asked");
    }

    #[test]
    fn the_pages_dialog_still_works_after_the_native_one_was_dismissed() {
        let mut flow = CloseFlow::default();
        flow.request();
        let round = flow.ask();
        assert!(flow.timeout(round));
        // The page recovers and shows its dialog too; the user dismisses the native one first.
        flow.ack();
        flow.native_cancel();
        assert!(flow.confirm_from_page());
        assert!(!flow.confirm_from_page());
    }

    #[test]
    fn a_page_confirmation_without_a_question_does_nothing() {
        let mut flow = CloseFlow::default();
        assert!(!flow.confirm_from_page());
        flow.request();
        flow.ask();
        flow.cancel();
        assert!(!flow.confirm_from_page(), "the page dismissed its dialog");
        flow.request();
        flow.ask();
        flow.reset();
        assert!(!flow.confirm_from_page(), "that page is gone");
    }

    #[test]
    fn closing_again_asks_again_and_drops_the_old_timeout() {
        let mut flow = CloseFlow::default();
        flow.request();
        let first = flow.ask();
        flow.ack();
        assert!(flow.request());
        let second = flow.ask();
        assert!(!flow.timeout(first));
        assert!(flow.timeout(second));
        assert!(flow.confirm());
    }
}

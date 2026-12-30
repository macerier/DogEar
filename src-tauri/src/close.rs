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
    /// The answer has to name it.
    round: u64,
    busy: Vec<BusyTab>,
    behind: Vec<background_tabs::Listed>,
}

pub fn ack(app: &Shared, round: u64) {
    lock(&app.close).ack(round);
}

pub fn cancel(app: &Shared, round: u64) {
    lock(&app.close).cancel(round);
}

/// The "Close" button of the page's dialog.
pub fn confirm_from_page(app: &Shared, round: u64) -> bool {
    lock(&app.close).confirm_from_page(round)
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
            round,
            busy: busy.clone(),
            behind,
        };
        let _ = handle.emit("close-requested", asked);
        thread::sleep(ACK_TIMEOUT);
        let unanswered = lock(&app.close).timeout(round);
        if unanswered {
            ask_natively(&handle, &app, round, &busy, files);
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

fn ask_natively(handle: &AppHandle, app: &Shared, round: u64, busy: &[BusyTab], file_tabs: bool) {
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
        // The secondary ones may lie over it.
        let _ = crate::window::to_front(&window);
        dialog = dialog.parent(&window);
    }
    if !dialog.blocking_show() {
        lock(&app.close).native_cancel(round);
        return;
    }
    let confirmed = lock(&app.close).confirm_native(round);
    if confirmed {
        state::exit(handle);
    }
}

#[derive(Debug, Default)]
pub struct CloseFlow {
    phase: Phase,
    /// How often the user asked to close.
    requests: u64,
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
        self.requests += 1;
        match self.phase {
            Phase::Idle | Phase::Asking { acked: true, .. } => {
                self.phase = Phase::Checking;
                true
            }
            _ => false,
        }
    }

    /// Taken as a secondary window is asked to close, for [`Self::still_quiet`]. `None` while the
    /// application is being closed: its question is about that window too.
    /// Not so for the page's question left after the native one: a page that hangs must not keep a window.
    pub fn quiet(&self) -> Option<u64> {
        (self.phase == Phase::Idle).then_some(self.requests)
    }

    /// Whether the application was not asked to close since then.
    pub fn still_quiet(&self, since: u64) -> bool {
        self.quiet() == Some(since)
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

    pub fn ack(&mut self, of: u64) {
        match &mut self.phase {
            Phase::Asking { round, acked } if *round == of => *acked = true,
            _ => {}
        }
    }

    /// Whether question `round` is still the present one: no request to close came after it.
    fn present(&self, round: u64) -> bool {
        round == self.rounds && self.phase != Phase::Checking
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

    /// Nothing to ask about. `true` if the application must now exit.
    pub fn confirm(&mut self) -> bool {
        let asked = !matches!(self.phase, Phase::Idle | Phase::Closing);
        if asked {
            self.phase = Phase::Closing;
        }
        asked
    }

    /// "Close" of the native dialog. `true` if the application must now exit.
    pub fn confirm_native(&mut self, round: u64) -> bool {
        let asked = self.phase == Phase::Native && round == self.rounds;
        if asked {
            self.phase = Phase::Closing;
        }
        asked
    }

    /// A "Close" in the page's dialog, which counts even after the native dialog, shown while
    /// the page hung, was dismissed. `true` if the application must now exit.
    pub fn confirm_from_page(&mut self, round: u64) -> bool {
        let asked = self.page_asked && self.present(round) && self.phase != Phase::Closing;
        if asked {
            self.phase = Phase::Closing;
        }
        asked
    }

    /// The page's dialog was dismissed.
    pub fn cancel(&mut self, round: u64) {
        if self.present(round) && self.phase != Phase::Closing {
            self.page_asked = false;
            self.phase = Phase::Idle;
        }
    }

    /// The native dialog was dismissed; the page's own may still be open.
    pub fn native_cancel(&mut self, round: u64) {
        if self.phase == Phase::Native && round == self.rounds {
            self.phase = Phase::Idle;
        }
    }

    /// The page was reloaded and the terminals are gone. A native dialog stays and counts.
    pub fn reset(&mut self) {
        self.page_asked = false;
        if !matches!(self.phase, Phase::Native | Phase::Closing) {
            self.phase = Phase::Idle;
        }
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
    fn a_window_closed_with_the_application_waits_for_its_answer() {
        let mut flow = CloseFlow::default();
        // Alone.
        let before = flow.quiet().unwrap();
        assert!(flow.still_quiet(before));
        // The main window is asked right after.
        assert!(flow.request());
        assert!(!flow.still_quiet(before));
        // Or was asked before.
        assert_eq!(flow.quiet(), None);
        let round = flow.ask();
        flow.ack(round);
        assert_eq!(flow.quiet(), None);
        // A "Cancel" that is quicker than the window still answers for it.
        flow.cancel(round);
        assert!(!flow.still_quiet(before));
        // After it the window closes as ever.
        let after = flow.quiet().unwrap();
        assert!(flow.still_quiet(after));
        flow.request();
        let round = flow.ask();
        assert!(flow.confirm_from_page(round));
        assert_eq!(flow.quiet(), None);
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
        flow.native_cancel(round);
        assert!(flow.request());
    }

    #[test]
    fn an_acknowledged_question_waits_for_the_user() {
        let mut flow = CloseFlow::default();
        flow.request();
        let round = flow.ask();
        flow.ack(round);
        assert!(!flow.timeout(round));
        flow.cancel(round);
        assert!(!flow.confirm(), "nothing is being asked");
    }

    #[test]
    fn the_pages_dialog_still_works_after_the_native_one_was_dismissed() {
        let mut flow = CloseFlow::default();
        flow.request();
        let round = flow.ask();
        assert!(flow.timeout(round));
        // The page recovers and shows its dialog too; the user dismisses the native one first.
        flow.ack(round);
        flow.native_cancel(round);
        assert!(flow.confirm_from_page(round));
        assert!(!flow.confirm_from_page(round));
    }

    #[test]
    fn a_page_confirmation_without_a_question_does_nothing() {
        let mut flow = CloseFlow::default();
        assert!(!flow.confirm_from_page(0));
        flow.request();
        let round = flow.ask();
        flow.cancel(round);
        assert!(
            !flow.confirm_from_page(round),
            "the page dismissed its dialog"
        );
        flow.request();
        let round = flow.ask();
        flow.reset();
        assert!(!flow.confirm_from_page(round), "that page is gone");
    }

    #[test]
    fn closing_again_asks_again_and_drops_the_old_timeout() {
        let mut flow = CloseFlow::default();
        flow.request();
        let first = flow.ask();
        flow.ack(first);
        assert!(flow.request());
        let second = flow.ask();
        // Heard of late, it says nothing about the second.
        flow.ack(first);
        assert!(!flow.timeout(first));
        assert!(flow.timeout(second));
        assert!(flow.confirm_native(second));
    }

    #[test]
    fn an_older_answer_neither_closes_nor_cancels() {
        let mut flow = CloseFlow::default();
        flow.request();
        let first = flow.ask();
        flow.ack(first);
        // While the second request is being looked into.
        assert!(flow.request());
        assert!(!flow.confirm_from_page(first));
        flow.cancel(first);
        assert!(flow.confirm(), "the second request had nothing to ask");

        let mut flow = CloseFlow::default();
        flow.request();
        let first = flow.ask();
        flow.ack(first);
        flow.request();
        // A "Cancel" that crosses the second request does not take its question away.
        flow.cancel(first);
        let second = flow.ask();
        flow.ack(second);
        assert!(!flow.confirm_from_page(first));
        flow.cancel(first);
        assert!(flow.confirm_from_page(second));

        // "Cancel", a third request: the first answer still counts for nothing.
        let mut flow = CloseFlow::default();
        flow.request();
        let first = flow.ask();
        flow.ack(first);
        flow.request();
        let second = flow.ask();
        flow.ack(second);
        flow.cancel(second);
        assert!(!flow.confirm_from_page(first));
        flow.request();
        let third = flow.ask();
        assert!(!flow.confirm_from_page(first));
        assert!(!flow.confirm_from_page(second));
        assert!(flow.confirm_from_page(third));
    }

    #[test]
    fn the_native_question_counts_only_while_it_is_the_present_one() {
        let mut flow = CloseFlow::default();
        flow.request();
        let first = flow.ask();
        assert!(flow.timeout(first));
        // The page recovers; its question is cancelled, and the user closes again.
        flow.ack(first);
        flow.cancel(first);
        assert!(!flow.confirm_native(first), "cancelled in the page");
        flow.request();
        let second = flow.ask();
        flow.ack(second);
        assert!(!flow.confirm_native(first), "an older question");
        flow.native_cancel(first);
        assert!(flow.confirm_from_page(second));

        // The page recovers and leaves it at that.
        let mut flow = CloseFlow::default();
        flow.request();
        let first = flow.ask();
        assert!(flow.timeout(first));
        flow.ack(first);
        assert!(flow.confirm_native(first));
    }

    #[test]
    fn the_native_question_outlives_a_reload_of_the_page() {
        let mut flow = CloseFlow::default();
        flow.request();
        let round = flow.ask();
        assert!(flow.timeout(round));
        flow.reset();
        assert!(!flow.confirm_from_page(round));
        assert!(flow.confirm_native(round));
    }
}

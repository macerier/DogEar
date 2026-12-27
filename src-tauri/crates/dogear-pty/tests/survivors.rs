//! Ending a terminal stops its console programs and leaves windowed ones, with their own
//! children, alive. Only processes the tests started are touched, through handles.

mod support;

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use dogear_pty::PtyManager;
use support::*;

/// Examples are built by `cargo test` into the profile folder, above the test binary.
fn helper(name: &str) -> PathBuf {
    std::env::current_exe()
        .unwrap()
        .ancestors()
        .map(|dir| dir.join("examples").join(name))
        .find(|path| path.is_file())
        .expect("helper not built")
}

/// Runs a helper from the tab and takes hold of the processes it reports.
fn run_helper(term: &Term, name: &str, dir: &Path, count: usize) -> Vec<Owned> {
    let file = dir.join(format!("{name}.pid"));
    term.line(&format!(
        "\"{}\" \"{}\"",
        helper(name).display(),
        file.display()
    ));
    wait_until(name, || file.is_file());
    let processes: Vec<Owned> = std::fs::read_to_string(&file)
        .unwrap()
        .split_whitespace()
        .map(|pid| Owned::open(pid.parse().unwrap()).expect("started by the helper"))
        .collect();
    assert_eq!(processes.len(), count);
    processes
}

#[derive(Clone, Copy, Debug)]
enum End {
    ShellExit,
    TabClose,
    ApplicationExit,
}

const ENDS: [End; 3] = [End::ShellExit, End::TabClose, End::ApplicationExit];

fn end(how: End, manager: Arc<PtyManager>, term: Term) {
    match how {
        End::ShellExit => {
            term.line("exit 0");
            wait_until("exit", || !term.exits().is_empty());
            // Closing the tab afterwards, as the page does for code 0.
            manager.kill(&term.tab);
        }
        End::TabClose => manager.kill(&term.tab),
        End::ApplicationExit => manager.kill_all(),
    }
    drop(term);
    drop(manager);
}

fn tab() -> (tempfile::TempDir, PathBuf, Arc<PtyManager>, Term) {
    let manager = Arc::new(PtyManager::new());
    let (guard, dir) = temp_dir();
    let term = Term::start(&manager, request("t", 1, &dir, "cmd"), true);
    term.wait_text(">");
    (guard, dir, manager, term)
}

#[test]
fn a_windowless_console_server_does_not_outlive_its_tab() {
    for how in ENDS {
        let (_guard, dir, manager, term) = tab();
        let server = run_helper(&term, "hidden_server.exe", &dir, 1);
        assert!(!server[0].exits_within(Duration::from_millis(300)));
        let busy = manager.busy(&["t"]);
        assert_eq!(busy[0].processes, ["PING.EXE"], "{how:?}");
        end(how, manager, term);
        assert!(server[0].exits_within(Duration::from_secs(10)), "{how:?}");
    }
}

#[test]
fn a_windowed_program_outlives_its_tab_with_its_children() {
    for how in ENDS {
        let (_guard, dir, manager, term) = tab();
        let shell = term.handles();
        let windowed = run_helper(&term, "gui_helper.exe", &dir, 2);
        assert!(manager.busy(&["t"]).is_empty(), "{how:?}: not busy");
        // Console programs of the same tab are stopped all the same.
        let server = run_helper(&term, "hidden_server.exe", &dir, 1);
        let busy = manager.busy(&["t"]);
        assert_eq!(busy[0].processes, ["PING.EXE"], "{how:?}");
        end(how, manager, term);
        assert!(server[0].exits_within(Duration::from_secs(10)), "{how:?}");
        assert_all_gone(&shell);
        // The job handle is closed by now.
        for process in &windowed {
            assert!(
                !process.exits_within(Duration::from_secs(1)),
                "{how:?}: a windowed program or its child was stopped"
            );
        }
    }
}

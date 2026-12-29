//! Killing a terminal closes its console first and ends what is left after a grace.
//! Run with `--test-threads=2`. Only processes the tests started are touched, through handles.

mod support;

use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use dogear_pty::env::Sources;
use dogear_pty::{PtyError, PtyManager};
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

fn start(manager: &Arc<PtyManager>, tab: &str, shell: &str) -> (tempfile::TempDir, PathBuf, Term) {
    let (guard, dir) = temp_dir();
    let term = Term::start(manager, request(tab, 1, &dir, shell), true);
    term.wait_text(if shell == "cmd" { ">" } else { "PS " });
    (guard, dir, term)
}

/// Runs the close probe in the tab and takes hold of it.
fn probe(term: &Term, dir: &Path, mode: &str) -> Owned {
    let call = if term.text().contains("PS ") {
        "& "
    } else {
        ""
    };
    term.line(&format!(
        "{call}\"{}\" \"{}\" {mode}",
        helper("close_probe.exe").display(),
        dir.display()
    ));
    let ready = dir.join("ready");
    wait_until("the probe", || ready.is_file());
    let pid = std::fs::read_to_string(ready).unwrap().parse().unwrap();
    Owned::open(pid).expect("started by the tab")
}

/// Until nothing of the killed terminals is left to end.
fn timed_kill_all(manager: &PtyManager) -> Duration {
    let started = Instant::now();
    manager.kill_all();
    started.elapsed()
}

#[test]
fn a_program_is_told_of_the_close_and_given_time_to_leave() {
    for shell in ["cmd", powershell()] {
        let manager = Arc::new(PtyManager::new());
        let (_guard, dir, term) = start(&manager, "t", shell);
        let program = probe(&term, &dir, "leave");
        let shell_process = term.handles();
        let elapsed = timed_kill_all(&manager);
        assert!(dir.join("closed").is_file(), "{shell}: no close event");
        // Written 700 ms after the event, so neither a kill nor the shell's exit came first.
        assert!(dir.join("left").is_file(), "{shell}: ended too early");
        assert!(program.exits_within(Duration::from_secs(1)), "{shell}");
        assert_all_gone(&shell_process);
        assert!(
            elapsed < Duration::from_millis(1900),
            "{shell}: waited out the grace with nothing left: {elapsed:?}"
        );
        assert!(term.exits().is_empty());
    }
}

#[test]
fn a_program_that_ignores_the_close_is_ended_after_the_grace() {
    let manager = Arc::new(PtyManager::new());
    let (_guard, dir, term) = start(&manager, "t", "cmd");
    let program = probe(&term, &dir, "stay");
    let started = Instant::now();
    manager.kill("t");
    assert!(
        started.elapsed() < Duration::from_millis(100),
        "kill must not wait"
    );
    assert!(
        !program.exits_within(Duration::from_millis(1500)),
        "ended early"
    );
    assert!(dir.join("closed").is_file());
    assert!(
        program.exits_within(Duration::from_millis(1500)),
        "still there after the grace"
    );
}

#[test]
fn terminals_closed_together_share_one_grace() {
    let manager = Arc::new(PtyManager::new());
    let tabs: Vec<_> = ["a", "b", "c"]
        .iter()
        .map(|tab| {
            let (guard, dir, term) = start(&manager, tab, "cmd");
            let program = probe(&term, &dir, "stay");
            (guard, term, program)
        })
        .collect();
    let elapsed = timed_kill_all(&manager);
    assert!(
        (Duration::from_millis(1900)..Duration::from_millis(2900)).contains(&elapsed),
        "{elapsed:?}"
    );
    for (_, _, program) in &tabs {
        assert!(program.exits_within(Duration::from_millis(500)));
    }
}

#[test]
fn a_new_generation_starts_only_after_the_old_one_is_gone() {
    let manager = Arc::new(PtyManager::new());
    let (_guard, dir, term) = start(&manager, "t", "cmd");
    let program = probe(&term, &dir, "stay");
    let (_new_guard, new_dir) = temp_dir();
    let newer = Term::start(&manager, request("t", 2, &new_dir, "cmd"), true);
    assert!(
        program.exits_within(Duration::ZERO),
        "the old one still runs"
    );
    newer.wait_text(">");
    manager.kill_all();
}

/// Runs `script`, which starts the windowed helper and waits for it, and closes the tab while
/// that intermediary is still there.
fn windowed_program_through(script: &str, files: &[(&str, String)]) {
    let manager = Arc::new(PtyManager::new());
    let (_guard, dir, term) = start(&manager, "t", "cmd");
    for (name, content) in files {
        std::fs::write(dir.join(name), content).unwrap();
    }
    term.line(script);
    let file = dir.join("gui.pid");
    wait_until("the windowed program", || file.is_file());
    let windowed: Vec<Owned> = std::fs::read_to_string(&file)
        .unwrap()
        .split_whitespace()
        .map(|pid| Owned::open(pid.parse().unwrap()).expect("started by the tab"))
        .collect();
    let others = term.handles().len() - windowed.len();
    assert!(others >= 2, "the shell and the intermediary");
    manager.kill_all();
    drop(term);
    drop(manager);
    // The job handle is closed by now.
    for process in &windowed {
        assert!(
            !process.exits_within(Duration::from_secs(1)),
            "a windowed program or its child was stopped"
        );
    }
}

#[test]
fn a_windowed_program_started_by_a_batch_file_outlives_its_tab() {
    let run = format!("@\"{}\" gui.pid\r\n", helper("gui_helper.exe").display());
    windowed_program_through(".\\run.cmd", &[("run.cmd", run)]);
}

#[test]
fn a_windowed_program_started_by_npm_outlives_its_tab() {
    let found = std::env::var_os("PATH")
        .is_some_and(|path| std::env::split_paths(&path).any(|d| d.join("npm.cmd").is_file()));
    if !found {
        eprintln!("skipped: no npm on PATH");
        return;
    }
    let gui = helper("gui_helper.exe").display().to_string();
    let package = serde_json::json!({
        "name": "p",
        "version": "1.0.0",
        "scripts": { "gui": format!("\"{gui}\" gui.pid") },
    });
    windowed_program_through(
        "set npm_config_update_notifier=false&& npm run gui",
        &[("package.json", package.to_string())],
    );
}

#[test]
fn a_terminal_still_starting_is_waited_for_and_ended() {
    let (at_spawn, spawning) = mpsc::channel();
    let (release, go) = mpsc::channel::<()>();
    let go = Mutex::new(go);
    // The environment is read between taking the slot and creating the process.
    let manager = Arc::new(PtyManager::with_env_source(move || {
        at_spawn.send(()).unwrap();
        let _ = go.lock().unwrap().recv();
        Sources::current()
    }));
    let (_guard, dir) = temp_dir();
    let starting = {
        let (manager, dir) = (manager.clone(), dir.clone());
        thread::spawn(move || manager.start(request("t", 1, &dir, "cmd"), |_| {}, |_| {}))
    };
    spawning.recv_timeout(TIMEOUT).unwrap();
    manager.refuse_starts();
    let (done, closed) = mpsc::channel();
    let closing = manager.clone();
    thread::spawn(move || {
        closing.kill_all();
        done.send(()).unwrap();
    });
    assert!(
        closed.recv_timeout(Duration::from_millis(300)).is_err(),
        "did not wait for the start"
    );
    release.send(()).unwrap();
    // A later start that wrongly gets that far must not stop here.
    drop(release);
    // Well inside the 3 s of `kill_all`, so what ends it is the start being over.
    closed.recv_timeout(Duration::from_millis(2500)).unwrap();
    starting.join().unwrap().unwrap();
    assert!(manager.process_ids("t").is_empty());
    let late = manager.start(request("u", 1, &dir, "cmd"), |_| {}, |_| {});
    assert!(matches!(late, Err(PtyError::Closing)), "{late:?}");
}

#[test]
fn terminals_start_again_after_all_were_ended() {
    let manager = Arc::new(PtyManager::new());
    manager.kill_all();
    let (_guard, _dir, _term) = start(&manager, "t", "cmd");
    manager.kill_all();
}

#[test]
fn a_closed_claude_session_is_resumed_only_after_it_is_gone() {
    let manager = Arc::new(PtyManager::new());
    let (_guard, dir, term) = start(&manager, "a", "cmd");
    let program = probe(&term, &dir, "stay");
    // Learned while it ran, as when the session was not known at its start.
    manager.hold("a", "Session-1");
    manager.kill("a");
    let (_new_guard, new_dir) = temp_dir();
    let mut again = request("b", 1, &new_dir, "cmd");
    again.session = Some("session-1".into());
    let other = Term::start(&manager, again, true);
    assert!(
        program.exits_within(Duration::ZERO),
        "the old one still runs"
    );
    other.wait_text(">");
    manager.kill_all();
}

#[test]
fn a_third_generation_waits_for_the_first_too() {
    let manager = Arc::new(PtyManager::new());
    let (_guard, dir, term) = start(&manager, "t", "cmd");
    let program = probe(&term, &dir, "stay");
    let (_new_guard, new_dir) = temp_dir();
    let second = {
        let (manager, dir) = (manager.clone(), new_dir.clone());
        thread::spawn(move || Term::start(&manager, request("t", 2, &dir, "cmd"), true))
    };
    wait_until("the first to be told", || dir.join("closed").is_file());
    let _third = Term::start(&manager, request("t", 3, &new_dir, "cmd"), true);
    assert!(
        program.exits_within(Duration::ZERO),
        "the first one still runs"
    );
    second.join().unwrap();
    manager.kill_all();
}

//! Runs the built hook executable. Temp folders only.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use dogear_claude::{events, record};

const HOOK: &str = env!("CARGO_BIN_EXE_dogear-hook");
const TAB: &str = "0f8fad5b-d9cb-469f-a165-70867728950e";
const A: &str = "11111111-1111-4111-8111-111111111111";

fn payload(event: &str, extra: &str) -> String {
    format!(r#"{{"session_id":"{A}","cwd":"C:\\w","hook_event_name":"{event}"{extra}}}"#)
}

fn command(state: Option<&Path>, tab: Option<&str>) -> Command {
    let mut command = Command::new(HOOK);
    command
        .env_remove("DOGEAR_TAB_ID")
        .env_remove("DOGEAR_STATE_DIR")
        .env_remove("DOGEAR_PID")
        .env_remove("CLAUDE_CODE_ENTRYPOINT")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(state) = state {
        command.env("DOGEAR_STATE_DIR", state);
    }
    if let Some(tab) = tab {
        command.env("DOGEAR_TAB_ID", tab);
    }
    command
}

fn finish(mut child: Child, stdin: &[u8]) {
    // The hook may be gone before the write: that is not a failure here.
    let _ = child.stdin.take().unwrap().write_all(stdin);
    let out = child.wait_with_output().unwrap();
    assert_eq!(out.status.code(), Some(0));
    assert!(out.stdout.is_empty(), "stdout");
    assert!(out.stderr.is_empty(), "stderr");
}

fn run(mut command: Command, stdin: &str) {
    finish(command.spawn().unwrap(), stdin.as_bytes());
}

fn entries(dir: &Path) -> usize {
    std::fs::read_dir(dir).unwrap().count()
}

#[test]
fn records_the_session_and_clears_it_on_exit() {
    let dir = tempfile::tempdir().unwrap();
    let cmd = || command(Some(dir.path()), Some(TAB));
    run(cmd(), &payload("SessionStart", r#","source":"startup""#));
    let value = record::read(dir.path(), TAB).unwrap();
    assert_eq!(value.session_id.as_deref(), Some(A));
    assert!(value.at > 1_700_000_000_000);

    run(
        cmd(),
        &payload("SessionEnd", r#","reason":"prompt_input_exit""#),
    );
    assert_eq!(record::read(dir.path(), TAB).unwrap().session_id, None);
}

#[test]
fn the_other_events_are_only_appended() {
    let dir = tempfile::tempdir().unwrap();
    let cmd = || {
        let mut cmd = command(Some(dir.path()), Some(TAB));
        cmd.arg("--plugin");
        cmd
    };
    // A tool's answer of some megabytes is still an event.
    let tool = payload(
        "PostToolUse",
        &format!(r#","tool_response":"{}""#, "x".repeat(4 << 20)),
    );
    run(cmd(), &tool);
    run(cmd(), &payload("Interrupt", ""));
    run(cmd(), &payload("PreToolUse", ""));
    assert!(record::read(dir.path(), TAB).is_none());
    let file = events::path(dir.path(), TAB).unwrap();
    let lines = events::Reader::default().read(&file);
    let found: Vec<_> = lines.iter().map(|l| (&l.event, l.plugin)).collect();
    assert_eq!(
        found,
        [
            (
                &events::Event::Tool {
                    tool: None,
                    started: None
                },
                true
            ),
            (&events::Event::Interrupt, true)
        ]
    );
    assert!(std::fs::metadata(&file).unwrap().len() < 300);
}

#[test]
fn an_end_hook_that_was_held_up_does_not_undo_the_next_start() {
    let dir = tempfile::tempdir().unwrap();
    let cmd = || command(Some(dir.path()), Some(TAB));
    run(cmd(), &payload("SessionStart", r#","source":"startup""#));
    let late = cmd().spawn().unwrap();
    std::thread::sleep(Duration::from_millis(300));
    run(cmd(), &payload("SessionStart", r#","source":"resume""#));
    let end = payload("SessionEnd", r#","reason":"prompt_input_exit""#);
    finish(late, end.as_bytes());
    let value = record::read(dir.path(), TAB).unwrap();
    assert_eq!(value.session_id.as_deref(), Some(A));
}

#[test]
fn does_nothing_without_the_variables() {
    let dir = tempfile::tempdir().unwrap();
    let start = payload("SessionStart", "");
    run(command(None, None), &start);
    run(command(Some(dir.path()), None), &start);
    run(command(None, Some(TAB)), &start);
    assert_eq!(entries(dir.path()), 0);
}

#[test]
fn does_not_wait_for_stdin_without_the_variables() {
    let dir = tempfile::tempdir().unwrap();
    for cmd in [
        command(None, None),
        command(Some(dir.path()), Some("nope")),
        command(Some(&dir.path().join("absent")), Some(TAB)),
    ] {
        let mut cmd = cmd;
        let mut child = cmd.spawn().unwrap();
        let open = child.stdin.take();
        let deadline = Instant::now() + Duration::from_secs(10);
        let status = loop {
            if let Some(status) = child.try_wait().unwrap() {
                break status;
            }
            if Instant::now() > deadline {
                let _ = child.kill();
                panic!("the hook waited for stdin");
            }
            std::thread::sleep(Duration::from_millis(5));
        };
        assert_eq!(status.code(), Some(0));
        drop(open);
    }
}

#[test]
fn bad_input_writes_nothing() {
    let dir = tempfile::tempdir().unwrap();
    for stdin in ["", "{", "not json", "[1,2]", &"[".repeat(100_000)] {
        run(command(Some(dir.path()), Some(TAB)), stdin);
    }
    let huge = payload(
        "SessionStart",
        &format!(r#","pad":"{}""#, "x".repeat(33 << 20)),
    );
    run(command(Some(dir.path()), Some(TAB)), &huge);
    finish(
        command(Some(dir.path()), Some(TAB)).spawn().unwrap(),
        &[0xff, 0xfe, 0x00],
    );
    assert_eq!(entries(dir.path()), 0);
}

#[test]
fn a_missing_or_relative_state_dir_is_not_created() {
    let dir = tempfile::tempdir().unwrap();
    let absent = dir.path().join("absent");
    run(
        command(Some(&absent), Some(TAB)),
        &payload("SessionStart", ""),
    );
    let mut relative = command(Some(Path::new(".")), Some(TAB));
    relative.current_dir(dir.path());
    run(relative, &payload("SessionStart", ""));
    assert_eq!(entries(dir.path()), 0);
}

#[test]
fn a_tab_id_that_is_not_a_uuid_cannot_leave_the_folder() {
    let root = tempfile::tempdir().unwrap();
    let state = root.path().join("a").join("state");
    std::fs::create_dir_all(&state).unwrap();
    for tab in ["..\\..\\evil", "../../evil", "C:\\evil"] {
        run(
            command(Some(&state), Some(tab)),
            &payload("SessionStart", ""),
        );
    }
    assert_eq!(entries(&state), 0);
    assert_eq!(entries(root.path()), 1);
    assert_eq!(entries(&root.path().join("a")), 1);
}

#[test]
fn nested_sdk_sessions_are_ignored() {
    let dir = tempfile::tempdir().unwrap();
    for entrypoint in ["sdk-cli", "sdk-py", "sdk-ts"] {
        let mut cmd = command(Some(dir.path()), Some(TAB));
        cmd.env("CLAUDE_CODE_ENTRYPOINT", entrypoint);
        run(cmd, &payload("SessionStart", ""));
    }
    assert_eq!(entries(dir.path()), 0);
    let mut cmd = command(Some(dir.path()), Some(TAB));
    cmd.env("CLAUDE_CODE_ENTRYPOINT", "cli");
    run(cmd, &payload("SessionStart", ""));
    assert!(record::read(dir.path(), TAB).is_some());
}

#[cfg(debug_assertions)]
#[test]
fn a_panic_is_silent_and_exits_with_zero() {
    let dir = tempfile::tempdir().unwrap();
    let mut cmd = command(Some(dir.path()), Some(TAB));
    cmd.env("DOGEAR_HOOK_TEST_PANIC", "1");
    run(cmd, &payload("SessionStart", ""));
    assert_eq!(entries(dir.path()), 0);
}

#[test]
fn hooks_running_at_once_all_succeed_and_leave_a_whole_file() {
    let dir = tempfile::tempdir().unwrap();
    for _ in 0..5 {
        let children: Vec<Child> = (0..2)
            .map(|_| command(Some(dir.path()), Some(TAB)).spawn().unwrap())
            .collect();
        let start = payload("SessionStart", r#","source":"clear""#);
        for child in children {
            finish(child, start.as_bytes());
        }
        let value = record::read(dir.path(), TAB).unwrap();
        assert_eq!(value.session_id.as_deref(), Some(A));
        // The record, its lock and the events, with a line of each hook.
        assert_eq!(entries(&dir.path().join("sessions")), 3);
        let file = events::path(dir.path(), TAB).unwrap();
        assert_eq!(events::Reader::default().read(&file).len(), 2);
        record::remove(dir.path(), TAB).unwrap();
        events::remove(dir.path(), TAB).unwrap();
    }
}

/// `examples/gui_runner.rs`, built with the tests.
fn gui_runner() -> PathBuf {
    // Next to the built binaries, wherever cargo puts the test itself.
    let profile = Path::new(HOOK).parent().unwrap();
    profile.join("examples").join("gui_runner.exe")
}

/// The hook run through a console shell, as below a tab, and through a program
/// with windows, as in the terminal of an editor started from the tab.
#[test]
#[cfg(windows)]
fn a_session_inside_a_windowed_program_is_not_the_tabs() {
    let dir = tempfile::tempdir().unwrap();
    let runner = gui_runner();
    assert!(runner.is_file(), "{runner:?}");
    let test = std::process::id().to_string();
    let start = payload("SessionStart", r#","source":"startup""#);
    let run_as = |program: &Path, args: &[&str]| {
        let mut cmd = command(Some(dir.path()), Some(TAB));
        let mut through = Command::new(program);
        through.args(args).arg(HOOK);
        for (name, value) in cmd.get_envs() {
            match value {
                Some(value) => through.env(name, value),
                None => through.env_remove(name),
            };
        }
        through.env("DOGEAR_PID", &test);
        cmd = through;
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        run(cmd, &start);
        record::read(dir.path(), TAB).is_some()
    };
    assert!(
        !run_as(&runner, &[]),
        "written from inside a windowed program"
    );
    assert!(!run_as(&runner, &["cmd", "/d", "/c"]));
    assert!(
        run_as(Path::new("cmd"), &["/d", "/c"]),
        "below the application"
    );
    record::remove(dir.path(), TAB).unwrap();
    // The application is itself a windowed program: reaching it comes first.
    assert!(run_as(&runner, &["--as-app"]));
}

/// `cargo test -p dogear-claude --release --test hook_bin -- --ignored --nocapture`
#[test]
#[ignore = "measurement"]
fn measure_start_to_exit() {
    let dir = tempfile::tempdir().unwrap();
    let start = payload("SessionStart", r#","source":"startup""#);
    for (name, inside) in [("outside a tab", false), ("writing a record", true)] {
        let mut times: Vec<Duration> = (0..60)
            .map(|_| {
                let mut cmd = if inside {
                    let mut cmd = command(Some(dir.path()), Some(TAB));
                    cmd.env("DOGEAR_PID", std::process::id().to_string());
                    cmd
                } else {
                    command(None, None)
                };
                let begin = Instant::now();
                run_timed(&mut cmd, &start);
                begin.elapsed()
            })
            .collect();
        times.sort();
        println!(
            "{name}: median {:?}, p95 {:?}, max {:?}",
            times[30], times[56], times[59]
        );
    }
    // As below a tab, with console programs between the hook and the application:
    // the difference is what the walk up to it costs.
    let test = std::process::id().to_string();
    for (name, app) in [
        ("two shells, no walk", None),
        ("two shells, walking", Some(&test)),
    ] {
        let mut times: Vec<Duration> = (0..60)
            .map(|_| {
                let mut cmd = Command::new("cmd");
                cmd.args(["/d", "/c", "cmd", "/d", "/c", HOOK])
                    .env_remove("CLAUDE_CODE_ENTRYPOINT")
                    .env("DOGEAR_STATE_DIR", dir.path())
                    .env("DOGEAR_TAB_ID", TAB)
                    .env_remove("DOGEAR_PID")
                    .stdin(Stdio::piped());
                if let Some(app) = app {
                    cmd.env("DOGEAR_PID", app);
                }
                let begin = Instant::now();
                run_timed(&mut cmd, &start);
                begin.elapsed()
            })
            .collect();
        times.sort();
        println!("{name}: median {:?}, p95 {:?}", times[30], times[56]);
    }
    println!("size: {} bytes", std::fs::metadata(HOOK).unwrap().len());
}

fn run_timed(cmd: &mut Command, stdin: &str) {
    cmd.stdout(Stdio::null()).stderr(Stdio::null());
    let mut child = cmd.spawn().unwrap();
    let _ = child.stdin.take().unwrap().write_all(stdin.as_bytes());
    assert!(child.wait().unwrap().success());
}

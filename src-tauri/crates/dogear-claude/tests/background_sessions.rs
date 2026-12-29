//! Which tab gets the events of a background session, with the built hook. Claude Code's
//! background service has the environment of whatever started it, so every background event
//! here carries the id of the tab ONE, right or wrong. Temp folders only.
#![cfg(windows)]

use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use dogear_claude::background::{self, Activity, Asks, Job, LiveSession};
use dogear_claude::events;
use dogear_claude::record::{self, SessionRecord};
use serde_json::{json, Value};

const HOOK: &str = env!("CARGO_BIN_EXE_dogear-hook");
const ONE: &str = "0f8fad5b-d9cb-469f-a165-70867728950e";
const TWO: &str = "1f8fad5b-d9cb-469f-a165-70867728950e";
/// The conversations started in the tabs, their copies in the background, and others.
const A: &str = "11111111-1111-4111-8111-111111111111";
const B: &str = "22222222-2222-4222-8222-222222222222";
const A2: &str = "aaaaaaaa-3333-4333-8333-333333333333";
const B2: &str = "bbbbbbbb-3333-4333-8333-333333333333";
const NEXT: &str = "dddddddd-3333-4333-8333-333333333333";
const SPARE: &str = "eeeeeeee-3333-4333-8333-333333333333";

/// One event of a hook: where it runs, and what Claude Code says.
#[derive(Clone, Copy)]
struct Fired {
    /// The tab the session runs in; `None` in the background.
    tab: Option<&'static str>,
    job: Option<&'static str>,
    session: &'static str,
    event: &'static str,
    /// The source or the reason.
    why: &'static str,
}

fn front(
    tab: &'static str,
    session: &'static str,
    event: &'static str,
    why: &'static str,
) -> Fired {
    Fired {
        tab: Some(tab),
        job: None,
        session,
        event,
        why,
    }
}

fn back(session: &'static str, event: &'static str, why: &'static str) -> Fired {
    Fired {
        tab: None,
        job: Some(&session[..8]),
        session,
        event,
        why,
    }
}

const START: &str = "SessionStart";
const END: &str = "SessionEnd";
const LEFT: &str = "prompt_input_exit";

fn now() -> u64 {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
    now.as_millis() as u64
}

/// As Claude Code writes a time.
fn iso(ms: u64) -> String {
    let (mut day, mut year) = (ms / 86_400_000, 1970);
    let leap = |y: u64| y % 4 == 0 && (y % 100 != 0 || y % 400 == 0);
    while day >= 365 + u64::from(leap(year)) {
        day -= 365 + u64::from(leap(year));
        year += 1;
    }
    let mut month = 1;
    for days in [
        31,
        28 + u64::from(leap(year)),
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
    ] {
        if day < days {
            break;
        }
        day -= days;
        month += 1;
    }
    let (s, ms) = (ms / 1000 % 86_400, ms % 1000);
    let (h, m, s) = (s / 3600, s / 60 % 60, s % 60);
    format!(
        "{year}-{month:02}-{:02}T{h:02}:{m:02}:{s:02}.{ms:03}Z",
        day + 1
    )
}

struct World {
    dir: tempfile::TempDir,
}

impl World {
    /// Two tabs with a conversation each.
    fn new() -> Self {
        let world = Self {
            dir: tempfile::tempdir().unwrap(),
        };
        for dir in ["state", "claude/projects/C--work", "claude/sessions"] {
            std::fs::create_dir_all(world.dir.path().join(dir)).unwrap();
        }
        world.run(front(ONE, A, START, "startup"));
        world.run(front(TWO, B, START, "startup"));
        world
    }

    fn state(&self) -> PathBuf {
        self.dir.path().join("state")
    }

    fn claude(&self) -> PathBuf {
        self.dir.path().join("claude")
    }

    /// Writes `jobs/<id>/state.json`.
    fn job(&self, session: &str, more: Value) {
        let dir = self.claude().join("jobs").join(&session[..8]);
        std::fs::create_dir_all(&dir).unwrap();
        let mut state = json!({"state": "working", "sessionId": session, "createdAt": iso(now())});
        for (name, value) in more.as_object().unwrap() {
            state[name] = value.clone();
        }
        std::fs::write(dir.join("state.json"), state.to_string()).unwrap();
    }

    fn moved(&self, from: &str, to: &str) {
        self.job(to, json!({"movedFromSessionId": from}));
    }

    fn command(&self, fired: Fired) -> Command {
        let mut command = Command::new(HOOK);
        for (name, _) in std::env::vars_os() {
            let name = name.to_string_lossy().into_owned();
            if name.starts_with("CLAUDE") || name.starts_with("DOGEAR") {
                command.env_remove(name);
            }
        }
        command
            .arg("--plugin")
            .env("DOGEAR_STATE_DIR", self.state())
            .env("DOGEAR_TAB_ID", fired.tab.unwrap_or(ONE))
            .env("CLAUDE_CODE_ENTRYPOINT", "cli")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Some(job) = fired.job {
            command.env("CLAUDE_JOB_DIR", self.claude().join("jobs").join(job));
        }
        command
    }

    fn payload(&self, fired: Fired) -> String {
        let folder = self.claude().join("projects").join("C--work");
        let mut payload = json!({
            "session_id": fired.session,
            "transcript_path": folder.join(format!("{}.jsonl", fired.session)),
            "cwd": "C:\\work",
            "hook_event_name": fired.event,
        });
        match fired.event {
            START => payload["source"] = fired.why.into(),
            END => payload["reason"] = fired.why.into(),
            "SubagentStart" => payload["agent_id"] = fired.why.into(),
            _ => {}
        }
        payload.to_string()
    }

    fn finish(&self, mut child: Child, fired: Fired) {
        let payload = self.payload(fired);
        // The hook may be gone before the write.
        let _ = child.stdin.take().unwrap().write_all(payload.as_bytes());
        let out = child.wait_with_output().unwrap();
        assert_eq!(out.status.code(), Some(0));
        assert!(out.stdout.is_empty() && out.stderr.is_empty());
    }

    fn run(&self, fired: Fired) {
        self.finish(self.command(fired).spawn().unwrap(), fired);
    }

    /// Runs the hook installed in the folder `state`; `told` is the folder in its environment.
    fn run_installed(&self, state: &Path, told: Option<&Path>, fired: Fired) {
        let installed = state.join("hook").join("dogear-hook.exe");
        if !installed.exists() {
            std::fs::create_dir_all(installed.parent().unwrap()).unwrap();
            std::fs::create_dir_all(state.join("sessions")).unwrap();
            std::fs::copy(HOOK, &installed).unwrap();
        }
        let mut command = Command::new(&installed);
        command.arg("--plugin");
        for (name, value) in self.command(fired).get_envs() {
            match value {
                Some(value) => command.env(name, value),
                None => command.env_remove(name),
            };
        }
        match told {
            Some(told) => command.env("DOGEAR_STATE_DIR", told),
            None => command.env_remove("DOGEAR_STATE_DIR"),
        };
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        self.finish(command.spawn().unwrap(), fired);
    }

    /// Runs the hook for a process whose file says `file`, without the folder of a job.
    fn run_in_process(&self, pid: u32, file: Value, mut fired: Fired) {
        fired.job = None;
        let path = self.claude().join("sessions").join(format!("{pid}.json"));
        std::fs::write(path, file.to_string()).unwrap();
        let mut command = self.command(fired);
        command.env("CLAUDE_PID", pid.to_string());
        self.finish(command.spawn().unwrap(), fired);
    }

    fn record(&self, tab: &str) -> SessionRecord {
        record::read(&self.state(), tab).unwrap()
    }

    #[track_caller]
    fn holds(&self, one: Option<&str>, two: Option<&str>) {
        let held = [ONE, TWO].map(|tab| self.record(tab).session_id);
        assert_eq!([held[0].as_deref(), held[1].as_deref()], [one, two]);
    }

    /// The sessions of the lines a tab was given.
    fn lines(&self, tab: &str) -> Vec<String> {
        let file = events::path(&self.state(), tab).unwrap();
        let lines = events::Reader::default().read(&file);
        lines.into_iter().map(|line| line.session).collect()
    }

    /// Both tabs with their sessions in the background, `/bg` in each.
    fn both_moved() -> Self {
        let world = Self::new();
        for (tab, from, to) in [(ONE, A, A2), (TWO, B, B2)] {
            world.run(front(tab, from, END, LEFT));
            world.moved(from, to);
            world.run(back(to, START, "fork"));
        }
        world.holds(Some(A2), Some(B2));
        world
    }
}

fn permutations(of: &[Fired]) -> Vec<Vec<Fired>> {
    if of.is_empty() {
        return vec![Vec::new()];
    }
    (0..of.len())
        .flat_map(|i| {
            let mut rest = of.to_vec();
            let first = rest.remove(i);
            permutations(&rest).into_iter().map(move |mut order| {
                order.insert(0, first);
                order
            })
        })
        .collect()
}

#[test]
fn a_moved_session_stays_with_its_tab_in_any_order_of_the_events() {
    let spare = back(SPARE, START, "startup");
    let copy = back(B2, START, "fork");
    // `/bg`, the dialog at the exit, and the left arrow, whose old session ends with the tab.
    for ending in [Some(LEFT), Some("other"), None] {
        let end = ending.map(|why| front(TWO, B, END, why));
        let fired: Vec<Fired> = end.into_iter().chain([spare, copy]).collect();
        for order in permutations(&fired) {
            let world = World::new();
            world.moved(B, B2);
            for event in order {
                world.run(event);
            }
            // The hook in Claude's settings runs beside the plugin's.
            world.run(copy);
            world.holds(Some(A), Some(B2));
            let record = world.record(TWO);
            assert!(record.held_before(B) && record.runs_in(&B2[..8]) && record.own);
            // What it does next is told to that tab alone.
            for event in ["UserPromptSubmit", "SubagentStart", "Stop"] {
                world.run(back(B2, event, "agent"));
            }
            assert_eq!(world.lines(ONE), [A]);
            assert_eq!(world.lines(TWO).iter().filter(|s| *s == B2).count(), 5);
            assert!(!world.lines(TWO).iter().any(|s| s == SPARE));
        }
    }
}

#[test]
fn the_end_and_the_copy_at_the_same_time() {
    let world = World::new();
    let (end, copy) = (front(TWO, B, END, LEFT), back(B2, START, "fork"));
    for round in 0..12 {
        world.moved(B, B2);
        // Which hook started first says nothing about which one writes first.
        let mut both = [copy, end];
        both.rotate_left(round % 2);
        let started = both.map(|f| (world.command(f).spawn().unwrap(), f));
        let mut started = Vec::from(started);
        started.rotate_left(round / 2 % 2);
        for (child, fired) in &mut started {
            let _ = child
                .stdin
                .take()
                .unwrap()
                .write_all(world.payload(*fired).as_bytes());
        }
        for (mut child, _) in started {
            assert!(child.wait().unwrap().success());
        }
        world.holds(Some(A), Some(B2));
        world.run(front(TWO, B, START, "resume"));
        world.holds(Some(A), Some(B));
    }
}

#[test]
fn one_hook_at_a_time_changes_a_record() {
    let dir = tempfile::tempdir().unwrap();
    let held = record::lock(dir.path());
    assert!(held.is_some());
    assert!(record::lock(dir.path()).is_none(), "two at once");
    drop(held);
    assert!(record::lock(dir.path()).is_some());
}

#[test]
fn a_session_of_no_tab_takes_none() {
    let world = World::new();
    // `claude --bg`, typed in a tab or outside, and a spare process of the service.
    world.job(NEXT, json!({}));
    world.run(back(NEXT, START, "startup"));
    world.run(back(NEXT, "Stop", ""));
    world.run(back(SPARE, START, "startup"));
    // `/fork` and `--resume <id> --bg`: copies next to the original.
    world.job(B2, json!({"forkSessionId": B2, "forkParentSessionId": A}));
    world.run(back(B2, START, "fork"));
    world.job(A2, json!({"copiedFromSessionId": A}));
    world.run(back(A2, START, "fork"));
    world.run(back(A2, END, "other"));
    // The state of another session's job.
    world.moved(A, SPARE);
    let mut foreign = back(NEXT, START, "fork");
    foreign.job = Some(&SPARE[..8]);
    world.run(foreign);
    world.holds(Some(A), Some(B));
    assert_eq!((world.lines(ONE).len(), world.lines(TWO).len()), (1, 1));
}

#[test]
fn a_state_file_that_is_missing_or_different_moves_nothing() {
    for content in [
        "",
        "{",
        "[]",
        r#"{"sessionId":"x","movedFromSessionId":"y"}"#,
        r#"{"movedFromSessionId":"22222222-2222-4222-8222-222222222222"}"#,
        r#"{"sessionId":"bbbbbbbb-3333-4333-8333-333333333333","movedFromSessionId":7}"#,
        r#"{"sessionId":"bbbbbbbb-3333-4333-8333-333333333333","movedFromSessionId":"22222222-2222-4222-8222-222222222222","createdAt":"today"}"#,
    ] {
        let world = World::new();
        world.job(B2, json!({}));
        let file = world.claude().join("jobs").join(&B2[..8]);
        std::fs::write(file.join("state.json"), content).unwrap();
        world.run(back(B2, START, "fork"));
        world.holds(Some(A), Some(B));
        world.run(front(TWO, B, END, LEFT));
        world.run(back(B2, START, "fork"));
        world.holds(Some(A), None);
    }
}

#[test]
fn a_session_started_in_the_tab_after_the_move_stays() {
    let started = front(TWO, NEXT, START, "startup");
    // Before and after the copy says that it is there.
    for order in [
        [started, back(B2, START, "fork")],
        [back(B2, START, "fork"), started],
    ] {
        let world = World::new();
        world.moved(B, B2);
        world.run(front(TWO, B, END, LEFT));
        for event in order {
            world.run(event);
        }
        world.holds(Some(A), Some(NEXT));
        let before = world.lines(TWO).len();
        for event in ["UserPromptSubmit", "Stop"] {
            world.run(back(B2, event, ""));
        }
        for (session, event, why) in [
            (B2, END, "clear"),
            (SPARE, START, "clear"),
            (SPARE, END, LEFT),
            (B2, START, "resume"),
        ] {
            let mut fired = back(session, event, why);
            fired.job = Some(&B2[..8]);
            world.run(fired);
        }
        world.holds(Some(A), Some(NEXT));
        assert_eq!(world.lines(TWO).len(), before);
    }
}

#[test]
fn another_session_in_the_same_job() {
    // `/clear`, `/branch` and `/resume` in a session attached to a tab.
    for why in ["clear", "fork", "resume"] {
        let (end, start) = (back(B2, END, "clear"), back(NEXT, START, why));
        for order in [[end, start], [start, end]] {
            let world = World::both_moved();
            for mut fired in order {
                fired.job = Some(&B2[..8]);
                world.run(fired);
            }
            world.holds(Some(A2), Some(NEXT));
            assert!(world.record(TWO).runs_in(&B2[..8]));
            assert_eq!(world.record(TWO).previous_session_id, None);
        }
    }
    // Another Claude, run from inside the job.
    let world = World::both_moved();
    let mut inner = back(NEXT, START, "startup");
    inner.job = Some(&B2[..8]);
    world.run(inner);
    world.holds(Some(A2), Some(B2));
}

#[test]
fn stopped_resumed_in_the_tab_and_moved_again() {
    let world = World::both_moved();
    let stopped = back(B2, END, "other");
    let resumed = front(TWO, B2, START, "resume");
    world.run(stopped);
    world.holds(Some(A2), Some(B2));
    world.run(resumed);
    let lines = world.lines(TWO).len();
    // Its hook was slow: the session in the tab has not ended.
    world.run(stopped);
    assert_eq!(world.lines(TWO).len(), lines);
    let record = world.record(TWO);
    assert_eq!((record.job_id, record.previous_session_id), (None, None));

    world.run(front(TWO, B2, END, LEFT));
    world.moved(B2, NEXT);
    world.run(back(NEXT, START, "fork"));
    world.holds(Some(A2), Some(NEXT));
    // The first job, woken by `claude attach`, is no longer the tab's.
    world.run(back(B2, START, "resume"));
    world.holds(Some(A2), Some(NEXT));
}

#[test]
fn several_tabs_that_could_have_it_get_nothing() {
    let world = World::new();
    world.run(front(ONE, B, START, "resume"));
    world.holds(Some(B), Some(B));
    world.moved(B, B2);
    world.run(back(B2, START, "fork"));
    world.holds(Some(B), Some(B));

    // Moved from the first tab, which it leaves, before or after the copy says that it is
    // there. The second one goes on with the original, also when the copy is woken.
    let (end, copy) = (front(ONE, B, END, LEFT), back(B2, START, "fork"));
    for order in [[end, copy], [copy, end]] {
        let world = World::new();
        world.run(front(ONE, B, START, "resume"));
        world.moved(B, B2);
        for event in order {
            world.run(event);
        }
        world.run(copy);
        world.holds(None, Some(B));
    }
}

/// Claude Code 2.1.358 starts a copy that had no turn with `fork` each time it is woken, and
/// its job names the original until the first turn.
#[test]
fn back_in_the_original_the_tab_keeps_it() {
    let resumed = front(TWO, B, START, "resume");
    let (end, copy) = (front(TWO, B, END, LEFT), back(B2, START, "fork"));
    for why in ["fork", "resume", "compact"] {
        let woken = back(B2, START, why);
        // The copy said that it is there before the tab went back, or only afterwards.
        for before in [vec![end, copy], vec![copy, end], vec![end]] {
            let world = World::new();
            world.moved(B, B2);
            for event in before {
                world.run(event);
            }
            world.run(resumed);
            world.run(front(TWO, B, "Stop", ""));
            let lines = world.lines(TWO).len();
            for event in [woken, back(B2, "Stop", ""), back(B2, END, "other"), woken] {
                world.run(event);
            }
            world.holds(Some(A), Some(B));
            assert_eq!(world.lines(TWO).len(), lines, "{why}");
            // Left again at its prompt, with the turns made since.
            world.run(end);
            world.run(woken);
            world.holds(Some(A), None);
            // Moved again: the new copy is the tab's.
            world.run(resumed);
            world.moved(B, NEXT);
            world.run(end);
            world.run(back(NEXT, START, "fork"));
            world.run(woken);
            world.holds(Some(A), Some(NEXT));
        }
    }
}

#[test]
fn back_in_the_copy_the_tab_has_it_again() {
    // Woken by `claude attach` while the tab still has it.
    for why in ["fork", "resume", "compact"] {
        let world = World::both_moved();
        world.run(back(B2, END, "other"));
        world.run(back(B2, START, why));
        world.holds(Some(A2), Some(B2));
        assert!(world.record(TWO).held_before(B));
        assert!(world.record(TWO).runs_in(&B2[..8]));
    }
    // Resumed in the tab after the original was.
    let world = World::both_moved();
    world.run(front(TWO, B, START, "resume"));
    world.run(front(TWO, B2, START, "resume"));
    world.holds(Some(A2), Some(B2));
    world.run(back(B2, START, "resume"));
    world.holds(Some(A2), Some(B2));
    assert!(world.record(TWO).runs_in(&B2[..8]));
}

/// The first event of the copy was given to nobody, or never came.
#[test]
fn a_copy_woken_later_is_not_a_move() {
    let world = World::new();
    world.job(
        B2,
        json!({"movedFromSessionId": B, "createdAt": iso(now() - 10 * 60_000)}),
    );
    let mut long = world.record(TWO);
    long.at -= 20 * 60_000;
    record::write(&world.state(), TWO, &long).unwrap();
    world.run(back(B2, START, "fork"));
    world.holds(Some(A), Some(B));
    world.moved(B, B2);
    for why in ["resume", "compact"] {
        world.run(back(B2, START, why));
        world.holds(Some(A), Some(B));
    }
}

/// Versions before 0.2.2 may have written the session of another tab, or of another project.
#[test]
fn a_background_event_does_not_make_a_session_the_tabs_own() {
    let old = json!({"version": 1, "sessionId": B2, "transcriptPath": null, "cwd": "C:\\other",
        "event": "SessionStart", "source": "fork", "at": 5});
    let mut cleared = back(NEXT, START, "clear");
    cleared.job = Some(&B2[..8]);
    let woken = ["resume", "compact", "fork"].map(|why| vec![back(B2, START, why)]);
    for events in woken
        .into_iter()
        .chain([vec![back(B2, START, "resume"), cleared]])
    {
        let world = World::new();
        std::fs::write(record::path(&world.state(), ONE).unwrap(), old.to_string()).unwrap();
        let last = events.last().unwrap().session;
        for event in events {
            world.run(event);
        }
        world.holds(Some(last), Some(B));
        assert!(!world.record(ONE).own);
        // Run in the tab, it is.
        world.run(front(ONE, last, START, "resume"));
        assert!(world.record(ONE).own);
    }
}

#[test]
fn a_session_left_long_ago_is_not_the_tabs_any_more() {
    let world = World::new();
    world.run(front(TWO, B, END, LEFT));
    let mut left = world.record(TWO);
    left.at -= 10 * 60_000;
    record::write(&world.state(), TWO, &left).unwrap();
    world.moved(B, B2);
    world.run(back(B2, START, "fork"));
    world.holds(Some(A), None);
}

#[test]
fn the_service_was_started_from_a_tab_since_closed() {
    let world = World::new();
    record::remove(&world.state(), ONE).unwrap();
    events::remove(&world.state(), ONE).unwrap();
    world.moved(B, B2);
    world.run(front(TWO, B, END, LEFT));
    world.run(back(B2, START, "fork"));
    world.run(back(B2, "Stop", ""));
    assert!(world.record(TWO).holds(B2));
    assert!(record::read(&world.state(), ONE).is_none());
    assert!(world.lines(ONE).is_empty(), "written for a closed tab");
}

/// The hook of the tab's own plugin runs, installed in the state folder of its application.
#[test]
fn the_service_was_started_from_another_state_folder_or_outside() {
    let world = World::new();
    let theirs = tempfile::tempdir().unwrap();
    for told in [Some(theirs.path()), None] {
        world.run(front(TWO, B, START, "resume"));
        world.moved(B, B2);
        world.run_installed(&world.state(), told, back(B2, START, "fork"));
        world.holds(Some(A), Some(B2));
        assert_eq!(std::fs::read_dir(theirs.path()).unwrap().count(), 0);
    }
}

/// The hook in Claude's settings, installed by an instance with another state folder.
#[test]
fn a_hook_installed_by_another_instance() {
    let end = front(TWO, B, END, LEFT);
    let copy = back(B2, START, "fork");
    let world = World::new();
    let other = tempfile::tempdir().unwrap();
    world.moved(B, B2);
    for fired in [end, copy, back(B2, "Stop", "")] {
        world.run_installed(other.path(), Some(&world.state()), fired);
    }
    world.holds(Some(A), Some(B2));
    assert_eq!(world.lines(TWO), [B, B, B2, B2]);
    assert!(record::read_all(other.path()).is_empty());

    // Its own tabs come first, and one event is never given in both folders.
    for theirs in [vec![TWO], vec![ONE, TWO]] {
        let world = World::new();
        let other = tempfile::tempdir().unwrap();
        for tab in &theirs {
            record::write(other.path(), tab, &world.record(TWO)).unwrap();
        }
        world.moved(B, B2);
        world.run_installed(other.path(), Some(&world.state()), copy);
        world.holds(Some(A), Some(B));
        let taken = record::read(other.path(), TWO).unwrap().holds(B2);
        assert_eq!(taken, theirs.len() == 1);
    }

    // Neither folder of a relative or missing path is made up.
    let world = World::new();
    world.moved(B, B2);
    for told in ["state", "C:\\no such folder"] {
        world.run_installed(other.path(), Some(Path::new(told)), copy);
    }
    world.holds(Some(A), Some(B));
}

#[test]
fn without_the_job_folder_the_file_of_the_process_tells() {
    let world = World::new();
    world.moved(B, B2);
    let copy = back(B2, START, "fork");
    let run = |file| world.run_in_process(4711, file, copy);
    run(json!({"pid": 4711, "sessionId": B2, "kind": "bg", "jobId": &B2[..8]}));
    world.holds(Some(A), Some(B2));
    // Neither sign: taken for a session in the terminal, as before. `/branch` is one.
    run(json!({"pid": 4711, "sessionId": B2, "kind": "interactive"}));
    world.holds(Some(B2), Some(B2));
}

/// After a crash the file stays, and another process may get the PID.
#[test]
fn the_file_of_another_process_with_the_same_pid_says_nothing() {
    let me = std::process::id();
    for start in [json!("5"), json!(5), Value::Null] {
        let world = World::new();
        let file = json!({"pid": me, "sessionId": SPARE, "kind": "bg", "jobId": &SPARE[..8],
            "procStart": start});
        world.run_in_process(me, file, front(TWO, NEXT, START, "startup"));
        world.holds(Some(A), Some(NEXT));
    }
    // The very process, before the file names its next session.
    let find = |created| {
        let world = World::new();
        let file = json!({"pid": 7, "sessionId": B2, "kind": "bg", "jobId": &B2[..8],
            "procStart": "133000000000000000"});
        std::fs::write(world.claude().join("sessions/7.json"), file.to_string()).unwrap();
        background::job_dir_of(&world.claude(), 7, NEXT, |_| created)
            .map(|dir| dir.file_name().unwrap().to_owned())
    };
    assert_eq!(find(Some(Some(133_000_000_000_000_000))).unwrap(), B2[..8]);
    assert_eq!(find(Some(Some(5))), None);
    assert_eq!((find(Some(None)), find(None)), (None, None));
}

#[test]
fn claude_p_inside_a_background_session_says_nothing() {
    let world = World::both_moved();
    let mut fired = back(NEXT, START, "clear");
    fired.job = Some(&B2[..8]);
    let mut command = world.command(fired);
    command.env("CLAUDE_CODE_ENTRYPOINT", "sdk-cli");
    world.finish(command.spawn().unwrap(), fired);
    world.holds(Some(A2), Some(B2));
}

/// The shape Claude Code 2.1.358 wrote. `scripts/e2e/real-claude-background.mjs` checks it
/// against the installed one.
#[test]
fn the_shape_of_the_state_file() {
    let dir = tempfile::tempdir().unwrap();
    let read = |content: &str| {
        std::fs::write(dir.path().join("state.json"), content).unwrap();
        background::job(dir.path())
    };
    let session_id = "cccccccc-3333-4333-8333-333333333333".to_string();
    let moved = read(include_str!("fixtures/jobs/moved.json"));
    assert_eq!(
        moved,
        Some(Job {
            session_id: session_id.clone(),
            moved_from: Some(A.into()),
            created_at: Some(1_798_543_750_974),
        })
    );
    let fork = read(include_str!("fixtures/jobs/fork.json"));
    assert_eq!(
        fork,
        Some(Job {
            session_id,
            moved_from: None,
            created_at: fork.as_ref().unwrap().created_at,
        })
    );
    assert!(fork.unwrap().created_at.is_some());
    // The end of a leap day, and what is no such time.
    for (time, ms) in [
        ("1970-01-01T00:00:00.000Z", Some(0)),
        ("2028-02-29T23:59:59.999Z", Some(1_835_481_599_999)),
        ("2028-03-01T00:00:00.000Z", Some(1_835_481_600_000)),
        ("2028-13-01T00:00:00.000Z", None),
        ("2028-03-01T00:00:00.000+02", None),
        ("2028-03-01", None),
    ] {
        let state = json!({"sessionId": A, "createdAt": time}).to_string();
        assert_eq!(read(&state).unwrap().created_at, ms, "{time}");
    }
}

#[test]
fn the_live_background_sessions() {
    let dir = tempfile::tempdir().unwrap();
    let sessions = dir.path().join("sessions");
    assert!(background::live_here(dir.path()).sessions.is_empty());
    std::fs::create_dir_all(&sessions).unwrap();
    let me = std::process::id();
    let put = |name: &str, file: Value| {
        std::fs::write(sessions.join(name), file.to_string()).unwrap();
    };
    let live = |session: &str, job: Option<&str>, activity| LiveSession {
        session_id: session.into(),
        job_id: job.map(String::from),
        pid: me,
        activity,
    };
    put(
        "1.json",
        json!({"pid": me, "sessionId": A, "kind": "bg", "jobId": "ab12", "status": "busy"}),
    );
    put(
        "2.json",
        json!({"pid": me, "sessionId": B, "kind": "bg", "status": "new", "jobId": "..\\x"}),
    );
    put(
        "3.json",
        json!({"pid": me, "sessionId": NEXT, "kind": "interactive", "status": "idle"}),
    );
    put("4.json", json!({"pid": me, "sessionId": NEXT}));
    put("5.json", json!({"pid": me, "kind": "bg"}));
    // The PID is another process's now, or nobody's.
    put(
        "6.json",
        json!({"pid": me, "sessionId": NEXT, "kind": "bg", "procStart": "5"}),
    );
    put("7.json", json!({"pid": 3, "sessionId": NEXT, "kind": "bg"}));
    put(
        "8.json",
        json!({"pid": me, "sessionId": A2, "kind": "bg", "jobId": 7, "status": "idle"}),
    );
    std::fs::write(sessions.join("9.json"), "{").unwrap();
    std::fs::write(sessions.join("1.key"), "x").unwrap();
    let seen = background::live_here(dir.path());
    assert!(
        !seen.unread,
        "a file that names no process of this computer"
    );
    let mut found = seen.sessions;
    found.sort_by(|a, b| a.session_id.cmp(&b.session_id));
    assert_eq!(
        found,
        [
            live(A, Some("ab12"), Some(Activity::Busy)),
            live(B, None, None),
            live(A2, None, Some(Activity::Idle)),
        ]
    );
}

#[test]
fn a_waiting_session_says_what_it_waits_for() {
    let dir = tempfile::tempdir().unwrap();
    let sessions = dir.path().join("sessions");
    std::fs::create_dir_all(&sessions).unwrap();
    let me = std::process::id();
    let asks = |waiting: Value| {
        let file = json!({"pid": me, "sessionId": A, "kind": "bg", "status": "waiting", "waitingFor": waiting});
        std::fs::write(sessions.join("1.json"), file.to_string()).unwrap();
        background::live_here(dir.path()).sessions[0].activity
    };
    let waiting = |asks| Some(Activity::Waiting(asks));
    assert_eq!(asks(json!("permission prompt")), waiting(Asks::Permission));
    assert_eq!(asks(json!("input needed")), waiting(Asks::Input));
    assert_eq!(asks(json!("something new")), waiting(Asks::Other));
    assert_eq!(asks(Value::Null), waiting(Asks::Other));
}

#[test]
fn a_file_that_can_not_be_read_is_unknown_while_its_process_runs() {
    let dir = tempfile::tempdir().unwrap();
    let sessions = dir.path().join("sessions");
    std::fs::create_dir_all(&sessions).unwrap();
    let me = std::process::id();
    let file = sessions.join(format!("{me}.json"));
    // Half written.
    std::fs::write(&file, "{\"pid\": ").unwrap();
    let seen = background::live_here(dir.path());
    assert!(seen.unread && seen.sessions.is_empty());
    std::fs::write(
        &file,
        json!({"pid": me, "sessionId": A, "kind": "bg"}).to_string(),
    )
    .unwrap();
    let seen = background::live_here(dir.path());
    assert!(!seen.unread && seen.sessions.len() == 1);
    // A leftover of a process that is gone says nothing.
    std::fs::remove_file(&file).unwrap();
    std::fs::write(sessions.join("3.json"), "{").unwrap();
    assert!(!background::live_here(dir.path()).unread);
}

#[test]
fn the_process_that_handed_its_window_to_a_job() {
    let dir = tempfile::tempdir().unwrap();
    let sessions = dir.path().join("sessions");
    std::fs::create_dir_all(&sessions).unwrap();
    let me = std::process::id();
    let file = json!({"pid": me, "sessionId": A, "kind": "interactive", "parkedJobId": "ab12"});
    std::fs::write(sessions.join(format!("{me}.json")), file.to_string()).unwrap();
    assert_eq!(background::parked_here(dir.path(), "ab12"), [me]);
    assert!(background::parked_here(dir.path(), "cd34").is_empty());
}

#[test]
fn whether_a_session_was_in_the_background() {
    let world = World::both_moved();
    assert!(background::known(&world.claude(), &B2.to_uppercase()));
    assert!(!background::known(&world.claude(), B));
    assert!(!background::known(Path::new("nowhere"), B));
}

/// What 0.2.1 wrote is read, and it reads what is written now: it looks at these fields only.
#[test]
fn records_of_the_version_before_and_after() {
    let dir = tempfile::tempdir().unwrap();
    let file = record::path(dir.path(), ONE).unwrap();
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    let old = json!({"version": 1, "sessionId": A, "transcriptPath": null, "cwd": "C:\\work",
        "event": "SessionStart", "source": "startup", "at": 5});
    std::fs::write(&file, old.to_string()).unwrap();
    let read = record::read(dir.path(), ONE).unwrap();
    assert!(read.holds(A) && !read.own && read.job_id.is_none());

    let world = World::both_moved();
    let written = std::fs::read(record::path(&world.state(), TWO).unwrap()).unwrap();
    let written: Value = serde_json::from_slice(&written).unwrap();
    for (field, _) in old.as_object().unwrap() {
        assert!(written.get(field).is_some(), "{field}");
    }
    assert_eq!(written["version"], 1);
}

/// `cargo test -p dogear-claude --release --test background_sessions -- --ignored --nocapture`
#[test]
#[ignore = "measurement"]
fn measure_an_event_of_a_background_session() {
    for tabs in [2, 50, 200] {
        let world = World::both_moved();
        for i in 2..tabs {
            let tab = format!("{i:08x}-d9cb-469f-a165-70867728950e");
            let mut record = world.record(ONE);
            record.session_id = Some(format!("{i:08x}-1111-4111-8111-111111111111"));
            record.job_id = None;
            record::write(&world.state(), &tab, &record).unwrap();
        }
        for fired in [
            front(TWO, B2, "PostToolUse", ""),
            back(B2, "PostToolUse", ""),
            back(B2, START, "resume"),
        ] {
            let mut times: Vec<_> = (0..60)
                .map(|_| {
                    let begin = std::time::Instant::now();
                    world.run(fired);
                    begin.elapsed()
                })
                .collect();
            times.sort();
            println!(
                "{tabs} tabs, {} {}: median {:?}, p95 {:?}",
                if fired.tab.is_some() {
                    "in the tab"
                } else {
                    "in the background"
                },
                fired.event,
                times[30],
                times[56]
            );
        }
    }
}

#[test]
fn a_leftover_or_an_odd_file_does_not_stay_unknown() {
    let dir = tempfile::tempdir().unwrap();
    let sessions = dir.path().join("sessions");
    std::fs::create_dir_all(&sessions).unwrap();
    let me = std::process::id();
    let file = sessions.join(format!("{me}.json"));
    // Valid, and names no session.
    std::fs::write(&file, json!({"pid": me, "kind": "new"}).to_string()).unwrap();
    assert!(!background::live_here(dir.path()).unread);
    // Cut off and empty, long before the process that has the PID now began.
    for cut in ["", "{\"pid\": "] {
        std::fs::write(&file, cut).unwrap();
        assert!(background::live_here(dir.path()).unread, "just written");
        written_at(&file, UNIX_EPOCH + Duration::from_secs(1_000_000));
        assert!(!background::live_here(dir.path()).unread, "{cut:?}");
    }
    // A process whose start can not be told: only a file written just now.
    let hidden = |dir: &Path| background::live(dir, |_| Some(None)).unread;
    assert!(!hidden(dir.path()));
    written_at(&file, SystemTime::now());
    assert!(hidden(dir.path()));
}

fn written_at(file: &Path, at: SystemTime) {
    let file = std::fs::File::options().write(true).open(file).unwrap();
    file.set_modified(at).unwrap();
}

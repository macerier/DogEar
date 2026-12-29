//! The tabs whose Claude Code session runs as a background session: finding them, and the
//! two commands of Claude Code that are run for them, `attach` and `stop`.

use std::collections::HashMap;
use std::ffi::OsString;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use dogear_claude::ancestry::Processes;
use dogear_claude::background::{self, Activity, LiveSession, Seen};
use dogear_claude::options::EXECUTABLE;
use dogear_claude::record::{self, SessionRecord};
use dogear_claude::version::{find_claude, named_claude};
use dogear_core::model::{State, Tab};
use dogear_pty::args::{quote_program, resolve_program, Dialect};
use dogear_pty::job::Part;
use serde::Serialize;
use uuid::Uuid;

use crate::commands::{blocking, Answer, Store};
use crate::sessions;
use crate::state::Shared;

/// Longest `claude stop` may take, and then its session to be gone.
const STOP_COMMAND: Duration = Duration::from_secs(10);
const STOP_SETTLE: Duration = Duration::from_secs(5);

/// The background session of a tab, as the page is told of it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Background {
    pub job: String,
    pub activity: &'static str,
    /// As Claude Code says it.
    #[serde(skip)]
    pub said: Option<Activity>,
    /// The tab's terminal has a Claude Code in it, which shows that session.
    pub attached: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TabBackground {
    pub tab_id: String,
    pub background: Option<Background>,
    /// The session was not resumed: the tab asks what to do. Names the program that
    /// "Open it" runs.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ask: Option<String>,
}

/// The one of `live` that is the session of a tab: by its record, or by the session the tab
/// has saved.
pub fn of_tab<'a>(
    live: &'a [LiveSession],
    record: Option<&SessionRecord>,
    session: Option<&str>,
) -> Option<&'a LiveSession> {
    let held = |live: &&LiveSession| {
        record.is_some_and(|r| r.holds(&live.session_id))
            || session.is_some_and(|id| id.eq_ignore_ascii_case(&live.session_id))
    };
    let in_job = |live: &&LiveSession| {
        live.job_id
            .as_deref()
            .is_some_and(|job| record.is_some_and(|r| r.runs_in(job)))
    };
    live.iter().find(held).or_else(|| live.iter().find(in_job))
}

/// Whether a copy of the session `id` still depends on it: one that was moved from it, and
/// that runs or that a tab holds. `records` are those of the tabs.
pub fn copy_depends_on<'a>(
    claude_dir: &Path,
    id: &str,
    in_use: impl Fn(&str) -> bool,
    records: impl IntoIterator<Item = &'a SessionRecord>,
) -> bool {
    let needs = |copy: &str| !copy.eq_ignore_ascii_case(id) && in_use(copy);
    let jobs = std::fs::read_dir(claude_dir.join("jobs"));
    let moved = jobs.into_iter().flatten().flatten().any(|entry| {
        background::job(&entry.path()).is_some_and(|job| {
            job.moved_from
                .is_some_and(|from| from.eq_ignore_ascii_case(id))
                && needs(&job.session_id)
        })
    });
    moved
        || records
            .into_iter()
            .any(|r| r.held_before(id) && r.session_id.as_deref().is_some_and(needs))
}

/// One that says nothing new counts as at work, so that it is never stopped unasked.
/// `asking`: a dialog waits for the user, in the middle of something that is in progress.
pub fn activity(live: &LiveSession) -> &'static str {
    match live.activity {
        Some(Activity::Idle) => "waiting",
        Some(Activity::Waiting(_)) => "asking",
        _ => "working",
    }
}

/// Whether this command line is that of `claude attach <job>`, also run through `node` and
/// its script, a wrapper or a launcher.
pub fn attaches(line: &str, job: &str) -> bool {
    let mut words = vec![String::new()];
    let mut quoted = false;
    for c in line.chars() {
        match c {
            '"' => quoted = !quoted,
            c if c.is_whitespace() && !quoted => words.push(String::new()),
            c => words.last_mut().unwrap().push(c),
        }
    }
    words.retain(|word| !word.is_empty());
    words
        .windows(2)
        .any(|two| two[0] == "attach" && two[1].eq_ignore_ascii_case(job))
}

/// The processes of the tab's terminal that are its window on the background session `job`:
/// its `claude attach`, or the Claude Code that says it handed its window to that job. No
/// other one counts, whatever its name.
pub fn window(
    app: &Shared,
    tab_id: &str,
    record: Option<&SessionRecord>,
    job: &str,
    processes: &Processes,
) -> Vec<Part> {
    let look = |pid| processes.look_up(pid);
    let parked = background::parked(claude_dir(app, record), job, look);
    app.ptys.parts(tab_id, |pid, line| {
        parked.contains(&pid) || attaches(line, job)
    })
}

fn claude_dir<'a>(app: &'a Shared, record: Option<&'a SessionRecord>) -> &'a Path {
    record
        .and_then(|r| r.transcript_path.as_deref())
        .and_then(|path| background::claude_dir_of(Path::new(path)))
        .unwrap_or(&app.claude.dir)
}

/// What a look for the background session of a tab gave.
pub struct Lookup {
    pub found: Option<LiveSession>,
    /// Claude's files could not all be read, so `None` does not say that there is none.
    pub unread: bool,
}

/// The background session of the tab, when its session or the one recorded for it runs as
/// one now. A session of another project is never the tab's. `seen` keeps what was read of
/// Claude's folders.
fn find_in(
    app: &Shared,
    tab: &Tab,
    record: Option<&SessionRecord>,
    processes: &Processes,
    seen: &mut HashMap<PathBuf, Seen>,
) -> Lookup {
    let none = Lookup {
        found: None,
        unread: false,
    };
    let session = tab.claude_session_id.as_deref();
    if session.is_none() && record.is_none() {
        return none;
    }
    let dir = claude_dir(app, record);
    let live = seen
        .entry(dir.to_path_buf())
        .or_insert_with(|| background::live(dir, |pid| processes.look_up(pid)));
    // Without a job id there is nothing to attach to or to stop.
    let found = of_tab(&live.sessions, record, session)
        .filter(|found| found.job_id.is_some())
        .cloned();
    let unread = live.unread;
    let foreign = |_: &LiveSession| {
        let state = app.store.read(State::clone);
        app.foreign_folder(&state, tab, record).is_some()
    };
    Lookup {
        found: found.filter(|found| !foreign(found)),
        unread,
    }
}

pub fn look(
    app: &Shared,
    tab: &Tab,
    record: Option<&SessionRecord>,
    processes: &Processes,
) -> Lookup {
    find_in(app, tab, record, processes, &mut HashMap::new())
}

pub fn find(app: &Shared, tab: &Tab, record: Option<&SessionRecord>) -> Option<LiveSession> {
    look(app, tab, record, &Processes::default()).found
}

/// What was found for each tab out of `ids`.
fn of_tabs(app: &Shared, ids: &[Uuid], processes: &Processes) -> Vec<(Tab, Lookup)> {
    let mut seen = HashMap::new();
    ids.iter()
        .filter_map(|&id| {
            let tab = app.tab(id).filter(|tab| tab.file.is_none())?;
            let record = record::read(&app.state_dir, &id.to_string());
            let looked = find_in(app, &tab, record.as_ref(), processes, &mut seen);
            Some((tab, looked))
        })
        .collect()
}

/// The `claude` that attaches and stops for a tab, and the environment it gets: the program
/// of a profile set up with fields, else the one its command names, else the one on the
/// `PATH`. A launcher of the user's own is not used.
pub struct Program {
    pub name: String,
    pub env: Vec<(OsString, OsString)>,
}

fn variable<'a>(env: &'a [(OsString, OsString)], wanted: &str) -> Option<&'a std::ffi::OsStr> {
    env.iter()
        .find(|(name, _)| name.eq_ignore_ascii_case(wanted))
        .map(|(_, value)| value.as_os_str())
}

pub fn program(app: &Shared, tab: &Tab) -> Program {
    let settings = app.settings();
    let fields = sessions::fields_of(&settings, &tab.profile_id);
    let (command, env) = sessions::claude_program(&settings, &tab.profile_id).unwrap_or_default();
    let name = match fields {
        Some(fields) => Some(fields.executable.to_string()),
        None => named_claude(&command).map(|path| path.to_string_lossy().into_owned()),
    };
    Program {
        name: name
            .filter(|name| !name.trim().is_empty())
            .unwrap_or_else(|| EXECUTABLE.into()),
        env: app.ptys.environment(&env),
    }
}

/// What a terminal of the tab is given to run. The job id is plain, as
/// [`background::is_job_id`] has it.
pub fn attach_line(program: &Program, job: &str, dialect: Dialect) -> Option<String> {
    let quoted = quote_program(dialect, &program.name).ok()?;
    Some(format!("{quoted} attach {job}"))
}

fn file_of(program: &Program, cwd: &Path) -> Option<PathBuf> {
    let path = variable(&program.env, "PATH").unwrap_or_default();
    if program.name == EXECUTABLE {
        return find_claude(path);
    }
    let pathext = variable(&program.env, "PATHEXT");
    resolve_program(&program.name, path, pathext, Some(cwd), Dialect::Cmd).path
}

/// Runs `claude stop <job>`. Fails with what it said.
fn run_stop(program: &Program, job: &str, cwd: &Path) -> Result<(), String> {
    let file = file_of(program, cwd).ok_or_else(|| format!("{} was not found", program.name))?;
    let mut command = Command::new(file);
    command
        .args(["stop", job])
        .env_clear()
        .envs(program.env.iter().map(|(name, value)| (name, value)))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if cwd.is_dir() {
        command.current_dir(cwd);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = command.spawn().map_err(|e| e.to_string())?;
    let said = [
        child
            .stderr
            .take()
            .map(|p| Box::new(p) as Box<dyn Read + Send>),
        child
            .stdout
            .take()
            .map(|p| Box::new(p) as Box<dyn Read + Send>),
    ]
    .map(|pipe| {
        let (send, text) = std::sync::mpsc::channel();
        thread::spawn(move || {
            let mut bytes = Vec::new();
            if pipe.is_some_and(|p| p.take(4096).read_to_end(&mut bytes).is_ok()) {
                let _ = send.send(String::from_utf8_lossy(&bytes).into_owned());
            }
        });
        text
    });
    let started = Instant::now();
    loop {
        match child.try_wait().map_err(|e| e.to_string())? {
            Some(status) if status.success() => return Ok(()),
            Some(status) => {
                let line = said.iter().find_map(|text| {
                    let text = text.recv_timeout(Duration::from_secs(1)).ok()?;
                    text.lines()
                        .map(str::trim)
                        .find(|line| !line.is_empty())
                        .map(String::from)
                });
                return Err(line.unwrap_or_else(|| format!("it ended with {status}")));
            }
            None if started.elapsed() >= STOP_COMMAND => {
                let _ = child.kill();
                let _ = child.wait();
                let seconds = STOP_COMMAND.as_secs();
                return Err(format!("it did not answer within {seconds} seconds"));
            }
            None => thread::sleep(Duration::from_millis(20)),
        }
    }
}

/// Why a session was not stopped.
#[derive(Debug, PartialEq, Eq)]
pub struct NotStopped {
    why: String,
    /// `claude stop` itself failed.
    command: bool,
}

/// Stops the background session of a tab and waits until it is gone. Blocks at most
/// [`STOP_COMMAND`] and [`STOP_SETTLE`] together.
pub fn stop(app: &Shared, tab: &Tab, found: &LiveSession) -> Result<(), NotStopped> {
    let job = found.job_id.as_deref().unwrap_or_default();
    let record = record::read(&app.state_dir, &tab.id.to_string());
    let still = || after_stop(claude_dir(app, record.as_ref()), found);
    let program = program(app, tab);
    if let Err(why) = run_stop(&program, job, Path::new(&tab.cwd)) {
        // It may have ended by itself in the meantime.
        return match still() {
            After::Gone => Ok(()),
            _ => Err(NotStopped {
                why: format!("{} stop {job} failed: {why}.", program.name),
                command: true,
            }),
        };
    }
    let started = Instant::now();
    loop {
        let after = still();
        if after == After::Gone || started.elapsed() >= STOP_SETTLE {
            return match not_gone(&program.name, job, after) {
                Some(why) => Err(NotStopped {
                    why,
                    command: false,
                }),
                None => Ok(()),
            };
        }
        thread::sleep(Duration::from_millis(50));
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Listed {
    tab_id: Uuid,
    job: String,
    pub activity: &'static str,
    attached: bool,
    /// The names of the processes that are the window on it, one for each.
    window: Vec<String>,
}

/// The tabs out of `ids` that have a background session now, as the page lists them.
pub fn listed(app: &Shared, ids: &[Uuid]) -> Vec<Listed> {
    let processes = Processes::default();
    of_tabs(app, ids, &processes)
        .into_iter()
        .filter_map(|(tab, looked)| {
            let live = looked.found?;
            let job = live.job_id.clone().unwrap_or_default();
            let id = tab.id.to_string();
            let record = record::read(&app.state_dir, &id);
            let window: Vec<String> = window(app, &id, record.as_ref(), &job, &processes)
                .into_iter()
                .map(|part| part.name)
                .collect();
            Some(Listed {
                tab_id: tab.id,
                activity: activity(&live),
                attached: !window.is_empty(),
                window,
                job,
            })
        })
        .collect()
}

#[tauri::command]
pub async fn background_sessions(app: Store<'_>, tab_ids: Vec<Uuid>) -> Answer<Vec<Listed>> {
    let app = app.inner().clone();
    blocking(move || listed(&app, &tab_ids)).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Failed {
    tab_id: Uuid,
    error: String,
    /// `claude stop` itself failed, so the page names what may keep it from working.
    command: bool,
}

/// Stops the background sessions of these tabs, all at once, and tells which did not stop.
#[tauri::command]
pub async fn background_stop(app: Store<'_>, tab_ids: Vec<Uuid>) -> Answer<Vec<Failed>> {
    let app = app.inner().clone();
    blocking(move || stop_tabs(&app, &tab_ids)).await
}

fn stop_tabs(app: &Shared, tab_ids: &[Uuid]) -> Vec<Failed> {
    let mut jobs = std::collections::HashSet::new();
    let mut found = Vec::new();
    let mut failed = Vec::new();
    for (tab, looked) in of_tabs(app, tab_ids, &Processes::default()) {
        match looked.found {
            Some(live) => {
                if jobs.insert(live.job_id.clone()) {
                    found.push((tab, live));
                }
            }
            // Not to be taken for stopped.
            None if looked.unread => failed.push(Failed {
                tab_id: tab.id,
                error: UNREAD.into(),
                command: false,
            }),
            None => {}
        }
    }
    thread::scope(|scope| {
        let stops: Vec<_> = found
            .iter()
            .map(|(tab, live)| (tab.id, scope.spawn(|| stop(app, tab, live))))
            .collect();
        failed.extend(stops.into_iter().filter_map(|(tab_id, running)| {
            let NotStopped { why, command } = running
                .join()
                .unwrap_or_else(|_| {
                    Err(NotStopped {
                        why: "it failed".into(),
                        command: false,
                    })
                })
                .err()?;
            Some(Failed {
                tab_id,
                error: why,
                command,
            })
        }));
    });
    failed
}

const UNREAD: &str = "Claude Code's files about its background sessions could not be read, so it \
                      is not known whether the session still runs.";

/// What a look after `claude stop` says of the session.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum After {
    Gone,
    Runs,
    Unknown,
}

/// A file that cannot be read is not proof that the session is gone, as long as its own
/// process is there.
fn after_stop(claude_dir: &Path, found: &LiveSession) -> After {
    let processes = Processes::default();
    let seen = background::live(claude_dir, |pid| processes.look_up(pid));
    if seen.sessions.iter().any(|live| live.job_id == found.job_id) {
        After::Runs
    } else if seen.unread && processes.look_up(found.pid).is_some() {
        After::Unknown
    } else {
        After::Gone
    }
}

/// Why a stop that `claude stop` reported as done did not count.
fn not_gone(program: &str, job: &str, after: After) -> Option<String> {
    let run = format!("{program} stop {job} was run, but");
    match after {
        After::Gone => None,
        After::Runs => {
            let seconds = STOP_SETTLE.as_secs();
            Some(format!(
                "{run} the session still runs after {seconds} seconds."
            ))
        }
        After::Unknown => Some(format!(
            "{run} Claude Code's files about its background sessions could not be read, so it \
             is not known whether the session still runs."
        )),
    }
}

/// The next start of the tab's terminal runs `claude attach`, when its session still runs as
/// a background session then, and the usual resume when it does not.
#[tauri::command]
pub async fn background_attach(app: Store<'_>, tab_id: Uuid) -> Answer<()> {
    crate::state::lock(&app.attaching).insert(tab_id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use dogear_claude::background::Asks;

    use super::*;

    #[test]
    fn a_session_that_says_nothing_known_counts_as_at_work() {
        let live = |activity| LiveSession {
            session_id: String::new(),
            job_id: None,
            pid: 1,
            activity,
        };
        assert_eq!(activity(&live(Some(Activity::Idle))), "waiting");
        assert_eq!(activity(&live(Some(Activity::Busy))), "working");
        assert_eq!(
            activity(&live(Some(Activity::Waiting(Asks::Permission)))),
            "asking"
        );
        assert_eq!(activity(&live(None)), "working");
    }

    #[test]
    fn a_stop_counts_unless_the_job_is_listed_or_its_own_process_may_be() {
        let dir = tempfile::tempdir().unwrap();
        let sessions = dir.path().join("sessions");
        std::fs::create_dir_all(&sessions).unwrap();
        let me = std::process::id();
        let found = |pid| LiveSession {
            session_id: "a".into(),
            job_id: Some("ab12".into()),
            pid,
            activity: None,
        };
        // No process has this one: they are multiples of four.
        let gone = found(u32::MAX - 2);
        let file = sessions.join(format!("{me}.json"));
        let listed =
            serde_json::json!({"pid": me, "sessionId": "a", "kind": "bg", "jobId": "ab12"});
        std::fs::write(&file, listed.to_string()).unwrap();
        assert_eq!(after_stop(dir.path(), &found(me)), After::Runs);
        std::fs::write(&file, "{").unwrap();
        assert_eq!(after_stop(dir.path(), &found(me)), After::Unknown);
        assert_eq!(after_stop(dir.path(), &gone), After::Gone);
        std::fs::remove_file(&file).unwrap();
        assert_eq!(after_stop(dir.path(), &found(me)), After::Gone);

        let why = |after| not_gone("claude", "ab12", after);
        assert_eq!(why(After::Gone), None);
        assert_eq!(
            why(After::Runs).unwrap(),
            "claude stop ab12 was run, but the session still runs after 5 seconds."
        );
        assert_eq!(
            why(After::Unknown).unwrap(),
            "claude stop ab12 was run, but Claude Code's files about its background sessions \
             could not be read, so it is not known whether the session still runs."
        );
    }

    #[test]
    fn the_attach_line_quotes_the_program() {
        let program = |name: &str| Program {
            name: name.into(),
            env: Vec::new(),
        };
        let line = |name, dialect| attach_line(&program(name), "1a2b3c4d", dialect).unwrap();
        assert_eq!(line("claude", Dialect::Cmd), "claude attach 1a2b3c4d");
        let spaced = line(r"C:\a b\claude.exe", Dialect::Pwsh);
        assert!(
            spaced.starts_with('&') && spaced.ends_with(" attach 1a2b3c4d"),
            "{spaced}"
        );
    }

    #[test]
    fn a_session_stays_while_its_copy_runs_or_a_tab_holds_it() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let (old, copy) = (
            "11111111-2222-3333-4444-555555555555",
            "99999999-2222-3333-4444-555555555555",
        );
        let record: SessionRecord = serde_json::from_value(serde_json::json!({
            "version": 1, "sessionId": copy, "previousSessionId": old,
            "transcriptPath": null, "cwd": "", "event": "SessionStart", "source": "fork", "at": 1,
        }))
        .unwrap();
        let used = |id: &str| id == copy;
        // By the record of a tab.
        assert!(copy_depends_on(root, old, used, [&record]));
        assert!(!copy_depends_on(root, copy, used, [&record]));
        // A stopped copy that no tab holds, with no transcript of its own, keeps nothing.
        assert!(!copy_depends_on(root, old, |_| false, [&record]));
        // By the job alone.
        let job = root.join("jobs").join("99999999");
        std::fs::create_dir_all(&job).unwrap();
        let state = serde_json::json!({ "sessionId": copy, "movedFromSessionId": old });
        std::fs::write(job.join("state.json"), state.to_string()).unwrap();
        assert!(copy_depends_on(root, old, used, []));
        assert!(!copy_depends_on(root, old, |_| false, []));
    }

    #[test]
    fn only_the_attach_of_the_job_is_the_window_on_it() {
        for line in [
            "claude attach 1a2b3c4d",
            r#""C:\a b\claude.exe" attach 1a2b3c4d"#,
            r#""C:\Program Files\nodejs\node.exe" "C:\x\cli.js" attach 1A2B3C4D"#,
            r#"cmd.exe /d /s /c ""C:\x y\claude.cmd" attach 1a2b3c4d""#,
        ] {
            let found = attaches(line, "1a2b3c4d");
            // The `cmd` of the last one only runs the program that is found by itself.
            assert!(found || line.starts_with("cmd.exe"), "{line}");
        }
        for line in [
            "node server.js",
            r#""C:\Program Files\nodejs\node.exe""#,
            "claude",
            "claude --resume 1a2b3c4d",
            "claude attach 99999999",
            "claude stop 1a2b3c4d",
            "git commit -m \"attach 1a2b3c4d\"",
        ] {
            assert!(!attaches(line, "1a2b3c4d"), "{line}");
        }
    }
}

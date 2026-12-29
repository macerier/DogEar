//! Claude Code runs this on the events of every session. It must never print, fail or
//! wait: outside a tab of the application it does nothing.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use dogear_claude::background::{self, CLAUDE_PID, JOB_DIR};
use dogear_claude::events::{self, Event, Line};
use dogear_claude::owner::{self, Background, Found, Move};
use dogear_claude::{ancestry, launch::is_uuid, record};
use serde_json::Value;

/// A tool's answer can be large, and a lost event leaves a wrong state behind.
const STDIN_LIMIT: u64 = 32 << 20;

fn main() {
    // Silent and successful, whatever goes wrong.
    std::panic::set_hook(Box::new(|_| std::process::exit(0)));
    let _ = run();
}

fn run() -> Option<()> {
    let started = SystemTime::now().duration_since(UNIX_EPOCH).ok()?;
    let started = started.as_millis() as u64;
    // The application's plugin says so; the hook in Claude's settings does not.
    let plugin = std::env::args_os().nth(1).is_some_and(|a| a == "--plugin");
    // `claude -p` or the SDK started from inside a tab inherits its variables.
    if std::env::var("CLAUDE_CODE_ENTRYPOINT").is_ok_and(|e| e.starts_with("sdk")) {
        return None;
    }
    let job = std::env::var_os(JOB_DIR)
        .map(PathBuf::from)
        .filter(|dir| dir.is_absolute());
    let place = match job {
        Some(job) => Place::Background(job),
        None => Place::Tab(tab()?),
    };
    let states = match &place {
        Place::Background(_) => background_states(),
        Place::Tab(_) => told_state().into_iter().collect(),
    };
    let state = states.first()?;

    let mut input = Vec::new();
    std::io::stdin()
        .take(STDIN_LIMIT + 1)
        .read_to_end(&mut input)
        .ok()?;
    if input.len() as u64 > STDIN_LIMIT {
        return None;
    }
    #[cfg(debug_assertions)]
    if std::env::var_os("DOGEAR_HOOK_TEST_PANIC").is_some() {
        panic!("asked by a test");
    }
    let line = events::line(&input, started, plugin)?;
    // Only a start or an end changes which session the tab has, and only the events of
    // that session count. So only they pay for looking at the parent processes.
    let turning = matches!(line.event, Event::Start { .. } | Event::End { .. });
    let payload = match turning {
        true => serde_json::from_slice(&input).ok()?,
        false => Value::Null,
    };
    let tab = match place {
        Place::Background(job) => return background(&states, &job, &payload, &line),
        Place::Tab(tab) => tab,
    };
    if turning {
        if let Some(job) = job_of_the_process(&payload, &line.session) {
            return background(&background_states(), &job, &payload, &line);
        }
        // An editor started from the tab has its variables too.
        let app = std::env::var("DOGEAR_PID")
            .ok()
            .and_then(|pid| pid.parse().ok());
        if app.is_some_and(|app| !ancestry::started_by_the_tab(app)) {
            return None;
        }
        let _lock = record::lock(state);
        // Read last: looking at the processes takes time, in which a later hook may write.
        let current = record::read(state, &tab);
        if let Some(next) = record::next(&payload, current.as_ref(), started, None) {
            // Before the line, so that the record is there when the line is read.
            let _ = record::write(state, &tab, &next);
        }
    }
    events::append(state, &tab, &line).ok()
}

/// Where the session of the hook runs.
enum Place {
    /// In the terminal of the tab with this id.
    Tab(String),
    /// In the background, with the folder of its job. The variables of the application are
    /// then those of the tab that happened to start Claude Code's background service.
    Background(PathBuf),
}

fn tab() -> Option<String> {
    std::env::var("DOGEAR_TAB_ID")
        .ok()
        .filter(|tab| is_uuid(tab))
}

fn told_state() -> Option<PathBuf> {
    let state = PathBuf::from(std::env::var_os("DOGEAR_STATE_DIR")?);
    (state.is_absolute() && state.is_dir()).then_some(state)
}

/// The state folder this program was installed in. A background session keeps the plugin of
/// its own tab, so this holds whoever started the service.
fn own_state() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let hook = exe.parent().filter(|dir| dir.ends_with("hook"))?;
    let state = hook.parent()?;
    state
        .join(record::SESSIONS_DIR)
        .is_dir()
        .then(|| state.to_path_buf())
}

/// Where to look for the tab of a background session, in this order. The hook in Claude's
/// settings is installed by one instance and also runs for the tabs of another one.
fn background_states() -> Vec<PathBuf> {
    let own = own_state();
    let told = told_state().filter(|told| own.as_ref() != Some(told));
    own.into_iter().chain(told).collect()
}

/// For a Claude Code that does not set `CLAUDE_JOB_DIR`.
fn job_of_the_process(payload: &Value, session: &str) -> Option<PathBuf> {
    let pid = std::env::var(CLAUDE_PID).ok()?.parse().ok()?;
    let transcript = PathBuf::from(payload["transcript_path"].as_str()?);
    background::job_dir_here(background::claude_dir_of(&transcript)?, pid, session)
}

/// Gives the event to the tab whose conversation it is, or to none.
fn background(states: &[PathBuf], job: &Path, payload: &Value, line: &Line) -> Option<()> {
    let job_id = job
        .file_name()?
        .to_str()
        .filter(|id| background::is_job_id(id))?;
    let turning = !payload.is_null();
    let starts = matches!(line.event, Event::Start { .. });
    let event = Background {
        session_id: &line.session,
        job_id,
        start: starts.then(|| payload["source"].as_str().unwrap_or_default()),
        ends: matches!(line.event, Event::End { .. }),
        at: line.at,
    };
    let moved = || {
        let job = background::job(job)?;
        let this = job.session_id.eq_ignore_ascii_case(&line.session);
        let (from, at) = (job.moved_from?, job.created_at?);
        this.then_some(Move { from, at })
    };
    for state in states {
        let _lock = turning.then(|| record::lock(state));
        let records = record::read_all(state);
        let tab = match owner::find(&records, &event, moved) {
            Found::One(tab) => tab,
            Found::Several => return None,
            Found::None => continue,
        };
        if turning {
            let current = records.iter().find(|(id, _)| id == tab).map(|(_, r)| r);
            if let Some(next) = record::next(payload, current, line.at, Some(job_id)) {
                let _ = record::write(state, tab, &next);
            }
        }
        return events::append(state, tab, line).ok();
    }
    None
}

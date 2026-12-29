//! `<state dir>\sessions\<tab id>.json`: what the hook last said about a tab.

use std::fs::{self, File, TryLockError};
use std::io;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::{Duration, Instant};

use dogear_core::{write_atomic, RetryPolicy};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::launch::is_uuid;

pub const SESSIONS_DIR: &str = "sessions";
const VERSION: u32 = 1;
/// Longer than a hook is allowed to run. A record further ahead than this
/// means that the clock was set back, not that the hook was held up.
const HELD_UP_MS: u64 = 10_000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionRecord {
    pub version: u32,
    /// `None` once the user left Claude at its prompt.
    pub session_id: Option<String>,
    pub transcript_path: Option<String>,
    pub cwd: String,
    pub event: String,
    pub source: Option<String>,
    /// When the hook started, in Unix milliseconds.
    pub at: u64,
    /// The background job of Claude Code that runs the session.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub job_id: Option<String>,
    /// The session the tab had when it was left or moved to the background. A move makes
    /// a copy with another id, which writes no transcript before its first turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub previous_session_id: Option<String>,
    /// When that session last started in the tab, once the tab was left.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub previous_at: Option<u64>,
    /// The session, or the one it goes on from, was run in the tab's terminal. Versions before
    /// 0.2.2 do not say so and may have written the background session of another tab here.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub own: bool,
}

fn is(held: &Option<String>, id: &str) -> bool {
    held.as_deref().is_some_and(|h| h.eq_ignore_ascii_case(id))
}

impl SessionRecord {
    pub fn holds(&self, session_id: &str) -> bool {
        is(&self.session_id, session_id)
    }

    pub fn held_before(&self, session_id: &str) -> bool {
        is(&self.previous_session_id, session_id)
    }

    /// The tab's session runs in this background job.
    pub fn runs_in(&self, job_id: &str) -> bool {
        self.session_id.is_some() && is(&self.job_id, job_id)
    }

    /// Whether the hook wrote this after a launch at `launched_at` (Unix
    /// milliseconds), which means Claude did run a session since then.
    pub fn written_since(&self, launched_at: u64) -> bool {
        self.at >= launched_at
    }
}

/// The record that follows `current` after a hook event, or `None` to leave it.
/// `now_ms` is when the hook started: one that was held up must not undo what
/// a later one wrote. `job_id` is the background job the event comes from.
pub fn next(
    payload: &Value,
    current: Option<&SessionRecord>,
    now_ms: u64,
    job_id: Option<&str>,
) -> Option<SessionRecord> {
    let text = |key: &str| payload.get(key).and_then(Value::as_str);
    let id = text("session_id").filter(|id| is_uuid(id))?;
    let event = text("hook_event_name")?;
    let same = current.is_some_and(|c| c.holds(id));
    // The copy of a session just moved to the background. Its hook and the one of the
    // session's end run at the same time, in two programs: either may be the later one.
    let moved = current
        .filter(|c| event == "SessionStart" && !same && job_id.is_some_and(|j| !c.runs_in(j)));
    if moved.is_none() && current.is_some_and(|c| c.at > now_ms && c.at - now_ms <= HELD_UP_MS) {
        return None;
    }
    let held = |c: &SessionRecord| c.session_id.clone();
    // What happens in the background proves nothing new about whose the session is.
    let own = job_id.is_none() || current.is_some_and(|c| c.own);
    let (session_id, transcript_path, source, job_id, previous) = match event {
        "SessionStart" => {
            let previous = match moved {
                Some(from) => held(from).or_else(|| from.previous_session_id.clone()),
                None => current
                    .filter(|_| same && job_id.is_some())
                    .and_then(|c| c.previous_session_id.clone()),
            };
            let transcript = text("transcript_path");
            (Some(id), transcript, text("source"), job_id, previous)
        }
        // Any other reason may be a crash or a closed window: keep the id.
        "SessionEnd" if same && text("reason") == Some("prompt_input_exit") => {
            (None, None, None, None, current.and_then(held))
        }
        _ => return None,
    };
    Some(SessionRecord {
        version: VERSION,
        session_id: session_id.map(String::from),
        transcript_path: transcript_path.map(String::from),
        cwd: text("cwd").unwrap_or_default().to_string(),
        event: event.to_string(),
        source: source.map(String::from),
        at: moved.map_or(now_ms, |from| from.at.max(now_ms)),
        job_id: job_id.map(String::from),
        previous_session_id: previous,
        previous_at: current.filter(|_| event == "SessionEnd").map(|c| c.at),
        own,
    })
}

/// `None` when the tab id is not a UUID, so it can never name another folder.
pub fn path(state_dir: &Path, tab_id: &str) -> Option<PathBuf> {
    is_uuid(tab_id).then(|| state_dir.join(SESSIONS_DIR).join(format!("{tab_id}.json")))
}

fn parse(bytes: &[u8]) -> Option<SessionRecord> {
    serde_json::from_slice::<SessionRecord>(bytes)
        .ok()
        .filter(|r| r.version == VERSION)
}

/// A missing, broken or newer file reads as nothing.
pub fn read(state_dir: &Path, tab_id: &str) -> Option<SessionRecord> {
    parse(&fs::read(path(state_dir, tab_id)?).ok()?)
}

/// The records of all tabs, by tab id.
pub fn read_all(state_dir: &Path) -> Vec<(String, SessionRecord)> {
    fs::read_dir(state_dir.join(SESSIONS_DIR))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            let tab = name.strip_suffix(".json").filter(|tab| is_uuid(tab))?;
            Some((tab.to_string(), parse(&read_patiently(&entry.path())?)?))
        })
        .collect()
}

/// A file that is being replaced can not be opened for a moment.
fn read_patiently(path: &Path) -> Option<Vec<u8>> {
    for _ in 0..3 {
        match fs::read(path) {
            Ok(bytes) => return Some(bytes),
            Err(error) if error.kind() == io::ErrorKind::NotFound => return None,
            Err(_) => thread::sleep(Duration::from_millis(5)),
        }
    }
    None
}

const LOCK_FILE: &str = "records.lock";
/// Longest a hook waits for another one. Without the lock it goes on all the same.
const LOCK_WAIT: Duration = Duration::from_secs(1);

/// Held while a record is read, changed and written: the end of a session and the start
/// of its copy in the background come from two programs at once.
pub fn lock(state_dir: &Path) -> Option<File> {
    let dir = state_dir.join(SESSIONS_DIR);
    fs::create_dir_all(&dir).ok()?;
    let file = File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join(LOCK_FILE))
        .ok()?;
    let started = Instant::now();
    loop {
        match file.try_lock() {
            Ok(()) => return Some(file),
            Err(TryLockError::WouldBlock) if started.elapsed() < LOCK_WAIT => {
                thread::sleep(Duration::from_millis(5));
            }
            Err(_) => return None,
        }
    }
}

pub fn write(state_dir: &Path, tab_id: &str, record: &SessionRecord) -> io::Result<()> {
    let target = path(state_dir, tab_id).ok_or(io::ErrorKind::InvalidInput)?;
    let bytes = serde_json::to_vec(record)?;
    write_atomic(&target, &bytes, &RetryPolicy::default())
}

pub fn remove(state_dir: &Path, tab_id: &str) -> io::Result<()> {
    let target = path(state_dir, tab_id).ok_or(io::ErrorKind::InvalidInput)?;
    match fs::remove_file(target) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

//! `<state dir>\sessions\<tab id>.json`: what the hook last said about a tab.

use std::io;
use std::path::{Path, PathBuf};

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
}

impl SessionRecord {
    /// Whether the hook wrote this after a launch at `launched_at` (Unix
    /// milliseconds), which means Claude did run a session since then.
    pub fn written_since(&self, launched_at: u64) -> bool {
        self.at >= launched_at
    }
}

/// The record that follows `current` after a hook event, or `None` to leave it.
/// `now_ms` is when the hook started: one that was held up must not undo what
/// a later one wrote.
pub fn next(
    payload: &Value,
    current: Option<&SessionRecord>,
    now_ms: u64,
) -> Option<SessionRecord> {
    let text = |key: &str| payload.get(key).and_then(Value::as_str);
    let id = text("session_id").filter(|id| is_uuid(id))?;
    let event = text("hook_event_name")?;
    if current.is_some_and(|c| c.at > now_ms && c.at - now_ms <= HELD_UP_MS) {
        return None;
    }
    let (session_id, transcript_path, source) = match event {
        "SessionStart" => (Some(id), text("transcript_path"), text("source")),
        "SessionEnd" => {
            // Any other reason may be a crash or a closed window: keep the id.
            let same = current
                .and_then(|c| c.session_id.as_deref())
                .is_some_and(|c| c.eq_ignore_ascii_case(id));
            if text("reason") != Some("prompt_input_exit") || !same {
                return None;
            }
            (None, None, None)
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
        at: now_ms,
    })
}

/// `None` when the tab id is not a UUID, so it can never name another folder.
pub fn path(state_dir: &Path, tab_id: &str) -> Option<PathBuf> {
    is_uuid(tab_id).then(|| state_dir.join(SESSIONS_DIR).join(format!("{tab_id}.json")))
}

/// A missing, broken or newer file reads as nothing.
pub fn read(state_dir: &Path, tab_id: &str) -> Option<SessionRecord> {
    let bytes = std::fs::read(path(state_dir, tab_id)?).ok()?;
    serde_json::from_slice::<SessionRecord>(&bytes)
        .ok()
        .filter(|r| r.version == VERSION)
}

pub fn write(state_dir: &Path, tab_id: &str, record: &SessionRecord) -> io::Result<()> {
    let target = path(state_dir, tab_id).ok_or(io::ErrorKind::InvalidInput)?;
    let bytes = serde_json::to_vec(record)?;
    write_atomic(&target, &bytes, &RetryPolicy::default())
}

pub fn remove(state_dir: &Path, tab_id: &str) -> io::Result<()> {
    let target = path(state_dir, tab_id).ok_or(io::ErrorKind::InvalidInput)?;
    match std::fs::remove_file(target) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

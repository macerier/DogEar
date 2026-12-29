//! What Claude Code writes about its background sessions: `jobs/<id>/state.json`, read only
//! here, and `sessions/<pid>.json`, one for each running session. Neither is documented, so a
//! file or a field that is missing or different says nothing and is never made up for.

use std::fs;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::Duration;

use serde_json::Value;

#[cfg(windows)]
use crate::ancestry::Processes;
use crate::launch::is_uuid;
use crate::session_files::{self, Process};

/// The folder of the job a session runs in. Set for the hooks of background sessions only.
pub const JOB_DIR: &str = "CLAUDE_JOB_DIR";
/// The process a hook works for, which names its file in `sessions`.
pub const CLAUDE_PID: &str = "CLAUDE_PID";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Job {
    pub session_id: String,
    /// The session this one is the continued copy of. Claude Code removes it at the end of the
    /// copy's first turn. A `/fork` and `--resume … --bg` do not have it: they are copies
    /// next to the original.
    pub moved_from: Option<String>,
    /// In Unix milliseconds. Stays the same when the job is stopped and woken.
    pub created_at: Option<u64>,
}

fn json(file: &Path) -> Option<Value> {
    serde_json::from_slice(&fs::read(file).ok()?).ok()
}

fn uuid(value: &Value) -> Option<String> {
    value.as_str().filter(|id| is_uuid(id)).map(String::from)
}

/// The Unix milliseconds of `2026-12-29T11:29:10.974Z`, the one form Claude Code writes.
fn millis(time: &str) -> Option<u64> {
    let shape = |(i, b): (usize, u8)| match i {
        4 | 7 => b == b'-',
        10 => b == b'T',
        13 | 16 => b == b':',
        19 => b == b'.',
        23 => b == b'Z',
        _ => b.is_ascii_digit(),
    };
    if time.len() != 24 || !time.bytes().enumerate().all(shape) {
        return None;
    }
    let part = |from: usize, to: usize| time[from..to].parse::<u64>().ok();
    let (year, month, day) = (part(0, 4)?, part(5, 7)?, part(8, 10)?);
    if year < 1970 || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    // Counted in years that begin in March, so that a leap day is the last one.
    let (y, m) = match month {
        1 | 2 => (year - 1, month + 9),
        _ => (year, month - 3),
    };
    let days = 365 * y + y / 4 - y / 100 + y / 400 + (153 * m + 2) / 5 + day - 1 - 719_468;
    let seconds = ((days * 24 + part(11, 13)?) * 60 + part(14, 16)?) * 60 + part(17, 19)?;
    Some(seconds * 1000 + part(20, 23)?)
}

/// The job of the folder `jobs/<id>`.
pub fn job(dir: &Path) -> Option<Job> {
    let state = json(&dir.join("state.json"))?;
    Some(Job {
        session_id: uuid(&state["sessionId"])?,
        moved_from: uuid(&state["movedFromSessionId"]),
        created_at: state["createdAt"].as_str().and_then(millis),
    })
}

/// Whether the session was started or moved to the background, as far as the jobs that are
/// still there and the running sessions tell.
#[cfg(windows)]
pub fn known(claude_dir: &Path, session_id: &str) -> bool {
    let same = |id: &str| id.eq_ignore_ascii_case(session_id);
    let jobs = fs::read_dir(claude_dir.join("jobs"));
    jobs.into_iter()
        .flatten()
        .flatten()
        .any(|entry| job(&entry.path()).is_some_and(|job| same(&job.session_id)))
        || live_here(claude_dir)
            .sessions
            .iter()
            .any(|s| same(&s.session_id))
}

/// Claude's folder, from the transcript of one of its sessions.
pub fn claude_dir_of(transcript: &Path) -> Option<&Path> {
    let projects = transcript.parent()?.parent()?;
    projects
        .file_name()
        .filter(|name| name.eq_ignore_ascii_case("projects"))
        .and_then(|_| projects.parent())
}

/// The folder of the job that the Claude Code process `pid` runs, when its own file says that
/// it is one: for a version that does not set [`JOB_DIR`]. A crash leaves the file behind, so
/// it has to name the session of the event or the start of the process, which `look` tells.
pub fn job_dir_of(
    claude_dir: &Path,
    pid: u32,
    session_id: &str,
    look: impl Fn(u32) -> Process,
) -> Option<PathBuf> {
    let file = json(&claude_dir.join("sessions").join(format!("{pid}.json")))?;
    let job = file["jobId"].as_str().filter(|_| file["kind"] == "bg")?;
    let this_session = || {
        let id = file["sessionId"].as_str();
        id.is_some_and(|id| id.eq_ignore_ascii_case(session_id))
    };
    let this_process = || {
        let started = file["procStart"].as_str().and_then(|s| s.parse().ok());
        started.is_some_and(|started: u64| look(pid).flatten() == Some(started))
    };
    (is_job_id(job) && (this_session() || this_process()))
        .then(|| claude_dir.join("jobs").join(job))
}

/// [`job_dir_of`] with the processes of this computer.
#[cfg(windows)]
pub fn job_dir_here(claude_dir: &Path, pid: u32, session_id: &str) -> Option<PathBuf> {
    let processes = Processes::default();
    job_dir_of(claude_dir, pid, session_id, |pid| processes.look_up(pid))
}

/// One part of a path, and nothing that leads out of `jobs`.
pub fn is_job_id(id: &str) -> bool {
    let plain = |b: u8| b.is_ascii_alphanumeric() || b == b'-' || b == b'_';
    !id.is_empty() && id.len() <= 64 && id.bytes().all(plain)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Activity {
    Idle,
    Busy,
    /// A permission or another dialog waits for the user.
    Waiting(Asks),
}

/// What a session that waits says it waits for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Asks {
    Permission,
    /// The answer to a question, or to a plan.
    Input,
    Other,
}

/// A session that runs in the background now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LiveSession {
    pub session_id: String,
    /// What `claude attach` and `claude stop` take. Not always the start of the session id.
    pub job_id: Option<String>,
    pub pid: u32,
    /// `None` when the file does not say, or says something new.
    pub activity: Option<Activity>,
}

/// What one of Claude's folders says runs in the background.
#[derive(Debug, Clone, Default)]
pub struct Seen {
    pub sessions: Vec<LiveSession>,
    /// A file could not be read, so a session missing from `sessions` may still run.
    pub unread: bool,
}

/// How often a folder is read while a file in it cannot be, and the pause in between.
const READS: u32 = 4;
const BETWEEN_READS: Duration = Duration::from_millis(30);

/// The background sessions of one of Claude's folders whose process is still there. Only
/// reads files: nothing is started. `look` tells about a process, as for
/// [`session_files::running`].
pub fn live(claude_dir: &Path, look: impl Fn(u32) -> Process) -> Seen {
    let mut files = session_files::live(claude_dir, &look);
    for _ in 1..READS {
        if !files.unread {
            break;
        }
        thread::sleep(BETWEEN_READS);
        files = session_files::live(claude_dir, &look);
    }
    let sessions = files
        .found
        .into_iter()
        .filter(|(_, file)| file["kind"] == "bg")
        .map(|(live, file)| LiveSession {
            session_id: live.session_id,
            job_id: file["jobId"]
                .as_str()
                .filter(|id| is_job_id(id))
                .map(String::from),
            pid: live.pid,
            activity: match file["status"].as_str() {
                Some("idle") => Some(Activity::Idle),
                Some("busy") => Some(Activity::Busy),
                Some("waiting") => Some(Activity::Waiting(match file["waitingFor"].as_str() {
                    Some("permission prompt") => Asks::Permission,
                    Some("input needed") => Asks::Input,
                    _ => Asks::Other,
                })),
                _ => None,
            },
        })
        .collect();
    Seen {
        sessions,
        unread: files.unread,
    }
}

/// The processes whose own file says that their window is now that of the job `job`: a Claude
/// Code that handed its session to the background, as with the left arrow, and shows it.
pub fn parked(claude_dir: &Path, job: &str, look: impl Fn(u32) -> Process) -> Vec<u32> {
    session_files::live(claude_dir, look)
        .found
        .into_iter()
        .filter(|(_, file)| file["kind"] != "bg" && file["parkedJobId"] == job)
        .map(|(live, _)| live.pid)
        .collect()
}

/// [`parked`] with the processes of this computer.
#[cfg(windows)]
pub fn parked_here(claude_dir: &Path, job: &str) -> Vec<u32> {
    let processes = Processes::default();
    parked(claude_dir, job, |pid| processes.look_up(pid))
}

/// [`live`] with the processes of this computer.
#[cfg(windows)]
pub fn live_here(claude_dir: &Path) -> Seen {
    let processes = Processes::default();
    live(claude_dir, |pid| processes.look_up(pid))
}

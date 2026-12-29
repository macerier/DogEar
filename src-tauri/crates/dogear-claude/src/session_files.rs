//! The files in Claude's folder that belong to one session, and moving them to the Recycle Bin.
//! Only a whole session id in a name makes a file the session's own; what is shared between
//! sessions (`history.jsonl`, plans, shell snapshots, a project's memory) is never listed.

use std::collections::HashMap;
use std::fs::{self, Metadata};
use std::path::{Path, PathBuf};
use std::time::{Duration, UNIX_EPOCH};

use serde::Deserialize;
use serde_json::Value;

use crate::launch::is_uuid;

pub const GONE: &str = "Its transcript is no longer there.";
const LINKED: &str = "Part of it is a link to another place, so DogEar leaves it alone.";

#[derive(Debug, Default, PartialEq, Eq)]
pub struct SessionFiles {
    /// Usually one; the same session may have been written under two folders.
    pub transcripts: Vec<PathBuf>,
    pub others: Vec<PathBuf>,
    pub size: u64,
}

/// Where deleted files go.
pub trait Bin {
    /// Moves a file or a folder to the Recycle Bin. Never deletes for good.
    fn recycle(&self, path: &Path) -> Result<(), String>;
}

fn is_link(meta: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const REPARSE_POINT: u32 = 0x400;
        meta.file_attributes() & REPARSE_POINT != 0
    }
    #[cfg(not(windows))]
    meta.file_type().is_symlink()
}

fn unreadable(path: &Path, error: std::io::Error) -> String {
    format!("{} can not be read: {error}", path.display())
}

/// The size of everything at `path`, which may not be or hold a link.
fn size_of(path: &Path) -> Result<u64, String> {
    let meta = fs::symlink_metadata(path).map_err(|e| unreadable(path, e))?;
    if is_link(&meta) {
        return Err(LINKED.into());
    }
    if !meta.is_dir() {
        return Ok(meta.len());
    }
    let mut size = 0;
    for entry in fs::read_dir(path).map_err(|e| unreadable(path, e))? {
        size += size_of(&entry.map_err(|e| unreadable(path, e))?.path())?;
    }
    Ok(size)
}

/// `path` is under `root`, is reached through no link and resolves to a place inside it.
fn check_inside(root: &Path, path: &Path) -> Result<(), String> {
    let relative = path.strip_prefix(root).map_err(|_| LINKED.to_string())?;
    let mut current = root.to_path_buf();
    for part in relative.components() {
        current.push(part);
        let meta = fs::symlink_metadata(&current).map_err(|e| unreadable(&current, e))?;
        if is_link(&meta) {
            return Err(LINKED.into());
        }
    }
    let real = |p: &Path| p.canonicalize().map_err(|e| unreadable(p, e));
    let (path, root) = (real(path)?, real(root)?);
    if path == root || !path.starts_with(&root) {
        return Err(LINKED.into());
    }
    Ok(())
}

fn exists(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok()
}

fn entries(dir: &Path) -> impl Iterator<Item = PathBuf> {
    fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.path())
}

/// Everything that is the session's own. Fails when any of it must not be touched.
pub fn find(claude_dir: &Path, id: &str) -> Result<SessionFiles, String> {
    if !is_uuid(id) {
        return Err("Not a session id.".into());
    }
    let mut found = SessionFiles::default();
    let transcript = format!("{id}.jsonl");
    for folder in entries(&claude_dir.join("projects")) {
        let file = folder.join(&transcript);
        if file.is_file() {
            found.transcripts.push(file);
        }
        let own = folder.join(id);
        if exists(&own) {
            found.others.push(own);
        }
    }
    for name in ["file-history", "session-env", "tasks"] {
        let path = claude_dir.join(name).join(id);
        if exists(&path) {
            found.others.push(path);
        }
    }
    let debug = claude_dir.join("debug").join(format!("{id}.txt"));
    if exists(&debug) {
        found.others.push(debug);
    }
    // `1p_failed_events.<session>.<batch>.json`
    let prefix = format!("1p_failed_events.{id}.").to_ascii_lowercase();
    found
        .others
        .extend(entries(&claude_dir.join("telemetry")).filter(|path| {
            path.file_name().is_some_and(|name| {
                let name = name.to_string_lossy().to_ascii_lowercase();
                name.strip_prefix(&prefix)
                    .and_then(|rest| rest.strip_suffix(".json"))
                    .is_some_and(is_uuid)
            })
        }));
    found.transcripts.sort();
    found.others.sort();
    for path in found.others.iter().chain(&found.transcripts) {
        check_inside(claude_dir, path)?;
        found.size += size_of(path)?;
    }
    Ok(found)
}

/// Moves the session to the Recycle Bin, its transcripts last: after a failure the session is
/// still listed and can be opened.
pub fn delete(claude_dir: &Path, id: &str, bin: &impl Bin) -> Result<(), String> {
    let found = find(claude_dir, id)?;
    if found.transcripts.is_empty() {
        return Err(GONE.into());
    }
    let total = found.others.len() + found.transcripts.len();
    for (moved, path) in found.others.iter().chain(&found.transcripts).enumerate() {
        check_inside(claude_dir, path)
            .and_then(|()| bin.recycle(path))
            .map_err(|error| {
                let name = path.display();
                if moved == 0 {
                    format!("Nothing was deleted. {name}: {error}")
                } else {
                    format!(
                        "{moved} of its {total} items went to the Recycle Bin, the rest stayed. \
                         {name}: {error}"
                    )
                }
            })?;
    }
    Ok(())
}

/// What `sessions/<pid>.json` says, as far as it is needed here.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Live {
    pub pid: u32,
    pub session_id: String,
    /// When the process was created, as a Windows file time written out.
    proc_start: Option<String>,
    /// Unix milliseconds.
    started_at: Option<u64>,
}

/// `None`: no process has that PID. `Some(None)`: one has, which can not be looked at.
pub type Process = Option<Option<u64>>;

/// Whether the process with the file's PID is the one that wrote it. When that can not be
/// told, it counts as the one.
fn same_process(live: &Live, created: Option<u64>) -> bool {
    let Some(created) = created else { return true };
    if let Some(recorded) = live
        .proc_start
        .as_deref()
        .and_then(|s| s.parse::<u64>().ok())
    {
        return recorded == created;
    }
    // Older files: a process younger than the file has taken the PID over.
    live.started_at
        .is_none_or(|at| unix_ms(created) <= at + 1000)
}

fn unix_ms(file_time: u64) -> u64 {
    (file_time / 10_000).saturating_sub(11_644_473_600_000)
}

/// How long ago a file must have been written for a process whose start can not be told to
/// count as writing it.
const BEING_WRITTEN: Duration = Duration::from_secs(60);

/// Whether the process with the PID of a file that can not be read may be the one that writes
/// it. A crash leaves a cut file behind, and Windows gives its PID to another program, which
/// is younger than the file.
fn may_be_writing(path: &Path, created: Option<u64>) -> bool {
    let Ok(written) = fs::metadata(path).and_then(|m| m.modified()) else {
        return true;
    };
    match created {
        Some(created) => written
            .duration_since(UNIX_EPOCH)
            .is_ok_and(|at| unix_ms(created) <= at.as_millis() as u64 + 1000),
        None => written.elapsed().map_or(true, |age| age < BEING_WRITTEN),
    }
}

/// The files of the Claude Code processes now running, with all that they say.
pub(crate) struct Files {
    pub found: Vec<(Live, Value)>,
    /// The file of a process that is still there could not be read, as while Claude Code
    /// writes it: what it says is unknown, not nothing.
    pub unread: bool,
}

pub(crate) fn live(claude_dir: &Path, look: impl Fn(u32) -> Process) -> Files {
    let mut files = Files {
        found: Vec::new(),
        unread: false,
    };
    for path in entries(&claude_dir.join("sessions")) {
        if path.extension().is_none_or(|e| e != "json") {
            continue;
        }
        let read = fs::read(&path);
        if matches!(&read, Err(e) if e.kind() == std::io::ErrorKind::NotFound) {
            continue;
        }
        let parsed = read
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());
        match parsed {
            // One that names no session is none of what is looked for.
            Some(file) => {
                if let Ok(live) = Live::deserialize(&file) {
                    if look(live.pid).is_some_and(|created| same_process(&live, created)) {
                        files.found.push((live, file));
                    }
                }
            }
            // The name is the PID; a leftover of a process that is gone says nothing.
            None => {
                let pid = path.file_stem().and_then(|s| s.to_str()?.parse().ok());
                files.unread |= pid
                    .and_then(&look)
                    .is_some_and(|created| may_be_writing(&path, created));
            }
        }
    }
    files
}

/// The sessions that a Claude Code now running says it has: id in lower case, PID.
pub fn running(claude_dir: &Path, look: impl Fn(u32) -> Process) -> HashMap<String, u32> {
    live(claude_dir, look)
        .found
        .into_iter()
        .map(|(live, _)| (live.session_id.to_ascii_lowercase(), live.pid))
        .collect()
}

/// [`running`] with the processes of this computer.
#[cfg(windows)]
pub fn running_here(claude_dir: &Path) -> HashMap<String, u32> {
    let processes = crate::ancestry::Processes::default();
    running(claude_dir, |pid| processes.look_up(pid))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    const ID: &str = "11111111-2222-3333-4444-555555555555";
    const OTHER: &str = "99999999-2222-3333-4444-555555555555";

    fn put(root: &Path, name: &str) -> PathBuf {
        let path = root.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, "12345").unwrap();
        path
    }

    /// Removes what it is given; refuses the names that hold `refuse`.
    #[derive(Default)]
    struct FakeBin {
        refuse: &'static str,
        asked: RefCell<Vec<PathBuf>>,
    }

    impl Bin for FakeBin {
        fn recycle(&self, path: &Path) -> Result<(), String> {
            self.asked.borrow_mut().push(path.into());
            if !self.refuse.is_empty() && path.to_string_lossy().contains(self.refuse) {
                return Err("locked".into());
            }
            if path.is_dir() {
                fs::remove_dir_all(path).unwrap();
            } else {
                fs::remove_file(path).unwrap();
            }
            Ok(())
        }
    }

    fn session(root: &Path) -> Vec<String> {
        let telemetry = format!("telemetry/1p_failed_events.{ID}.{OTHER}.json");
        let names = vec![
            format!("projects/C--work/{ID}.jsonl"),
            format!("projects/C--work/{ID}/subagents/agent-a.jsonl"),
            format!("projects/C--else/{ID}/tool-results/a.txt"),
            format!("file-history/{ID}/a@v1"),
            format!("session-env/{ID}/env"),
            format!("tasks/{ID}/1.json"),
            format!("debug/{ID}.txt"),
            telemetry,
        ];
        for name in &names {
            put(root, name);
        }
        names
    }

    /// Files that look related and are not the session's own.
    fn others(root: &Path) -> Vec<PathBuf> {
        [
            format!("projects/C--work/{OTHER}.jsonl"),
            format!("projects/C--work/{OTHER}/subagents/agent-a.jsonl"),
            format!("projects/C--work/{ID}.jsonl.bak"),
            format!("projects/C--work/{ID}-copy.jsonl"),
            format!("projects/C--work/{ID}0/x"),
            "projects/C--work/memory/MEMORY.md".into(),
            format!("file-history/{ID}-old/a"),
            format!("debug/{ID}.txt.old"),
            format!("plans/plan-of-{ID}.md"),
            format!("telemetry/1p_failed_events.{OTHER}.{ID}.json"),
            "history.jsonl".into(),
            "sessions/12.json".into(),
        ]
        .iter()
        .map(|name| put(root, name))
        .collect()
    }

    #[test]
    fn only_the_session_s_own_names_are_taken() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let names = session(root);
        let kept = others(root);
        let found = find(root, ID).unwrap();
        assert_eq!(found.transcripts.len(), 1);
        assert_eq!(found.others.len(), 7);
        assert_eq!(found.size, names.len() as u64 * 5);
        let bin = FakeBin::default();
        delete(root, ID, &bin).unwrap();
        for name in names {
            assert!(!root.join(&name).exists(), "{name}");
        }
        for path in kept {
            assert!(path.exists(), "{}", path.display());
        }
        // The transcript went last.
        assert!(bin
            .asked
            .borrow()
            .last()
            .unwrap()
            .ends_with(format!("{ID}.jsonl")));
    }

    #[test]
    fn what_is_not_an_id_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        for bad in ["..", "../x", &ID[..35], &format!("{ID}0"), "C:\\Windows"] {
            assert!(find(dir.path(), bad).is_err(), "{bad}");
        }
        assert_eq!(
            delete(dir.path(), ID, &FakeBin::default()),
            Err(GONE.into())
        );
    }

    #[test]
    fn a_failure_keeps_the_transcript_and_says_how_far_it_got() {
        let dir = tempfile::tempdir().unwrap();
        session(dir.path());
        let transcript = dir.path().join(format!("projects/C--work/{ID}.jsonl"));
        let bin = FakeBin {
            refuse: "file-history",
            ..FakeBin::default()
        };
        let error = delete(dir.path(), ID, &bin).unwrap_err();
        assert!(error.starts_with("Nothing was deleted") || error.contains("of its 8 items"));
        assert!(transcript.exists());

        let dir = tempfile::tempdir().unwrap();
        put(dir.path(), &format!("projects/C--work/{ID}.jsonl"));
        let bin = FakeBin {
            refuse: ".jsonl",
            ..FakeBin::default()
        };
        let error = delete(dir.path(), ID, &bin).unwrap_err();
        assert!(error.starts_with("Nothing was deleted"), "{error}");
    }

    #[cfg(windows)]
    fn junction(at: &Path, to: &Path) {
        fs::create_dir_all(at.parent().unwrap()).unwrap();
        fs::create_dir_all(to).unwrap();
        // `cmd` takes a `/` for a switch.
        let at = PathBuf::from(at.to_string_lossy().replace('/', "\\"));
        let done = std::process::Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .arg(&at)
            .arg(to)
            .output()
            .unwrap();
        assert!(done.status.success(), "mklink failed");
    }

    #[cfg(windows)]
    #[test]
    fn a_junction_anywhere_keeps_the_whole_session() {
        for link in [
            format!("file-history/{ID}"),
            format!("projects/C--work/{ID}/inner"),
            "projects/linked".to_string(),
            "tasks".to_string(),
        ] {
            let dir = tempfile::tempdir().unwrap();
            let outside = tempfile::tempdir().unwrap();
            put(dir.path(), &format!("projects/C--work/{ID}.jsonl"));
            let target = outside.path().join("target");
            // What the link leads to looks like the session's own.
            let kept = [
                put(&target, "keep.txt"),
                put(&target, &format!("{ID}.jsonl")),
                put(&target, &format!("{ID}/1.json")),
            ];
            junction(&dir.path().join(&link), &target);
            let bin = FakeBin::default();
            assert_eq!(delete(dir.path(), ID, &bin), Err(LINKED.into()), "{link}");
            assert!(bin.asked.borrow().is_empty());
            assert!(kept.iter().all(|path| path.exists()));
        }
    }

    #[test]
    fn a_session_is_running_only_while_its_own_process_is() {
        let dir = tempfile::tempdir().unwrap();
        // 2026-01-01T00:00:00Z as a file time.
        const CREATED: u64 = 134_116_992_000_000_000;
        let file = |pid: u32, more: &str| {
            put(dir.path(), &format!("sessions/{pid}.json"));
            fs::write(
                dir.path().join(format!("sessions/{pid}.json")),
                format!(r#"{{"pid":{pid},"sessionId":"{pid}-ID"{more}}}"#),
            )
            .unwrap();
        };
        file(1, &format!(r#","procStart":"{CREATED}""#));
        file(2, r#","procStart":"5""#);
        file(3, "");
        file(4, r#","startedAt":1767225600500"#);
        file(5, r#","startedAt":1767000000000"#);
        file(6, &format!(r#","procStart":"{CREATED}""#));
        let found = running(dir.path(), |pid| match pid {
            3 => Some(None),
            6 => None,
            _ => Some(Some(CREATED)),
        });
        let mut ids: Vec<_> = found.keys().map(String::as_str).collect();
        ids.sort();
        assert_eq!(ids, ["1-id", "3-id", "4-id"]);
    }
}

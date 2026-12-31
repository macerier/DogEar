//! Past sessions of a project, read from the ends of their transcripts, the `/rename`
//! title of a running one and whether its queue of messages was left empty.

use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use serde::{de::IgnoredAny, Deserialize, Serialize};
use serde_json::Value;

use crate::launch::{encode_folder, is_uuid, project_folders, FOLDER_LIMIT};

const FIRST_TAIL: u64 = 64 << 10;
const TAIL_LIMIT: u64 = 16 << 20;
const HEADS: [u64; 2] = [64 << 10, 1 << 20];
const TITLE_CHARS: usize = 200;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSummary {
    pub id: String,
    pub title: Option<String>,
    /// The ISO timestamp as written in the file.
    pub last_activity: Option<String>,
}

#[derive(Debug, Default, Clone)]
struct Scan {
    custom: Option<String>,
    ai: Option<String>,
    agent: Option<String>,
    last_prompt: Option<String>,
    first_prompt: Option<String>,
    has_messages: bool,
    timestamp: Option<String>,
    entrypoints: HashSet<String>,
    cwds: HashSet<String>,
    first_cwd: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Line {
    r#type: Option<Value>,
    custom_title: Option<Value>,
    ai_title: Option<Value>,
    agent_name: Option<Value>,
    last_prompt: Option<Value>,
    cwd: Option<Value>,
    timestamp: Option<Value>,
    entrypoint: Option<Value>,
    is_meta: Option<Value>,
    is_compact_summary: Option<Value>,
    is_sidechain: Option<Value>,
    tool_use_result: Option<IgnoredAny>,
    message: Option<Value>,
}

fn parse(line: &[u8]) -> Option<Line> {
    serde_json::from_str(&String::from_utf8_lossy(line)).ok()
}

fn text(value: &Option<Value>) -> Option<&str> {
    value.as_ref().and_then(Value::as_str)
}

fn one_line(title: &str) -> Option<String> {
    let mut out = String::new();
    for word in title.split_whitespace() {
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(word);
        if out.len() > TITLE_CHARS * 4 {
            break;
        }
    }
    let out: String = out.chars().take(TITLE_CHARS).collect();
    (!out.is_empty()).then_some(out)
}

/// What the user typed, not tool output, notes of Claude Code or `<tags>`.
fn prompt(line: &Line) -> Option<String> {
    let flagged = |v: &Option<Value>| v.as_ref().is_some_and(|v| v == &Value::Bool(true));
    if flagged(&line.is_meta)
        || flagged(&line.is_compact_summary)
        || flagged(&line.is_sidechain)
        || line.tool_use_result.is_some()
    {
        return None;
    }
    let content = line.message.as_ref()?.get("content")?;
    let typed = content.as_str().or_else(|| {
        content
            .as_array()?
            .iter()
            .find(|block| block["type"] == "text")?["text"]
            .as_str()
    })?;
    let tag = typed.trim_start().strip_prefix('<').is_some_and(|rest| {
        rest.starts_with(|c: char| c.is_ascii_lowercase() || c.is_ascii_digit() || "_-".contains(c))
    });
    if tag || typed.starts_with("[Request") {
        return None;
    }
    one_line(typed)
}

/// What Claude writes for a command of its own such as `/clear`: no message.
fn command_echo(line: &Line) -> bool {
    let flag = |value: &Option<Value>| value.as_ref().and_then(Value::as_bool) == Some(true);
    let content = line.message.as_ref().and_then(|m| m.get("content"));
    let command = content.and_then(Value::as_str).is_some_and(|text| {
        ["<command-name>", "<command-message>", "<local-command-"]
            .iter()
            .any(|tag| text.starts_with(tag))
    });
    flag(&line.is_meta) || command
}

impl Scan {
    /// Lines come in file order, so the last value of each kind wins.
    fn eat(&mut self, bytes: &[u8]) {
        for line in bytes.split(|b| *b == b'\n').filter_map(parse) {
            let set = |slot: &mut Option<String>, value: &Option<Value>| {
                if let Some(value) = text(value).and_then(one_line) {
                    *slot = Some(value);
                }
            };
            match text(&line.r#type) {
                Some("custom-title") => set(&mut self.custom, &line.custom_title),
                Some("ai-title") => set(&mut self.ai, &line.ai_title),
                Some("agent-name") => set(&mut self.agent, &line.agent_name),
                Some("last-prompt") => set(&mut self.last_prompt, &line.last_prompt),
                Some(kind @ ("user" | "assistant")) => {
                    self.has_messages |= kind == "assistant" || !command_echo(&line);
                    if kind == "user" && self.first_prompt.is_none() {
                        self.first_prompt = prompt(&line);
                    }
                }
                _ => {}
            }
            if let Some(entrypoint) = text(&line.entrypoint) {
                self.entrypoints.insert(entrypoint.to_string());
            }
            if let Some(cwd) = text(&line.cwd) {
                if self.first_cwd.is_none() {
                    self.first_cwd = Some(cwd.to_string());
                }
                if self.cwds.len() < 32 {
                    self.cwds.insert(cwd.to_string());
                }
            }
            if let Some(timestamp) = text(&line.timestamp) {
                self.timestamp = Some(timestamp.to_string());
            }
        }
    }

    fn title(&self) -> Option<String> {
        [
            &self.custom,
            &self.ai,
            &self.agent,
            &self.last_prompt,
            &self.first_prompt,
        ]
        .into_iter()
        .find_map(Clone::clone)
    }

    fn hidden(&self) -> bool {
        let only_sdk =
            !self.entrypoints.is_empty() && self.entrypoints.iter().all(|e| e.starts_with("sdk"));
        !self.has_messages || only_sdk
    }
}

impl Scan {
    /// Whether the session is one that the project at `cwd` lists. `long` says that
    /// the name of its folder was cut.
    fn belongs(&self, cwd: &str, long: bool) -> bool {
        // Two paths can share a folder name (`my app`, `my-app`).
        let of_another_path = self.first_cwd.as_deref().is_some_and(|first| {
            let name = |path: &str| encode_folder(path.trim_end_matches(['\\', '/']));
            name(first).eq_ignore_ascii_case(&name(cwd)) && !same_path(first, cwd)
        });
        !(self.hidden() || of_another_path || long && !self.cwds.iter().any(|c| same_path(c, cwd)))
    }
}

/// The title and the last activity of a transcript, if the list of the project at
/// `cwd` would show it.
pub(crate) fn listed(
    path: &Path,
    cwd: &str,
    long: bool,
) -> io::Result<Option<(Option<String>, Option<String>)>> {
    let mut file = File::open(path)?;
    let size = file.metadata()?.len();
    let found = scan(&mut file, size)?;
    Ok(found
        .belongs(cwd, long)
        .then(|| (found.title(), found.timestamp.clone())))
}

/// The first folder named in a transcript that `accept` takes; only its
/// beginning is read.
pub fn first_cwd(path: &Path, accept: impl Fn(&str) -> bool) -> Option<String> {
    let mut head = Vec::new();
    File::open(path)
        .ok()?
        .take(HEADS[1])
        .read_to_end(&mut head)
        .ok()?;
    head.split(|b| *b == b'\n')
        .filter_map(parse)
        .find_map(|line| text(&line.cwd).filter(|c| accept(c)).map(String::from))
}

/// When the conversation was last active before `before` (Unix milliseconds): the newest
/// message of an end of the transcript. What a resume writes at its start is later.
pub fn last_activity(path: &Path, before: u64) -> Option<u64> {
    let mut file = File::open(path).ok()?;
    let size = file.metadata().ok()?.len();
    for tail in [FIRST_TAIL, TAIL_LIMIT] {
        let from = size.saturating_sub(tail);
        let bytes = read_range(&mut file, from, size - from).ok()?;
        let found = bytes
            .split(|b| *b == b'\n')
            .rev()
            .filter_map(parse)
            .filter(|line| matches!(text(&line.r#type), Some("user" | "assistant")))
            .filter_map(|line| text(&line.timestamp).and_then(unix_ms))
            .find(|at| *at <= before);
        if found.is_some() || from == 0 {
            return found;
        }
    }
    None
}

/// The form Claude Code writes: `2026-12-27T10:11:12.345Z`.
fn unix_ms(text: &str) -> Option<u64> {
    let number = |range| {
        text.get::<std::ops::Range<usize>>(range)?
            .parse::<u64>()
            .ok()
    };
    let (year, month, day) = (number(0..4)?, number(5..7)?, number(8..10)?);
    let (hour, minute, second) = (number(11..13)?, number(14..16)?, number(17..19)?);
    let millis = match text.get(19..)? {
        "Z" => 0,
        rest => {
            let digits = rest.strip_prefix('.')?.strip_suffix('Z')?;
            format!("{digits:0<3}").get(..3)?.parse().ok()?
        }
    };
    if year < 1970 || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    // Days since 1970, counting the years from March so that a leap day ends one.
    let year = if month > 2 { year } else { year - 1 };
    let in_year = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    let days = year * 365 + year / 4 - year / 100 + year / 400 + in_year - 719_468;
    Some(((days * 24 + hour) * 60 + minute) * 60_000 + second * 1000 + millis)
}

const QUEUE_TAIL: u64 = 1 << 20;
/// Between a hook's start and the line that Claude Code writes for the same thing.
const SAME_MS: u64 = 1000;
/// A message taken out of the queue this long before a turn's end was taken into
/// that turn; later, it may be the one that starts the next.
const TAKEN_BEFORE_MS: u64 = 500;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct QueueLine {
    r#type: Option<Value>,
    operation: Option<Value>,
    subtype: Option<Value>,
    timestamp: Option<Value>,
    is_sidechain: Option<Value>,
    hook_errors: Option<Value>,
    prevented_continuation: Option<Value>,
    message: Option<Value>,
}

/// Whether the transcript shows that the turn which ended at `end` left nothing to run:
/// the messages told at `queued` (first and last) went through Claude Code's queue and
/// all of it was taken out before the end. The hook tells a typed message when it is
/// put in, one from another session or an agent when the turn takes it out. The format
/// is not documented, so `false` stands for everything else too: a line not written yet,
/// one not understood, times too close to tell. Only the end of the file is read and
/// nothing of it is kept.
pub fn queue_was_empty(path: &Path, queued: (u64, u64), end: u64, interrupted: bool) -> bool {
    let tail = File::open(path).and_then(|mut file| {
        let size = file.metadata()?.len();
        let from = size.saturating_sub(QUEUE_TAIL);
        Ok((from, read_range(&mut file, from, size - from)?))
    });
    let Ok((from, bytes)) = tail else {
        return false;
    };
    let mut lines = bytes.split_inclusive(|b| *b == b'\n');
    // Cut in the middle.
    if from > 0 {
        lines.next();
    }
    let (mut waiting, mut first, mut last, mut ended) = (0u32, false, false, false);
    for bytes in lines.filter(|line| line.ends_with(b"\n")) {
        let Ok(line) = serde_json::from_slice::<QueueLine>(bytes) else {
            if bytes.windows(15).any(|w| w == b"queue-operation") {
                return false;
            }
            continue;
        };
        let at = text(&line.timestamp).and_then(unix_ms);
        let sidechain = line.is_sidechain == Some(Value::Bool(true));
        let kind = text(&line.r#type);
        // What follows the interrupted line runs after the turn. The order of the lines
        // tells it, where their times do not if the hook was slow to start.
        let said = matches!(kind, Some("user" | "assistant")) && !sidechain;
        if interrupted && ended && (said || kind == Some("queue-operation")) {
            return false;
        }
        match kind {
            Some("queue-operation") => {
                let Some(at) = at else { return false };
                let operation = text(&line.operation);
                if matches!(operation, Some("enqueue" | "remove")) {
                    first |= at.abs_diff(queued.0) <= SAME_MS;
                    last |= at.abs_diff(queued.1) <= SAME_MS;
                }
                match operation {
                    Some("enqueue") => waiting += 1,
                    // One line for each message.
                    Some("dequeue" | "remove" | "popAll") if at + TAKEN_BEFORE_MS <= end => {
                        waiting = waiting.saturating_sub(1);
                    }
                    _ => return false,
                }
            }
            // Written when the hooks are done, so all that came before is there.
            Some("system")
                if !interrupted
                    && text(&line.subtype) == Some("stop_hook_summary")
                    && at.is_some_and(|at| at >= end) =>
            {
                // A hook that objects sends Claude back to work.
                let clean = line
                    .hook_errors
                    .as_ref()
                    .and_then(Value::as_array)
                    .is_some_and(Vec::is_empty)
                    && line.prevented_continuation == Some(Value::Bool(false));
                if !clean {
                    return false;
                }
                ended = true;
            }
            Some(kind @ ("user" | "assistant")) if !sidechain => {
                let Some(at) = at else { continue };
                if interrupted
                    && kind == "user"
                    && at + SAME_MS >= end
                    && says_interrupted(line.message.as_ref())
                {
                    ended = true;
                } else if at > end {
                    return false;
                }
            }
            _ => {}
        }
    }
    waiting == 0 && first && last && ended
}

fn says_interrupted(message: Option<&Value>) -> bool {
    message
        .and_then(|m| m["content"][0]["text"].as_str())
        .is_some_and(|text| text.starts_with("[Request interrupted by user"))
}

fn read_range(file: &mut (impl Read + Seek), from: u64, len: u64) -> io::Result<Vec<u8>> {
    file.seek(SeekFrom::Start(from))?;
    let mut out = Vec::new();
    file.take(len).read_to_end(&mut out)?;
    Ok(out)
}

/// Reads the end of a transcript and then, for what is missing, its beginning.
fn scan(file: &mut (impl Read + Seek), size: u64) -> io::Result<Scan> {
    let mut len = FIRST_TAIL.min(size);
    let mut found = loop {
        let bytes = read_range(file, size - len, len)?;
        // The first line is cut unless the whole file was read.
        let start = if len == size {
            0
        } else {
            bytes
                .iter()
                .position(|b| *b == b'\n')
                .map_or(bytes.len(), |at| at + 1)
        };
        let mut tail = Scan::default();
        tail.eat(&bytes[start..]);
        if tail.timestamp.is_some() || len == size || len >= TAIL_LIMIT {
            break tail;
        }
        len = (len * 4).min(size);
    };
    if len == size {
        return Ok(found);
    }
    for cap in HEADS {
        let bytes = read_range(file, 0, cap.min(size))?;
        let end = if bytes.len() as u64 == size {
            bytes.len()
        } else {
            bytes.iter().rposition(|b| *b == b'\n').unwrap_or(0)
        };
        let mut head = Scan::default();
        head.eat(&bytes[..end]);
        found.custom = found.custom.or(head.custom);
        found.ai = found.ai.or(head.ai);
        found.agent = found.agent.or(head.agent);
        found.last_prompt = found.last_prompt.or(head.last_prompt);
        found.timestamp = found.timestamp.or(head.timestamp);
        found.has_messages |= head.has_messages;
        found.entrypoints.extend(head.entrypoints);
        found.cwds.extend(head.cwds);
        // The first one is in the head, when the head has any.
        found.first_cwd = head.first_cwd.or(found.first_cwd.take());
        // The first prompt is the one nearest the beginning.
        let from_head = head.first_prompt.is_some();
        if from_head {
            found.first_prompt = head.first_prompt;
        }
        let titled = found.custom.is_some()
            || found.ai.is_some()
            || found.agent.is_some()
            || found.last_prompt.is_some()
            || from_head;
        if titled && found.has_messages && !found.cwds.is_empty() && !found.entrypoints.is_empty() {
            break;
        }
    }
    Ok(found)
}

/// The title and the last activity of one transcript, read like the list reads them.
pub fn summary(path: &Path) -> Option<(Option<String>, Option<String>)> {
    let mut file = File::open(path).ok()?;
    let size = file.metadata().ok()?.len();
    let found = scan(&mut file, size).ok()?;
    Some((found.title(), found.timestamp.clone()))
}

/// What was read before, by path, size and modification time.
#[derive(Debug, Default)]
pub struct SessionCache(HashMap<PathBuf, (u64, Option<SystemTime>, Scan)>);

fn same_path(a: &str, b: &str) -> bool {
    let plain = |p: &str| p.replace('/', "\\").trim_end_matches('\\').to_lowercase();
    plain(a) == plain(b)
}

/// The sessions of the project at `cwd`, newest first. Files that cannot be
/// read are left out.
pub fn list_sessions(
    claude_dir: &Path,
    cwd: &str,
    cache: &mut SessionCache,
) -> Vec<SessionSummary> {
    let long = encode_folder(cwd).len() > FOLDER_LIMIT;
    let folders = project_folders(claude_dir, cwd);
    let mut seen = HashSet::new();
    let mut list = Vec::new();
    let entries = folders
        .iter()
        .filter_map(|folder| std::fs::read_dir(folder).ok())
        .flat_map(|entries| entries.flatten());
    for entry in entries {
        let path = entry.path();
        let Some(id) = path
            .file_name()
            .and_then(|n| n.to_str())
            .and_then(|n| n.strip_suffix(".jsonl"))
            .filter(|id| is_uuid(id))
            .map(String::from)
        else {
            continue;
        };
        // Not the directory entry: its size lags behind a file being written.
        let Ok(meta) = std::fs::metadata(&path) else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let (size, modified) = (meta.len(), meta.modified().ok());
        let current = cache
            .0
            .get(&path)
            .is_some_and(|c| c.0 == size && c.1 == modified);
        if !current {
            let Ok(found) = File::open(&path).and_then(|mut file| scan(&mut file, size)) else {
                continue;
            };
            cache.0.insert(path.clone(), (size, modified, found));
        }
        let found = &cache.0[&path].2;
        seen.insert(path);
        if !found.belongs(cwd, long) {
            continue;
        }
        list.push(SessionSummary {
            id,
            title: found.title(),
            last_activity: found.timestamp.clone(),
        });
    }
    cache
        .0
        .retain(|path, _| seen.contains(path) || !folders.iter().any(|f| path.parent() == Some(f)));
    list.sort_by(|a, b| {
        b.last_activity
            .cmp(&a.last_activity)
            .then_with(|| a.id.cmp(&b.id))
    });
    list
}

const FIRST_FOLLOW: u64 = 1 << 20;
const LINE_LIMIT: usize = 1 << 20;
const MARK: u64 = 64;

/// Reads what a transcript gained since the last call and returns the newest
/// `custom-title` in it.
#[derive(Debug, Default)]
pub struct TitleFollower {
    /// Always just after a line break.
    offset: u64,
    /// The bytes before `offset`, to notice a file that was replaced.
    mark: Vec<u8>,
}

impl TitleFollower {
    pub fn offset(&self) -> u64 {
        self.offset
    }

    /// `None` means no new title.
    pub fn read(&mut self, path: &Path) -> io::Result<Option<String>> {
        let mut file = File::open(path)?;
        let size = file.metadata()?.len();
        let mark_len = self.mark.len() as u64;
        if self.offset > size
            || read_range(&mut file, self.offset - mark_len, mark_len)? != self.mark
        {
            self.offset = 0;
            self.mark.clear();
        }
        // The title is written again and again, so the end of a big file is enough.
        let mut skipping = false;
        let mut position = self.offset;
        if position == 0 && size > FIRST_FOLLOW {
            position = size - FIRST_FOLLOW;
            skipping = true;
        }
        file.seek(SeekFrom::Start(position))?;

        let mut title = None;
        let mut line = Vec::new();
        let mut chunk = vec![0; 64 << 10];
        let mut reader = file.by_ref().take(size - position);
        loop {
            let read = reader.read(&mut chunk)?;
            if read == 0 {
                break;
            }
            for part in chunk[..read].split_inclusive(|b| *b == b'\n') {
                position += part.len() as u64;
                if !skipping && line.len() + part.len() <= LINE_LIMIT {
                    line.extend_from_slice(part);
                } else {
                    skipping = true;
                }
                if part.ends_with(b"\n") {
                    if !skipping {
                        title = custom_title(&line).or(title);
                    }
                    line.clear();
                    skipping = false;
                    self.offset = position;
                }
            }
        }
        let mark_len = MARK.min(self.offset);
        self.mark = read_range(&mut file, self.offset - mark_len, mark_len)?;
        Ok(title)
    }
}

fn custom_title(line: &[u8]) -> Option<String> {
    const NAME: &[u8] = b"custom-title";
    if !line.windows(NAME.len()).any(|w| w == NAME) {
        return None;
    }
    let line = parse(line)?;
    if text(&line.r#type) != Some("custom-title") {
        return None;
    }
    text(&line.custom_title).and_then(one_line)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    struct Counting<R>(R, u64);

    impl<R: Read> Read for Counting<R> {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            let n = self.0.read(buf)?;
            self.1 += n as u64;
            Ok(n)
        }
    }

    impl<R: Seek> Seek for Counting<R> {
        fn seek(&mut self, to: SeekFrom) -> io::Result<u64> {
            self.0.seek(to)
        }
    }

    #[test]
    fn a_50_mb_file_is_not_read_whole() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("big.jsonl");
        let mut file = io::BufWriter::new(File::create(&path).unwrap());
        let message = r#"{"type":"user","message":{"content":"invented request"},"cwd":"C:\\demo","entrypoint":"cli","timestamp":"2026-01-01T00:00:00Z"}"#;
        writeln!(file, "{message}").unwrap();
        let filler = format!(r#"{{"type":"progress","data":"{}"}}"#, "z".repeat(1000));
        for _ in 0..50_000 {
            writeln!(file, "{filler}").unwrap();
        }
        writeln!(file, "{message}").unwrap();
        file.into_inner().unwrap();

        let size = std::fs::metadata(&path).unwrap().len();
        assert!(size > 50_000_000);
        let mut counting = Counting(File::open(&path).unwrap(), 0);
        let found = scan(&mut counting, size).unwrap();
        assert_eq!(found.title().as_deref(), Some("invented request"));
        assert!(!found.hidden());
        assert!(counting.1 < 2 << 20, "{} bytes read", counting.1);
    }
}

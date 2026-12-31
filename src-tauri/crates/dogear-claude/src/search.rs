//! Searching past sessions for what was said in them, by reading their transcripts.
//! Nothing is indexed, kept or written: a search reads the files and forgets them.

use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc;
use std::time::SystemTime;

use serde::Serialize;

use crate::launch::{encode_folder, is_uuid, project_folders, FOLDER_LIMIT};
use crate::transcripts;

mod find;
mod fold;
mod fold_table;
mod line;
mod pieces;
#[cfg(test)]
mod tests;

use find::Finder;
use fold::{fold_into, originals};
use line::{may_hold, Term};
pub use pieces::Source;
use pieces::{pieces, Echo};

/// A longer line is passed over and counted.
const LINE_LIMIT: usize = 8 << 20;
const CHUNK: usize = 256 << 10;
const TERMS: usize = 64;
const SNIPPETS: usize = 3;
/// Characters shown before a match, and in all.
const BEFORE: usize = 40;
const SNIPPET: usize = 160;
/// And never more, however much one match covers: a letter can carry any number of marks.
const SNIPPET_MOST: usize = 400;
/// Matches of one term that are highlighted; all of them are counted.
const MARKED: usize = 32;
const MAX_THREADS: usize = 4;

#[derive(Debug, Clone)]
pub struct Project {
    pub id: String,
    pub folder: String,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct Options {
    /// Also what tools were given and returned, the files that were attached, the output
    /// of `!` commands and what other sessions sent.
    pub tool_output: bool,
    /// 0 takes half the processors, at most four.
    pub threads: usize,
}

/// A range of a string, counted in UTF-16 units as JavaScript does.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Span {
    pub start: u32,
    pub end: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Snippet {
    pub source: Source,
    /// On one line.
    pub text: String,
    pub spans: Vec<Span>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    pub project: String,
    pub session: String,
    pub title: Option<String>,
    pub title_spans: Vec<Span>,
    pub last_activity: Option<String>,
    /// At most three, in the order of the files.
    pub snippets: Vec<Snippet>,
    /// Matches in what was searched, the title not counted.
    pub matches: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    /// Sessions searched to their end.
    pub sessions: u32,
    pub results: u32,
    pub bytes: u64,
    /// Files that could not be read.
    pub unreadable: u32,
    /// Folders that could not be listed, so what is in them is not known.
    pub unreadable_folders: u32,
    pub long_lines: u32,
    pub cancelled: bool,
}

/// Words, and phrases in quotes.
fn terms(query: &str) -> Vec<Term> {
    let mut folded: Vec<Vec<u8>> = Vec::new();
    let mut out = Vec::new();
    let mut add = |part: &str| {
        let mut bytes = Vec::new();
        fold_into(&mut bytes, part.trim());
        let bytes = bytes.trim_ascii();
        if !bytes.is_empty() && out.len() < TERMS && !folded.iter().any(|f| f == bytes) {
            out.push(Term::new(bytes));
            folded.push(bytes.to_vec());
        }
    };
    for (i, part) in query.split('"').enumerate() {
        if i % 2 == 1 {
            add(part);
        } else {
            part.split_whitespace().for_each(&mut add);
        }
    }
    out
}

/// The matches of `finder` in folded text: how many, and the first ones.
fn matches(finder: &Finder, folded: &[u8], out: &mut Vec<(usize, usize)>) -> u32 {
    let (mut from, mut count) = (0, 0u32);
    while let Some(at) = finder.find(folded, from) {
        from = at + finder.len();
        if (count as usize) < MARKED {
            out.push((at, from));
        }
        count = count.saturating_add(1);
    }
    count
}

fn merge(mut ranges: Vec<(usize, usize)>) -> Vec<(usize, usize)> {
    ranges.sort_unstable();
    let mut out: Vec<(usize, usize)> = Vec::new();
    for (start, end) in ranges {
        match out.last_mut() {
            Some(last) if start <= last.1 => last.1 = last.1.max(end),
            _ => out.push((start, end)),
        }
    }
    out
}

/// `spans` are byte ranges of `text`, sorted and apart.
fn utf16(text: &str, spans: &[(usize, usize)]) -> Vec<Span> {
    let count = |range: &str| range.encode_utf16().count() as u32;
    let (mut at, mut units) = (0, 0);
    spans
        .iter()
        .map(|&(start, end)| {
            let from = units + count(&text[at..start]);
            units = from + count(&text[start..end]);
            at = end;
            Span {
                start: from,
                end: units,
            }
        })
        .collect()
}

/// The part of `text` around the range `near`, with the spans that fall in it.
fn snippet(source: Source, text: &str, spans: &[(usize, usize)], near: (usize, usize)) -> Snippet {
    let start = text[..near.0]
        .char_indices()
        .rev()
        .nth(BEFORE - 1)
        .map_or(0, |(i, _)| i);
    let after = |chars| {
        text[start..]
            .char_indices()
            .nth(chars)
            .map_or(text.len(), |(i, _)| start + i)
    };
    let end = after(SNIPPET).max(near.1).min(after(SNIPPET_MOST));
    let mut out = String::new();
    let mut units = 0;
    let mut marks = Vec::new();
    let mut open = None;
    let mut spans = spans.iter().filter(|s| s.1 > start && s.0 < end).peekable();
    for (i, c) in text[start..end].char_indices() {
        let i = start + i;
        if open.is_none() && spans.peek().is_some_and(|s| s.0 <= i) {
            open = Some(units);
        }
        let c = if c.is_whitespace() || c.is_control() {
            ' '
        } else {
            c
        };
        if c != ' ' || !out.ends_with(' ') {
            out.push(c);
            units += c.len_utf16() as u32;
        }
        let next = i + c.len_utf8();
        if let (Some(from), Some(s)) = (open, spans.peek()) {
            if next >= s.1 || next >= end {
                marks.push(Span {
                    start: from,
                    end: units,
                });
                open = None;
                spans.next();
            }
        }
    }
    Snippet {
        source,
        text: out,
        spans: marks,
    }
}

/// What one session has shown so far.
struct Hits<'a> {
    terms: &'a [Term],
    /// A bit for every term that occurred.
    seen: u64,
    matches: u32,
    snippets: Vec<(u64, Snippet)>,
    folded: Vec<u8>,
    /// The matching messages taken from the queue that no `user` line has repeated.
    queued: Vec<String>,
}

impl Hits<'_> {
    fn take(&mut self, source: Source, text: &str, echo: Echo) {
        fold_into(&mut self.folded, text);
        let (mut here, mut total) = (0u64, 0u32);
        let mut ranges = Vec::new();
        for (i, term) in self.terms.iter().enumerate() {
            let count = matches(&term.finder, &self.folded, &mut ranges);
            if count > 0 {
                here |= 1 << i;
                total = total.saturating_add(count);
            }
        }
        if here == 0 {
            return;
        }
        match echo {
            Echo::No => {}
            Echo::Queued => self.queued.push(text.to_string()),
            Echo::Repeat => {
                if let Some(at) = self.queued.iter().position(|q| q == text) {
                    self.queued.swap_remove(at);
                    return;
                }
            }
        }
        self.matches = self.matches.saturating_add(total);
        self.seen |= here;
        let shown = self.snippets.iter().fold(0, |all, s| all | s.0);
        if self.snippets.len() == SNIPPETS && here & !shown == 0 {
            return;
        }
        // Around a term that no snippet shows yet, when there is one.
        let wanted = if here & !shown != 0 {
            here & !shown
        } else {
            here
        };
        let term = &self.terms[wanted.trailing_zeros() as usize].finder;
        let Some(at) = term.find(&self.folded, 0) else {
            return;
        };
        ranges.push((at, at + term.len()));
        let ranges = merge(ranges);
        let near = ranges.iter().position(|r| r.0 <= at && at < r.1);
        let spans = originals(text, &ranges);
        let Some(&near) = near.and_then(|i| spans.get(i)) else {
            return;
        };
        let made = snippet(source, text, &spans, near);
        if self.snippets.len() == SNIPPETS {
            // The last one whose terms the others show too makes room.
            let spare = (0..SNIPPETS).rev().find(|&i| {
                let others = (0..SNIPPETS).filter(|&j| j != i);
                let rest = others.fold(0, |all, j| all | self.snippets[j].0);
                self.snippets[i].0 & !rest == 0
            });
            let Some(spare) = spare else { return };
            self.snippets.remove(spare);
        }
        self.snippets.push((here, made));
    }
}

#[derive(Default)]
struct Reading {
    bytes: u64,
    unreadable: u32,
    long_lines: u32,
}

/// Gives `take` every line of the file as long as it was when opened, and `None` for
/// each one that is passed over. Opening it does not keep Claude Code from writing,
/// renaming or deleting it.
fn lines(
    path: &Path,
    cancel: &AtomicBool,
    read: &mut Reading,
    mut take: impl FnMut(Option<&[u8]>),
) -> io::Result<()> {
    let newline = Finder::new(b"\n");
    let file = File::open(path)?;
    let size = file.metadata()?.len();
    let mut reader = BufReader::with_capacity(CHUNK, file.take(size));
    let mut carry = Vec::new();
    let mut long = false;
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Ok(());
        }
        let chunk = reader.fill_buf()?;
        if chunk.is_empty() {
            break;
        }
        let len = chunk.len();
        let mut at = 0;
        while at < len {
            let end = newline.find(chunk, at);
            let part = &chunk[at..end.unwrap_or(len)];
            long |= carry.len() + part.len() > LINE_LIMIT;
            match end {
                Some(_) if long => {
                    read.long_lines += 1;
                    take(None);
                }
                Some(_) if carry.is_empty() => take(Some(part)),
                Some(_) => {
                    carry.extend_from_slice(part);
                    take(Some(&carry));
                }
                None if long => {}
                None => carry.extend_from_slice(part),
            }
            if end.is_some() {
                carry.clear();
                long = false;
                if cancel.load(Ordering::Relaxed) {
                    return Ok(());
                }
            }
            at = end.map_or(len, |end| end + 1);
        }
        reader.consume(len);
        read.bytes += len as u64;
    }
    if long {
        read.long_lines += 1;
    } else if !carry.is_empty() {
        take(Some(&carry));
    }
    Ok(())
}

/// The files of one session.
struct Session<'a> {
    project: &'a Project,
    id: String,
    transcript: PathBuf,
    /// The transcripts of its subagents, in its own folder.
    agents: Vec<PathBuf>,
    /// Long output of tools, which Claude Code saves as files of its own.
    saved: Vec<PathBuf>,
    changed: Option<SystemTime>,
}

/// What could not be looked at while the files were listed. What is not there is not
/// counted.
#[derive(Default)]
struct Missed {
    files: u32,
    folders: u32,
}

fn denied(error: &io::Error) -> bool {
    error.kind() != io::ErrorKind::NotFound
}

/// The entries of a folder.
fn listing(dir: &Path, missed: &mut Missed) -> Vec<fs::DirEntry> {
    let mut failed = false;
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries
            .filter_map(|entry| entry.map_err(|_| failed = true).ok())
            .collect(),
        Err(error) => {
            failed = denied(&error);
            Vec::new()
        }
    };
    missed.folders += u32::from(failed);
    entries
}

/// The files under `dir`, leaving links alone.
fn files_in(dir: &Path, depth: u8, out: &mut Vec<PathBuf>, missed: &mut Missed) {
    for entry in listing(dir, missed) {
        let Ok(kind) = entry.file_type() else {
            missed.files += 1;
            continue;
        };
        if kind.is_file() {
            out.push(entry.path());
        } else if kind.is_dir() && depth > 0 {
            files_in(&entry.path(), depth - 1, out, missed);
        }
    }
    out.sort();
}

fn modified(path: &Path) -> Option<SystemTime> {
    fs::metadata(path).and_then(|m| m.modified()).ok()
}

/// The sessions of the projects, the most recently changed first.
fn sessions<'a>(
    claude_dir: &Path,
    projects: &'a [Project],
    tool_output: bool,
    cancel: &AtomicBool,
    missed: &mut Missed,
) -> Vec<Session<'a>> {
    let mut out = Vec::new();
    // A long folder is looked for among all of them, which must then be listed.
    let long = |p: &Project| encode_folder(&p.folder).len() > FOLDER_LIMIT;
    if projects.iter().any(long) {
        listing(&claude_dir.join("projects"), missed);
    }
    for project in projects {
        for folder in project_folders(claude_dir, &project.folder) {
            for entry in listing(&folder, missed) {
                if cancel.load(Ordering::Relaxed) {
                    return Vec::new();
                }
                let transcript = entry.path();
                let Some(id) = transcript
                    .file_name()
                    .and_then(|n| n.to_str())
                    .and_then(|n| n.strip_suffix(".jsonl"))
                    .filter(|id| is_uuid(id))
                    .map(String::from)
                else {
                    continue;
                };
                // Not the directory entry: its date lags behind a file being written.
                let meta = match fs::metadata(&transcript) {
                    Ok(meta) => meta,
                    Err(error) => {
                        missed.files += u32::from(denied(&error));
                        continue;
                    }
                };
                if !meta.is_file() {
                    continue;
                }
                let own = transcript.with_extension("");
                let (mut agents, mut saved) = (Vec::new(), Vec::new());
                files_in(&own.join("subagents"), 3, &mut agents, missed);
                agents.retain(|p| p.extension().is_some_and(|e| e == "jsonl"));
                if tool_output {
                    files_in(&own.join("tool-results"), 1, &mut saved, missed);
                }
                let changed = agents
                    .iter()
                    .filter_map(|p| modified(p))
                    .chain(meta.modified().ok())
                    .max();
                out.push(Session {
                    project,
                    id,
                    transcript,
                    agents,
                    saved,
                    changed,
                });
            }
        }
    }
    out.sort_by(|a, b| b.changed.cmp(&a.changed).then_with(|| a.id.cmp(&b.id)));
    out
}

#[derive(Default)]
struct Outcome {
    found: Option<Found>,
    read: Reading,
    searched: bool,
}

fn search_session(
    session: &Session,
    terms: &[Term],
    tool_output: bool,
    prefilter: bool,
    cancel: &AtomicBool,
) -> Outcome {
    let mut out = Outcome::default();
    let cwd = &session.project.folder;
    let long = encode_folder(cwd).len() > FOLDER_LIMIT;
    let (title, last_activity) = match transcripts::listed(&session.transcript, cwd, long) {
        Ok(Some(listed)) => listed,
        Ok(None) => return out,
        Err(_) => {
            out.read.unreadable = 1;
            return out;
        }
    };
    let mut hits = Hits {
        terms,
        seen: 0,
        matches: 0,
        snippets: Vec::new(),
        folded: Vec::new(),
        queued: Vec::new(),
    };
    let mut scratch = Vec::new();
    // A phrase may run over a line break of saved output, as it may inside a message, so
    // for one the file is read as one text, in blocks of whole lines if it is very big.
    let joined = terms.iter().any(|t| t.spaced);
    let mut block = Vec::new();
    let json = std::iter::once(&session.transcript).chain(&session.agents);
    let files = json
        .map(|p| (p, true))
        .chain(session.saved.iter().map(|p| (p, false)));
    for (path, json) in files {
        let mut search = |text: &[u8]| {
            if prefilter && !may_hold(terms, text, json, &mut scratch) {
                return;
            }
            if json {
                pieces(text, tool_output, &mut |source, text, echo| {
                    hits.take(source, text, echo)
                });
            } else {
                hits.take(Source::Tool, &String::from_utf8_lossy(text), Echo::No);
            }
        };
        let read = lines(path, cancel, &mut out.read, |line| {
            if json || !joined {
                line.into_iter().for_each(&mut search);
                return;
            }
            let full = line.is_none_or(|line| block.len() + line.len() >= LINE_LIMIT);
            if full && !block.is_empty() {
                search(&block);
                block.clear();
            }
            if let Some(line) = line {
                block.extend_from_slice(line);
                block.push(b'\n');
            }
        });
        if !block.is_empty() {
            search(&block);
            block.clear();
        }
        out.read.unreadable += u32::from(read.is_err());
    }
    if cancel.load(Ordering::Relaxed) {
        return out;
    }
    out.searched = true;

    let mut title_spans = Vec::new();
    if let Some(title) = &title {
        fold_into(&mut hits.folded, title);
        let mut ranges = Vec::new();
        for (i, term) in terms.iter().enumerate() {
            if matches(&term.finder, &hits.folded, &mut ranges) > 0 {
                hits.seen |= 1 << i;
            }
        }
        title_spans = utf16(title, &originals(title, &merge(ranges)));
    }
    if hits.seen.count_ones() as usize == terms.len() {
        out.found = Some(Found {
            project: session.project.id.clone(),
            session: session.id.clone(),
            title,
            title_spans,
            last_activity,
            snippets: hits.snippets.into_iter().map(|s| s.1).collect(),
            matches: hits.matches,
        });
    }
    out
}

/// Searches the sessions of `projects` and hands `found` each one that has all of the
/// query, the most recently changed first, on the calling thread. Returns early, with
/// `cancelled` set, soon after `cancel` is.
pub fn search(
    claude_dir: &Path,
    projects: &[Project],
    query: &str,
    options: Options,
    cancel: &AtomicBool,
    found: impl FnMut(Found),
) -> Summary {
    run(claude_dir, projects, query, options, cancel, true, found)
}

/// `prefilter` off parses every line, which the tests compare with.
fn run(
    claude_dir: &Path,
    projects: &[Project],
    query: &str,
    options: Options,
    cancel: &AtomicBool,
    prefilter: bool,
    mut found: impl FnMut(Found),
) -> Summary {
    let mut summary = Summary::default();
    let terms = terms(query);
    if !terms.is_empty() {
        let mut missed = Missed::default();
        let sessions = sessions(
            claude_dir,
            projects,
            options.tool_output,
            cancel,
            &mut missed,
        );
        summary.unreadable = missed.files;
        summary.unreadable_folders = missed.folders;
        let threads = match options.threads {
            0 => std::thread::available_parallelism()
                .map_or(1, |n| n.get() / 2)
                .clamp(1, MAX_THREADS),
            threads => threads,
        };
        let next = AtomicUsize::new(0);
        std::thread::scope(|scope| {
            let (send, receive) = mpsc::channel();
            for _ in 0..threads.min(sessions.len()) {
                let send = send.clone();
                let (sessions, terms, next) = (&sessions, &terms, &next);
                scope.spawn(move || {
                    while !cancel.load(Ordering::Relaxed) {
                        let at = next.fetch_add(1, Ordering::Relaxed);
                        let Some(session) = sessions.get(at) else {
                            break;
                        };
                        let outcome =
                            search_session(session, terms, options.tool_output, prefilter, cancel);
                        if send.send((at, outcome)).is_err() {
                            break;
                        }
                    }
                });
            }
            drop(send);
            // Those done ahead of an older one wait here for their turn.
            let mut waiting = BTreeMap::new();
            let mut turn = 0;
            for (at, outcome) in receive {
                waiting.insert(at, outcome);
                while let Some(outcome) = waiting.remove(&turn) {
                    turn += 1;
                    summary.sessions += u32::from(outcome.searched);
                    summary.bytes += outcome.read.bytes;
                    summary.unreadable += outcome.read.unreadable;
                    summary.long_lines += outcome.read.long_lines;
                    if let Some(result) = outcome.found {
                        if !cancel.load(Ordering::Relaxed) {
                            summary.results += 1;
                            found(result);
                        }
                    }
                }
            }
        });
    }
    summary.cancelled = cancel.load(Ordering::Relaxed);
    summary
}

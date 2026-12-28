//! Quick open: the files of a project held in memory, and the search over them.

use std::collections::VecDeque;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use serde::Serialize;

use crate::ignores::Rules;
use crate::listing::is_folder;
use crate::{paths, Result};

/// The most files a list takes.
pub const QUICK_OPEN_CAP: usize = 100_000;

const MATCHED: i32 = 16;
const IN_NAME: i32 = 8;
const WORD_START: i32 = 24;
const CONSECUTIVE: i32 = 20;
const PREFIX: i32 = 100;
const NONE: i32 = i32::MIN / 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct QuickOpenList {
    pub count: usize,
    pub truncated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct QuickOpenMatch {
    pub path: String,
    pub relative: String,
    /// UTF-16 offsets in `relative`.
    pub positions: Vec<u32>,
}

struct Entry {
    relative: String,
    /// One lower case character for each of `relative`.
    lower: Vec<char>,
    /// What matching each of them is worth.
    worth: Vec<i32>,
    name: usize,
    /// Which characters occur, to pass over most files at once.
    mask: u64,
}

pub struct QuickIndex {
    root: PathBuf,
    /// By file name; an empty query gives the first of them.
    entries: Vec<Entry>,
    truncated: bool,
}

fn lower(c: char) -> char {
    c.to_lowercase().next().unwrap_or(c)
}

fn bit(c: char) -> u64 {
    1 << (u32::from(c) % 64)
}

impl Entry {
    fn new(relative: String) -> Entry {
        let name_byte = relative.rfind('/').map_or(0, |at| at + 1);
        let name = relative[..name_byte].chars().count();
        let mut before = '/';
        let mut entry = Entry {
            lower: Vec::new(),
            worth: Vec::new(),
            name,
            mask: 0,
            relative,
        };
        for (i, c) in entry.relative.chars().enumerate() {
            let start = matches!(before, '/' | '_' | '-' | '.' | ' ')
                || (before.is_lowercase() && c.is_uppercase());
            let mut worth = MATCHED;
            if i >= name {
                worth += IN_NAME;
            }
            if start {
                worth += WORD_START;
            }
            before = c;
            entry.lower.push(lower(c));
            entry.worth.push(worth);
            entry.mask |= bit(lower(c));
        }
        entry
    }

    /// The best score of `term` as a subsequence; its places go into `places` when asked.
    fn score(
        &self,
        term: &[char],
        rows: &mut Vec<i32>,
        places: Option<&mut Vec<usize>>,
    ) -> Option<i32> {
        let text = &self.lower;
        // Most files do not hold the term at all.
        let length = term.len();
        let mut left = text.iter();
        if !term.iter().all(|c| left.any(|t| t == c)) {
            return None;
        }

        let width = text.len();
        rows.clear();
        rows.resize(width * length, NONE);
        // No match of a character lies before this.
        let mut start = 0usize;
        for (i, &c) in term.iter().enumerate() {
            let (done, row) = rows.split_at_mut(i * width);
            let previous = &done[done.len().saturating_sub(width)..];
            // The best of the previous row further back than the neighbour.
            let mut far = NONE;
            if i > 0 {
                for &score in &previous[..start.saturating_sub(2)] {
                    far = far.max(score);
                }
            }
            let mut earliest = width;
            for j in start..width {
                if i > 0 && j >= 2 {
                    far = far.max(previous[j - 2]);
                }
                if text[j] != c {
                    continue;
                }
                row[j] = if i == 0 {
                    self.worth[j]
                } else {
                    let near = previous[j - 1].saturating_add(CONSECUTIVE);
                    let best = near.max(far);
                    if best <= NONE / 2 {
                        continue;
                    }
                    best + self.worth[j]
                };
                earliest = earliest.min(j);
            }
            start = earliest + 1;
        }

        let last = &rows[(length - 1) * width..];
        let (mut at, mut best) = (0, NONE);
        for (j, &score) in last.iter().enumerate() {
            if score > best {
                (at, best) = (j, score);
            }
        }
        if best <= NONE / 2 {
            return None;
        }
        let prefix = text[self.name..].starts_with(term);
        if let Some(places) = places {
            if prefix {
                places.extend(self.name..self.name + length);
            } else {
                for i in (0..length).rev() {
                    places.push(at);
                    if i == 0 {
                        break;
                    }
                    let previous = &rows[(i - 1) * width..i * width];
                    let want = rows[i * width + at] - self.worth[at];
                    at = if previous[at - 1].saturating_add(CONSECUTIVE) == want {
                        at - 1
                    } else {
                        // `want` came from further back.
                        previous[..at - 1]
                            .iter()
                            .rposition(|&s| s == want)
                            .unwrap_or(at - 1)
                    };
                }
            }
        }
        Some(if prefix { best + PREFIX } else { best })
    }
}

impl QuickIndex {
    /// `relative` uses `/`.
    pub fn from_paths(root: &Path, relative: Vec<String>) -> QuickIndex {
        let mut entries: Vec<Entry> = relative.into_iter().map(Entry::new).collect();
        entries.sort_by(|a, b| {
            let name = |e: &'_ Entry| e.relative.rfind('/').map_or(0, |at| at + 1);
            paths::natural(&a.relative[name(a)..], &b.relative[name(b)..])
                .then_with(|| paths::natural(&a.relative, &b.relative))
        });
        QuickIndex {
            root: paths::plain(root),
            entries,
            truncated: false,
        }
    }

    /// Lists what is not ignored, nearest the root first; links to folders are not entered.
    /// `None` once `cancel` is set.
    pub fn build(root: &Path, cap: usize, cancel: &AtomicBool) -> Result<Option<QuickIndex>> {
        let root = paths::plain(root);
        let mut listed = Some(fs::read_dir(&root)?);
        let mut files = Vec::new();
        let mut truncated = false;
        // The rules of the folder above the root; the root's own are read like any other.
        let mut queue = VecDeque::new();
        queue.push_back((root.clone(), String::new(), Rules::at(&root, &root)));

        'walk: while let Some((folder, prefix, rules)) = queue.pop_front() {
            if cancel.load(Ordering::Relaxed) {
                return Ok(None);
            }
            let Some(entries) = listed.take().or_else(|| fs::read_dir(&folder).ok()) else {
                continue;
            };
            let entries: Vec<_> = entries
                .flatten()
                .filter_map(|e| Some((e.file_name(), e.metadata().ok()?)))
                .collect();
            let rules = if prefix.is_empty() {
                rules
            } else {
                let has = |name: &str| entries.iter().any(|(n, _)| n.eq_ignore_ascii_case(name));
                let mut own = rules;
                own.enter(&folder, has(".git"), has(".gitignore"));
                own
            };
            for (name, meta) in entries {
                let path = folder.join(&name);
                let is_dir = is_folder(&meta);
                if (is_dir && meta.is_symlink()) || rules.ignores(&path, is_dir) {
                    continue;
                }
                let relative = format!("{prefix}{}", name.to_string_lossy());
                if is_dir {
                    queue.push_back((path, relative + "/", rules.clone()));
                } else if files.len() < cap {
                    files.push(relative);
                } else {
                    truncated = true;
                    break 'walk;
                }
            }
        }
        let mut index = QuickIndex::from_paths(&root, files);
        index.truncated = truncated;
        Ok(Some(index))
    }

    pub fn summary(&self) -> QuickOpenList {
        QuickOpenList {
            count: self.entries.len(),
            truncated: self.truncated,
        }
    }

    /// Best first. Spaces separate terms that must all match.
    pub fn query(&self, query: &str, limit: usize) -> Vec<QuickOpenMatch> {
        let terms: Vec<Vec<char>> = query
            .split_whitespace()
            .map(|t| {
                t.chars()
                    .map(|c| lower(if c == '\\' { '/' } else { c }))
                    .collect()
            })
            .collect();
        if terms.is_empty() {
            return self
                .entries
                .iter()
                .take(limit)
                .map(|e| self.matched(e, &[]))
                .collect();
        }
        let mask = terms.iter().flatten().fold(0, |m, &c| m | bit(c));

        let threads = std::thread::available_parallelism().map_or(1, |n| n.get().min(8));
        let size = (self.entries.len() / threads).max(2_000);
        let search = |from: usize, part: &[Entry]| {
            let mut rows = Vec::new();
            let mut found = Vec::new();
            'entry: for (i, entry) in part.iter().enumerate() {
                if entry.mask & mask != mask {
                    continue;
                }
                let mut total = 0;
                for term in &terms {
                    match entry.score(term, &mut rows, None) {
                        Some(score) => total += score,
                        None => continue 'entry,
                    }
                }
                found.push((std::cmp::Reverse(total), entry.lower.len(), from + i));
            }
            found
        };
        let mut found: Vec<_> = std::thread::scope(|scope| {
            let parts: Vec<_> = self
                .entries
                .chunks(size)
                .enumerate()
                .map(|(n, part)| scope.spawn(move || search(n * size, part)))
                .collect();
            parts
                .into_iter()
                .flat_map(|p| p.join().expect("a search thread panicked"))
                .collect()
        });
        if found.len() > limit {
            found.select_nth_unstable(limit);
            found.truncate(limit);
        }
        found.sort_unstable();
        found
            .into_iter()
            .map(|(_, _, i)| self.matched(&self.entries[i], &terms))
            .collect()
    }

    fn matched(&self, entry: &Entry, terms: &[Vec<char>]) -> QuickOpenMatch {
        let mut places = Vec::new();
        let mut rows = Vec::new();
        for term in terms {
            entry.score(term, &mut rows, Some(&mut places));
        }
        places.sort_unstable();
        places.dedup();
        let mut wanted = places.into_iter().peekable();
        let mut offset = 0;
        let mut positions = Vec::new();
        for (i, c) in entry.relative.chars().enumerate() {
            if wanted.next_if_eq(&i).is_some() {
                positions.push(offset);
            }
            offset += c.len_utf16() as u32;
        }
        QuickOpenMatch {
            path: paths::string(&self.root.join(entry.relative.replace('/', "\\"))),
            relative: entry.relative.clone(),
            positions,
        }
    }
}

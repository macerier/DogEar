//! What a piece of terminal output points at. A hover asks this, so nothing here may contact
//! another machine: the form of a path is judged first, and links are read, not followed.

use std::fs;
use std::path::{Component, Path, PathBuf, Prefix};

use serde::Serialize;

use crate::listing::{is_folder, EntryKind};
use crate::{paths, win};

const DRIVE_UNKNOWN: u32 = 0;
const DRIVE_NO_ROOT_DIR: u32 = 1;
const DRIVE_REMOTE: u32 = 4;
/// Links that lead to links.
const DEPTH: u32 = 16;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ResolvedPath {
    pub path: String,
    pub kind: EntryKind,
}

/// For each candidate, what exists there.
pub fn paths_resolve(cwd: &str, candidates: &[String]) -> Vec<Option<ResolvedPath>> {
    candidates
        .iter()
        .map(|candidate| resolve(cwd, candidate))
        .collect()
}

fn resolve(cwd: &str, candidate: &str) -> Option<ResolvedPath> {
    let full = full_path(cwd, candidate)?;
    let kind = probe(&full, DEPTH)?;
    Some(ResolvedPath {
        path: paths::string(&paths::on_disk(&full)),
        kind,
    })
}

/// `X:` and what follows it.
fn drive(path: &str) -> Option<(char, &str)> {
    let mut chars = path.chars();
    let letter = chars.next().filter(char::is_ascii_alphabetic)?;
    let rest = chars.as_str().strip_prefix(':')?;
    Some((letter.to_ascii_uppercase(), rest))
}

/// The absolute path a candidate stands for, `.` and `..` worked out, or nothing for the forms
/// that are not looked at.
fn full_path(cwd: &str, candidate: &str) -> Option<PathBuf> {
    let text = candidate.replace('/', "\\");
    if text.is_empty() || text.starts_with(r"\\") {
        return None;
    }
    // `/c/...` of Git Bash.
    let bash = text.strip_prefix('\\').and_then(|rest| {
        let mut chars = rest.chars();
        let letter = chars.next().filter(char::is_ascii_alphabetic)?;
        let after = chars.as_str();
        (after.is_empty() || after.starts_with('\\')).then(|| format!("{letter}:\\{after}"))
    });
    let text = if let Some(bash) = bash {
        bash
    } else if text == "~" || text.starts_with(r"~\") {
        let home = std::env::var("USERPROFILE").ok()?;
        format!("{home}{}", &text[1..])
    } else if text.starts_with('\\') {
        return None;
    } else if drive(&text).is_some() {
        text
    } else {
        format!("{}\\{text}", cwd.replace('/', "\\").trim_end_matches('\\'))
    };

    let (letter, rest) = drive(&text)?;
    let mut parts: Vec<&str> = Vec::new();
    for part in rest.strip_prefix('\\')?.split('\\') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            name if paths::is_good_name(name) => parts.push(name),
            _ => return None,
        }
    }
    let mut full = PathBuf::from(format!("{letter}:\\"));
    full.extend(parts);
    Some(full)
}

fn is_local_device(device: &str) -> bool {
    let lower = device.to_ascii_lowercase();
    !["\\mup", "redirector", "\\??\\unc\\", "\\webdav"]
        .iter()
        .any(|remote| lower.contains(remote))
}

/// A mapped drive, or one `subst` put on a share, is another machine.
fn is_local_drive(letter: char, depth: u32) -> bool {
    let Some(device) = win::drive_device(letter) else {
        return false;
    };
    if !is_local_device(&device) {
        return false;
    }
    if let Some((under, _)) = device.strip_prefix(r"\??\").and_then(drive) {
        return depth > 0 && is_local_drive(under, depth - 1);
    }
    !matches!(
        win::drive_type(letter),
        DRIVE_UNKNOWN | DRIVE_NO_ROOT_DIR | DRIVE_REMOTE
    )
}

/// What is at `path`, going part by part so that no link is followed before its target is seen
/// to be local.
fn probe(path: &Path, depth: u32) -> Option<EntryKind> {
    let mut parts = path.components();
    let Some(Component::Prefix(prefix)) = parts.next() else {
        return None;
    };
    match prefix.kind() {
        Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) => {
            if !is_local_drive(char::from(letter).to_ascii_uppercase(), DEPTH) {
                return None;
            }
        }
        // A volume without a letter, mounted in a folder.
        Prefix::Verbatim(name) if name.to_string_lossy().starts_with("Volume{") => {}
        _ => return None,
    }
    let mut at = PathBuf::from(prefix.as_os_str());
    at.push("\\");
    let mut kind = EntryKind::Dir;
    for part in parts {
        let Component::Normal(name) = part else {
            continue;
        };
        if kind != EntryKind::Dir {
            return None;
        }
        at.push(name);
        let meta = fs::symlink_metadata(&at).ok()?;
        if meta.is_symlink() {
            if depth == 0 {
                return None;
            }
            let target = fs::read_link(&at).ok()?;
            let target = lexical(&at.parent()?.join(target));
            kind = probe(&target, depth - 1)?;
        } else if is_folder(&meta) {
            kind = EntryKind::Dir;
        } else {
            kind = EntryKind::File;
        }
    }
    Some(kind)
}

/// Whether something is there, on this machine: the form is judged first and no link is
/// followed off it.
pub(crate) fn is_local(path: &Path) -> bool {
    probe(&lexical(path), DEPTH).is_some()
}

/// What each path is, looking only at what is on this machine: `None` for the rest and for what
/// is not there. Safe to ask while files are still being dragged over the window.
pub fn local_kinds(paths: &[PathBuf]) -> Vec<Option<EntryKind>> {
    paths
        .iter()
        .map(|path| probe(&lexical(path), DEPTH))
        .collect()
}

/// `.` and `..` of a link target, worked out without looking.
fn lexical(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn devices_of_other_machines_are_told_apart() {
        for remote in [
            r"\Device\LanmanRedirector\;Z:000000000003e7\server\share",
            r"\Device\Mup\;LanmanRedirector\server\share",
            r"\??\UNC\server\share",
            r"\Device\WebDavRedirector\;Y:0\server\x",
        ] {
            assert!(!is_local_device(remote), "{remote}");
        }
        assert!(is_local_device(r"\Device\HarddiskVolume3"));
        assert!(is_local_device(r"\??\C:\work"));
    }

    #[test]
    fn a_drive_that_does_not_exist_is_not_looked_at() {
        let free = ('D'..='Z').rev().find(|&l| win::drive_device(l).is_none());
        if let Some(letter) = free {
            assert!(!is_local_drive(letter, DEPTH));
        }
    }
}

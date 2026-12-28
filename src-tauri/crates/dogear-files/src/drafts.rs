//! Text not saved yet: one JSON file per tab. The text is private, so nothing here puts it in
//! an error.

use std::collections::HashSet;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use dogear_core::{write_atomic, RetryPolicy};
use serde::{Deserialize, Serialize};

use crate::text::retry;
use crate::{DiskStamp, FilesError, Result, TextFormat};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Draft {
    pub path: String,
    pub text: String,
    pub format: TextFormat,
    /// Of the file the edits were made on; `None` when it was gone.
    pub base: Option<DiskStamp>,
}

/// Where drafts of no tab are kept, and how long and how many of them.
const ORPHANS: &str = "orphans";
const ORPHAN_SECONDS: u64 = 30 * 24 * 3600;
const ORPHAN_CAP: usize = 50;

fn is_uuid(id: &str) -> bool {
    let groups: Vec<&str> = id.split('-').collect();
    groups.iter().map(|g| g.len()).eq([8, 4, 4, 4, 12])
        && groups
            .iter()
            .all(|g| g.bytes().all(|b| b.is_ascii_hexdigit()))
}

/// The id becomes a file name, so only a UUID in its usual form passes.
fn file_of(folder: &Path, tab_id: &str) -> Result<PathBuf> {
    if !is_uuid(tab_id) {
        return Err(FilesError::BadTabId);
    }
    Ok(folder.join(format!("{}.json", tab_id.to_ascii_lowercase())))
}

#[derive(Debug, PartialEq, Eq)]
pub enum DraftRead {
    None,
    Found(Draft),
    /// The file did not hold a draft; where it is kept now.
    SetAside(PathBuf),
}

/// A file that does not hold a draft is kept under another name and counts as none. `None` is
/// also the answer only when there is no file: one held by another program is waited for, and
/// then an error.
pub fn draft_load(folder: &Path, tab_id: &str) -> Result<Option<Draft>> {
    Ok(match draft_read(folder, tab_id)? {
        DraftRead::Found(draft) => Some(draft),
        DraftRead::None | DraftRead::SetAside(_) => None,
    })
}

/// `draft_load`, saying when a file was set aside.
pub fn draft_read(folder: &Path, tab_id: &str) -> Result<DraftRead> {
    let file = file_of(folder, tab_id)?;
    let bytes = match retry(|| fs::read(&file)) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(DraftRead::None),
        Err(error) => return Err(error.into()),
    };
    match serde_json::from_slice(&bytes) {
        Ok(draft) => Ok(DraftRead::Found(draft)),
        Err(_) => {
            let now = SystemTime::now().duration_since(UNIX_EPOCH);
            let stamp = now.unwrap_or_default().as_millis();
            let aside = file.with_extension(format!("{stamp}.corrupt"));
            retry(|| fs::rename(&file, &aside))?;
            Ok(DraftRead::SetAside(aside))
        }
    }
}

pub fn draft_save(folder: &Path, tab_id: &str, draft: &Draft) -> Result<()> {
    let file = file_of(folder, tab_id)?;
    let bytes = serde_json::to_vec(draft).map_err(io::Error::from)?;
    Ok(write_atomic(&file, &bytes, &RetryPolicy::default())?)
}

/// Moves the drafts of tabs that are not in `keep` to `orphans`, from where they go after a
/// month, or when more than `ORPHAN_CAP` newer ones are there. To be called with every file
/// tab there is, before new ones are made.
pub fn drafts_prune(folder: &Path, keep: &[String]) -> Result<()> {
    let keep: HashSet<String> = keep.iter().map(|id| id.to_ascii_lowercase()).collect();
    let entries = match fs::read_dir(folder) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.into()),
    };
    let aside = folder.join(ORPHANS);
    let now = UNIX_EPOCH.elapsed().unwrap_or_default().as_secs();
    let mut failed = Ok(());
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(id) = name.to_str().and_then(|n| n.strip_suffix(".json")) else {
            continue;
        };
        if !is_uuid(id) || keep.contains(&id.to_ascii_lowercase()) {
            continue;
        }
        fs::create_dir_all(&aside)?;
        // The name says when it was moved; the time of the file says when it was written.
        let to = aside.join(format!("{id}.{now}.json"));
        if let Err(error) = retry(|| fs::rename(entry.path(), &to)) {
            failed = Err(error.into());
        }
    }
    drop_orphans(&aside, now);
    failed
}

fn drop_orphans(aside: &Path, now: u64) {
    let Ok(entries) = fs::read_dir(aside) else {
        return;
    };
    let mut orphans: Vec<(u64, PathBuf)> = entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name();
            let (id, moved) = name.to_str()?.strip_suffix(".json")?.split_once('.')?;
            let moved = moved.parse().ok().filter(|_| is_uuid(id))?;
            Some((moved, entry.path()))
        })
        .collect();
    orphans.sort_by(|a, b| b.cmp(a));
    for (index, (moved, file)) in orphans.into_iter().enumerate() {
        if index >= ORPHAN_CAP || now.saturating_sub(moved) > ORPHAN_SECONDS {
            let _ = fs::remove_file(file);
        }
    }
}

pub fn draft_delete(folder: &Path, tab_id: &str) -> Result<()> {
    match fs::remove_file(file_of(folder, tab_id)?) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error.into()),
        _ => Ok(()),
    }
}

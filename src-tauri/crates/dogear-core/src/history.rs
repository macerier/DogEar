//! The saved text of shell tabs: one file per tab in the state folder. The text is private, so
//! nothing here puts it in an error.

use std::fs::{self, File};
use std::io;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use uuid::Uuid;

use crate::atomic::{held_by_another_program, write_atomic, RetryPolicy};

pub const HISTORY_DIR: &str = "history";
/// Far above what the page sends; a file beyond it is neither written nor read.
pub const HISTORY_MAX_BYTES: usize = 32 * 1024 * 1024;

const SUFFIX: &str = ".ans";

fn path(state_dir: &Path, tab: Uuid) -> PathBuf {
    state_dir.join(HISTORY_DIR).join(format!("{tab}{SUFFIX}"))
}

pub fn save_history(state_dir: &Path, tab: Uuid, text: &[u8]) -> io::Result<()> {
    if text.len() > HISTORY_MAX_BYTES {
        return Err(io::ErrorKind::FileTooLarge.into());
    }
    write_atomic(&path(state_dir, tab), text, &RetryPolicy::default())
}

#[derive(Debug, PartialEq, Eq)]
pub struct SavedHistory {
    pub text: String,
    /// When the session it comes from ended: the time of the file, in Unix ms.
    pub saved_at: u64,
}

/// `Ok(None)` when there is nothing to show; an error when there is a file that could not
/// be read, which must then not be written over.
pub fn load_history(state_dir: &Path, tab: Uuid) -> io::Result<Option<SavedHistory>> {
    let path = path(state_dir, tab);
    let read = RetryPolicy::default().run(held_by_another_program, || {
        let meta = fs::metadata(&path)?;
        if meta.len() > HISTORY_MAX_BYTES as u64 {
            return Ok(None);
        }
        Ok(Some((meta.modified()?, fs::read(&path)?)))
    });
    let (modified, bytes) = match read {
        Ok(Some(found)) => found,
        Ok(None) => return Ok(None),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    let since = modified.duration_since(UNIX_EPOCH).unwrap_or_default();
    Ok(Some(SavedHistory {
        text: String::from_utf8_lossy(&bytes).into_owned(),
        saved_at: u64::try_from(since.as_millis()).unwrap_or(u64::MAX),
    }))
}

/// Says that the session the file holds ends now.
pub fn end_history(state_dir: &Path, tab: Uuid) -> io::Result<()> {
    let file = File::options().write(true).open(path(state_dir, tab))?;
    file.set_modified(SystemTime::now())
}

/// Removes the files whose name `keep` does not accept, temporary ones of a write that was cut
/// short included. What stays behind is met again at the next start.
fn remove_where(state_dir: &Path, keep: impl Fn(&str) -> bool) -> io::Result<()> {
    let entries = match fs::read_dir(state_dir.join(HISTORY_DIR)) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    let mut failed = Ok(());
    for entry in entries {
        let entry = entry?;
        if !entry.file_name().to_str().is_some_and(&keep) {
            if let Err(error) = fs::remove_file(entry.path()) {
                failed = Err(error);
            }
        }
    }
    failed
}

pub fn remove_history(state_dir: &Path, tab: Uuid) -> io::Result<()> {
    let name = tab.to_string();
    remove_where(state_dir, |file| !file.starts_with(&name))
}

pub fn clear_history(state_dir: &Path) -> io::Result<()> {
    remove_where(state_dir, |_| false)
}

/// Only for a state that was read as it was written: any other does not tell which tabs are gone.
pub fn keep_history_of(state_dir: &Path, tabs: &[Uuid]) -> io::Result<()> {
    let names: Vec<String> = tabs.iter().map(|tab| format!("{tab}{SUFFIX}")).collect();
    remove_where(state_dir, |file| names.iter().any(|name| name == file))
}

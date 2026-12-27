//! The one-time copy of the state kept under the old name of the application,
//! Organisator. The old folder is only read: an old copy of the application may
//! be running and writing it.

use std::fs;
use std::io;
use std::path::Path;
use std::time::Duration;

use crate::atomic::{held_by_another_program, write_atomic, RetryPolicy};
use crate::load::{read, STATE_FILE};
use crate::settings::SETTINGS_FILE;

const SESSIONS: &str = "sessions";

/// Long enough to outlast a scanner or a save of the old application.
const PATIENCE: RetryPolicy = RetryPolicy {
    attempts: 20,
    delay: Duration::from_millis(100),
};

/// Copies the saved state, the settings and the session records from `old` to
/// `new`, when `new` does not exist and `old` does. `new` appears with all of it
/// or not at all. Returns whether it copied.
pub fn copy_old_state(old: &Path, new: &Path) -> io::Result<bool> {
    if exists(new)?.is_some() || !exists(old)?.is_some_and(|old| old.is_dir()) {
        return Ok(false);
    }
    let name = new
        .file_name()
        .ok_or_else(|| io::Error::from(io::ErrorKind::InvalidInput))?;
    let mut temp = name.to_os_string();
    temp.push(format!(".copy-{}", std::process::id()));
    let temp = new.with_file_name(temp);
    fs::create_dir(&temp)?;
    let copied = fill(old, &temp)
        .and_then(|()| PATIENCE.run(held_by_another_program, || fs::rename(&temp, new)));
    if copied.is_err() {
        let _ = fs::remove_dir_all(&temp);
    }
    copied.map(|()| true)
}

/// `None` only when there is nothing at `path`; not being able to tell is an error.
fn exists(path: &Path) -> io::Result<Option<fs::Metadata>> {
    match fs::metadata(path) {
        Ok(meta) => Ok(Some(meta)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn fill(old: &Path, new: &Path) -> io::Result<()> {
    for name in [STATE_FILE, SETTINGS_FILE] {
        copy(&old.join(name), &new.join(name))?;
    }
    let records = match fs::read_dir(old.join(SESSIONS)) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    for entry in records {
        let entry = entry?;
        let name = entry.file_name();
        let record = Path::new(&name)
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("json"));
        if record && !entry.path().is_dir() {
            copy(&entry.path(), &new.join(SESSIONS).join(name))?;
        }
    }
    Ok(())
}

/// A file that is not there, or no longer, is left out.
fn copy(from: &Path, to: &Path) -> io::Result<()> {
    match read(from, &PATIENCE)? {
        Some(bytes) => write_atomic(to, &bytes, &PATIENCE),
        None => Ok(()),
    }
}

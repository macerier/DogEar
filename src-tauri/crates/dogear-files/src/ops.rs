//! Making and renaming. Nothing here removes or writes over anything.

use std::fs::{self, File};
use std::io;
use std::path::Path;

use crate::{paths, win, FilesError, Result};

/// Makes an empty file, with the folders its name holds.
pub fn create(dir: &Path, name: &str) -> Result<String> {
    let parts: Vec<&str> = name.split(['/', '\\']).collect();
    if !parts.iter().all(|part| paths::is_good_name(part)) {
        return Err(FilesError::BadName(name.to_string()));
    }
    paths::exact_name(dir)?;
    let mut path = paths::on_disk(dir);
    if !path.is_dir() {
        return Err(io::Error::from(io::ErrorKind::NotFound).into());
    }
    path.extend(&parts);
    if let Some(folder) = path.parent() {
        fs::create_dir_all(folder)?;
    }
    File::options()
        .write(true)
        .create_new(true)
        .open(&path)
        .map_err(|error| {
            // A folder in the way answers "access denied", not "exists".
            if path.is_dir() {
                FilesError::Exists(name.to_string())
            } else {
                taken(error, name)
            }
        })?;
    Ok(paths::string(&paths::on_disk(&path)))
}

/// Gives `path` another name in the same folder.
pub fn rename(path: &Path, name: &str) -> Result<String> {
    if !paths::is_good_name(name) {
        return Err(FilesError::BadName(name.to_string()));
    }
    paths::exact_name(path)?;
    let from = paths::on_disk(path);
    let folder = from.parent().ok_or(FilesError::NotAFile)?;
    let to = folder.join(name);
    win::move_new(&from, &to).map_err(|error| taken(error, name))?;
    Ok(paths::string(&to))
}

fn taken(error: io::Error, name: &str) -> FilesError {
    match error.kind() {
        io::ErrorKind::AlreadyExists => FilesError::Exists(name.to_string()),
        _ => error.into(),
    }
}

//! One application instance per state folder.

use std::fs::{self, File, OpenOptions, TryLockError};
use std::io;
use std::path::Path;

pub const LOCK_FILE: &str = "instance.lock";

#[derive(Debug, thiserror::Error)]
pub enum LockError {
    #[error("the state folder is in use by another instance")]
    Held,
    #[error(transparent)]
    Io(#[from] io::Error),
}

/// Held for as long as the value lives; the system releases it if the process dies.
#[derive(Debug)]
pub struct StateLock {
    _file: File,
}

impl StateLock {
    pub fn acquire(folder: &Path) -> Result<Self, LockError> {
        fs::create_dir_all(folder)?;
        let file = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(false)
            .open(folder.join(LOCK_FILE))?;
        match file.try_lock() {
            Ok(()) => Ok(Self { _file: file }),
            Err(TryLockError::WouldBlock) => Err(LockError::Held),
            Err(TryLockError::Error(error)) => Err(error.into()),
        }
    }
}

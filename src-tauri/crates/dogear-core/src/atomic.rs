//! Replacing a file so that it always holds either the old or the new content.

use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

#[derive(Debug, Clone, Copy)]
pub struct RetryPolicy {
    pub attempts: u32,
    pub delay: Duration,
}

impl Default for RetryPolicy {
    fn default() -> Self {
        Self {
            attempts: 10,
            delay: Duration::from_millis(30),
        }
    }
}

impl RetryPolicy {
    /// Runs `operation` again while it fails and `retryable` says the failure may pass.
    pub(crate) fn run<T>(
        &self,
        retryable: impl Fn(&io::Error) -> bool,
        mut operation: impl FnMut() -> io::Result<T>,
    ) -> io::Result<T> {
        let mut attempt = 1;
        loop {
            match operation() {
                Err(error) if attempt < self.attempts && retryable(&error) => {
                    attempt += 1;
                    std::thread::sleep(self.delay);
                }
                result => return result,
            }
        }
    }
}

/// Access denied, sharing violation and lock violation: what a scanner or an
/// indexer holding the file looks like on Windows.
pub(crate) fn held_by_another_program(error: &io::Error) -> bool {
    cfg!(windows) && matches!(error.raw_os_error(), Some(5 | 32 | 33))
}

pub fn write_atomic(target: &Path, bytes: &[u8], retry: &RetryPolicy) -> io::Result<()> {
    let folder = target
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let name = target
        .file_name()
        .ok_or_else(|| io::Error::from(io::ErrorKind::InvalidInput))?
        .to_string_lossy();
    fs::create_dir_all(folder)?;
    remove_stale(folder, &name);

    let temp = temp_path(folder, &name);
    let result = write_synced(&temp, bytes)
        .and_then(|()| retry.run(held_by_another_program, || fs::rename(&temp, target)));
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

fn write_synced(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut file = File::create(path)?;
    file.write_all(bytes)?;
    file.sync_all()
}

fn temp_path(folder: &Path, name: &str) -> PathBuf {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let n = NEXT.fetch_add(1, Ordering::Relaxed);
    folder.join(format!("{name}.{}.{n}.tmp", std::process::id()))
}

/// A temp file of another process younger than this may still be written to.
const STALE_AFTER: Duration = Duration::from_secs(60);

/// Removes temp files left by earlier processes. Those of this process are
/// kept, and so are recent ones: somebody may be writing them.
fn remove_stale(folder: &Path, name: &str) {
    let Ok(entries) = fs::read_dir(folder) else {
        return;
    };
    for entry in entries.flatten() {
        let file_name = entry.file_name();
        let pid = file_name
            .to_str()
            .and_then(|f| {
                f.strip_prefix(name)?
                    .strip_prefix('.')?
                    .strip_suffix(".tmp")
            })
            .and_then(|middle| {
                let (pid, n) = middle.split_once('.')?;
                n.parse::<u64>().ok()?;
                pid.parse::<u32>().ok()
            });
        let old = || {
            let modified = entry.metadata().and_then(|m| m.modified());
            modified.is_ok_and(|m| m.elapsed().is_ok_and(|age| age > STALE_AFTER))
        };
        if pid.is_some_and(|pid| pid != std::process::id()) && old() {
            let _ = fs::remove_file(entry.path());
        }
    }
}

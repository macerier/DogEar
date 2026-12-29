//! Copying into a folder. Sources are only read; a file in the way is replaced only when asked,
//! and only once its whole replacement is beside it. Links are neither copied nor followed, and
//! none already in the destination is written through.

use std::fs::{self, Metadata};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};

use crate::text::COPY_PREFIX;
use crate::{paths, win, FilesError, Result};

/// What to do with the files the user was asked about. Folders over folders always merge.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OnConflict {
    Replace,
    Skip,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CopyFailure {
    pub path: String,
    pub message: String,
}

/// What a copy would meet. Nothing has been written.
#[derive(Debug, Default, Serialize)]
pub struct CopyCheck {
    /// Files of the destination that a source file has the name of.
    pub conflicts: Vec<String>,
    /// Folders of the destination that would be merged into.
    pub merged: Vec<String>,
    /// What would fail whatever is chosen.
    pub refused: Vec<CopyFailure>,
    /// Links that would be left out.
    pub links: Vec<String>,
    pub cancelled: bool,
}

/// What became of one source. The paths in the lists are those of the destination, except for
/// `links` and for failures to read, which name the source.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopiedSource {
    pub from: String,
    /// Where it goes; empty when the source has no name to give.
    pub to: String,
    /// Files written, the replaced ones included.
    pub files: usize,
    pub replaced: Vec<String>,
    pub skipped: Vec<String>,
    pub links: Vec<String>,
    pub failed: Vec<CopyFailure>,
}

/// One entry for each source reached, in their order.
#[derive(Debug, Default, Serialize)]
pub struct CopyReport {
    pub sources: Vec<CopiedSource>,
    pub cancelled: bool,
}

/// Which names of `dir` the sources would meet, all the way down.
pub fn copy_check(sources: &[PathBuf], dir: &Path, stop: &AtomicBool) -> Result<CopyCheck> {
    let mut check = CopyCheck::default();
    let written = AtomicUsize::new(0);
    let report = run(sources, dir, None, &[], stop, &written, &mut check)?;
    for source in report.sources {
        check.refused.extend(source.failed);
        check.links.extend(source.links);
    }
    check.cancelled = report.cancelled;
    Ok(check)
}

/// Copies files and folders into `dir`. Once `stop` is set nothing more is written; what was
/// already copied stays, and no half of a file does. `written` counts the files as they land.
/// `on_conflict` is the answer about `conflicts`, those of the check the user was shown; any
/// other name that is taken is left as it is and reported.
pub fn copy_into(
    sources: &[PathBuf],
    dir: &Path,
    on_conflict: OnConflict,
    conflicts: &[String],
    stop: &AtomicBool,
    written: &AtomicUsize,
) -> Result<CopyReport> {
    run(
        sources,
        dir,
        Some(on_conflict),
        conflicts,
        stop,
        written,
        &mut CopyCheck::default(),
    )
}

/// The check and the copy are one walk, so that they agree. No `choice` means write nothing.
struct Walk<'a> {
    choice: Option<OnConflict>,
    /// The keys of the files the choice is about.
    agreed: Vec<String>,
    stop: &'a AtomicBool,
    written: &'a AtomicUsize,
    check: &'a mut CopyCheck,
    /// Every source and the folders above it; writing over one of these would change a source.
    keep: Vec<Id>,
    /// The destination and the folders above it.
    above: Vec<Id>,
}

fn run(
    sources: &[PathBuf],
    dir: &Path,
    choice: Option<OnConflict>,
    conflicts: &[String],
    stop: &AtomicBool,
    written: &AtomicUsize,
    check: &mut CopyCheck,
) -> Result<CopyReport> {
    paths::exact_name(dir)?;
    let dir = paths::on_disk(dir);
    if !dir.is_dir() {
        return Err(io::Error::from(io::ErrorKind::NotFound).into());
    }
    let mut walk = Walk {
        choice,
        agreed: conflicts.iter().map(|p| paths::key(Path::new(p))).collect(),
        stop,
        written,
        check,
        keep: Vec::new(),
        above: ancestors(&dir),
    };
    for source in sources {
        walk.keep.extend(ancestors(&paths::on_disk(source)));
    }
    let mut report = CopyReport::default();
    let mut names: Vec<String> = Vec::new();
    for source in sources {
        if walk.stopped() {
            break;
        }
        let mut done = CopiedSource {
            from: paths::string(source),
            ..CopiedSource::default()
        };
        match named(source) {
            Ok((from, name)) => {
                let to = dir.join(&name);
                done.to = paths::string(&to);
                let lower = name.to_lowercase();
                if names.contains(&lower) {
                    // The second would meet what the first just wrote.
                    fail(&mut done, source, FilesError::Twice(name));
                } else {
                    names.push(lower);
                    walk.entry(&from, &to, true, &mut done);
                }
            }
            Err(error) => fail(&mut done, source, error),
        }
        report.sources.push(done);
    }
    report.cancelled = stop.load(Ordering::Relaxed);
    Ok(report)
}

/// The source as its folder spells it, and its name.
fn named(source: &Path) -> Result<(PathBuf, String)> {
    paths::exact_name(source)?;
    let from = paths::on_disk(source);
    let name = from
        .file_name()
        .ok_or(FilesError::NotAFile)?
        .to_string_lossy()
        .into_owned();
    if !paths::is_good_name(&name) {
        return Err(FilesError::BadName(name));
    }
    Ok((from, name))
}

fn fail(done: &mut CopiedSource, path: &Path, error: impl Into<FilesError>) {
    done.failed.push(CopyFailure {
        path: paths::string(path),
        message: error.into().to_string(),
    });
}

/// `Ok(None)` when nothing has the name. A link is not followed.
fn found(path: &Path) -> io::Result<Option<Metadata>> {
    match fs::symlink_metadata(path) {
        Ok(meta) => Ok(Some(meta)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

impl Walk<'_> {
    fn stopped(&self) -> bool {
        self.stop.load(Ordering::Relaxed)
    }

    fn entry(&mut self, from: &Path, to: &Path, top: bool, done: &mut CopiedSource) {
        if self.stopped() {
            return;
        }
        let name = to.file_name().unwrap_or_default().to_string_lossy();
        let source = match fs::symlink_metadata(from) {
            Ok(meta) => meta,
            Err(error) => return fail(done, from, error),
        };
        if source.is_symlink() {
            done.links.push(paths::string(from));
            return;
        }
        let there = match found(to) {
            Ok(there) => there,
            Err(error) => return fail(done, to, error),
        };
        if let Some(there) = &there {
            // A short name leads to a file the user was not told of.
            if let Some(real) = win::name_on_disk(to) {
                let real = real.to_string_lossy();
                if real.to_lowercase() != name.to_lowercase() {
                    let error = FilesError::ShortName(name.into_owned(), real.into_owned());
                    return fail(done, to, error);
                }
            }
            if there.is_symlink() {
                return fail(done, to, FilesError::LinkThere(name.into_owned()));
            }
            let target = Id::of(to);
            if target.same(&Id::of(from)) {
                return fail(done, from, FilesError::OntoItself(name.into_owned()));
            }
            if top && self.keep.iter().any(|kept| kept.same(&target)) {
                return fail(done, to, FilesError::HoldsSource(name.into_owned()));
            }
            if there.is_dir() != source.is_dir() {
                return fail(done, to, FilesError::OtherKind(name.into_owned()));
            }
        }
        if source.is_dir() {
            let id = Id::of(from);
            if self.above.iter().any(|folder| folder.same(&id)) {
                return fail(done, from, FilesError::IntoItself(name.into_owned()));
            }
            self.folder(from, to, there.is_some(), done);
        } else {
            self.file(from, to, there.is_some(), done);
        }
    }

    fn folder(&mut self, from: &Path, to: &Path, there: bool, done: &mut CopiedSource) {
        // Read before anything is made, so an unreadable folder leaves nothing behind.
        let mut children = match fs::read_dir(from).and_then(|entries| {
            entries
                .map(|e| Ok(e?.file_name()))
                .collect::<io::Result<Vec<_>>>()
        }) {
            Ok(children) => children,
            Err(error) => return fail(done, from, error),
        };
        children.sort();
        if there {
            self.check.merged.push(paths::string(to));
        } else if self.choice.is_some() {
            if let Err(error) = fs::create_dir(to) {
                let error = match error.kind() {
                    io::ErrorKind::AlreadyExists => FilesError::Exists(name_of(to)),
                    _ => error.into(),
                };
                return fail(done, to, error);
            }
        }
        for child in children {
            let name = child.to_string_lossy();
            // Joined as it is, such a name would be taken for another.
            if child.to_str().is_some() && !paths::is_good_name(&name) {
                fail(
                    done,
                    &from.join(&child),
                    FilesError::BadName(name.into_owned()),
                );
                continue;
            }
            self.entry(&from.join(&child), &to.join(&child), false, done);
        }
    }

    fn file(&mut self, from: &Path, to: &Path, there: bool, done: &mut CopiedSource) {
        if there {
            self.check.conflicts.push(paths::string(to));
        }
        let Some(choice) = self.choice else { return };
        if there && !self.agreed.contains(&paths::key(to)) {
            return fail(done, to, FilesError::Exists(name_of(to)));
        }
        if there && choice == OnConflict::Skip {
            done.skipped.push(paths::string(to));
            return;
        }
        match put(from, to, there, self.stop) {
            Ok(()) => {
                done.files += 1;
                self.written.fetch_add(1, Ordering::Relaxed);
                if there {
                    done.replaced.push(paths::string(to));
                }
            }
            // Cancelled in the middle: not a failure of this file.
            Err(_) if self.stopped() => {}
            Err(error) => fail(done, to, error),
        }
    }
}

fn name_of(path: &Path) -> String {
    let name = path.file_name().unwrap_or_default();
    name.to_string_lossy().into_owned()
}

/// Writes beside `to`, then takes its place; until then what was there is untouched. Without
/// `replace` the last step itself refuses a name that is taken.
fn put(from: &Path, to: &Path, replace: bool, stop: &AtomicBool) -> Result<()> {
    static COUNT: AtomicU32 = AtomicU32::new(0);
    // Short, so that a long name does not make one too long for a folder. The time is in the
    // name because the copy keeps that of its source.
    let temporary = to.with_file_name(format!(
        "{COPY_PREFIX}{}-{}-{}.tmp",
        std::process::id(),
        COUNT.fetch_add(1, Ordering::Relaxed),
        UNIX_EPOCH.elapsed().map_or(0, |d| d.as_secs())
    ));
    let written = win::copy_new(from, &temporary, stop).and_then(|()| {
        if replace {
            win::move_over(&temporary, to)
        } else {
            win::move_new(&temporary, to)
        }
    });
    written.map_err(|error| {
        remove(&temporary);
        match error.kind() {
            io::ErrorKind::AlreadyExists => FilesError::Exists(name_of(to)),
            io::ErrorKind::PermissionDenied
                if fs::metadata(to).is_ok_and(|m| m.permissions().readonly()) =>
            {
                FilesError::ReadOnly
            }
            _ => error.into(),
        }
    })
}

/// A copy of a read-only file is read-only too.
pub(crate) fn remove(path: &Path) {
    if let Ok(meta) = fs::metadata(path) {
        let mut permissions = meta.permissions();
        if permissions.readonly() {
            #[allow(clippy::permissions_set_readonly_false)]
            permissions.set_readonly(false);
            let _ = fs::set_permissions(path, permissions);
        }
    }
    let _ = fs::remove_file(path);
}

/// Which file or folder a path leads to, through links, other letter case and short names.
struct Id {
    number: Option<(u32, u64)>,
    path: String,
}

impl Id {
    fn of(path: &Path) -> Id {
        let real = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
        Id {
            number: win::file_id(&real),
            path: paths::key(&real),
        }
    }

    fn same(&self, other: &Id) -> bool {
        match (self.number, other.number) {
            (Some(a), Some(b)) => a == b,
            _ => self.path == other.path,
        }
    }
}

/// `path` and every folder above where it really is.
fn ancestors(path: &Path) -> Vec<Id> {
    let real = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    real.ancestors().map(Id::of).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_taken_after_the_look_is_refused_by_the_last_step() {
        let dir = tempfile::tempdir().unwrap();
        let (from, to) = (dir.path().join("from"), dir.path().join("to"));
        fs::write(&from, "new").unwrap();
        fs::write(&to, "came meanwhile").unwrap();
        let error = put(&from, &to, false, &AtomicBool::new(false)).unwrap_err();
        assert!(matches!(error, FilesError::Exists(_)), "{error}");
        assert_eq!(fs::read(&to).unwrap(), b"came meanwhile");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
    }

    #[test]
    fn a_file_cancelled_on_the_way_leaves_the_old_one_and_no_part() {
        let dir = tempfile::tempdir().unwrap();
        let (from, to) = (dir.path().join("from"), dir.path().join("to"));
        fs::write(&from, vec![1; 1 << 20]).unwrap();
        fs::write(&to, "old").unwrap();
        assert!(put(&from, &to, true, &AtomicBool::new(true)).is_err());
        assert_eq!(fs::read(&to).unwrap(), b"old");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
    }
}

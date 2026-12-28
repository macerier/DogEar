//! Installing the hook in Claude's `settings.json`. Losing a byte of that file
//! is not acceptable: it is changed as text, checked, backed up and replaced
//! atomically, and only after the user saw the change.

mod diff;
mod edit;
use dogear_core::jsonc;
mod plugin;

use std::collections::hash_map::DefaultHasher;
use std::fmt;
use std::fs::{self, OpenOptions};
use std::hash::{Hash, Hasher};
#[cfg(windows)]
use std::io::Read;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use dogear_core::{write_atomic, RetryPolicy};
use serde::{Deserialize, Serialize};

pub use diff::{DiffKind, DiffLine};
pub use edit::EXE_NAME;
pub use plugin::ensure;

const SETTINGS: &str = "settings.json";
const BOM: char = '\u{feff}';
/// How long to wait between two tries at a file another program holds.
#[cfg(windows)]
const PAUSE: Duration = Duration::from_millis(30);

#[derive(Debug, Clone)]
pub struct HookPaths {
    /// Claude's folder, the one holding `settings.json`.
    pub claude_dir: PathBuf,
    /// The application's state folder. Must be absolute.
    pub state_dir: PathBuf,
    /// The hook executable shipped with the application.
    pub bundled_exe: PathBuf,
}

impl HookPaths {
    pub fn settings_path(&self) -> PathBuf {
        self.claude_dir.join(SETTINGS)
    }

    pub fn installed_exe(&self) -> PathBuf {
        self.state_dir.join("hook").join(EXE_NAME)
    }

    fn command(&self) -> Result<String, HookError> {
        let exe = self.installed_exe();
        match exe.to_str() {
            Some(text) if exe.is_absolute() => Ok(text.replace('\\', "/")),
            _ => Err(HookError::Io(format!(
                "the state folder cannot be used in a command: {}",
                self.state_dir.display()
            ))),
        }
    }
}

/// `--claude-dir`, else `CLAUDE_CONFIG_DIR`, else `.claude` under `home`.
pub fn resolve_claude_dir(flag: Option<&Path>, config_dir: Option<&str>, home: &Path) -> PathBuf {
    flag.map(Path::to_path_buf)
        .or_else(|| config_dir.filter(|d| !d.is_empty()).map(PathBuf::from))
        .unwrap_or_else(|| home.join(".claude"))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum HookState {
    Missing,
    Installed,
    Outdated,
    Unreadable,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HookStatus {
    pub state: HookState,
    pub settings_path: String,
    pub detail: String,
    pub hooks_disabled: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum HookAction {
    Install,
    Uninstall,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HookPreview {
    pub action: HookAction,
    pub settings_path: String,
    pub creates: bool,
    pub fingerprint: String,
    pub lines: Vec<DiffLine>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HookApplied {
    pub status: HookStatus,
    pub backup_path: Option<String>,
}

#[derive(Debug)]
pub enum HookError {
    /// Not something that can be edited safely.
    Unreadable(String),
    /// The file is not the one that was previewed.
    Changed,
    ReadOnly(PathBuf),
    /// The edit failed its own check. Nothing was written.
    Check(String),
    Io(String),
}

impl fmt::Display for HookError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Unreadable(why) => write!(f, "settings.json cannot be edited: {why}"),
            Self::Changed => f.write_str("settings.json changed since the preview"),
            Self::ReadOnly(path) => write!(f, "{} is read-only", path.display()),
            Self::Check(why) => write!(f, "the change was not made: {why}"),
            Self::Io(why) => f.write_str(why),
        }
    }
}

impl std::error::Error for HookError {}

fn io_error(what: &str, path: &Path) -> impl FnOnce(io::Error) -> HookError {
    let what = format!("cannot {what} {}", path.display());
    move |error| HookError::Io(format!("{what}: {error}"))
}

/// The bytes of the settings file, `None` when there is no file.
fn load(path: &Path) -> Result<Option<Vec<u8>>, HookError> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        // A link that leads nowhere must not be replaced by a plain file.
        Err(e) if e.kind() == io::ErrorKind::NotFound && fs::symlink_metadata(path).is_err() => {
            Ok(None)
        }
        Err(e) => Err(HookError::Unreadable(e.to_string())),
    }
}

/// The text without its byte order mark, and whether it had one.
fn decode(bytes: &Option<Vec<u8>>) -> Result<(bool, &str), HookError> {
    let text = std::str::from_utf8(bytes.as_deref().unwrap_or_default())
        .map_err(|_| HookError::Unreadable("the file is not UTF-8".into()))?;
    Ok(match text.strip_prefix(BOM) {
        Some(body) => (true, body),
        None => (false, text),
    })
}

fn fingerprint(bytes: &Option<Vec<u8>>) -> String {
    let mut hasher = DefaultHasher::new();
    bytes.hash(&mut hasher);
    format!("{:016x}", hasher.finish())
}

struct Plan {
    original: Option<Vec<u8>>,
    result: Vec<u8>,
}

impl Plan {
    fn changes(&self) -> bool {
        self.original.as_deref().unwrap_or_default() != self.result
    }
}

fn plan(paths: &HookPaths, action: HookAction) -> Result<Plan, HookError> {
    let original = load(&paths.settings_path())?;
    let (bom, body) = decode(&original)?;
    let command = paths.command()?;
    let empty = body.trim().is_empty();
    let document = match empty {
        true => None,
        false => Some(edit::read(body).map_err(HookError::Unreadable)?),
    };
    let current = document
        .as_ref()
        .is_some_and(|d| edit::is_current(&d.root, &command));
    let without = || match empty {
        true => Ok(body.to_string()),
        false => edit::remove(body).map_err(HookError::Check),
    };
    let new = match action {
        HookAction::Install if current => body.to_string(),
        HookAction::Install => edit::add(&without()?, &command).map_err(HookError::Check)?,
        HookAction::Uninstall => without()?,
    };
    if new != body {
        let installed = (action == HookAction::Install).then_some(command.as_str());
        edit::verify(body, &new, installed).map_err(HookError::Check)?;
    }
    let mut result = Vec::new();
    if bom {
        result.extend_from_slice("\u{feff}".as_bytes());
    }
    result.extend_from_slice(new.as_bytes());
    Ok(Plan { original, result })
}

pub fn preview(paths: &HookPaths, action: HookAction) -> Result<HookPreview, HookError> {
    let plan = plan(paths, action)?;
    let (_, old) = decode(&plan.original)?;
    let text = String::from_utf8_lossy(&plan.result);
    Ok(HookPreview {
        action,
        settings_path: paths.settings_path().display().to_string(),
        creates: plan.original.is_none() && plan.changes(),
        fingerprint: fingerprint(&plan.original),
        lines: diff::lines(old, text.trim_start_matches(BOM)),
    })
}

/// Where a write has to go: through a link to the file it points at.
fn real_target(path: &Path) -> Result<PathBuf, HookError> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_symlink() => {
            fs::canonicalize(path).map_err(io_error("follow the link", path))
        }
        _ => Ok(path.to_path_buf()),
    }
}

fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis())
}

/// A copy next to the file that never replaces an earlier one, read back to be sure.
fn back_up(path: &Path, bytes: &[u8]) -> Result<PathBuf, HookError> {
    back_up_at(path, bytes, now_ms())
}

fn back_up_at(path: &Path, bytes: &[u8], time: u128) -> Result<PathBuf, HookError> {
    let base = format!("{}.dogear-backup-{time}", path.display());
    let mut n = 0;
    let (backup, mut file) = loop {
        let name = match n {
            0 => base.clone(),
            n => format!("{base}-{n}"),
        };
        match OpenOptions::new().write(true).create_new(true).open(&name) {
            Ok(file) => break (PathBuf::from(name), file),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists && n < 100 => n += 1,
            Err(e) => return Err(io_error("create the backup of", path)(e)),
        }
    };
    file.write_all(bytes)
        .and_then(|()| file.sync_all())
        .map_err(io_error("write", &backup))?;
    drop(file);
    if fs::read(&backup).map_err(io_error("check", &backup))? != bytes {
        return Err(HookError::Io(format!(
            "the backup {} differs from the original",
            backup.display()
        )));
    }
    Ok(backup)
}

/// Brings the hook program in the state folder up to the shipped one.
fn copy_exe(paths: &HookPaths) -> Result<(), HookError> {
    let shipped = fs::read(&paths.bundled_exe).map_err(io_error("read", &paths.bundled_exe))?;
    let target = paths.installed_exe();
    remove_set_aside(&target);
    if fs::read(&target).is_ok_and(|installed| installed == shipped) {
        return Ok(());
    }
    let retry = RetryPolicy::default();
    let Err(error) = write_atomic(&target, &shipped, &retry) else {
        return Ok(());
    };
    // A running program cannot be replaced, but it can be renamed.
    let aside = PathBuf::from(format!(
        "{}.{}-{}{SET_ASIDE}",
        target.display(),
        std::process::id(),
        now_ms()
    ));
    if fs::rename(&target, &aside).is_ok() {
        if write_atomic(&target, &shipped, &retry).is_ok() {
            return Ok(());
        }
        let _ = fs::rename(&aside, &target);
    }
    // An old program is better than none; `status` tells that it is old.
    match target.is_file() {
        true => Ok(()),
        false => Err(io_error("write", &target)(error)),
    }
}

const SET_ASIDE: &str = ".old";

/// The programs renamed aside earlier; one that still runs stays.
fn remove_set_aside(target: &Path) {
    let entries = target.parent().and_then(|dir| fs::read_dir(dir).ok());
    for entry in entries.into_iter().flatten().flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.starts_with(EXE_NAME) && name.ends_with(SET_ASIDE) {
            let _ = fs::remove_file(entry.path());
        }
    }
}

/// `between` runs after the last comparison and before the replacement; tests change the file there.
fn replace(
    path: &Path,
    plan: &Plan,
    between: &mut dyn FnMut(),
) -> Result<Option<PathBuf>, HookError> {
    let target = real_target(path)?;
    if fs::metadata(&target).is_ok_and(|m| m.permissions().readonly()) {
        return Err(HookError::ReadOnly(target));
    }
    let backup = match &plan.original {
        Some(bytes) => Some(back_up(path, bytes)?),
        None => None,
    };
    swap(path, &target, plan, between)?;
    let kept = backup.as_ref().map_or_else(String::new, |file| {
        format!("; what it held before is in {}", file.display())
    });
    let written = settled(&target).map_err(|error| {
        HookError::Io(format!(
            "cannot check {} after writing it: {error}{kept}",
            target.display()
        ))
    })?;
    if written != plan.result {
        return Err(HookError::Io(format!(
            "{} does not hold what was written{kept}",
            target.display()
        )));
    }
    Ok(backup)
}

/// Not `write_atomic`: Claude Code may write the file too, so it is compared
/// again right before every attempt to replace it, and what was replaced is
/// compared once more afterwards.
fn swap(
    path: &Path,
    target: &Path,
    plan: &Plan,
    between: &mut dyn FnMut(),
) -> Result<(), HookError> {
    if let Some(folder) = target.parent() {
        fs::create_dir_all(folder).map_err(io_error("create", folder))?;
    }
    let name = format!(
        "{}.dogear-{}-{}.tmp",
        target.display(),
        std::process::id(),
        now_ms()
    );
    let temp = PathBuf::from(name);
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temp)
        .map_err(io_error("create", &temp))?;
    let mut result = file
        .write_all(&plan.result)
        .and_then(|()| file.sync_all())
        .map_err(io_error("write", &temp));
    drop(file);
    if result.is_ok() {
        // Another program may hold the file for a moment.
        for attempt in 0..10 {
            if attempt > 0 {
                std::thread::sleep(Duration::from_millis(30));
            }
            match load(path) {
                Ok(now) if now != plan.original => result = Err(HookError::Changed),
                Ok(_) => {
                    between();
                    match exchange(&temp, target, plan) {
                        Ok(done) => {
                            result = done;
                            break;
                        }
                        Err(error) => result = Err(io_error("write", target)(error)),
                    }
                }
                Err(error) => result = Err(error),
            }
            if matches!(result, Err(HookError::Changed)) {
                break;
            }
        }
    }
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

/// Puts `temp` in place of `target`. An error means that nothing was replaced and
/// another attempt may succeed. A rename would drop what another program wrote
/// after the last comparison, so the replaced file is kept and looked at first.
#[cfg(windows)]
fn exchange(temp: &Path, target: &Path, plan: &Plan) -> io::Result<Result<(), HookError>> {
    let Some(original) = &plan.original else {
        return match move_new(temp, target) {
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => Ok(Err(HookError::Changed)),
            moved => moved.map(Ok),
        };
    };
    let replaced = temp.with_extension("replaced");
    match replace_file(target, temp, &replaced, original) {
        Ok(()) => {}
        Err(Failed::Clean(error)) => return Err(error),
        // Another attempt would write over what is left at `replaced`.
        Err(Failed::Aside(why)) => return Ok(Err(HookError::Io(why))),
    }
    if settled(&replaced).is_ok_and(|bytes| bytes == *original) {
        let _ = fs::remove_file(&replaced);
        return Ok(Ok(()));
    }
    Ok(put_back(&replaced, target, &plan.result))
}

#[cfg(not(windows))]
fn exchange(temp: &Path, target: &Path, _plan: &Plan) -> io::Result<Result<(), HookError>> {
    fs::rename(temp, target).map(Ok)
}

/// `theirs` is the file that was replaced, with what another program wrote to it.
/// It goes back, and what it replaces is looked at as well: a second change may
/// have come in the meantime.
#[cfg(windows)]
fn put_back(theirs: &Path, target: &Path, ours: &[u8]) -> Result<(), HookError> {
    let undone = theirs.with_extension("undone");
    go_back(theirs, target, &undone, ours).map_err(HookError::Io)?;
    if settled(&undone).is_ok_and(|bytes| bytes == ours) {
        let _ = fs::remove_file(&undone);
        return Err(HookError::Changed);
    }
    Err(HookError::Io(format!(
        "{} was changed twice while it was replaced; it holds the first change, \
         the other content is in {}",
        target.display(),
        undone.display()
    )))
}

/// Moves `theirs` to `target` and what stands there to `undone`. Whatever fails,
/// a file is left at `target`, unless another program deleted it.
#[cfg(windows)]
fn go_back(theirs: &Path, target: &Path, undone: &Path, ours: &[u8]) -> Result<(), String> {
    let (to, from, aside) = (target.display(), theirs.display(), undone.display());
    let mut attempt = 0;
    loop {
        match replace_file(target, theirs, undone, ours) {
            Ok(()) => return Ok(()),
            Err(Failed::Aside(why)) => {
                return Err(format!("{why}; the content to put back is in {from}"))
            }
            Err(Failed::Clean(_)) => {}
        }
        // A program that still writes to `theirs` does not let it be a replacement,
        // but it can be renamed.
        let error = match fs::rename(target, undone) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                return Err(format!(
                    "{to} was deleted by another program while it was replaced; \
                     what it held before is in {from}"
                ))
            }
            Err(error) => error,
            Ok(()) => match move_new(theirs, target) {
                Ok(()) => return Ok(()),
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
                    return Err(format!(
                        "{to} was written again by another program and holds that; \
                         earlier contents are in {from} and {aside}"
                    ))
                }
                Err(error) => {
                    restore(target, undone, ours)
                        .map_err(|why| format!("{why}; the content to put back is in {from}"))?;
                    error
                }
            },
        };
        attempt += 1;
        if attempt == 30 {
            return Err(format!(
                "{to} was replaced and holds the new content; what it held before \
                 could not be put back and is in {from}: {error}"
            ));
        }
        std::thread::sleep(PAUSE);
    }
}

/// For a `target` that was renamed to `backup` with nothing put in its place. An
/// error says what is left where; `content` is written if `backup` can not be read.
#[cfg(windows)]
fn restore(target: &Path, backup: &Path, content: &[u8]) -> Result<(), String> {
    let (to, from) = (target.display(), backup.display());
    let appeared = || format!("{to} was written by another program; what it held is in {from}");
    let mut attempt = 0;
    let error = loop {
        match move_new(backup, target) {
            Ok(()) => return Ok(()),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => return Err(appeared()),
            Err(error) if attempt == 9 => break error,
            Err(_) => std::thread::sleep(PAUSE),
        }
        attempt += 1;
    };
    let copy = fs::read(backup).unwrap_or_else(|_| content.to_vec());
    let temp = PathBuf::from(format!("{from}.restore"));
    let written = write_new(&temp, &copy).and_then(|()| move_new(&temp, target));
    Err(match written {
        Ok(()) => format!(
            "{to} holds a copy of what it held, because {from} could not be moved back: {error}"
        ),
        Err(e) => {
            let _ = fs::remove_file(&temp);
            match e.kind() {
                io::ErrorKind::AlreadyExists => appeared(),
                _ => format!("{to} is missing; its content is in {from}: {error}; {e}"),
            }
        }
    })
}

/// A new file, on the disk when this returns.
fn write_new(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut file = OpenOptions::new().write(true).create_new(true).open(path)?;
    file.write_all(bytes).and_then(|()| file.sync_all())
}

/// The content once nobody holds the file for writing: a program that opened it
/// before it was replaced can still be writing to it. A scanner that shares nothing
/// is waited for as well, up to three seconds.
#[cfg(windows)]
fn settled(path: &Path) -> io::Result<Vec<u8>> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{FILE_SHARE_DELETE, FILE_SHARE_READ};
    let mut attempt = 0;
    loop {
        let opened = OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_DELETE)
            .open(path);
        match opened {
            Ok(mut file) => {
                let mut bytes = Vec::new();
                return file.read_to_end(&mut bytes).map(|_| bytes);
            }
            Err(_) if attempt < 99 => std::thread::sleep(PAUSE),
            Err(error) => return Err(error),
        }
        attempt += 1;
    }
}

#[cfg(not(windows))]
fn settled(path: &Path) -> io::Result<Vec<u8>> {
    fs::read(path)
}

#[cfg(windows)]
fn wide(path: &Path) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    path.as_os_str().encode_wide().chain([0]).collect()
}

#[cfg(windows)]
enum Failed {
    /// `target` is as it was and nothing is left at the backup.
    Clean(io::Error),
    /// Something is left at the backup; this says what is where.
    Aside(String),
}

/// `ReplaceFileW`: `target` gets the file at `replacement`, and what it was is
/// left at `backup`. `content` is what `target` is believed to hold.
#[cfg(windows)]
fn replace_file(
    target: &Path,
    replacement: &Path,
    backup: &Path,
    content: &[u8],
) -> Result<(), Failed> {
    use windows_sys::Win32::Storage::FileSystem::{ReplaceFileW, REPLACEFILE_IGNORE_MERGE_ERRORS};
    let (to, from, kept) = (wide(target), wide(replacement), wide(backup));
    // SAFETY: the three paths end in zero and live across the call.
    let done = unsafe {
        ReplaceFileW(
            to.as_ptr(),
            from.as_ptr(),
            kept.as_ptr(),
            REPLACEFILE_IGNORE_MERGE_ERRORS,
            std::ptr::null(),
            std::ptr::null(),
        )
    };
    if done != 0 {
        return Ok(());
    }
    let error = io::Error::last_os_error();
    // It can fail after `target` was renamed to `backup`.
    if fs::symlink_metadata(backup).is_err() {
        return Err(Failed::Clean(error));
    }
    if fs::symlink_metadata(target).is_ok() {
        return Err(Failed::Aside(format!(
            "{} was written by another program; what it held before is in {}: {error}",
            target.display(),
            backup.display()
        )));
    }
    restore(target, backup, content).map_err(Failed::Aside)?;
    Err(Failed::Clean(error))
}

/// A move that fails when there is a file at `target` already.
#[cfg(windows)]
fn move_new(from: &Path, target: &Path) -> io::Result<()> {
    use windows_sys::Win32::Storage::FileSystem::MoveFileExW;
    let (from, to) = (wide(from), wide(target));
    // SAFETY: both paths end in zero and live across the call.
    match unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), 0) } {
        0 => Err(io::Error::last_os_error()),
        _ => Ok(()),
    }
}

/// Makes the change that `preview` showed, if the file is still the same.
pub fn apply(
    paths: &HookPaths,
    action: HookAction,
    previewed: &str,
) -> Result<HookApplied, HookError> {
    let path = paths.settings_path();
    if fingerprint(&load(&path)?) != previewed {
        return Err(HookError::Changed);
    }
    let plan = plan(paths, action)?;
    if fingerprint(&plan.original) != previewed {
        return Err(HookError::Changed);
    }
    if action == HookAction::Install {
        copy_exe(paths)?;
    }
    let backup = match plan.changes() {
        true => replace(&path, &plan, &mut || {})?,
        false => None,
    };
    Ok(HookApplied {
        status: status(paths),
        backup_path: backup.map(|p| p.display().to_string()),
    })
}

fn inspect(paths: &HookPaths) -> Result<(HookState, Vec<String>, bool), HookError> {
    let bytes = load(&paths.settings_path())?;
    let (_, body) = decode(&bytes)?;
    if body.trim().is_empty() {
        return Ok((HookState::Missing, Vec::new(), false));
    }
    let document = edit::read(body).map_err(HookError::Unreadable)?;
    let root = &document.root;
    let disabled = root
        .get("disableAllHooks")
        .and_then(|n| n.scalar())
        .is_some_and(|v| v == &serde_json::Value::Bool(true));
    let mut detail = Vec::new();
    let state = if edit::find(root).is_empty() {
        HookState::Missing
    } else if !edit::is_current(root, &paths.command()?) {
        detail.push("The hook entries differ from the current ones.".into());
        HookState::Outdated
    } else {
        match (
            fs::read(paths.installed_exe()),
            fs::read(&paths.bundled_exe),
        ) {
            (Ok(installed), Ok(shipped)) if installed == shipped => HookState::Installed,
            _ => {
                detail.push("The hook program is missing or not the shipped one.".into());
                HookState::Outdated
            }
        }
    };
    if !document.is_strict() {
        detail.push(
            "The file has comments or trailing commas. They are kept, but Claude Code \
             accepts strict JSON only."
                .into(),
        );
    }
    Ok((state, detail, disabled))
}

pub fn status(paths: &HookPaths) -> HookStatus {
    let (state, detail, hooks_disabled) = inspect(paths)
        .unwrap_or_else(|error| (HookState::Unreadable, vec![error.to_string()], false));
    HookStatus {
        state,
        settings_path: paths.settings_path().display().to_string(),
        detail: detail.join(" "),
        hooks_disabled,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_backup_name_that_is_taken_gets_a_number() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(SETTINGS);
        let names: Vec<PathBuf> = [b"one", b"two"]
            .iter()
            .map(|bytes| back_up_at(&path, *bytes, 7).unwrap())
            .collect();
        assert!(names[0].to_str().unwrap().ends_with(".dogear-backup-7"));
        assert!(names[1].to_str().unwrap().ends_with(".dogear-backup-7-1"));
        assert_eq!(fs::read(&names[0]).unwrap(), b"one");
        assert_eq!(fs::read(&names[1]).unwrap(), b"two");
    }

    /// A settings file and the plan made from what it holds now.
    fn planned(original: Option<&str>) -> (tempfile::TempDir, PathBuf, Plan) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(SETTINGS);
        if let Some(text) = original {
            fs::write(&path, text).unwrap();
        }
        let plan = Plan {
            original: original.map(|t| t.as_bytes().to_vec()),
            result: b"ours".to_vec(),
        };
        (dir, path, plan)
    }

    /// The files next to the settings, without the backup that always stays.
    fn others(dir: &tempfile::TempDir) -> Vec<String> {
        fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .filter(|n| n != SETTINGS && !n.contains(".dogear-backup-"))
            .collect()
    }

    #[cfg(windows)]
    fn refused(path: &Path, plan: &Plan, between: &mut dyn FnMut(), kept: &str) {
        let result = replace(path, plan, between);
        assert!(matches!(result, Err(HookError::Changed)), "{result:?}");
        assert_eq!(fs::read_to_string(path).unwrap(), kept);
    }

    /// Claude Code may write the file while ours waits for its turn to replace it.
    #[cfg(windows)]
    #[test]
    fn a_change_made_while_the_replace_waits_is_kept() {
        use std::os::windows::fs::OpenOptionsExt;
        let (dir, path, plan) = planned(Some("old"));
        // Read and write are shared, delete is not: the file can be read, not replaced.
        let holder = OpenOptions::new().write(true).share_mode(3).open(&path);
        let mut holder = Some(holder.unwrap());
        let mut attempt = 0;
        // The first attempt finds the file held. The second one has compared it already
        // when the holder writes and lets go, which is the worst moment there is.
        let mut between = || {
            attempt += 1;
            if attempt == 2 {
                holder.take().unwrap().write_all(b"new").unwrap();
            }
        };
        refused(&path, &plan, &mut between, "new");
        assert_eq!(attempt, 2);
        assert_eq!(others(&dir), [""; 0]);
    }

    #[cfg(windows)]
    #[test]
    fn a_file_renamed_over_it_after_the_last_comparison_is_kept() {
        let (dir, path, plan) = planned(Some("old"));
        let mut between = || {
            let next = path.with_extension("next");
            fs::write(&next, "theirs").unwrap();
            fs::rename(&next, &path).unwrap();
        };
        refused(&path, &plan, &mut between, "theirs");
        assert_eq!(others(&dir), [""; 0]);
    }

    #[cfg(windows)]
    #[test]
    fn a_program_still_writing_to_the_old_file_gets_it_back() {
        let (_dir, path, plan) = planned(Some("old"));
        let mut writer = None;
        let mut between = || writer = Some(OpenOptions::new().write(true).open(&path).unwrap());
        refused(&path, &plan, &mut between, "old");
        writer.unwrap().write_all(b"late").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "late");
    }

    #[cfg(windows)]
    #[test]
    fn a_file_that_appeared_after_the_last_comparison_is_kept() {
        let (dir, path, plan) = planned(None);
        refused(
            &path,
            &plan,
            &mut || fs::write(&path, "theirs").unwrap(),
            "theirs",
        );
        assert_eq!(others(&dir), [""; 0]);
    }

    #[cfg(windows)]
    #[test]
    fn a_file_deleted_after_the_last_comparison_stays_deleted() {
        let (dir, path, plan) = planned(Some("old"));
        let result = replace(&path, &plan, &mut || fs::remove_file(&path).unwrap());
        assert!(matches!(result, Err(HookError::Changed)), "{result:?}");
        assert_eq!(others(&dir), [""; 0]);
        assert!(!path.exists());
    }

    #[cfg(windows)]
    #[test]
    fn a_second_change_is_left_on_disk_and_named() {
        let (dir, path, _plan) = planned(Some("second"));
        let theirs = path.with_extension("replaced");
        fs::write(&theirs, "first").unwrap();
        let error = put_back(&theirs, &path, b"ours").unwrap_err().to_string();
        assert_eq!(fs::read_to_string(&path).unwrap(), "first");
        let kept = path.with_extension("undone");
        assert!(error.contains(&kept.display().to_string()), "{error}");
        assert_eq!(fs::read_to_string(kept).unwrap(), "second");
        assert_eq!(others(&dir), ["settings.undone"]);
    }

    /// A program that does not let the replaced file be moved must not cost the settings.
    #[cfg(windows)]
    #[test]
    fn a_replaced_file_that_cannot_be_moved_leaves_the_settings_in_place() {
        use std::os::windows::fs::OpenOptionsExt;
        let (dir, path, _plan) = planned(Some("ours"));
        let theirs = path.with_extension("replaced");
        fs::write(&theirs, "theirs").unwrap();
        let holder = OpenOptions::new().read(true).share_mode(3).open(&theirs);
        let error = put_back(&theirs, &path, b"ours").unwrap_err().to_string();
        drop(holder.unwrap());
        assert_eq!(fs::read_to_string(&path).unwrap(), "ours", "{error}");
        assert!(error.contains("holds the new content"), "{error}");
        assert!(error.contains(&theirs.display().to_string()), "{error}");
        assert_eq!(others(&dir), ["settings.replaced"]);
    }

    /// A scanner opens the file that was just set aside and shares nothing.
    #[cfg(windows)]
    #[test]
    fn a_scanner_on_the_replaced_file_is_waited_for() {
        use std::os::windows::fs::OpenOptionsExt;
        use std::sync::atomic::{AtomicBool, Ordering};
        const HELD: Duration = Duration::from_millis(600);
        // The scanner has to get there between the replacement and the check, which
        // it can miss.
        for _ in 0..50 {
            let (dir, path, plan) = planned(Some("old"));
            let done = AtomicBool::new(false);
            let scan = || {
                while !done.load(Ordering::Relaxed) {
                    let found = fs::read_dir(dir.path())
                        .unwrap()
                        .filter_map(|e| Some(e.ok()?.path()))
                        .find(|p| p.extension().is_some_and(|e| e == "replaced"));
                    let mut options = OpenOptions::new();
                    let options = options.read(true).share_mode(0);
                    if let Some(held) = found.and_then(|p| options.open(p).ok()) {
                        std::thread::sleep(HELD);
                        drop(held);
                        return true;
                    }
                }
                false
            };
            let (result, took, caught) = std::thread::scope(|scope| {
                let scanner = scope.spawn(scan);
                let started = std::time::Instant::now();
                let result = replace(&path, &plan, &mut || {});
                let took = started.elapsed();
                done.store(true, Ordering::Relaxed);
                (result, took, scanner.join().unwrap())
            });
            assert!(path.exists(), "settings.json is missing: {result:?}");
            assert!(result.is_ok(), "{result:?}");
            assert_eq!(fs::read(&path).unwrap(), b"ours");
            // A replacement that waited for the scanner took about as long as it held on.
            if caught && took >= HELD / 2 {
                assert_eq!(others(&dir), [""; 0]);
                return;
            }
        }
        panic!("the scanner never got to the file before the check");
    }

    /// `ReplaceFileW` can fail after renaming the target, which can not be provoked,
    /// so what follows is tried on its own.
    #[cfg(windows)]
    #[test]
    fn a_file_that_cannot_be_moved_back_is_copied_back() {
        use std::os::windows::fs::OpenOptionsExt;
        // Sharing reads lets the copy have the content; sharing nothing does not.
        for (share, kept) in [(3, "theirs"), (0, "believed")] {
            let (dir, path, _plan) = planned(None);
            let backup = path.with_extension("replaced");
            fs::write(&backup, "theirs").unwrap();
            let holder = OpenOptions::new()
                .read(true)
                .share_mode(share)
                .open(&backup);
            let error = restore(&path, &backup, b"believed").unwrap_err();
            drop(holder.unwrap());
            assert_eq!(fs::read_to_string(&path).unwrap(), kept, "{error}");
            assert!(error.contains(&backup.display().to_string()), "{error}");
            assert_eq!(others(&dir), ["settings.replaced"]);
        }
    }

    #[cfg(windows)]
    #[test]
    fn a_file_that_can_be_moved_back_leaves_nothing_behind() {
        let (dir, path, _plan) = planned(None);
        let backup = path.with_extension("replaced");
        fs::write(&backup, "theirs").unwrap();
        restore(&path, &backup, b"believed").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "theirs");
        assert_eq!(others(&dir), [""; 0]);
    }

    #[test]
    fn an_undisturbed_replacement_leaves_only_the_backup() {
        for original in [Some("old"), None] {
            let (dir, path, plan) = planned(original);
            let backup = replace(&path, &plan, &mut || {}).unwrap();
            assert_eq!(backup.is_some(), original.is_some());
            assert_eq!(fs::read(&path).unwrap(), b"ours");
            assert_eq!(others(&dir), [""; 0]);
        }
    }

    #[test]
    fn the_check_refuses_an_edit_that_loses_something() {
        let command = "C:/s/hook/dogear-hook.exe";
        let before = "{\n  \"a\": 1,\n  \"b\": 2\n}";
        let after = edit::add(before, command).unwrap();
        assert!(edit::verify(before, &after, Some(command)).is_ok());
        let lost = after.replace("\"b\": 2,", "");
        assert!(edit::verify(before, &lost, Some(command)).is_err());
        let reformatted = after.replace("\"a\": 1", "\"a\":1");
        assert!(edit::verify(before, &reformatted, Some(command)).is_err());
        assert!(edit::verify(before, &after, None).is_err());
    }

    #[test]
    fn the_check_sees_what_a_json_value_forgets() {
        let ours = "C:/x/dogear-hook.exe";
        let entry = edit::entry(ours);
        let hooks = format!(r#""hooks":{{"Stop":[{{"hooks":[{entry}]}}]}}"#);
        for (kept, altered) in [
            (r#""a":1,"a":2"#, r#""a":2"#),
            (r#""a":18446744073709551617"#, r#""a":18446744073709551618"#),
            (r#""a":1.10"#, r#""a":1.1"#),
            (r#""a":1,"b":2"#, r#""b":2,"a":1"#),
        ] {
            let before = format!("{{{kept},{hooks}}}");
            let good = format!("{{{kept}}}");
            let bad = format!("{{{altered}}}");
            assert!(edit::verify(&before, &good, None).is_ok(), "{kept}");
            assert!(edit::verify(&before, &bad, None).is_err(), "{kept}");
            let installed = edit::add(&edit::remove(&before).unwrap(), ours).unwrap();
            assert!(edit::verify(&before, &installed, Some(ours)).is_ok());
            let installed = installed.replace(kept, altered);
            assert!(edit::verify(&before, &installed, Some(ours)).is_err());
        }
    }
}

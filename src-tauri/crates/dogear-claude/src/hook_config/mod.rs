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

fn replace(path: &Path, plan: &Plan) -> Result<Option<PathBuf>, HookError> {
    let target = real_target(path)?;
    if fs::metadata(&target).is_ok_and(|m| m.permissions().readonly()) {
        return Err(HookError::ReadOnly(target));
    }
    let backup = match &plan.original {
        Some(bytes) => Some(back_up(path, bytes)?),
        None => None,
    };
    swap(path, &target, plan)?;
    if fs::read(&target).map_err(io_error("check", &target))? != plan.result {
        return Err(HookError::Io(format!(
            "{} does not hold what was written; see the backup next to it",
            target.display()
        )));
    }
    Ok(backup)
}

/// Not `write_atomic`: Claude Code may write the file too, so it is compared
/// again right before every attempt to replace it.
fn swap(path: &Path, target: &Path, plan: &Plan) -> Result<(), HookError> {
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
            result = match load(path) {
                Ok(now) if now != plan.original => Err(HookError::Changed),
                Ok(_) => fs::rename(&temp, target).map_err(io_error("write", target)),
                Err(error) => Err(error),
            };
            if matches!(result, Ok(()) | Err(HookError::Changed)) {
                break;
            }
        }
    }
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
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
        true => replace(&path, &plan)?,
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

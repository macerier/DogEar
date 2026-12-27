//! The files the application writes for itself: the hook program and a plugin
//! whose hooks run it. Claude gets the plugin with `--plugin-dir`, so nothing of
//! the user's is changed.

use std::fs;
use std::path::{Path, PathBuf};

use dogear_core::{write_atomic, RetryPolicy};
use serde_json::{json, Value};

use super::{copy_exe, edit, io_error, HookError, HookPaths};
use crate::version::Version;

/// The events that tell what a session is doing, all known to the oldest version served.
/// One unknown name and such a version runs none of a plugin's hooks.
const EVENTS: [&str; 12] = [
    "SessionStart",
    "SessionEnd",
    "UserPromptSubmit",
    "PermissionRequest",
    "PostToolUse",
    "PostToolUseFailure",
    "PostToolBatch",
    "Stop",
    "StopFailure",
    "SubagentStart",
    "SubagentStop",
    "Notification",
];
/// Esc and a refusal; known since 2.1.335, and ignored since `TOLERANT` when unknown.
const INTERRUPT: &str = "Interrupt";
/// From here on an unknown event name does not stop the others.
const TOLERANT: Version = Version(2, 1, 257);

impl HookPaths {
    pub fn plugin_dir(&self) -> PathBuf {
        self.state_dir.join("claude-plugin")
    }

    pub fn interrupt_plugin_dir(&self) -> PathBuf {
        self.state_dir.join("claude-plugin-interrupt")
    }

    /// The plugin for a Claude of `version`; an unknown one gets what every version takes.
    pub fn plugin_dir_for(&self, version: Option<Version>) -> PathBuf {
        match version {
            Some(version) if version >= TOLERANT => self.interrupt_plugin_dir(),
            _ => self.plugin_dir(),
        }
    }
}

/// Writes what is missing or different. A hook program that cannot be replaced
/// is not an error: the one that is there stays.
pub fn ensure(paths: &HookPaths, version: &str) -> Result<(), HookError> {
    let command = paths.command()?;
    if let Err(error) = copy_exe(paths) {
        if !paths.installed_exe().is_file() {
            return Err(error);
        }
    }
    let manifest = json!({
        "name": "dogear",
        "version": version,
        "description": "Tells DogEar which Claude session each of its tabs runs and what it does.",
    });
    let mut entry = edit::entry(&command);
    entry["args"] = json!(["--plugin"]);
    let groups = json!([{"hooks": [entry]}]);
    for (dir, more) in [
        (paths.plugin_dir(), None),
        (paths.interrupt_plugin_dir(), Some(INTERRUPT)),
    ] {
        write_json(&dir.join(".claude-plugin").join("plugin.json"), &manifest)?;
        let hooks: serde_json::Map<String, Value> = EVENTS
            .into_iter()
            .chain(more)
            .map(|event| (event.to_string(), groups.clone()))
            .collect();
        write_json(
            &dir.join("hooks").join("hooks.json"),
            &json!({"hooks": hooks}),
        )?;
    }
    Ok(())
}

fn write_json(path: &Path, value: &Value) -> Result<(), HookError> {
    let bytes = serde_json::to_vec_pretty(value).map_err(|e| HookError::Io(e.to_string()))?;
    if fs::read(path).is_ok_and(|there| there == bytes) {
        return Ok(());
    }
    write_atomic(path, &bytes, &RetryPolicy::default()).map_err(io_error("write", path))
}

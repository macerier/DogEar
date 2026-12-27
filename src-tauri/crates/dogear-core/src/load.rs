//! Reading `state.json` without ever losing a file that could not be understood.

use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::{Map, Value};
use uuid::Uuid;

use crate::atomic::{write_atomic, RetryPolicy};
use crate::json::{clamp_integer, parse_object};
use crate::model::{Project, State, STATE_VERSION};
use crate::notice::Notice;
use crate::paths::folder_name;

pub const STATE_FILE: &str = "state.json";
/// The last state written by a version without groups.
const OLD_STATE_COPY: &str = "state.v1.json";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LoadOutcome {
    Missing,
    Ok,
    Corrupt,
    NewerVersion,
    Unreadable,
}

#[derive(Debug, Clone)]
pub struct LoadedState {
    pub state: State,
    pub outcome: LoadOutcome,
    /// False when writing could destroy a state that was not preserved.
    pub saving_enabled: bool,
    /// The state differs from the file and should be saved.
    pub repaired: bool,
    pub notices: Vec<Notice>,
}

#[derive(Debug, Clone, Copy)]
pub struct LoadOptions {
    pub retry: RetryPolicy,
    /// Creates the backup copy; it must not replace an existing file.
    pub backup: fn(&Path, &[u8]) -> io::Result<()>,
}

impl Default for LoadOptions {
    fn default() -> Self {
        Self {
            retry: RetryPolicy {
                attempts: 5,
                delay: Duration::from_millis(100),
            },
            backup: create_new,
        }
    }
}

pub fn load_state(folder: &Path) -> LoadedState {
    load_state_with(folder, &LoadOptions::default())
}

pub fn load_state_with(folder: &Path, options: &LoadOptions) -> LoadedState {
    let bytes = match read(&folder.join(STATE_FILE), &options.retry) {
        Ok(Some(bytes)) => bytes,
        Ok(None) => return empty(LoadOutcome::Missing),
        Err(error) => {
            let mut loaded = empty(LoadOutcome::Unreadable);
            loaded.saving_enabled = false;
            loaded
                .notices
                .push(Notice::new("state_unreadable", error.to_string()));
            return loaded;
        }
    };
    let mut object = match parse_object(&bytes) {
        Ok(object) => object,
        Err(reason) => return set_aside(folder, &bytes, options, Rejected::Corrupt(reason)),
    };
    let version = match object.get("version").map(Value::as_u64) {
        None => 1,
        Some(Some(version)) => version,
        Some(None) => {
            let reason = "the version is not a number".into();
            return set_aside(folder, &bytes, options, Rejected::Corrupt(reason));
        }
    };
    if version > u64::from(STATE_VERSION) {
        return set_aside(folder, &bytes, options, Rejected::Newer(version));
    }
    // A misspelt key would otherwise pass as an empty state and be overwritten unnoticed.
    let no_projects = !object.contains_key("projects") && object.keys().any(|key| key != "version");
    migrate(&mut object);
    clamp_numbers(&mut object);
    match serde_json::from_value::<State>(Value::Object(object)) {
        Ok(mut state) => {
            let repaired = normalise(&mut state) || no_projects;
            let mut loaded = empty(LoadOutcome::Ok);
            loaded.state = state;
            loaded.repaired = repaired;
            if repaired {
                let detail = if no_projects {
                    "there was no list of projects"
                } else {
                    "inconsistent entries were corrected"
                };
                keep_original(folder, &bytes, detail, options, &mut loaded);
            }
            // Here, before anything can be saved over the file.
            if version < u64::from(STATE_VERSION) {
                if let Err(error) = preserve(folder, OLD_STATE_COPY, &bytes) {
                    loaded.saving_enabled = false;
                    loaded
                        .notices
                        .push(Notice::new("state_backup_failed", error.to_string()));
                }
            }
            loaded
        }
        Err(error) => set_aside(
            folder,
            &bytes,
            options,
            Rejected::Corrupt(error.to_string()),
        ),
    }
}

/// `None` when the file does not exist.
pub(crate) fn read(path: &Path, retry: &RetryPolicy) -> io::Result<Option<Vec<u8>>> {
    let missing = |e: &io::Error| e.kind() == io::ErrorKind::NotFound;
    match retry.run(|e| !missing(e), || fs::read(path)) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if missing(&error) => Ok(None),
        Err(error) => Err(error),
    }
}

fn empty(outcome: LoadOutcome) -> LoadedState {
    LoadedState {
        state: State::default(),
        outcome,
        saving_enabled: true,
        repaired: false,
        notices: Vec::new(),
    }
}

/// The corrected state will replace the file, so what was in it is kept first.
fn keep_original(
    folder: &Path,
    bytes: &[u8],
    detail: &str,
    options: &LoadOptions,
    loaded: &mut LoadedState,
) {
    match back_up(folder, "state.repaired", bytes, options) {
        Ok(copy) => {
            let detail = format!("{detail}; copy kept at {}", copy.display());
            loaded.notices.push(Notice::new("state_repaired", detail));
        }
        Err(error) => {
            loaded.saving_enabled = false;
            loaded.notices.push(Notice::new("state_repaired", detail));
            loaded
                .notices
                .push(Notice::new("state_backup_failed", error.to_string()));
        }
    }
}

enum Rejected {
    Corrupt(String),
    Newer(u64),
}

fn set_aside(folder: &Path, bytes: &[u8], options: &LoadOptions, why: Rejected) -> LoadedState {
    let (outcome, code, stem, reason) = match why {
        Rejected::Corrupt(reason) => (
            LoadOutcome::Corrupt,
            "state_corrupt",
            "state.corrupt".to_string(),
            reason,
        ),
        Rejected::Newer(version) => (
            LoadOutcome::NewerVersion,
            "state_newer_version",
            format!("state.v{version}"),
            format!("written by a newer version ({version})"),
        ),
    };
    let mut loaded = empty(outcome);
    match back_up(folder, &stem, bytes, options) {
        Ok(copy) => {
            let detail = format!("{reason}; copy kept at {}", copy.display());
            loaded.notices.push(Notice::new(code, detail));
        }
        Err(error) => {
            loaded.saving_enabled = false;
            loaded.notices.push(Notice::new(code, reason));
            loaded
                .notices
                .push(Notice::new("state_backup_failed", error.to_string()));
        }
    }
    loaded
}

/// Keeps `bytes` as `name`, unless a copy of that name is there already. The
/// copy appears whole or not at all, so that a crash leaves no half of one.
pub(crate) fn preserve(folder: &Path, name: &str, bytes: &[u8]) -> io::Result<()> {
    let copy = folder.join(name);
    match fs::metadata(&copy) {
        Ok(found) if found.is_file() => Ok(()),
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => write_atomic(&copy, bytes, &RetryPolicy::default()),
    }
}

pub(crate) fn back_up(
    folder: &Path,
    stem: &str,
    bytes: &[u8],
    options: &LoadOptions,
) -> io::Result<PathBuf> {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis());
    let mut n = 0;
    loop {
        let suffix = if n == 0 {
            String::new()
        } else {
            format!("-{n}")
        };
        let copy = folder.join(format!("{stem}-{millis}{suffix}.json"));
        match (options.backup)(&copy, bytes) {
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists && n < 100 => n += 1,
            result => return result.map(|()| copy),
        }
    }
}

fn create_new(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut file = OpenOptions::new().write(true).create_new(true).open(path)?;
    file.write_all(bytes)?;
    file.sync_all()
}

/// Brings an older layout up to the current one. Version 2 only added fields, so
/// their defaults are all there is to do.
fn migrate(object: &mut Map<String, Value>) {
    object.insert("version".into(), STATE_VERSION.into());
}

fn clamp_numbers(object: &mut Map<String, Value>) {
    if let Some(Value::Object(panels)) = object.get_mut("panels") {
        for key in ["sidebarWidth", "bottomHeight"] {
            clamp_integer(panels, key, i64::MIN, i64::MAX);
        }
    }
    if let Some(Value::Object(window)) = object.get_mut("window") {
        for key in ["x", "y", "width", "height"] {
            clamp_integer(window, key, i32::MIN.into(), i32::MAX.into());
        }
    }
}

/// Gives every group a name and an id of its own, then puts its tabs together.
fn normalise_groups(project: &mut Project, ids: &mut HashSet<Uuid>) {
    let mut own = HashSet::new();
    for group in &mut project.groups {
        if group.name.trim().is_empty() {
            group.name = "Group".into();
        }
        let first_here = own.insert(group.id);
        if ids.insert(group.id) {
            continue;
        }
        let old = group.id;
        group.id = Uuid::new_v4();
        ids.insert(group.id);
        // The tabs of a copied project follow their group; within one project
        // they keep meaning the first group that had the id.
        if first_here {
            for tab in &mut project.tabs {
                if tab.group_id == Some(old) {
                    tab.group_id = Some(group.id);
                }
            }
        }
    }
    project.regroup();
}

/// Restores the invariants the registry relies on. Returns whether anything changed.
fn normalise(state: &mut State) -> bool {
    let before = state.clone();
    let mut project_ids = HashSet::new();
    let mut tab_ids = HashSet::new();
    let mut group_ids = HashSet::new();
    for project in &mut state.projects {
        while !project_ids.insert(project.id) {
            project.id = Uuid::new_v4();
        }
        if project.name.trim().is_empty() {
            project.name = folder_name(&project.path);
        }
        normalise_groups(project, &mut group_ids);
        for tab in &mut project.tabs {
            while !tab_ids.insert(tab.id) {
                // The pointer keeps meaning the first tab that had the id.
                tab.id = Uuid::new_v4();
            }
            if tab.cwd.is_empty() {
                tab.cwd.clone_from(&project.path);
            }
        }
        let tabs = &project.tabs;
        if !tabs.iter().any(|t| Some(t.id) == project.active_tab_id) {
            project.active_tab_id = tabs.first().map(|t| t.id);
        }
    }
    let projects = &state.projects;
    if !projects
        .iter()
        .any(|p| Some(p.id) == state.active_project_id)
    {
        state.active_project_id = projects.first().map(|p| p.id);
    }
    state.set_panels(state.panels.clone());
    state.set_window(state.window.clone());
    *state != before
}

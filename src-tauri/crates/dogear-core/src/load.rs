//! Reading `state.json` without ever losing a file that could not be understood.

use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::{Map, Value};
use uuid::Uuid;

use crate::atomic::{write_atomic, RetryPolicy};
use crate::grouped::{regroup, Grouped};
use crate::json::{clamp_integer, parse_object};
use crate::model::{Group, Project, State, Tab, SHELL_PROFILE_ID, STATE_VERSION};
use crate::notice::Notice;
use crate::paths::{folder_name, normalize_path, parent_folder};

pub const STATE_FILE: &str = "state.json";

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
    /// The file was of an older version.
    pub converted: bool,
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
    let files = files_given(&object);
    let areas = areas_given(&object);
    let grouped = project_groups_given(&object);
    // Every version since groups of projects writes the key, also when there is none.
    let before_project_groups = !object.contains_key("projectGroups");
    match serde_json::from_value::<State>(Value::Object(object)) {
        Ok(mut state) => {
            // Filled in before `normalise` compares: a file without them needs no correction.
            state.panels.repair_sections();
            // Before `normalise`, which drops and adds some itself.
            let unread = areas_read(&state) < areas || project_groups_read(&state) < grouped;
            let repaired =
                normalise(&mut state) || no_projects || unread || files_read(&state) < files;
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
            let older = version < u64::from(STATE_VERSION);
            if older || before_project_groups {
                // Named after the version that wrote it: `state.v1.json`, `state.v2.json`.
                loaded.converted = older;
                if let Err(error) = keep_old(folder, version.max(1), &bytes, options) {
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
        converted: false,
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

/// The copy of an older state. One of that name with other content, left by an earlier
/// conversion, stays, and this one gets a name of its own.
fn keep_old(folder: &Path, version: u64, bytes: &[u8], options: &LoadOptions) -> io::Result<()> {
    let stem = format!("state.v{version}");
    let name = format!("{stem}.json");
    match read(&folder.join(&name), &options.retry)? {
        None => preserve(folder, &name, bytes),
        Some(there) if there == bytes => Ok(()),
        Some(_) => {
            let own = format!("{stem}-");
            let kept = fs::read_dir(folder)?.flatten().any(|entry| {
                entry.file_name().to_string_lossy().starts_with(&own)
                    && fs::read(entry.path()).is_ok_and(|copy| copy == bytes)
            });
            if kept {
                return Ok(());
            }
            back_up(folder, &stem, bytes, options).map(drop)
        }
    }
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

/// The tabs of the file that say they show a file.
fn files_given(object: &Map<String, Value>) -> usize {
    let list = |value: Option<&Value>| value.and_then(Value::as_array).cloned();
    list(object.get("projects"))
        .into_iter()
        .flatten()
        .flat_map(|project| list(project.get("tabs")).unwrap_or_default())
        .filter(|tab| tab.get("file").is_some_and(|file| !file.is_null()))
        .count()
}

fn files_read(state: &State) -> usize {
    state.file_tabs().count()
}

/// The windows of the file and the trees of panes, in projects and windows.
fn areas_given(object: &Map<String, Value>) -> usize {
    let has_panes = |area: &&Value| area.get("panes").is_some_and(|panes| !panes.is_null());
    let list = |key| match object.get(key) {
        Some(Value::Array(items)) => items.as_slice(),
        _ => &[],
    };
    // Something else in place of the list counts as one window that was not read.
    let odd = object.get("windows").is_some_and(|w| !w.is_array());
    let areas = list("projects").iter().chain(list("windows"));
    usize::from(odd) + list("windows").len() + areas.filter(has_panes).count()
}

fn areas_read(state: &State) -> usize {
    let projects = state.projects.iter().filter(|p| p.panes.is_some()).count();
    let windows = state.windows.iter().filter(|w| w.panes.is_some()).count();
    state.windows.len() + projects + windows
}

/// The groups of projects of the file and the projects that say they are in one.
fn project_groups_given(object: &Map<String, Value>) -> usize {
    let groups = match object.get("projectGroups") {
        Some(Value::Array(items)) => items.len(),
        // Something else in place of the list counts as one group that was not read.
        Some(_) => 1,
        None => 0,
    };
    let projects = object.get("projects").and_then(Value::as_array);
    let in_one = |project: &&Value| {
        project
            .get("projectGroupId")
            .is_some_and(|id| !id.is_null())
    };
    groups + projects.into_iter().flatten().filter(in_one).count()
}

fn project_groups_read(state: &State) -> usize {
    let in_one = |p: &&Project| p.project_group_id.is_some();
    state.project_groups.len() + state.projects.iter().filter(in_one).count()
}

/// Brings an older layout up to the current one. Versions 2 and 3 only added fields, so
/// their defaults are all there is to do.
fn migrate(object: &mut Map<String, Value>) {
    object.insert("version".into(), STATE_VERSION.into());
}

fn clamp_numbers(object: &mut Map<String, Value>) {
    if let Some(Value::Object(panels)) = object.get_mut("panels") {
        for key in ["sidebarWidth", "bottomHeight", "filesHeight"] {
            clamp_integer(panels, key, i64::MIN, i64::MAX);
        }
    }
    let clamp_bounds = |bounds: Option<&mut Value>| {
        if let Some(Value::Object(bounds)) = bounds {
            for key in ["x", "y", "width", "height"] {
                clamp_integer(bounds, key, i32::MIN.into(), i32::MAX.into());
            }
        }
    };
    clamp_bounds(object.get_mut("window"));
    if let Some(Value::Array(windows)) = object.get_mut("windows") {
        for window in windows {
            clamp_bounds(window.get_mut("bounds"));
        }
    }
}

/// Gives every group a name and an id of its own, then puts its members together.
fn normalise_groups<T: Grouped>(
    items: &mut Vec<T>,
    groups: &mut [Group],
    name: &str,
    ids: &mut HashSet<Uuid>,
) {
    let mut own = HashSet::new();
    for group in groups.iter_mut() {
        if group.name.trim().is_empty() {
            group.name = name.into();
        }
        let first_here = own.insert(group.id);
        if ids.insert(group.id) {
            continue;
        }
        let old = group.id;
        group.id = Uuid::new_v4();
        ids.insert(group.id);
        // The tabs of a copied project follow their group; within one list
        // they keep meaning the first group that had the id.
        if first_here {
            for item in items.iter_mut() {
                if item.group() == Some(old) {
                    item.set_group(Some(group.id));
                }
            }
        }
    }
    regroup(items, groups);
}

/// A file tab has an absolute path, the folder of it, and nothing of a terminal. One
/// without such a path is a terminal tab.
fn normalise_file(tab: &mut Tab) {
    let Some(file) = &mut tab.file else { return };
    let Some(path) = normalize_path(&file.path) else {
        tab.file = None;
        return;
    };
    tab.cwd = parent_folder(&path);
    file.path = path;
    tab.profile_id = SHELL_PROFILE_ID.into();
    tab.claude_session_id = None;
    tab.session_title = None;
    tab.had_conversation = false;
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
        normalise_groups(
            &mut project.tabs,
            &mut project.groups,
            "Group",
            &mut group_ids,
        );
        for tab in &mut project.tabs {
            while !tab_ids.insert(tab.id) {
                // The pointer keeps meaning the first tab that had the id.
                tab.id = Uuid::new_v4();
            }
            normalise_file(tab);
            if tab.cwd.is_empty() {
                tab.cwd.clone_from(&project.path);
            }
        }
    }
    // After those of the tabs, which keep their ids.
    normalise_groups(
        &mut state.projects,
        &mut state.project_groups,
        "Project group",
        &mut group_ids,
    );
    state.repair_areas();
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

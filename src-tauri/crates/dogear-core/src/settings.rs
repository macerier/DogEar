//! `settings.json`: created when missing, rewritten when it is of an older
//! version or saved from the interface. A file of a newer version is never
//! written.

use std::collections::{BTreeMap, HashSet};
use std::io;
use std::path::Path;

use serde_json::{Map, Value};

use crate::atomic::{write_atomic, RetryPolicy};
use crate::json::{clamp_integer, parse_object};
use crate::load::{back_up, preserve, read, LoadOptions};
use crate::model::{
    is_color, is_font_weight, unknown_option_keys, ColorScheme, Profile, ProfileKind, Settings,
    CURSOR_SHAPES, SETTINGS_VERSION, SHELL_PROFILE_ID,
};
use crate::notice::Notice;
use crate::schemes::DEFAULT_SCHEME;

pub const SETTINGS_FILE: &str = "settings.json";
/// The last settings written by a version without appearance settings.
const OLD_SETTINGS_COPY: &str = "settings.v2.json";

/// A week.
const IDLE_MINUTES_MAX: i64 = 10_080;

/// Variables with these prefixes are set by the application itself, or were
/// under its old name.
pub const RESERVED_ENV_PREFIXES: [&str; 2] = ["DOGEAR_", "ORGANISATOR_"];

#[derive(Debug, Clone)]
pub struct LoadedSettings {
    pub settings: Settings,
    pub notices: Vec<Notice>,
    /// The content of the file as read or written here; `None` when it was
    /// neither. [`save_settings`] replaces the file only while it holds this.
    pub content: Option<Vec<u8>>,
}

impl LoadedSettings {
    /// `false` when there is a file whose choices are not known, so `settings` are the
    /// defaults in their place.
    pub fn understood(&self) -> bool {
        !self
            .notices
            .iter()
            .any(|n| n.code == "settings_invalid" || n.code == "settings_unreadable")
    }
}

#[derive(Debug, thiserror::Error)]
pub enum SettingsError {
    #[error("{0}")]
    Invalid(String),
    #[error("settings.json was written by a newer version ({0}) and is not changed")]
    NewerVersion(u64),
    #[error("settings.json was changed outside DogEar")]
    Changed,
    #[error("cannot save settings.json: {0}")]
    Io(#[from] io::Error),
}

pub fn load_settings(folder: &Path) -> LoadedSettings {
    let path = folder.join(SETTINGS_FILE);
    let mut notices = Vec::new();
    let mut content = None;
    let settings = match read(&path, &LoadOptions::default().retry) {
        Ok(Some(bytes)) => {
            let parsed = parse_object(&bytes)
                .and_then(|object| from_file(folder, &bytes, object, &mut notices, &mut content));
            content.get_or_insert(bytes);
            match parsed {
                Ok(mut settings) => {
                    check_loaded(&mut settings, &mut notices);
                    settings
                }
                Err(reason) => {
                    notices.push(Notice::new("settings_invalid", reason));
                    Settings::default()
                }
            }
        }
        Ok(None) => {
            let settings = Settings::default();
            match write(&path, &settings) {
                Ok(written) => content = Some(written),
                Err(error) => {
                    notices.push(Notice::new("settings_create_failed", error.to_string()));
                }
            }
            settings
        }
        Err(error) => {
            notices.push(Notice::new("settings_unreadable", error.to_string()));
            Settings::default()
        }
    };
    LoadedSettings {
        settings,
        notices,
        content,
    }
}

/// What a file edited by hand may hold and the application can not work with.
/// Only the settings in memory are changed.
fn check_loaded(settings: &mut Settings, notices: &mut Vec<Notice>) {
    let mut ids = HashSet::new();
    settings.profiles.retain(|profile| {
        let first = ids.insert(profile.id.clone());
        if !first {
            let detail = format!("\"{}\" (id \"{}\")", profile.name, profile.id);
            notices.push(Notice::new("settings_duplicate_profile", detail));
        }
        first
    });
    if !ids.contains(&settings.default_profile_id) {
        settings.default_profile_id = SHELL_PROFILE_ID.into();
    }
    for profile in &settings.profiles {
        let bare = profile
            .command
            .as_deref()
            .is_none_or(|c| c.trim().is_empty());
        // With fields, no program means `claude`.
        if profile.kind == ProfileKind::Claude && bare && profile.claude_options.is_none() {
            let detail = format!("\"{}\"", profile.name);
            notices.push(Notice::new("settings_claude_without_command", detail));
        }
    }
}

fn has_duplicate_ids(settings: &Settings) -> bool {
    let mut ids = HashSet::new();
    !settings.profiles.iter().all(|p| ids.insert(&p.id))
}

/// Writes validated and normalised settings and returns them. Fields of the file
/// and of its profiles that are not known here are kept.
///
/// `seen` is the content last read or written; it follows what is written here.
/// A file that holds something else is left alone ([`SettingsError::Changed`]):
/// load it again first.
pub fn save_settings(
    folder: &Path,
    settings: &Settings,
    seen: &mut Option<Vec<u8>>,
) -> Result<Settings, SettingsError> {
    let settings = validated(settings)?;
    let path = folder.join(SETTINGS_FILE);
    let options = LoadOptions::default();
    let mut object = Map::new();
    // A file that is gone has nothing to lose.
    if let Some(bytes) = read(&path, &options.retry)? {
        if seen.as_ref() != Some(&bytes) {
            return Err(SettingsError::Changed);
        }
        let usable = match parse_object(&bytes) {
            Ok(existing) => {
                let version = file_version(&existing);
                if let Ok(version) = version {
                    if version > u64::from(SETTINGS_VERSION) {
                        return Err(SettingsError::NewerVersion(version));
                    }
                }
                // Saving drops the profiles that repeat an id: keep a copy.
                if version
                    .as_ref()
                    .is_ok_and(|v| *v < u64::from(SETTINGS_VERSION))
                {
                    preserve(folder, OLD_SETTINGS_COPY, &bytes)?;
                }
                let usable = version.is_ok()
                    && !has_unusable_schemes(&existing)
                    && parse(existing.clone()).is_ok_and(|s| !has_duplicate_ids(&s));
                object = existing;
                usable
            }
            Err(_) => false,
        };
        if !usable {
            back_up(folder, "settings.corrupt", &bytes, &options)?;
        }
    }
    if let Value::Object(mut known) = serde_json::to_value(&settings).map_err(io::Error::from)? {
        keep_unknown_profile_fields(&object, &mut known);
        object.extend(known);
    }
    *seen = Some(write(&path, &object)?);
    Ok(settings)
}

fn keep_unknown_profile_fields(existing: &Map<String, Value>, known: &mut Map<String, Value>) {
    let Some(Value::Array(before)) = existing.get("profiles") else {
        return;
    };
    let Some(Value::Array(profiles)) = known.get_mut("profiles") else {
        return;
    };
    for profile in profiles {
        let old = before.iter().find(|p| p.get("id") == profile.get("id"));
        if let (Some(Value::Object(old)), Value::Object(new)) = (old, profile) {
            // Known, and left out when there is none.
            let written_as_is = |key: &str| key != "claudeOptions" && key != "ownShell";
            for (key, value) in old.iter().filter(|(key, _)| written_as_is(key)) {
                new.entry(key).or_insert_with(|| value.clone());
            }
            keep_unknown_option_keys(old, new);
        }
    }
}

fn keep_unknown_option_keys(old: &Map<String, Value>, new: &mut Map<String, Value>) {
    let (Some(old), Some(new)) = (old.get("claudeOptions"), new.get_mut("claudeOptions")) else {
        return;
    };
    for path in unknown_option_keys(old) {
        let (parent, key) = match path.strip_prefix("mcp.") {
            Some(key) => ("/mcp", key),
            None => ("", path.as_str()),
        };
        let value = old.pointer(parent).and_then(|object| object.get(key));
        let target = new.pointer_mut(parent).and_then(Value::as_object_mut);
        if let (Some(value), Some(target)) = (value, target) {
            target.insert(key.into(), value.clone());
        }
    }
}

fn notice_unknown_options(object: &Map<String, Value>, notices: &mut Vec<Notice>) {
    let profiles = object.get("profiles").and_then(Value::as_array);
    for profile in profiles.into_iter().flatten() {
        let Some(options) = profile.get("claudeOptions") else {
            continue;
        };
        let unknown = unknown_option_keys(options);
        if !unknown.is_empty() {
            let name = profile.get("name").and_then(Value::as_str).unwrap_or("");
            let detail = format!("\"{name}\": {}", unknown.join(", "));
            notices.push(Notice::new("settings_unknown_option", detail));
        }
    }
}

/// Returns what was written.
fn write(path: &Path, content: &impl serde::Serialize) -> io::Result<Vec<u8>> {
    let json = serde_json::to_vec_pretty(content)?;
    write_atomic(path, &json, &RetryPolicy::default())?;
    Ok(json)
}

/// A file without a version counts as current, as for the state.
fn file_version(object: &Map<String, Value>) -> Result<u64, String> {
    match object.get("version") {
        None => Ok(SETTINGS_VERSION.into()),
        Some(version) => version
            .as_u64()
            .ok_or_else(|| "the version is not a number".into()),
    }
}

fn from_file(
    folder: &Path,
    bytes: &[u8],
    mut object: Map<String, Value>,
    notices: &mut Vec<Notice>,
    written: &mut Option<Vec<u8>>,
) -> Result<Settings, String> {
    let version = file_version(&object)?;
    if version > u64::from(SETTINGS_VERSION) {
        let detail = format!("written by a newer version ({version}); it will not be changed");
        notices.push(Notice::new("settings_newer_version", detail));
        let mut settings = parse_what_is_known(object);
        settings.version = u32::try_from(version).unwrap_or(u32::MAX);
        return Ok(settings);
    }
    if has_unusable_schemes(&object) {
        let detail = "it needs a name of its own and every color as #rrggbb".to_string();
        notices.push(Notice::new("settings_invalid_scheme", detail));
    }
    let mut settings = parse(object.clone())?;
    notice_unknown_options(&object, notices);
    if version < u64::from(SETTINGS_VERSION) {
        migrate(&mut object, &mut settings, version)?;
        let written_now = preserve(folder, OLD_SETTINGS_COPY, bytes)
            .and_then(|()| write(&folder.join(SETTINGS_FILE), &object));
        match written_now {
            Ok(content) => *written = Some(content),
            Err(error) => {
                notices.push(Notice::new("settings_migrate_failed", error.to_string()));
            }
        }
    }
    Ok(settings)
}

/// Version 2 brought the Claude profile, version 3 fields that take their
/// defaults. The file is changed only where needed.
fn migrate(
    object: &mut Map<String, Value>,
    settings: &mut Settings,
    from: u64,
) -> Result<(), String> {
    settings.version = SETTINGS_VERSION;
    object.insert("version".into(), SETTINGS_VERSION.into());
    let claude = Profile::claude();
    let present = settings
        .profiles
        .iter()
        .any(|p| p.id == claude.id || p.kind == ProfileKind::Claude);
    if from < 2 && !present {
        if let Some(Value::Array(profiles)) = object.get_mut("profiles") {
            profiles.push(serde_json::to_value(&claude).map_err(|e| e.to_string())?);
        }
        settings.profiles.push(claude);
    }
    Ok(())
}

fn parse(mut object: Map<String, Value>) -> Result<Settings, String> {
    clamp_integer(&mut object, "scrollback", 0, 100_000);
    clamp_integer(&mut object, "webglLimit", 0, 16);
    clamp_integer(&mut object, "idleAfterMinutes", 1, IDLE_MINUTES_MAX);
    if let Some(weight) = object.get("fontWeight").and_then(Value::as_u64) {
        object.insert("fontWeight".into(), weight.to_string().into());
    }
    if let Some(Value::Array(schemes)) = object.get_mut("customSchemes") {
        let mut names = HashSet::new();
        schemes.retain(|scheme| usable_scheme(scheme, &mut names));
    }
    let mut settings: Settings =
        serde_json::from_value(Value::Object(object)).map_err(|e| e.to_string())?;
    settings.font_size = settings.font_size.clamp(6.0, 72.0);
    normalise_appearance(&mut settings);
    if !settings.profiles.iter().any(|p| p.id == SHELL_PROFILE_ID) {
        settings.profiles.insert(0, Profile::shell());
    }
    Ok(settings)
}

/// Leaves out the fields and profiles of a newer file that cannot be understood.
fn parse_what_is_known(object: Map<String, Value>) -> Settings {
    let mut known = Map::new();
    for (key, mut value) in object {
        if let ("profiles", Value::Array(profiles)) = (key.as_str(), &mut value) {
            profiles.retain(|p| serde_json::from_value::<Profile>(p.clone()).is_ok());
        }
        if parse(Map::from_iter([(key.clone(), value.clone())])).is_ok() {
            known.insert(key, value);
        }
    }
    parse(known).unwrap_or_default()
}

/// Complete, and the first of its name in `names`: a repeated name would block
/// every save.
fn usable_scheme(value: &Value, names: &mut HashSet<String>) -> bool {
    let Ok(scheme) = serde_json::from_value::<ColorScheme>(value.clone()) else {
        return false;
    };
    let name = scheme.name.trim();
    !name.is_empty()
        && scheme.colors().iter().all(|color| is_color(color))
        && names.insert(name.to_string())
}

fn has_unusable_schemes(object: &Map<String, Value>) -> bool {
    let schemes = object.get("customSchemes").and_then(Value::as_array);
    let mut names = HashSet::new();
    schemes.is_some_and(|all| all.iter().any(|scheme| !usable_scheme(scheme, &mut names)))
}

/// What can not be shown takes its default.
fn normalise_appearance(settings: &mut Settings) {
    if !is_font_weight(&settings.font_weight) {
        settings.font_weight = Settings::default().font_weight;
    }
    if !CURSOR_SHAPES.contains(&settings.cursor_shape.as_str()) {
        settings.cursor_shape = Settings::default().cursor_shape;
    }
    settings.color_scheme = trimmed(&settings.color_scheme);
    if settings.color_scheme.is_empty() {
        settings.color_scheme = DEFAULT_SCHEME.into();
    }
}

fn trimmed(text: &str) -> String {
    text.trim().to_string()
}

fn non_blank(text: &Option<String>) -> Option<String> {
    text.as_deref().map(trimmed).filter(|t| !t.is_empty())
}

/// The settings as they are to be stored, or what is wrong with them.
fn validated(settings: &Settings) -> Result<Settings, SettingsError> {
    let invalid = |message: String| Err(SettingsError::Invalid(message));
    let defaults = Settings::default();
    let mut settings = settings.clone();
    settings.version = SETTINGS_VERSION;
    settings.shell = non_blank(&settings.shell);
    settings.scrollback = settings.scrollback.clamp(0, 100_000);
    settings.webgl_limit = settings.webgl_limit.clamp(0, 16);
    settings.idle_after_minutes = settings.idle_after_minutes.clamp(1, IDLE_MINUTES_MAX);
    settings.font_size = if settings.font_size.is_finite() {
        settings.font_size.clamp(6.0, 72.0)
    } else {
        defaults.font_size
    };
    settings.font_family = trimmed(&settings.font_family);
    if settings.font_family.is_empty() {
        settings.font_family = defaults.font_family;
    }
    normalise_appearance(&mut settings);
    let mut names = HashSet::new();
    for scheme in &mut settings.custom_schemes {
        scheme.name = trimmed(&scheme.name);
        if scheme.name.is_empty() {
            return invalid("a color scheme has no name".into());
        }
        let name = &scheme.name;
        if !names.insert(name.clone()) {
            return invalid(format!(
                "more than one color scheme has the name \"{name}\""
            ));
        }
        if !scheme.colors().iter().all(|color| is_color(color)) {
            return invalid(format!(
                "the colors of the scheme \"{name}\" must look like #rrggbb"
            ));
        }
    }

    let mut ids = HashSet::new();
    for profile in &mut settings.profiles {
        profile.id = trimmed(&profile.id);
        profile.name = trimmed(&profile.name);
        profile.command = non_blank(&profile.command);
        profile.resume_template = non_blank(&profile.resume_template);
        profile.launch_template = non_blank(&profile.launch_template);
        profile.color = non_blank(&profile.color);
        profile.icon = non_blank(&profile.icon);
        if profile.kind != ProfileKind::Claude {
            profile.claude_options = None;
        } else if profile.claude_options.is_some() {
            // An older version still starts plain Claude from the command.
            profile.command.get_or_insert_with(|| "claude".into());
            profile.launch_template = None;
            profile.resume_template = None;
        }

        profile.own_shell &= profile.kind == ProfileKind::Command
            && profile.command.is_some()
            && profile.id != SHELL_PROFILE_ID;

        if profile.id.is_empty() {
            return invalid("a profile has no id".into());
        }
        if !ids.insert(profile.id.clone()) {
            return invalid(format!(
                "more than one profile has the id \"{}\"",
                profile.id
            ));
        }
        if profile.name.is_empty() {
            return invalid(format!("the profile \"{}\" has no name", profile.id));
        }
        let name = &profile.name;
        if profile.id == SHELL_PROFILE_ID && profile.command.is_some() {
            return invalid("the Shell profile cannot have a command".into());
        }
        if profile.kind == ProfileKind::Claude && profile.command.is_none() {
            return invalid(format!("the Claude profile \"{name}\" needs a command"));
        }
        if let Some(template) = &profile.resume_template {
            if !template.contains("{session_id}") {
                return invalid(format!(
                    "the resume template of \"{name}\" must contain {{session_id}}"
                ));
            }
        }
        if let Some(color) = &profile.color {
            if !is_color(color) {
                return invalid(format!("the color of \"{name}\" must look like #rrggbb"));
            }
        }
        let mut env = BTreeMap::new();
        for (variable, value) in std::mem::take(&mut profile.env) {
            let variable = trimmed(&variable);
            if variable.is_empty() {
                return invalid(format!("\"{name}\" has a variable without a name"));
            }
            if variable.contains('=') {
                return invalid(format!(
                    "\"{name}\": the variable name \"{variable}\" cannot contain ="
                ));
            }
            // Windows compares variable names without case.
            let upper = variable.to_ascii_uppercase();
            if let Some(prefix) = RESERVED_ENV_PREFIXES
                .iter()
                .find(|prefix| upper.starts_with(**prefix))
            {
                return invalid(format!(
                    "\"{name}\": variable names starting with {prefix} are reserved"
                ));
            }
            if env.insert(variable.clone(), value).is_some() {
                return invalid(format!("\"{name}\" sets \"{variable}\" twice"));
            }
        }
        profile.env = env;
    }
    if !ids.contains(SHELL_PROFILE_ID) {
        return invalid("the Shell profile cannot be removed".into());
    }
    settings.default_profile_id = trimmed(&settings.default_profile_id);
    if !ids.contains(&settings.default_profile_id) {
        settings.default_profile_id = SHELL_PROFILE_ID.into();
    }
    Ok(settings)
}

impl Settings {
    /// The profile to start for a stored id; an unknown id means Shell.
    pub fn resolve_profile(&self, id: &str) -> Profile {
        let find = |id: &str| self.profiles.iter().find(|p| p.id == id);
        find(id)
            .or_else(|| find(SHELL_PROFILE_ID))
            .cloned()
            .unwrap_or_else(Profile::shell)
    }
}

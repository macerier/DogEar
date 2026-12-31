//! Claude profiles beside their launch: the preview, what the installed Claude
//! Code knows, and profiles moved as a file.

use std::collections::btree_map::{BTreeMap, Entry};
use std::collections::HashSet;
use std::ffi::{OsStr, OsString};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::Duration;

use dogear_claude::capabilities::{
    Capabilities, DEFAULT_SHELL, DEFAULT_SHELL_SINCE, HIDDEN, NO_FLICKER, NO_FLICKER_SINCE,
};
use dogear_claude::launch::{self, LaunchInput};
use dogear_claude::options::{self, Field, Problem, ProblemKind};
use dogear_claude::profile_files::profile_dir;
use dogear_claude::version::Asked;
use dogear_core::model::{
    unknown_option_keys, ClaudeOptions, Profile, ProfileKind, Settings, SHELL_PROFILE_ID,
};
use dogear_core::{write_atomic, RetryPolicy, RESERVED_ENV_PREFIXES};
use dogear_pty::args::Dialect;
use dogear_pty::installed::{self, Machine};
use dogear_pty::shell;
use serde::Serialize;
use serde_json::{json, Map, Value};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use uuid::Uuid;

use crate::commands::{blocking, Answer};
use crate::sessions::{self, Composing, Fields};
use crate::state::Shared;

const FORMAT: &str = "dogearProfiles";
const FORMAT_VERSION: u64 = 1;
/// Far more than any set of profiles takes.
const IMPORT_LIMIT: u64 = 1024 * 1024;
/// Profiles taken from one file.
const IMPORT_PROFILES: usize = 200;
/// Stands for the session ID while a line is built.
const SOME_ID: &str = "00000000-0000-4000-8000-000000000000";
const ID_SHOWN: &str = "<session id>";
/// Looking for shells reads files and the registry; a folder on a drive that
/// does not answer is not waited for.
const SHELL_SEARCH: Duration = Duration::from_secs(3);

/// A shell of the machine as a profile that could be added.
#[derive(Serialize)]
pub struct FoundShell {
    profile: Profile,
    /// A profile starts it already.
    present: bool,
}

/// Where this run looks for shells.
#[cfg(not(feature = "e2e"))]
fn machine(vars: &[(OsString, OsString)]) -> Machine {
    Machine::current(vars)
}

/// A test build sees only the machine that `DOGEAR_E2E_SHELLS` describes, so
/// that a run does not depend on what is installed.
#[cfg(feature = "e2e")]
fn machine(_: &[(OsString, OsString)]) -> Machine {
    let text = std::env::var("DOGEAR_E2E_SHELLS").unwrap_or_default();
    let said: Value = serde_json::from_str(&text).unwrap_or_default();
    let text = |name: &str| said[name].as_str().map(String::from);
    let list = |name: &str| {
        let all = said[name].as_array().into_iter().flatten();
        all.filter_map(|v| v.as_str().map(String::from))
            .collect::<Vec<_>>()
    };
    Machine {
        path: text("path").unwrap_or_default().into(),
        system_root: text("systemRoot").map(PathBuf::from),
        program_files: list("programFiles")
            .into_iter()
            .map(PathBuf::from)
            .collect(),
        wsl: list("wsl"),
        wsl_default: text("wslDefault"),
        ..Machine::default()
    }
}

/// The shells of the machine, each as a profile with a free name and a command
/// for the default shell. Not for the main thread.
fn found_shells(app: &Shared) -> Vec<FoundShell> {
    let vars = app.ptys.environment(&[]);
    let machine = machine(&vars);
    let found = {
        let machine = machine.clone();
        installed::find(move || machine, SHELL_SEARCH)
    };
    let path = vars
        .iter()
        .find(|(name, _)| name.eq_ignore_ascii_case("PATH"))
        .map(|(_, value)| value.as_os_str())
        .unwrap_or_default();
    profiles_of(found, &app.settings(), &machine, path)
}

fn profiles_of(
    found: Vec<installed::Found>,
    settings: &Settings,
    machine: &Machine,
    // Of a new tab, where the default shell is looked for.
    tab_path: &OsStr,
) -> Vec<FoundShell> {
    let configured = shell::resolve(settings.shell.as_deref(), tab_path);
    let dialect = configured.as_ref().map_or(Dialect::Pwsh, Dialect::of);
    let program = configured.as_ref().map(|shell| shell.path.as_path());
    let used = installed::in_use(&settings.profiles, program, machine);
    let mut taken: HashSet<String> = settings
        .profiles
        .iter()
        .map(|p| p.name.to_ascii_lowercase())
        .collect();
    found
        .into_iter()
        .filter_map(|one| {
            let command = installed::command(&one, dialect, &machine.path).ok()?;
            let name = free_name(&one.kind.name(), &taken);
            taken.insert(name.to_ascii_lowercase());
            Some(FoundShell {
                profile: Profile {
                    id: Uuid::new_v4().to_string(),
                    name,
                    command: Some(command),
                    own_shell: true,
                    ..Profile::default()
                },
                present: installed::is_among(&one.kind, &used),
            })
        })
        .collect()
}

/// At the first start: the shells that no profile starts yet.
pub fn add_found_shells(app: &Shared, handle: &AppHandle) {
    let found = found_shells(app);
    let added = app.append_profiles(|_| {
        let new = found.into_iter().filter(|one| !one.present);
        new.map(|one| one.profile).collect()
    });
    if let Some(settings) = added {
        let _ = handle.emit("settings", settings.as_ref());
    }
}

#[tauri::command]
pub async fn shells_found(handle: AppHandle) -> Answer<Vec<FoundShell>> {
    let app = handle.state::<Shared>().inner().clone();
    blocking(move || found_shells(&app)).await
}

#[derive(Serialize)]
pub struct PreviewFile {
    field: Field,
    path: String,
    content: String,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct PreviewProblem {
    field: Field,
    message: String,
    warning: bool,
}

impl PreviewProblem {
    fn of(problem: &options::Problem) -> Self {
        Self {
            field: problem.field,
            message: problem.to_string(),
            warning: problem.is_warning(),
        }
    }
}

#[derive(Default, Serialize)]
pub struct Preview {
    start: Option<String>,
    resume: Option<String>,
    files: Vec<PreviewFile>,
    problems: Vec<PreviewProblem>,
    /// `NAME=value` that the fields add to the tab.
    variables: Vec<String>,
}

/// The lines of a profile with its own command.
fn own_command(profile: &Profile, claude_args: &str) -> Preview {
    let Some(command) = profile.command.as_deref().filter(|c| !c.trim().is_empty()) else {
        return Preview::default();
    };
    let line = |session_id| {
        launch::decide(&LaunchInput {
            profile: launch::Profile::Claude {
                command,
                resume_template: profile.resume_template.as_deref(),
                launch_template: profile.launch_template.as_deref(),
            },
            session_id,
            transcript_exists: true,
            had_conversation: true,
            claude_args,
        })
        .command
        .map(|line| line.replace(SOME_ID, ID_SHOWN))
    };
    Preview {
        start: line(None),
        resume: line(Some(SOME_ID)),
        ..Preview::default()
    }
}

fn preview(app: &Shared, profile: &Profile) -> Preview {
    let settings = app.settings();
    let vars: Vec<(String, String)> = profile.env.clone().into_iter().collect();
    let env = app.ptys.environment(&vars);
    let path = env
        .iter()
        .find(|(name, _)| name.eq_ignore_ascii_case("PATH"))
        .map(|(_, value)| value.as_os_str())
        .unwrap_or_default();
    let shell = shell::resolve(settings.shell.as_deref(), path);
    let fields = Fields::of(profile);
    let command = profile.command.clone().unwrap_or_default();
    let asked = match &fields {
        Some(fields) => Asked::Program(fields.executable),
        None => Asked::Command(&command),
    };
    // As a start would choose it, without writing it.
    let version = app.claude.version(asked, &env);
    let plugin_dir = version
        .is_none_or(|version| version >= dogear_claude::version::MINIMUM)
        .then(|| app.claude.hook.plugin_dir_for(version));
    let Some(fields) = fields else {
        let args = plugin_dir
            .as_deref()
            .and_then(Path::to_str)
            .zip(shell.as_ref())
            .map(|(dir, sh)| format!("--plugin-dir {}", shell::quote(sh.kind, dir)))
            .unwrap_or_default();
        return own_command(profile, &args);
    };
    let folder = profile_dir(&app.state_dir, fields.id);
    let capabilities = app.claude.capabilities(asked, &env);
    let mut found = Preview {
        files: options::files(fields.options, capabilities.as_ref())
            .into_iter()
            .map(|file| PreviewFile {
                field: options::file_field(&file.name),
                path: folder.join(&file.name).to_string_lossy().into_owned(),
                content: file.content,
            })
            .collect(),
        problems: options::check_for(fields.options, capabilities.as_ref())
            .iter()
            .map(PreviewProblem::of)
            .collect(),
        ..Preview::default()
    };
    let Some(shell) = shell else { return found };
    let names = profile.env.keys().map(String::as_str);
    found.variables = options::interface_variable(fields.options, names, capabilities.as_ref())
        .map(|(name, value)| format!("{name}={value}"))
        .into_iter()
        .collect();
    for resume_id in [None, Some(SOME_ID)] {
        let composed = sessions::compose(&Composing {
            fields: Fields { ..fields },
            state_dir: &app.state_dir,
            plugin_dir: plugin_dir.as_deref(),
            resume_id,
            capabilities: capabilities.as_ref(),
            shell: &shell,
            env: &env,
            // No project is meant; a relative program is not looked for.
            cwd: &app.state_dir,
        });
        match composed {
            Ok((line, _)) => {
                let line = Some(line.replace(SOME_ID, ID_SHOWN));
                match resume_id {
                    None => found.start = line,
                    Some(_) => found.resume = line,
                }
            }
            Err(problem) => {
                let problem = PreviewProblem::of(&problem);
                if !found.problems.contains(&problem) {
                    found.problems.push(problem);
                }
            }
        }
    }
    found
}

#[tauri::command]
pub async fn profile_preview(handle: AppHandle, profile: Profile) -> Answer<Preview> {
    let app = handle.state::<Shared>().inner().clone();
    blocking(move || preview(&app, &profile)).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeCapabilities {
    version: Option<String>,
    options: Option<Vec<String>>,
    permission_modes: Vec<String>,
    /// The first version that is given [`NO_FLICKER`].
    no_flicker_since: String,
    /// The first version that is given [`DEFAULT_SHELL`].
    default_shell_since: String,
}

fn options_of(known: &Capabilities) -> Vec<String> {
    // The variable and the settings key are listed with the options, so the form
    // asks about them the same way.
    let hidden = HIDDEN
        .iter()
        .chain([&NO_FLICKER, &DEFAULT_SHELL])
        .filter(|name| known.has(name));
    let mut all = known.options.clone();
    all.extend(hidden.map(|name| name.to_string()));
    all.into_iter().collect()
}

#[tauri::command]
pub async fn claude_capabilities(
    handle: AppHandle,
    executable: String,
    path: Option<String>,
) -> Answer<ClaudeCapabilities> {
    let app = handle.state::<Shared>().inner().clone();
    blocking(move || {
        // The `PATH` the profile sets, as its tabs get it.
        let vars: Vec<(String, String)> = path.map(|p| ("PATH".into(), p)).into_iter().collect();
        let env = app.ptys.environment(&vars);
        let asked = Asked::Program(&executable);
        let version = app.claude.version(asked, &env);
        let known = app.claude.capabilities(asked, &env);
        let since = |(major, minor, patch): (u32, u32, u32)| format!("{major}.{minor}.{patch}");
        ClaudeCapabilities {
            version: version.map(|version| version.to_string()),
            options: known.as_ref().map(options_of),
            permission_modes: known.map(|k| k.permission_modes).unwrap_or_default(),
            no_flicker_since: since(NO_FLICKER_SINCE),
            default_shell_since: since(DEFAULT_SHELL_SINCE),
        }
    })
    .await
}

/// The file of an export. Without variables, neither those of the profile nor
/// the `env` object of its settings.
fn export_text(
    settings: &Settings,
    ids: &[String],
    with_variables: bool,
) -> Result<String, String> {
    let mut profiles = Vec::new();
    for profile in &settings.profiles {
        if profile.id == SHELL_PROFILE_ID || !ids.contains(&profile.id) {
            continue;
        }
        let mut profile = profile.clone();
        if !with_variables {
            profile.env.clear();
            if let Some(options) = &mut profile.claude_options {
                options.settings = without_env(options.settings.take())
                    .ok_or_else(|| {
                        format!(
                            "\"{}\": its settings are not a JSON object, so variables in them cannot be left out.",
                            profile.name
                        )
                    })?;
            }
        }
        profiles.push(profile);
    }
    let file = json!({ FORMAT: FORMAT_VERSION, "profiles": profiles });
    serde_json::to_string_pretty(&file).map_err(|e| e.to_string())
}

/// `None` when the text cannot be read; text without `env` stays as written.
fn without_env(text: Option<String>) -> Option<Option<String>> {
    let Some(text) = text else { return Some(None) };
    let bare = text.trim_start_matches('\u{feff}');
    if bare.trim().is_empty() {
        return Some(Some(text));
    }
    let Ok(Value::Object(mut object)) = serde_json::from_str::<Value>(bare) else {
        return None;
    };
    if object.remove("env").is_none() {
        return Some(Some(text));
    }
    serde_json::to_string_pretty(&object).ok().map(Some)
}

#[tauri::command]
pub async fn profiles_export(
    window: WebviewWindow,
    ids: Vec<String>,
    with_variables: bool,
) -> Answer<Option<String>> {
    let app = window.state::<Shared>().inner().clone();
    blocking(move || {
        let text = export_text(&app.settings(), &ids, with_variables)?;
        let Some(path) = window
            .dialog()
            .file()
            .set_parent(&window)
            .add_filter("DogEar profiles", &["json"])
            .set_file_name("dogear-profiles.json")
            .blocking_save_file()
            .and_then(|file| file.into_path().ok())
        else {
            return Ok(None);
        };
        write_atomic(&path, text.as_bytes(), &RetryPolicy::default())
            .map_err(|e| format!("cannot write {}: {e}", path.display()))?;
        Ok(Some(path.to_string_lossy().into_owned()))
    })
    .await?
}

#[derive(Debug, Serialize)]
pub struct Import {
    profiles: Vec<Profile>,
    notes: Vec<String>,
}

fn read_limited(path: &Path) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    fs::File::open(path)
        .and_then(|file| file.take(IMPORT_LIMIT + 1).read_to_end(&mut bytes))
        .map_err(|e| format!("cannot read {}: {e}", path.display()))?;
    if bytes.len() as u64 > IMPORT_LIMIT {
        return Err("This file is too large to be a DogEar profiles file (over 1 MB).".into());
    }
    Ok(bytes)
}

/// `name`, or with a number when it is taken. `taken` is in lower case.
fn free_name(name: &str, taken: &HashSet<String>) -> String {
    let used = |name: &str| taken.contains(&name.to_ascii_lowercase());
    let mut free = name.to_string();
    let mut number = 2;
    while used(&free) {
        free = format!("{name} {number}");
        number += 1;
    }
    free
}

/// What a save would refuse is left out, with a note. Values are never quoted.
fn import_variables(
    name: &str,
    env: BTreeMap<String, String>,
    notes: &mut Vec<String>,
) -> BTreeMap<String, String> {
    let mut kept = BTreeMap::<String, String>::new();
    for (variable, value) in env {
        let variable = variable.trim().to_string();
        let upper = variable.to_ascii_uppercase();
        let why = if variable.is_empty() || variable.contains('=') {
            "is not a variable name"
        } else if RESERVED_ENV_PREFIXES
            .iter()
            .any(|prefix| upper.starts_with(prefix))
        {
            "is reserved by DogEar"
        } else {
            match kept.entry(variable.clone()) {
                Entry::Vacant(free) => {
                    free.insert(value);
                    continue;
                }
                Entry::Occupied(_) => "is set twice",
            }
        };
        notes.push(format!(
            "\"{name}\": the variable \"{variable}\" {why} and was left out."
        ));
    }
    kept
}

/// The problems of a profile. `known` asks which Claude Code it starts, which runs a
/// program: only where the answer can change what is found.
fn problems_of(
    options: &ClaudeOptions,
    known: impl FnOnce() -> Option<Capabilities>,
) -> Vec<Problem> {
    let found = options::check(options);
    if found.iter().any(|p| p.kind == ProblemKind::EnvNotObject) {
        return options::check_for(options, known().as_ref());
    }
    found
}

fn import(
    bytes: &[u8],
    settings: &Settings,
    known: impl Fn() -> Option<Capabilities>,
) -> Result<Import, String> {
    let wrong = || "This is not a DogEar profiles file.".to_string();
    let bytes = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes);
    let file: Map<String, Value> = serde_json::from_slice(bytes).map_err(|_| wrong())?;
    let version = file.get(FORMAT).and_then(Value::as_u64).ok_or_else(wrong)?;
    let entries = file
        .get("profiles")
        .and_then(Value::as_array)
        .ok_or_else(wrong)?;
    if entries.len() > IMPORT_PROFILES {
        return Err(format!(
            "This file has {} profiles; at most {IMPORT_PROFILES} can be imported at once.",
            entries.len()
        ));
    }
    let mut notes = Vec::new();
    if version > FORMAT_VERSION {
        notes.push(
            "The file was made by a newer DogEar; what this one does not know is left out.".into(),
        );
    }
    let names = settings
        .profiles
        .iter()
        .map(|p| p.name.to_ascii_lowercase());
    let mut taken: HashSet<String> = names.collect();
    let mut profiles = Vec::new();
    for entry in entries {
        let written = entry
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let written = match written {
            "" => "Imported profile",
            name => name,
        };
        if entry.get("id").and_then(Value::as_str) == Some(SHELL_PROFILE_ID) {
            continue;
        }
        let Ok(mut profile) = serde_json::from_value::<Profile>(entry.clone()) else {
            notes.push(format!("\"{written}\" could not be read and was left out."));
            continue;
        };
        let claude = profile.kind == ProfileKind::Claude;
        if !claude {
            profile.claude_options = None;
        }
        profile.own_shell &= !claude;
        if let Some(options) = &profile.claude_options {
            let unknown = entry.get("claudeOptions").map(unknown_option_keys);
            if let Some(unknown) = unknown.filter(|keys| !keys.is_empty()) {
                notes.push(format!(
                    "\"{written}\": options not known here were left out: {}.",
                    unknown.join(", ")
                ));
            }
            let problems = problems_of(options, &known);
            if let Some(error) = problems.iter().find(|p| !p.is_warning()) {
                notes.push(format!("\"{written}\" was left out. {error}"));
                continue;
            }
            notes.extend(problems.iter().map(|p| format!("\"{written}\": {p}")));
            if profile
                .command
                .as_deref()
                .is_none_or(|c| c.trim().is_empty())
            {
                profile.command = Some("claude".into());
            }
            profile.launch_template = None;
            profile.resume_template = None;
        } else if claude
            && profile
                .command
                .as_deref()
                .is_none_or(|c| c.trim().is_empty())
        {
            notes.push(format!("\"{written}\" has no command and was left out."));
            continue;
        }
        if profile
            .resume_template
            .as_deref()
            .is_some_and(|t| !t.trim().is_empty() && !t.contains("{session_id}"))
        {
            profile.resume_template = None;
            notes.push(format!(
                "\"{written}\": the resume command has no {{session_id}} and was left out."
            ));
        }
        profile.color = profile.color.filter(|color| {
            color.len() == 7
                && color.starts_with('#')
                && color[1..].bytes().all(|b| b.is_ascii_hexdigit())
        });
        profile.env = import_variables(written, std::mem::take(&mut profile.env), &mut notes);
        profile.name = free_name(written, &taken);
        if profile.name != written {
            notes.push(format!(
                "\"{written}\" was already used; this one is \"{}\".",
                profile.name
            ));
        }
        taken.insert(profile.name.to_ascii_lowercase());
        profile.id = Uuid::new_v4().to_string();
        profiles.push(profile);
    }
    Ok(Import { profiles, notes })
}

fn picked_file(window: &WebviewWindow, filter: Option<(&str, &str)>) -> Option<PathBuf> {
    let mut dialog = window.dialog().file().set_parent(window);
    if let Some((name, extension)) = filter {
        dialog = dialog.add_filter(name, &[extension]);
    }
    dialog
        .blocking_pick_file()
        .and_then(|file| file.into_path().ok())
}

#[tauri::command]
pub async fn profiles_import_read(window: WebviewWindow) -> Answer<Option<Import>> {
    let app = window.state::<Shared>().inner().clone();
    blocking(move || {
        let Some(path) = picked_file(&window, Some(("DogEar profiles", "json"))) else {
            return Ok(None);
        };
        // The Claude Code of the machine: no program named in the file is run.
        let known = || {
            let env = app.ptys.environment(&[]);
            app.claude.capabilities(Asked::Program(""), &env)
        };
        import(&read_limited(&path)?, &app.settings(), known).map(Some)
    })
    .await?
}

#[tauri::command]
pub async fn pick_file(window: WebviewWindow) -> Answer<Option<String>> {
    blocking(move || picked_file(&window, None).map(|path| path.to_string_lossy().into_owned()))
        .await
}

/// Which Claude Code the profile starts, as far as it can be found out.
pub fn capabilities_of(app: &Shared, profile: &Profile) -> Option<Capabilities> {
    let vars: Vec<(String, String)> = profile.env.clone().into_iter().collect();
    let fields = Fields::of(profile)?;
    let env = app.ptys.environment(&vars);
    app.claude
        .capabilities(Asked::Program(fields.executable), &env)
}

/// Why the settings are not saved: the first error in the fields of a profile
/// that is new or changed. One already stored says what is wrong in its own form.
pub fn refused_fields(
    settings: &Settings,
    stored: &Settings,
    known: impl Fn(&Profile) -> Option<Capabilities>,
) -> Option<String> {
    let changed = settings
        .profiles
        .iter()
        .filter(|profile| !stored.profiles.contains(profile));
    changed.into_iter().find_map(|profile| {
        let fields = Fields::of(profile)?;
        let error = problems_of(fields.options, || known(profile))
            .into_iter()
            .find(|problem| !problem.is_warning())?;
        Some(format!("\"{}\": {error}", profile.name))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use dogear_core::model::{ClaudeOptions, CommandShell, Interface};

    fn unknown(_: &Profile) -> Option<Capabilities> {
        None
    }

    fn structured(name: &str, settings: &str) -> Profile {
        Profile {
            id: name.to_lowercase(),
            name: name.into(),
            command: Some("claude".into()),
            kind: ProfileKind::Claude,
            env: BTreeMap::from([("SECRET".to_string(), "hidden-value".to_string())]),
            claude_options: Some(ClaudeOptions {
                settings: Some(settings.into()),
                ..ClaudeOptions::default()
            }),
            ..Profile::default()
        }
    }

    fn with(profile: Profile) -> Settings {
        let mut settings = Settings::default();
        settings.profiles.push(profile);
        settings
    }

    #[test]
    fn an_export_without_variables_has_none_anywhere() {
        let settings = with(structured("Work", r#"{"env":{"A":"secret-too"},"x":1}"#));
        let ids = ["work".to_string(), SHELL_PROFILE_ID.to_string()];
        let bare = export_text(&settings, &ids, false).unwrap();
        assert!(!bare.contains("hidden-value") && !bare.contains("secret-too"));
        let read: Value = serde_json::from_str(&bare).unwrap();
        assert_eq!(read[FORMAT], 1);
        assert_eq!(read["profiles"].as_array().unwrap().len(), 1);
        let full = export_text(&settings, &ids, true).unwrap();
        assert!(full.contains("hidden-value") && full.contains("secret-too"));
        let broken = with(structured("Work", "{"));
        assert!(export_text(&broken, &ids, false).is_err());
    }

    #[test]
    fn an_import_gets_new_ids_and_free_names_and_drops_what_cannot_be_saved() {
        let text =
            export_text(&with(structured("Work", "{}")), &["work".to_string()], true).unwrap();
        let mut file: Value = serde_json::from_str(&text).unwrap();
        let entries = file["profiles"].as_array_mut().unwrap();
        entries[0]["env"]["DOGEAR_TAB_ID"] = "x".into();
        entries[0]["later"] = true.into();
        entries.push(json!({ "name": "Bad", "kind": "claude", "claudeOptions": 3 }));
        entries.push(
            json!({ "name": "Worse", "kind": "claude", "claudeOptions": { "settings": "[" } }),
        );
        entries.push(
            json!({ "name": "claude", "kind": "claude", "command": " ", "claudeOptions": {} }),
        );

        let got = import(
            file.to_string().as_bytes(),
            &with(structured("Work", "{}")),
            || None,
        )
        .unwrap();
        let names: Vec<_> = got.profiles.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(names, ["Work 2", "claude 2"]);
        assert_ne!(got.profiles[0].id, "work");
        assert_eq!(got.profiles[0].env.keys().collect::<Vec<_>>(), ["SECRET"]);
        assert_eq!(got.profiles[1].command.as_deref(), Some("claude"));
        let notes = got.notes.join("\n");
        for wanted in ["DOGEAR_TAB_ID", "Bad", "Worse"] {
            assert!(notes.contains(wanted), "{notes}");
        }
        assert!(!notes.contains("hidden-value"));

        for wrong in ["", "[]", "{}", r#"{"profiles":[]}"#] {
            let why = import(wrong.as_bytes(), &Settings::default(), || None).unwrap_err();
            assert!(why.contains("not a DogEar profiles file"), "{why}");
        }
    }

    #[test]
    fn the_interface_goes_with_an_export_and_is_known_to_an_import() {
        let mut profile = structured("Work", "{}");
        profile.claude_options.as_mut().unwrap().interface = Some(Interface::Classic);
        let text = export_text(&with(profile), &["work".to_string()], false).unwrap();
        let got = import(text.as_bytes(), &Settings::default(), || None).unwrap();
        let options = got.profiles[0].claude_options.as_ref().unwrap();
        assert_eq!(options.interface, Some(Interface::Classic));
        assert!(got.notes.is_empty(), "{:?}", got.notes);
    }

    #[test]
    fn the_shell_for_commands_goes_with_an_export_and_is_known_to_an_import() {
        let mut profile = structured("Work", r#"{"env":{"A":"b"},"x":1}"#);
        profile.claude_options.as_mut().unwrap().command_shell = Some(CommandShell::Powershell);
        let text = export_text(&with(profile), &["work".to_string()], false).unwrap();
        let got = import(text.as_bytes(), &Settings::default(), || None).unwrap();
        let options = got.profiles[0].claude_options.as_ref().unwrap();
        assert_eq!(options.command_shell, Some(CommandShell::Powershell));
        assert!(got.notes.is_empty(), "{:?}", got.notes);
    }

    #[test]
    fn a_tab_shell_goes_with_an_export_and_never_onto_a_claude_profile() {
        let shell = Profile {
            id: "bash".into(),
            name: "Bash".into(),
            command: Some("bash --login".into()),
            own_shell: true,
            ..Profile::default()
        };
        let text = export_text(&with(shell), &["bash".to_string()], false).unwrap();
        let got = import(text.as_bytes(), &Settings::default(), || None).unwrap();
        assert!(got.profiles[0].own_shell);
        let claude = text.replace("\"kind\": \"command\"", "\"kind\": \"claude\"");
        let got = import(claude.as_bytes(), &Settings::default(), || None).unwrap();
        assert_eq!(got.profiles[0].kind, ProfileKind::Claude);
        assert!(!got.profiles[0].own_shell);
    }

    #[test]
    fn a_profile_with_a_wrong_field_is_not_saved_and_is_named() {
        let none = Settings::default();
        assert_eq!(
            refused_fields(&with(structured("Work", "{}")), &none, unknown),
            None
        );
        let why = refused_fields(&with(structured("Work", "[]")), &none, unknown).unwrap();
        assert!(why.starts_with("\"Work\": Extra settings (JSON):"), "{why}");
        let warned = with(structured("Work", r#"{"disableAllHooks":true}"#));
        assert_eq!(refused_fields(&warned, &none, unknown), None);
    }

    #[test]
    fn a_bad_profile_already_stored_does_not_block_another_change() {
        let stored = with(structured("Work", "["));
        let mut settings = stored.clone();
        settings.font_size += 1.0;
        settings.profiles.push(structured("Other", "{}"));
        assert_eq!(refused_fields(&settings, &stored, unknown), None);
        settings.profiles[2].color = Some("#000000".into());
        assert!(refused_fields(&settings, &stored, unknown).is_some());
    }

    #[test]
    fn an_import_has_a_limit_and_notes_unknown_options() {
        let file = |count: usize, entry: Value| {
            json!({ FORMAT: 1, "profiles": vec![entry; count] }).to_string()
        };
        let plain = json!({ "name": "Same", "kind": "command" });
        let got = import(
            file(IMPORT_PROFILES, plain.clone()).as_bytes(),
            &Settings::default(),
            || None,
        )
        .unwrap();
        assert_eq!(got.profiles.len(), IMPORT_PROFILES);
        assert_eq!(got.profiles.last().unwrap().name, "Same 200");
        let many = file(IMPORT_PROFILES + 1, plain);
        let why = import(many.as_bytes(), &Settings::default(), || None).unwrap_err();
        assert!(why.contains("at most 200"), "{why}");
        let typo = json!({
            "name": "Typo",
            "kind": "claude",
            "claudeOptions": { "disalowedTools": ["Bash"], "mcp": { "fiel": "x" } },
        });
        let got = import(file(1, typo).as_bytes(), &Settings::default(), || None).unwrap();
        let notes = got.notes.join("\n");
        assert!(notes.contains("disalowedTools, mcp.fiel"), "{notes}");
    }

    #[test]
    fn an_own_command_is_previewed_from_its_templates() {
        let found = own_command(&Profile::claude(), "--plugin-dir p");
        assert_eq!(found.start.as_deref(), Some("claude --plugin-dir p"));
        assert_eq!(
            found.resume.as_deref(),
            Some("claude --resume <session id> --plugin-dir p")
        );
    }

    #[test]
    fn an_odd_env_blocks_only_where_the_shell_would_be_written() {
        let mut profile = structured("Work", r#"{"env":[]}"#);
        profile.claude_options.as_mut().unwrap().command_shell = Some(CommandShell::Bash);
        let text = export_text(&with(profile.clone()), &["work".to_string()], true).unwrap();
        let settings = with(profile);
        let none = Settings::default();
        let without = || {
            Some(Capabilities {
                version: Some((2, 1, 357)),
                ..Capabilities::default()
            })
        };

        assert!(refused_fields(&settings, &none, unknown).is_some());
        assert_eq!(refused_fields(&settings, &none, |_| without()), None);
        let got = import(text.as_bytes(), &none, || None).unwrap();
        assert!(got.profiles.is_empty(), "{:?}", got.notes);
        let got = import(text.as_bytes(), &none, without).unwrap();
        assert_eq!(got.profiles.len(), 1);
        assert!(got.notes.is_empty(), "{:?}", got.notes);
        // Which Claude Code it is matters for nothing else, so nothing is run to know.
        let fine = with(structured("Work", "{}"));
        assert_eq!(refused_fields(&fine, &none, |_| panic!("asked")), None);
    }
}

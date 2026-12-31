//! Persisted data: `state.json` and `settings.json`.
//!
//! Numbers that get clamped to limits are signed and wide, so that an
//! out-of-range value in a file does not make the whole file unreadable.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::panes::{panes_or_none, PaneNode};
use crate::schemes::DEFAULT_SCHEME;
use crate::sections::{default_sections, readable_sections, repair_sections};
use crate::windows::{readable_windows, WorkWindow};

pub use crate::sections::{SectionId, SidebarSection};

pub const STATE_VERSION: u32 = 3;
pub const SETTINGS_VERSION: u32 = 3;
pub const CURSOR_SHAPES: [&str; 3] = ["block", "bar", "underline"];
pub const SHELL_PROFILE_ID: &str = "shell";
pub const CLAUDE_PROFILE_ID: &str = "claude";
/// Where the arguments of the application go.
pub const CLAUDE_ARGS_MARKER: &str = "{claude_args}";
pub const DEFAULT_LAUNCH_TEMPLATE: &str = "{command} {claude_args}";
pub const DEFAULT_RESUME_TEMPLATE: &str = "{command} --resume {session_id} {claude_args}";
/// What earlier versions stored as the default. It means the current one, unless
/// the user took `{claude_args}` out of the launch.
pub const OLD_DEFAULT_RESUME_TEMPLATE: &str = "{command} --resume {session_id}";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct State {
    pub version: u32,
    pub active_project_id: Option<Uuid>,
    /// The projects of a group are always next to each other.
    pub projects: Vec<Project>,
    /// An empty one stays until deleted.
    #[serde(deserialize_with = "readable_groups")]
    pub project_groups: Vec<Group>,
    pub window: Option<WindowState>,
    pub panels: Panels,
    /// The secondary windows.
    #[serde(deserialize_with = "readable_windows")]
    pub windows: Vec<WorkWindow>,
}

impl Default for State {
    fn default() -> Self {
        Self {
            version: STATE_VERSION,
            active_project_id: None,
            projects: Vec::new(),
            project_groups: Vec::new(),
            window: None,
            panels: Panels::default(),
            windows: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Project {
    pub id: Uuid,
    pub name: String,
    pub path: String,
    pub active_tab_id: Option<Uuid>,
    /// The tabs of a group are always next to each other.
    pub tabs: Vec<Tab>,
    pub groups: Vec<Group>,
    /// The group of projects that it is in. One that cannot be read counts as not there.
    #[serde(deserialize_with = "id_or_none")]
    pub project_group_id: Option<Uuid>,
    /// Preselected when an old session of this project is opened.
    pub last_claude_profile_id: Option<String>,
    /// Of the tabs that are in no window.
    #[serde(deserialize_with = "panes_or_none")]
    pub panes: Option<PaneNode>,
}

impl Default for Project {
    fn default() -> Self {
        Self {
            id: Uuid::new_v4(),
            name: String::new(),
            path: String::new(),
            active_tab_id: None,
            tabs: Vec::new(),
            groups: Vec::new(),
            project_group_id: None,
            last_claude_profile_id: None,
            panes: None,
        }
    }
}

/// An entry that cannot be read, or a whole list that cannot, counts as not there.
fn readable_groups<'de, D: serde::Deserializer<'de>>(value: D) -> Result<Vec<Group>, D::Error> {
    let serde_json::Value::Array(items) = serde_json::Value::deserialize(value)? else {
        return Ok(Vec::new());
    };
    Ok(items
        .into_iter()
        .filter_map(|item| serde_json::from_value(item).ok())
        .collect())
}

fn id_or_none<'de, D: serde::Deserializer<'de>>(value: D) -> Result<Option<Uuid>, D::Error> {
    let value = serde_json::Value::deserialize(value)?;
    Ok(serde_json::from_value(value).ok())
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Tab {
    pub id: Uuid,
    pub profile_id: String,
    pub cwd: String,
    pub title: Option<String>,
    pub claude_session_id: Option<String>,
    /// The name the session was given inside Claude.
    pub session_title: Option<String>,
    /// The transcript of the session has been seen at least once.
    pub had_conversation: bool,
    pub group_id: Option<Uuid>,
    /// Written by the page. One it cannot read counts as not there.
    #[serde(deserialize_with = "seen_or_none")]
    pub seen: Option<Seen>,
    /// Set for a tab that shows a file instead of a terminal. One that cannot be read
    /// counts as not there.
    #[serde(deserialize_with = "file_or_none")]
    pub file: Option<FileTab>,
}

/// The file of a tab and where the user was in it. The positions count from 1; 0 is
/// one that was not stored.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileTab {
    pub path: String,
    #[serde(default, deserialize_with = "number_or_zero")]
    pub line: u32,
    #[serde(default, deserialize_with = "number_or_zero")]
    pub column: u32,
    #[serde(default, deserialize_with = "number_or_zero")]
    pub top_line: u32,
}

fn file_or_none<'de, D: serde::Deserializer<'de>>(value: D) -> Result<Option<FileTab>, D::Error> {
    let value = serde_json::Value::deserialize(value)?;
    Ok(serde_json::from_value(value).ok())
}

fn number_or_zero<'de, D: serde::Deserializer<'de>>(value: D) -> Result<u32, D::Error> {
    let value = serde_json::Value::deserialize(value)?;
    Ok(serde_json::from_value(value).unwrap_or_default())
}

/// The last time the user saw what the Claude session of a tab waits with.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Seen {
    pub session_id: Option<String>,
    /// Unix milliseconds.
    pub at: u64,
}

fn seen_or_none<'de, D: serde::Deserializer<'de>>(value: D) -> Result<Option<Seen>, D::Error> {
    let value = serde_json::Value::deserialize(value)?;
    Ok(serde_json::from_value(value).ok())
}

impl Default for Tab {
    fn default() -> Self {
        Self {
            id: Uuid::new_v4(),
            profile_id: SHELL_PROFILE_ID.into(),
            cwd: String::new(),
            title: None,
            claude_session_id: None,
            session_title: None,
            had_conversation: false,
            group_id: None,
            seen: None,
            file: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Group {
    pub id: Uuid,
    pub name: String,
    pub color: Option<String>,
    pub collapsed: bool,
}

impl Default for Group {
    fn default() -> Self {
        Self {
            id: Uuid::new_v4(),
            name: String::new(),
            color: None,
            collapsed: false,
        }
    }
}

/// What to change of a group; a field that is not there stays.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct GroupPatch {
    pub name: Option<String>,
    /// `null` clears the color.
    #[serde(deserialize_with = "given")]
    pub color: Option<Option<String>>,
    pub collapsed: Option<bool>,
}

fn given<'de, D: serde::Deserializer<'de>>(value: D) -> Result<Option<Option<String>>, D::Error> {
    Option::deserialize(value).map(Some)
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WindowState {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub maximized: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Panels {
    pub sidebar_width: i64,
    pub bottom_visible: bool,
    pub bottom_height: i64,
    /// Of the file tree in the sidebar. Kept equal to the height of its section, for the
    /// versions that have no sections.
    pub files_height: i64,
    #[serde(default, deserialize_with = "readable_sections")]
    pub sections: Vec<SidebarSection>,
}

impl Panels {
    /// A section of files that was there says its height; one that was missing takes it
    /// from `files_height`.
    pub(crate) fn repair_sections(&mut self) {
        let files = |s: &SidebarSection| s.id == SectionId::Files;
        let given = self.sections.iter().any(files);
        repair_sections(&mut self.sections, self.files_height);
        if given {
            if let Some(section) = self.sections.iter().find(|s| files(s)) {
                self.files_height = section.height;
            }
        }
    }
}

impl Default for Panels {
    fn default() -> Self {
        Self {
            sidebar_width: 240,
            bottom_visible: false,
            bottom_height: 200,
            files_height: 220,
            sections: default_sections(220),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub version: u32,
    pub shell: Option<String>,
    pub default_profile_id: String,
    pub scrollback: i64,
    pub webgl_limit: i64,
    pub font_family: String,
    pub font_size: f64,
    /// `normal`, `bold` or `100` to `900`.
    pub font_weight: String,
    /// The name of a built-in scheme or of one of `custom_schemes`.
    pub color_scheme: String,
    pub custom_schemes: Vec<ColorScheme>,
    /// One of [`CURSOR_SHAPES`].
    pub cursor_shape: String,
    pub copy_on_select: bool,
    /// Copied terminal text loses invisible characters, outer blank space and shared indentation.
    pub clean_copied_text: bool,
    /// Claude prints its answers indented; what is copied from them loses that margin.
    pub trim_claude_indent: bool,
    /// The import from Windows Terminal at the first start was done or tried.
    pub appearance_imported: bool,
    pub confirm_multiline_paste: bool,
    /// The text of shell tabs is written to disk and shown again after a restart.
    pub save_terminal_history: bool,
    /// After this long a Claude session that waits for the next message is idle and no longer
    /// counted as waiting.
    pub idle_after_minutes: i64,
    /// Ctrl+P opens the file box from a terminal too. Off, the program there gets the key.
    #[serde(deserialize_with = "bool_or_true")]
    pub ctrl_p_opens_files: bool,
    /// A file opened from a terminal goes to another pane than that one, when there are two.
    #[serde(deserialize_with = "bool_or_true")]
    pub open_files_beside: bool,
    pub profiles: Vec<Profile>,
}

fn bool_or_true<'de, D: serde::Deserializer<'de>>(value: D) -> Result<bool, D::Error> {
    let value = serde_json::Value::deserialize(value)?;
    Ok(value.as_bool().unwrap_or(true))
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            version: SETTINGS_VERSION,
            shell: None,
            default_profile_id: SHELL_PROFILE_ID.into(),
            scrollback: 5000,
            webgl_limit: 8,
            font_family: "Cascadia Mono, Consolas, monospace".into(),
            font_size: 14.0,
            font_weight: "normal".into(),
            color_scheme: DEFAULT_SCHEME.into(),
            custom_schemes: Vec::new(),
            cursor_shape: "block".into(),
            copy_on_select: false,
            clean_copied_text: true,
            trim_claude_indent: true,
            appearance_imported: false,
            confirm_multiline_paste: true,
            save_terminal_history: true,
            idle_after_minutes: 60,
            ctrl_p_opens_files: true,
            open_files_beside: true,
            profiles: vec![Profile::shell(), Profile::claude()],
        }
    }
}

/// The colors of a terminal, each `#rrggbb`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColorScheme {
    pub name: String,
    pub background: String,
    pub foreground: String,
    pub cursor: String,
    pub selection: String,
    pub black: String,
    pub red: String,
    pub green: String,
    pub yellow: String,
    pub blue: String,
    pub purple: String,
    pub cyan: String,
    pub white: String,
    pub bright_black: String,
    pub bright_red: String,
    pub bright_green: String,
    pub bright_yellow: String,
    pub bright_blue: String,
    pub bright_purple: String,
    pub bright_cyan: String,
    pub bright_white: String,
}

impl ColorScheme {
    /// `colors` in the order of the fields.
    pub fn new(name: &str, colors: [String; 20]) -> Self {
        let [background, foreground, cursor, selection, black, red, green, yellow, blue, purple, cyan, white, bright_black, bright_red, bright_green, bright_yellow, bright_blue, bright_purple, bright_cyan, bright_white] =
            colors;
        Self {
            name: name.into(),
            background,
            foreground,
            cursor,
            selection,
            black,
            red,
            green,
            yellow,
            blue,
            purple,
            cyan,
            white,
            bright_black,
            bright_red,
            bright_green,
            bright_yellow,
            bright_blue,
            bright_purple,
            bright_cyan,
            bright_white,
        }
    }

    /// The colors in the order of the fields.
    pub fn colors(&self) -> [&str; 20] {
        [
            &self.background,
            &self.foreground,
            &self.cursor,
            &self.selection,
            &self.black,
            &self.red,
            &self.green,
            &self.yellow,
            &self.blue,
            &self.purple,
            &self.cyan,
            &self.white,
            &self.bright_black,
            &self.bright_red,
            &self.bright_green,
            &self.bright_yellow,
            &self.bright_blue,
            &self.bright_purple,
            &self.bright_cyan,
            &self.bright_white,
        ]
    }
}

pub fn is_color(text: &str) -> bool {
    text.strip_prefix('#')
        .is_some_and(|hex| hex.len() == 6 && hex.bytes().all(|b| b.is_ascii_hexdigit()))
}

pub(crate) fn is_font_weight(text: &str) -> bool {
    matches!(text, "normal" | "bold")
        || (text.len() == 3 && text.ends_with("00") && !text.starts_with('0'))
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProfileKind {
    #[default]
    Command,
    Claude,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Profile {
    pub id: String,
    pub name: String,
    pub command: Option<String>,
    pub kind: ProfileKind,
    pub resume_template: Option<String>,
    /// Claude profiles only; `None` means the default.
    pub launch_template: Option<String>,
    pub color: Option<String>,
    pub icon: Option<String>,
    pub env: BTreeMap<String, String>,
    /// Claude profiles set up with fields; `command` is then the program.
    /// Left out when there is none, so that other files stay as they were.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub claude_options: Option<ClaudeOptions>,
    /// Profiles with a command of their own that are not Claude's: the program
    /// is the tab's shell, not a command inside the default one. Left out when off.
    #[serde(
        skip_serializing_if = "std::ops::Not::not",
        deserialize_with = "readable_flag"
    )]
    pub own_shell: bool,
}

/// A value that is no boolean counts as off.
fn readable_flag<'de, D: serde::Deserializer<'de>>(from: D) -> Result<bool, D::Error> {
    Ok(serde_json::Value::deserialize(from)?.as_bool() == Some(true))
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ClaudeOptions {
    pub model: Option<String>,
    pub permission_mode: Option<String>,
    pub append_system_prompt: Option<String>,
    /// The text of a settings file.
    pub settings: Option<String>,
    pub mcp: Option<Mcp>,
    pub chrome: Option<bool>,
    pub allowed_tools: Vec<String>,
    pub disallowed_tools: Vec<String>,
    pub add_dirs: Vec<String>,
    /// Arguments as typed, split when Claude is started.
    pub extra_args: Option<String>,
    /// Given as a variable of the tab, not as an argument. Left out when not chosen.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub interface: Option<Interface>,
    /// The shell of `!`, written into the settings file of the profile. Left out when not chosen.
    #[serde(skip_serializing_if = "Option::is_none", deserialize_with = "readable")]
    pub command_shell: Option<CommandShell>,
}

/// A value a later version wrote counts as not chosen.
fn readable<'de, D: serde::Deserializer<'de>>(from: D) -> Result<Option<CommandShell>, D::Error> {
    let value = serde_json::Value::deserialize(from)?;
    Ok(CommandShell::deserialize(value).ok())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CommandShell {
    Bash,
    Powershell,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Interface {
    Fullscreen,
    Classic,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Mcp {
    pub mode: McpMode,
    pub file: Option<String>,
}

/// The keys of a `claudeOptions` object that mean nothing here, such as a
/// misspelled one; those of `mcp` as `mcp.name`.
pub fn unknown_option_keys(options: &serde_json::Value) -> Vec<String> {
    fn extra<T: Default + Serialize>(
        value: Option<&serde_json::Value>,
        prefix: &str,
    ) -> Vec<String> {
        let known = serde_json::to_value(T::default()).unwrap_or_default();
        let given = value.and_then(serde_json::Value::as_object);
        given
            .into_iter()
            .flat_map(|object| object.keys())
            // Left out of the default when not chosen.
            .filter(|key| {
                !(prefix.is_empty() && ["interface", "commandShell"].contains(&key.as_str()))
            })
            .filter(|key| known.get(key.as_str()).is_none())
            .map(|key| format!("{prefix}{key}"))
            .collect()
    }
    let mut found = extra::<ClaudeOptions>(Some(options), "");
    found.extend(extra::<Mcp>(options.get("mcp"), "mcp."));
    found
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum McpMode {
    #[default]
    Default,
    File,
    None,
}

impl Profile {
    /// The command whose program is the tab's own shell, when that is so.
    pub fn own_shell_command(&self) -> Option<&str> {
        let command = self.command.as_deref().filter(|c| !c.trim().is_empty());
        command.filter(|_| self.own_shell && self.kind == ProfileKind::Command)
    }

    /// The built-in profile: the configured shell with no command.
    pub fn shell() -> Self {
        Self {
            id: SHELL_PROFILE_ID.into(),
            name: "Shell".into(),
            ..Self::default()
        }
    }

    /// The Claude profile that new and migrated settings start with.
    pub fn claude() -> Self {
        Self {
            id: CLAUDE_PROFILE_ID.into(),
            name: "Claude".into(),
            command: Some("claude".into()),
            kind: ProfileKind::Claude,
            resume_template: Some(DEFAULT_RESUME_TEMPLATE.into()),
            ..Self::default()
        }
    }

    /// The template that resumes a session; a missing one means the default.
    pub fn effective_resume_template(&self) -> &str {
        self.resume_template
            .as_deref()
            .filter(|t| !t.trim().is_empty())
            .unwrap_or(DEFAULT_RESUME_TEMPLATE)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ctrl_p_opens_files_unless_the_file_says_false() {
        let read = |json: &str| {
            let settings: Settings = serde_json::from_str(json).unwrap();
            settings.ctrl_p_opens_files
        };
        assert!(read("{}"));
        assert!(!read(r#"{"ctrlPOpensFiles":false}"#));
        for unreadable in ["null", "0", "\"false\""] {
            assert!(
                read(&format!(r#"{{"ctrlPOpensFiles":{unreadable}}}"#)),
                "{unreadable}"
            );
        }
        let written = serde_json::to_value(Settings::default()).unwrap();
        assert_eq!(written["ctrlPOpensFiles"], true);
    }

    #[test]
    fn files_open_beside_unless_the_file_says_false() {
        let read = |json: &str| {
            let settings: Settings = serde_json::from_str(json).unwrap();
            settings.open_files_beside
        };
        assert!(read("{}"));
        assert!(!read(r#"{"openFilesBeside":false}"#));
        for unreadable in ["null", "0", "\"false\""] {
            assert!(
                read(&format!(r#"{{"openFilesBeside":{unreadable}}}"#)),
                "{unreadable}"
            );
        }
        let written = serde_json::to_value(Settings::default()).unwrap();
        assert_eq!(written["openFilesBeside"], true);
    }

    #[test]
    fn empty_settings_get_defaults() {
        let settings: Settings = serde_json::from_str("{}").unwrap();
        assert_eq!(settings, Settings::default());
    }
}

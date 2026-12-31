//! What a profile set up with fields starts Claude Code with: the arguments,
//! the files they point at, and the line for a shell. Nothing here touches the
//! disk or runs anything.

use std::fmt;
use std::path::Path;

use dogear_pty::args::{
    msys_keeps, quote_arg, quote_program, Dialect, Program, Refused, Target, CMD_LINE_LIMIT,
};
use dogear_pty::shell::{self, ShellKind};
use serde::Serialize;
use serde_json::{Map, Value};

pub use dogear_pty::args::split_args;

pub use dogear_core::model::{ClaudeOptions, CommandShell, Interface, Mcp, McpMode};

use crate::capabilities::{Capabilities, DEFAULT_SHELL, NO_FLICKER};
use crate::launch::is_uuid;
use crate::profile_files::ProfileFile;

/// The program of a profile that names none.
pub const EXECUTABLE: &str = "claude";
const NO_SERVERS: &str = r#"{"mcpServers":{}}"#;
/// Without it Claude Code takes no notice of PowerShell as the shell of `!`.
pub const POWERSHELL_TOOL: &str = "CLAUDE_CODE_USE_POWERSHELL_TOOL";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Field {
    Executable,
    Model,
    PermissionMode,
    AppendSystemPrompt,
    Settings,
    Mcp,
    Chrome,
    AllowedTools,
    DisallowedTools,
    AddDirs,
    ExtraArgs,
    /// DogEar's own `--plugin-dir`.
    Plugin,
    /// DogEar's own `--resume`.
    Resume,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ProblemKind {
    UnclosedQuote,
    /// An extra argument that has a field of its own, or is DogEar's to give.
    Conflict {
        argument: String,
        instead: Option<Field>,
    },
    SettingsNotObject,
    /// "Shell for commands" cannot be written beside an `env` that is no object.
    EnvNotObject,
    EmptyEntry,
    NoMcpFile,
    /// The warnings.
    DisableAllHooks,
    Bare,
    SafeMode,
    /// An argument that chooses or moves the session itself.
    MovesSession(String),
    /// Text that belongs to no option.
    PositionalText,
    BadSessionId,
    /// The installed Claude Code does not have it.
    Unsupported {
        option: String,
        version: Option<(u32, u32, u32)>,
    },
    UnsupportedMode {
        mode: String,
        version: Option<(u32, u32, u32)>,
    },
    Refused(Refused),
    LineTooLong,
    /// A path that is not Unicode text.
    UnusablePath,
    /// Git Bash takes parts of the value for a path and changes them.
    PosixSlash,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Problem {
    pub field: Field,
    pub kind: ProblemKind,
}

impl Problem {
    fn new(field: Field, kind: ProblemKind) -> Self {
        Self { field, kind }
    }

    pub fn is_warning(&self) -> bool {
        matches!(
            self.kind,
            ProblemKind::DisableAllHooks
                | ProblemKind::Bare
                | ProblemKind::SafeMode
                | ProblemKind::MovesSession(_)
                | ProblemKind::PositionalText
        )
    }
}

impl Field {
    /// As the form calls it.
    pub fn label(self) -> &'static str {
        match self {
            Self::Executable => "Program",
            Self::Model => "Model",
            Self::PermissionMode => "Permission mode",
            Self::AppendSystemPrompt => "Added to the system prompt",
            Self::Settings => "Extra settings (JSON)",
            Self::Mcp => "MCP servers",
            Self::Chrome => "Claude in Chrome",
            Self::AllowedTools => "Allowed tools",
            Self::DisallowedTools => "Disallowed tools",
            Self::AddDirs => "Additional folders",
            Self::ExtraArgs => "Extra arguments",
            Self::Plugin => "DogEar's plugin folder",
            Self::Resume => "Session to resume",
        }
    }
}

fn claude(version: Option<(u32, u32, u32)>) -> String {
    match version {
        Some((a, b, c)) => format!("Claude Code {a}.{b}.{c}"),
        None => "This Claude Code".into(),
    }
}

/// A plain English sentence, starting with the name of the field.
impl fmt::Display for Problem {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: ", self.field.label())?;
        match &self.kind {
            ProblemKind::UnclosedQuote => write!(f, "a double quote is not closed."),
            ProblemKind::Conflict {
                argument,
                instead: Some(field),
            } => write!(
                f,
                "{argument} has its own field. Use \"{}\".",
                field.label()
            ),
            ProblemKind::Conflict {
                argument,
                instead: None,
            } => write!(f, "DogEar handles sessions itself, so {argument} cannot be added."),
            ProblemKind::SettingsNotObject => write!(f, "this is not a JSON object."),
            ProblemKind::EnvNotObject => write!(f, "its \"env\" is not a JSON object."),
            ProblemKind::EmptyEntry => write!(f, "an entry is empty."),
            ProblemKind::NoMcpFile => write!(f, "no file is chosen."),
            ProblemKind::DisableAllHooks => write!(
                f,
                "disableAllHooks turns off DogEar's hook, so the tab will not come back to its session."
            ),
            ProblemKind::Bare => write!(
                f,
                "with --bare the tab will not come back to its session, and Claude does not sign in without ANTHROPIC_API_KEY or apiKeyHelper."
            ),
            ProblemKind::SafeMode => write!(
                f,
                "with --safe-mode the tab will not come back to its session."
            ),
            ProblemKind::MovesSession(argument) => write!(
                f,
                "{argument} picks the session or its folder itself, so the tab may not come back to its own session."
            ),
            ProblemKind::PositionalText => write!(
                f,
                "text that belongs to no option is sent to Claude as a message, again every time the tab resumes."
            ),
            ProblemKind::BadSessionId => write!(f, "this is not a session ID."),
            ProblemKind::Unsupported { option, version } => {
                write!(f, "{} does not have {option}.", claude(*version))
            }
            ProblemKind::UnsupportedMode { mode, version } => {
                write!(f, "{} does not have the mode {mode}.", claude(*version))
            }
            ProblemKind::Refused(refused) => write!(f, "{refused}."),
            ProblemKind::LineTooLong => write!(f, "the command is too long for cmd."),
            ProblemKind::UnusablePath => write!(f, "a folder name is not valid Unicode."),
            ProblemKind::PosixSlash => write!(
                f,
                "Git Bash would take part of this value for a path and change it, so it cannot be passed exactly."
            ),
        }
    }
}

impl std::error::Error for Problem {}

/// The field an extra argument belongs in; `Some(None)` for DogEar's own.
fn conflict(argument: &str) -> Option<Option<Field>> {
    let name = match argument.strip_prefix('-') {
        Some(rest) if !rest.starts_with('-') => {
            // A short option may have its value attached.
            let letter = rest.chars().next()?;
            return matches!(letter, 'r' | 'c' | 'p').then_some(None);
        }
        Some(_) => argument.split('=').next()?,
        None => return None,
    };
    Some(match name {
        "--model" => Some(Field::Model),
        "--permission-mode" => Some(Field::PermissionMode),
        "--append-system-prompt" | "--append-system-prompt-file" => Some(Field::AppendSystemPrompt),
        "--settings" => Some(Field::Settings),
        "--mcp-config" | "--strict-mcp-config" => Some(Field::Mcp),
        "--chrome" | "--no-chrome" => Some(Field::Chrome),
        "--allowedTools" | "--allowed-tools" => Some(Field::AllowedTools),
        "--disallowedTools" | "--disallowed-tools" => Some(Field::DisallowedTools),
        "--add-dir" => Some(Field::AddDirs),
        "--resume" | "--continue" | "--session-id" | "--fork-session" | "--print"
        | "--background" | "--bg" => None,
        _ => return None,
    })
}

/// Options of Claude Code that take no value.
const FLAGS: [&str; 30] = [
    "--allow-dangerously-skip-permissions",
    "--ax-screen-reader",
    "--background",
    "--bare",
    "--bg",
    "--brief",
    "--chrome",
    "--continue",
    "--dangerously-skip-permissions",
    "--disable-slash-commands",
    "--exclude-dynamic-system-prompt-sections",
    "--fork-session",
    "--help",
    "--ide",
    "--include-hook-events",
    "--include-partial-messages",
    "--mcp-debug",
    "--no-chrome",
    "--no-session-persistence",
    "--print",
    "--replay-user-messages",
    "--safe-mode",
    "--strict-mcp-config",
    "--tmux",
    "--verbose",
    "--version",
    "-c",
    "-h",
    "-p",
    "-v",
];
/// Options that take every value up to the next option.
const LISTS: [&str; 8] = [
    "--add-dir",
    "--allowed-tools",
    "--allowedTools",
    "--betas",
    "--disallowed-tools",
    "--disallowedTools",
    "--file",
    "--tools",
];

/// Whether an argument is no option and no option's value. An option not known
/// here is taken to have one, so that its value is never called a message.
fn has_positional(args: &[String]) -> bool {
    let (mut values, mut list) = (0, false);
    let mut rest = args.iter();
    while let Some(argument) = rest.next() {
        let option = argument.len() > 1 && argument.starts_with('-');
        if argument == "--" && values == 0 {
            return rest.next().is_some();
        } else if option && argument != "--" {
            let attached = argument.contains('=')
                || (!argument.starts_with("--") && argument.chars().count() > 2);
            list = !attached && LISTS.contains(&argument.as_str());
            values = usize::from(!attached && !FLAGS.contains(&argument.as_str()));
        } else if values > 0 {
            values -= usize::from(!list);
        } else {
            return true;
        }
    }
    false
}

/// The argument, when it is one that chooses or moves the session.
fn moves_session(argument: &str) -> Option<&str> {
    let name = argument.split('=').next()?;
    if name.starts_with("-w") {
        return Some("-w");
    }
    ["--from-pr", "--worktree", "--teleport", "--cloud"]
        .contains(&name)
        .then_some(name)
}

fn set(value: &Option<String>) -> Option<&str> {
    value.as_deref().filter(|v| !v.trim().is_empty())
}

fn settings_text(options: &ClaudeOptions) -> Option<&str> {
    set(&options.settings).map(|text| text.trim_start_matches('\u{feff}'))
}

/// Errors and warnings in what was written; see [`Problem::is_warning`].
pub fn check(options: &ClaudeOptions) -> Vec<Problem> {
    check_for(options, None)
}

/// [`check`], knowing which Claude Code is to be started: what is wrong only for a
/// field it does not have is not named.
pub fn check_for(options: &ClaudeOptions, capabilities: Option<&Capabilities>) -> Vec<Problem> {
    let mut found = Vec::new();
    let mut add = |field, kind| found.push(Problem::new(field, kind));
    if let Some(text) = settings_text(options) {
        match serde_json::from_str::<Value>(text) {
            Ok(Value::Object(settings)) => {
                if settings.get("disableAllHooks") == Some(&Value::Bool(true)) {
                    add(Field::Settings, ProblemKind::DisableAllHooks);
                }
                let env = settings.get("env");
                let shell = written_shell(options, capabilities);
                if shell.is_some() && env.is_some_and(|env| !env.is_object()) {
                    add(Field::Settings, ProblemKind::EnvNotObject);
                }
            }
            _ => add(Field::Settings, ProblemKind::SettingsNotObject),
        }
    }
    if let Some(mcp) = &options.mcp {
        if mcp.mode == McpMode::File && set(&mcp.file).is_none() {
            add(Field::Mcp, ProblemKind::NoMcpFile);
        }
    }
    for (field, entries) in [
        (Field::AllowedTools, &options.allowed_tools),
        (Field::DisallowedTools, &options.disallowed_tools),
        (Field::AddDirs, &options.add_dirs),
    ] {
        if entries.iter().any(|entry| entry.trim().is_empty()) {
            add(field, ProblemKind::EmptyEntry);
        }
    }
    let Some(extra) = split_args(options.extra_args.as_deref().unwrap_or_default()) else {
        add(Field::ExtraArgs, ProblemKind::UnclosedQuote);
        return found;
    };
    // Also after `--`, which an option before it may take as its value.
    for argument in &extra {
        if let Some(instead) = conflict(argument) {
            let argument = argument.split('=').next().unwrap_or_default().to_string();
            add(
                Field::ExtraArgs,
                ProblemKind::Conflict { argument, instead },
            );
        } else if argument == "--bare" {
            add(Field::ExtraArgs, ProblemKind::Bare);
        } else if argument == "--safe-mode" {
            add(Field::ExtraArgs, ProblemKind::SafeMode);
        } else if let Some(name) = moves_session(argument) {
            add(Field::ExtraArgs, ProblemKind::MovesSession(name.into()));
        }
    }
    if has_positional(&extra) {
        add(Field::ExtraArgs, ProblemKind::PositionalText);
    }
    found
}

/// The field a file of [`files`] comes from.
pub fn file_field(name: &str) -> Field {
    match name.split('-').next() {
        Some("system") => Field::AppendSystemPrompt,
        Some("settings") => Field::Settings,
        _ => Field::Mcp,
    }
}

/// The settings file: the text as written, with the keys of "Shell for commands"
/// in it when that is chosen. Text that cannot take them stays as it is, and
/// [`check`] says why.
fn settings_file(options: &ClaudeOptions, shell: Option<CommandShell>) -> Option<String> {
    let text = settings_text(options);
    let as_written = || text.map(String::from);
    let Some(shell) = shell else {
        return as_written();
    };
    let mut settings = match text.map(serde_json::from_str::<Value>) {
        None => Map::new(),
        Some(Ok(Value::Object(settings))) => settings,
        Some(_) => return as_written(),
    };
    let name = match shell {
        CommandShell::Bash => "bash",
        CommandShell::Powershell => "powershell",
    };
    let env = settings.get("env");
    if env.is_some_and(|env| !env.is_object()) {
        return as_written();
    }
    settings.insert(DEFAULT_SHELL.into(), name.into());
    if shell == CommandShell::Powershell {
        let env = settings
            .entry("env")
            .or_insert_with(|| Value::Object(Map::new()));
        if let Value::Object(env) = env {
            // Windows compares variable names without case.
            env.retain(|name, _| !name.eq_ignore_ascii_case(POWERSHELL_TOOL));
            env.insert(POWERSHELL_TOOL.into(), "1".into());
        }
    }
    serde_json::to_string_pretty(&settings).ok()
}

/// "Shell for commands", unless the Claude Code is known not to have it.
fn written_shell(
    options: &ClaudeOptions,
    capabilities: Option<&Capabilities>,
) -> Option<CommandShell> {
    let there = capabilities.is_none_or(|known| known.has(DEFAULT_SHELL));
    options.command_shell.filter(|_| there)
}

/// The files the options need, whether or not a command can be built. A Claude
/// Code that is known not to have "Shell for commands" gets the settings without it.
pub fn files(options: &ClaudeOptions, capabilities: Option<&Capabilities>) -> Vec<ProfileFile> {
    let shell = written_shell(options, capabilities);
    let mut files = Vec::new();
    if let Some(prompt) = set(&options.append_system_prompt) {
        files.push(ProfileFile::new(0, prompt));
    }
    if let Some(settings) = settings_file(options, shell) {
        files.push(ProfileFile::new(1, &settings));
    }
    if options
        .mcp
        .as_ref()
        .is_some_and(|m| m.mode == McpMode::None)
    {
        files.push(ProfileFile::new(2, NO_SERVERS));
    }
    files
}

/// The variable "Interface" adds to the tab. None for Claude's default, for a
/// Claude Code that does not have it, and when the profile's own variables name
/// it: what was typed there wins.
pub fn interface_variable<'a>(
    options: &ClaudeOptions,
    mut profile_names: impl Iterator<Item = &'a str>,
    capabilities: Option<&Capabilities>,
) -> Option<(String, String)> {
    let value = match options.interface? {
        Interface::Fullscreen => "1",
        Interface::Classic => "0",
    };
    let typed = profile_names.any(|name| name.eq_ignore_ascii_case(NO_FLICKER));
    let there = capabilities.is_none_or(|known| known.has(NO_FLICKER));
    (!typed && there).then(|| (NO_FLICKER.to_string(), value.to_string()))
}

#[derive(Clone, Copy, Debug)]
pub struct BuildInput<'a> {
    pub options: &'a ClaudeOptions,
    /// A name or a full path; empty for [`EXECUTABLE`].
    pub executable: &'a str,
    /// The folder the profile's files are written to.
    pub files_dir: &'a Path,
    /// DogEar's plugin; `None` when it cannot be added.
    pub plugin_dir: Option<&'a Path>,
    pub resume_id: Option<&'a str>,
    /// `None` when not known: everything is taken to be there.
    pub capabilities: Option<&'a Capabilities>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Arg {
    pub value: String,
    pub field: Field,
    /// Holds a path, written with `/` for shells that are not Windows'.
    pub path: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Built {
    pub executable: String,
    pub args: Vec<Arg>,
    /// To write before the line is run.
    pub files: Vec<ProfileFile>,
    pub warnings: Vec<Problem>,
}

struct Args<'a> {
    list: Vec<Arg>,
    capabilities: Option<&'a Capabilities>,
}

impl Args<'_> {
    fn push(&mut self, field: Field, value: impl Into<String>, path: bool) {
        self.list.push(Arg {
            value: value.into(),
            field,
            path,
        });
    }

    /// An option of the profile's: Claude is not started without it.
    fn need(&self, field: Field, option: &str) -> Result<(), Problem> {
        match self.capabilities {
            Some(known) if !known.has(option) => Err(Problem::new(
                field,
                ProblemKind::Unsupported {
                    option: option.into(),
                    version: known.version,
                },
            )),
            _ => Ok(()),
        }
    }

    fn option(&mut self, field: Field, option: &str) -> Result<(), Problem> {
        self.need(field, option)?;
        self.push(field, option, false);
        Ok(())
    }

    /// `--option=value`, which cannot swallow what follows.
    fn joined(
        &mut self,
        field: Field,
        option: &str,
        value: &str,
        path: bool,
    ) -> Result<(), Problem> {
        self.need(field, option)?;
        self.push(field, format!("{option}={value}"), path);
        Ok(())
    }
}

fn text_of(path: &Path, field: Field) -> Result<&str, Problem> {
    path.to_str()
        .ok_or_else(|| Problem::new(field, ProblemKind::UnusablePath))
}

/// The arguments in order, or why Claude is not to be started. The extra
/// arguments come last, after everything DogEar adds.
pub fn build(input: &BuildInput) -> Result<Built, Problem> {
    let options = input.options;
    let (warnings, errors): (Vec<_>, Vec<_>) = check_for(options, input.capabilities)
        .into_iter()
        .partition(Problem::is_warning);
    if let Some(error) = errors.into_iter().next() {
        return Err(error);
    }
    let files = files(options, input.capabilities);
    let mut args = Args {
        list: Vec::new(),
        capabilities: input.capabilities,
    };
    if let Some(model) = set(&options.model) {
        args.option(Field::Model, "--model")?;
        args.push(Field::Model, model, false);
    }
    if let Some(mode) = set(&options.permission_mode) {
        args.option(Field::PermissionMode, "--permission-mode")?;
        let mode = match input.capabilities {
            Some(known) if !known.permission_modes.is_empty() => {
                let listed = |m: &str| known.permission_modes.iter().any(|k| k == m);
                match mode {
                    _ if listed(mode) => mode,
                    // Accepted without being listed; older name of `manual`.
                    "manual" | "default" => "default",
                    _ => {
                        return Err(Problem::new(
                            Field::PermissionMode,
                            ProblemKind::UnsupportedMode {
                                mode: mode.into(),
                                version: known.version,
                            },
                        ))
                    }
                }
            }
            _ => mode,
        };
        args.push(Field::PermissionMode, mode, false);
    }
    for file in &files {
        let (field, option) = match file.name.split('-').next() {
            Some("system") => (Field::AppendSystemPrompt, "--append-system-prompt-file"),
            Some("settings") => (Field::Settings, "--settings"),
            _ => continue,
        };
        let path = input.files_dir.join(&file.name);
        args.option(field, option)?;
        args.push(field, text_of(&path, field)?, true);
    }
    if let Some(mcp) = &options.mcp {
        let file = match mcp.mode {
            McpMode::Default => None,
            McpMode::File => set(&mcp.file).map(String::from),
            McpMode::None => {
                let ours = files.iter().find(|file| file.name.starts_with("mcp-"));
                match ours {
                    Some(ours) => {
                        Some(text_of(&input.files_dir.join(&ours.name), Field::Mcp)?.to_string())
                    }
                    None => None,
                }
            }
        };
        if let Some(file) = file {
            args.joined(Field::Mcp, "--mcp-config", &file, true)?;
            args.option(Field::Mcp, "--strict-mcp-config")?;
        }
    }
    match options.chrome {
        Some(true) => args.option(Field::Chrome, "--chrome")?,
        Some(false) => args.option(Field::Chrome, "--no-chrome")?,
        None => {}
    }
    for tool in &options.allowed_tools {
        args.joined(Field::AllowedTools, "--allowedTools", tool, false)?;
    }
    for tool in &options.disallowed_tools {
        args.joined(Field::DisallowedTools, "--disallowedTools", tool, false)?;
    }
    for dir in &options.add_dirs {
        args.joined(Field::AddDirs, "--add-dir", dir, true)?;
    }
    if let Some(dir) = input.plugin_dir {
        args.push(Field::Plugin, "--plugin-dir", false);
        args.push(Field::Plugin, text_of(dir, Field::Plugin)?, true);
    }
    if let Some(id) = input.resume_id {
        if !is_uuid(id) {
            return Err(Problem::new(Field::Resume, ProblemKind::BadSessionId));
        }
        args.push(Field::Resume, "--resume", false);
        args.push(Field::Resume, id, false);
    }
    // `check` has refused an unclosed quote.
    for extra in split_args(options.extra_args.as_deref().unwrap_or_default()).unwrap_or_default() {
        args.push(Field::ExtraArgs, extra, false);
    }
    let executable = match input.executable.trim().trim_matches('"') {
        "" => EXECUTABLE,
        given => given,
    };
    Ok(Built {
        executable: executable.into(),
        args: args.list,
        files,
        warnings,
    })
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Line {
    pub text: String,
    /// Typed into the shell once it runs, not passed to it as an argument.
    /// [`shell::launch`] decides this the same way from the text.
    pub typed: bool,
}

/// An option name that no shell reads anything into.
fn bare(value: &str) -> bool {
    value.strip_prefix("--").is_some_and(|name| {
        name.starts_with(|c: char| c.is_ascii_lowercase())
            && name
                .chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
    })
}

/// The line that starts Claude in a shell. `program` is what the executable was
/// resolved to with [`dogear_pty::args::resolve_program`].
pub fn line(built: &Built, dialect: Dialect, program: Program) -> Result<Line, Problem> {
    let target = Target { dialect, program };
    let posix = dialect == Dialect::Posix;
    let slashed = |text: &str| text.replace('\\', "/");
    let refused = |field| move |refused| Problem::new(field, ProblemKind::Refused(refused));
    let executable = match posix {
        true => slashed(&built.executable),
        false => built.executable.clone(),
    };
    let mut text = quote_program(dialect, &executable).map_err(refused(Field::Executable))?;
    for arg in &built.args {
        text.push(' ');
        if bare(&arg.value) {
            text.push_str(&arg.value);
            continue;
        }
        let value = match posix && arg.path {
            true => slashed(&arg.value),
            false => arg.value.clone(),
        };
        if posix && !msys_keeps(&value) {
            return Err(Problem::new(arg.field, ProblemKind::PosixSlash));
        }
        text.push_str(&quote_arg(target, &value).map_err(refused(arg.field))?);
    }
    if dialect == Dialect::Cmd && text.encode_utf16().count() > CMD_LINE_LIMIT {
        return Err(Problem::new(Field::ExtraArgs, ProblemKind::LineTooLong));
    }
    let kind = match dialect {
        Dialect::Pwsh | Dialect::WindowsPowerShell => ShellKind::PowerShell,
        Dialect::Cmd => ShellKind::Cmd,
        Dialect::Posix => ShellKind::Other,
    };
    let typed = shell::launch(kind, Some(&text)).input.is_some();
    Ok(Line { text, typed })
}

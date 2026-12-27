//! What a tab starts with, and where Claude keeps a session's transcript.

use std::path::{Path, PathBuf};

pub use dogear_core::model::{
    CLAUDE_ARGS_MARKER, DEFAULT_LAUNCH_TEMPLATE, DEFAULT_RESUME_TEMPLATE,
    OLD_DEFAULT_RESUME_TEMPLATE,
};

/// Claude Code is believed to cut longer folder names here and append a hash.
pub(crate) const FOLDER_LIMIT: usize = 200;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Profile<'a> {
    /// The shell itself, or a profile that only runs a command.
    Plain(Option<&'a str>),
    Claude {
        command: &'a str,
        resume_template: Option<&'a str>,
        launch_template: Option<&'a str>,
    },
    /// The tab's profile is no longer in the settings.
    Deleted,
}

#[derive(Debug, Clone, Copy)]
pub struct LaunchInput<'a> {
    pub profile: Profile<'a>,
    pub session_id: Option<&'a str>,
    pub transcript_exists: bool,
    pub had_conversation: bool,
    /// What `{claude_args}` stands for, quoted for the shell; may be empty.
    pub claude_args: &'a str,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LaunchNotice {
    ProfileMissing,
    SessionMissing,
}

impl LaunchNotice {
    pub fn code(self) -> &'static str {
        match self {
            Self::ProfileMissing => "profile_missing",
            Self::SessionMissing => "session_missing",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Launch {
    /// `None` leaves the plain shell.
    pub command: Option<String>,
    /// Watch this one with `ResumeWatch`.
    pub resumed: bool,
    pub notice: Option<LaunchNotice>,
    /// Claude is started by a template that has no place for `{claude_args}`.
    pub no_args: bool,
}

pub fn decide(input: &LaunchInput) -> Launch {
    let plain = |command: Option<&str>, notice| Launch {
        command: command.map(String::from),
        resumed: false,
        notice,
        no_args: false,
    };
    let (command, resume_template, launch_template) = match input.profile {
        Profile::Plain(command) => return plain(command, None),
        Profile::Deleted => return plain(None, Some(LaunchNotice::ProfileMissing)),
        Profile::Claude {
            command,
            resume_template,
            launch_template,
        } => (command, resume_template, launch_template),
    };
    let takes_args = |template: &str| {
        template.contains(CLAUDE_ARGS_MARKER) || command.contains(CLAUDE_ARGS_MARKER)
    };
    let started = |template: &str, id: Option<&str>, notice| Launch {
        command: Some(substitute(template, command, id, input.claude_args)),
        resumed: id.is_some(),
        notice,
        no_args: !takes_args(template),
    };
    let launch = launch_template
        .filter(|t| t.contains("{command}"))
        .unwrap_or(DEFAULT_LAUNCH_TEMPLATE);
    // Anything but a UUID never reaches a command line.
    let Some(id) = input.session_id.filter(|id| is_uuid(id)) else {
        return started(launch, None, None);
    };
    if !input.transcript_exists {
        // Without a conversation there was nothing to lose, so no message.
        let notice = input
            .had_conversation
            .then_some(LaunchNotice::SessionMissing);
        return started(launch, None, notice);
    }
    // The old default stays as written for a launch without the arguments: that
    // launcher may refuse them.
    let outdated = |t: &str| t.trim() == OLD_DEFAULT_RESUME_TEMPLATE && takes_args(launch);
    let resume = resume_template
        .filter(|t| t.contains("{session_id}") && !outdated(t))
        .unwrap_or(DEFAULT_RESUME_TEMPLATE);
    started(resume, Some(id), None)
}

/// Replaces `{command}`, `{session_id}` and `{claude_args}` in one pass. A command
/// that places `{claude_args}` itself gets them there, and only there.
pub fn substitute(
    template: &str,
    command: &str,
    session_id: Option<&str>,
    claude_args: &str,
) -> String {
    let placed = command.contains(CLAUDE_ARGS_MARKER);
    let command = fill(command, &[(CLAUDE_ARGS_MARKER, claude_args)]);
    let mut values = vec![
        ("{command}", command.as_str()),
        (CLAUDE_ARGS_MARKER, if placed { "" } else { claude_args }),
    ];
    values.extend(session_id.map(|id| ("{session_id}", id)));
    fill(template, &values)
}

/// An empty `{claude_args}` takes the white space before it along.
fn fill(text: &str, values: &[(&str, &str)]) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(at) = rest.find('{') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        match values.iter().find(|(marker, _)| rest.starts_with(marker)) {
            Some((marker, value)) => {
                if value.is_empty() && *marker == CLAUDE_ARGS_MARKER {
                    out.truncate(out.trim_end_matches([' ', '\t']).len());
                }
                out.push_str(value);
                rest = &rest[marker.len()..];
            }
            None => {
                out.push('{');
                rest = &rest[1..];
            }
        }
    }
    out + rest
}

/// The 8-4-4-4-12 hexadecimal form.
pub fn is_uuid(text: &str) -> bool {
    text.len() == 36
        && text.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        })
}

/// The name of the folder under `projects` for sessions started in `cwd`.
pub fn encode_folder(cwd: &str) -> String {
    cwd.encode_utf16()
        .map(|unit| match u8::try_from(unit) {
            Ok(b) if b.is_ascii_alphanumeric() => b as char,
            _ => '-',
        })
        .collect()
}

fn subfolders(dir: &Path) -> impl Iterator<Item = PathBuf> {
    std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.is_dir())
}

/// The existing transcript folders for `cwd`. For long paths several may match
/// the prefix, so the caller has to check the `cwd` recorded inside.
pub fn project_folders(claude_dir: &Path, cwd: &str) -> Vec<PathBuf> {
    let projects = claude_dir.join("projects");
    let name = encode_folder(cwd);
    if name.len() <= FOLDER_LIMIT {
        let folder = projects.join(name);
        return folder.is_dir().then_some(folder).into_iter().collect();
    }
    let prefix = name[..FOLDER_LIMIT].to_ascii_lowercase();
    subfolders(&projects)
        .filter(|path| {
            path.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.to_ascii_lowercase().starts_with(&prefix))
        })
        .collect()
}

/// Whether the transcript lies in the folder of the sessions started in `cwd`.
pub fn in_folder_of(transcript: &Path, cwd: &str) -> bool {
    let Some(folder) = transcript.parent().and_then(Path::file_name) else {
        return false;
    };
    let folder = folder.to_string_lossy().to_ascii_lowercase();
    let name = encode_folder(cwd).to_ascii_lowercase();
    if name.len() <= FOLDER_LIMIT {
        folder == name
    } else {
        folder.starts_with(&name[..FOLDER_LIMIT])
    }
}

/// `recorded` is the `transcriptPath` of the session record.
pub fn find_transcript(
    claude_dir: &Path,
    recorded: Option<&str>,
    cwd: &str,
    session_id: &str,
) -> Option<PathBuf> {
    if !is_uuid(session_id) {
        return None;
    }
    let name = format!("{session_id}.jsonl");
    let recorded = recorded.map(PathBuf::from).filter(|path| {
        path.file_name()
            .is_some_and(|n| n.to_string_lossy().eq_ignore_ascii_case(&name))
            && path.is_file()
    });
    let inside = |folder: PathBuf| Some(folder.join(&name)).filter(|p| p.is_file());
    recorded
        .or_else(|| {
            project_folders(claude_dir, cwd)
                .into_iter()
                .find_map(inside)
        })
        .or_else(|| subfolders(&claude_dir.join("projects")).find_map(inside))
}

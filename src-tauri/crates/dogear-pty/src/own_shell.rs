//! A profile whose program is the tab's own shell, instead of a command typed
//! into the default one. Nothing here is used by any other tab.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use dogear_core::{subsystem, SUBSYSTEM_GUI};

use crate::args::{arrives_as_written, program_of, split_args, LineReader};
use crate::installed::{distribution_in, is_git};
use crate::shell::is_program;
use crate::typed;

/// How the processes of the terminal tell whether something runs in the tab.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub enum Processes {
    /// A shell started to be typed into: what it started.
    #[default]
    Seen,
    /// The program only starts the shell, under its own name, as the
    /// `bin\bash.exe` of Git does. That one is not something that runs.
    Behind(String),
    /// The program itself counts as running, so closing the tab asks: it is
    /// not known to be a shell waiting for commands. What runs inside WSL
    /// cannot be seen from Windows, so WSL is one of these.
    Itself(String),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OwnShell {
    pub program: PathBuf,
    pub args: Vec<String>,
    pub processes: Processes,
}

/// The program and arguments of `line`: a first word, or a part in quotes, after
/// an optional `&`, then arguments split as Windows programs split them. Says why
/// when it cannot be started as it is written. `distributions` is `None` when
/// the list of WSL cannot be read.
pub fn resolve(
    line: &str,
    path: &OsStr,
    distributions: Option<&[String]>,
) -> Result<OwnShell, String> {
    let (name, rest) = program_of(line);
    if name.is_empty() {
        return Err("the command names no program".into());
    }
    let text = line.trim();
    let text = text.strip_prefix('&').unwrap_or(text).trim_start();
    let bare = !text.starts_with(['"', '\'']);
    let in_folder = name.contains(['\\', '/', ':']);
    if bare && in_folder {
        if let Some(whole) = spaced_program(text, name.len()) {
            return Err(format!("put the path in quotes: \"{whole}\""));
        }
    }
    let program = find(&name, path).map_err(|said| {
        if name.matches('%').count() > 1 || name.starts_with('$') {
            format!("{said}; variables such as %SystemRoot% are not expanded")
        } else if bare && in_folder && !rest.is_empty() {
            format!("{said}; a path with spaces has to be in quotes")
        } else {
            said
        }
    })?;
    let extension = program.extension().unwrap_or_default();
    if !["exe", "com"]
        .iter()
        .any(|e| extension.eq_ignore_ascii_case(e))
    {
        return Err(format!(
            "{name} is a script; a tab's shell has to be a program"
        ));
    }
    if program.to_str().and_then(subsystem) == Some(SUBSYSTEM_GUI) {
        return Err(format!(
            "{name} opens a window of its own and cannot be a tab's shell"
        ));
    }
    let args = split_args(rest).ok_or("a double quote is not closed in the command")?;
    let file = program.file_name().unwrap_or_default().to_string_lossy();
    let file = file.to_ascii_lowercase();
    let folder = program.parent();
    let named = |folder: Option<&Path>, wanted: &str| {
        folder
            .and_then(Path::file_name)
            .is_some_and(|name| name.eq_ignore_ascii_case(wanted))
    };
    // The one of `System32` starts WSL.
    let wsl = file == "wsl.exe" || file == "bash.exe" && named(folder, "System32");
    // Git keeps its shells in `usr\bin`; `bin` has programs that start them.
    let above = folder.and_then(Path::parent);
    let git = matches!(file.as_str(), "bash.exe" | "sh.exe") && named(folder, "bin");
    let launcher = git && above.is_some_and(is_git);
    let git =
        launcher || git && named(above, "usr") && above.and_then(Path::parent).is_some_and(is_git);
    let reader = match () {
        _ if wsl || file == "cmd.exe" => Some(LineReader::Raw),
        _ if git => Some(LineReader::Msys),
        _ => None,
    };
    if reader.is_some_and(|reader| !arrives_as_written(rest, reader)) {
        return Err(format!(
            "{name} would not get this command as it is written: \
             keep quotes only around a part that has a space"
        ));
    }
    if file == "wsl.exe" {
        if let (Some(wanted), Some(there)) = (distribution_in(rest), distributions) {
            if !there.iter().any(|d| d.eq_ignore_ascii_case(wanted)) {
                return Err(format!("the WSL distribution {wanted} is not installed"));
            }
        }
    }
    let waits = !wsl
        && match file.as_str() {
            "cmd.exe" => typed::cmd(rest),
            "pwsh.exe" | "powershell.exe" => typed::powershell(&args),
            _ => git && typed::bash(&args),
        };
    let processes = match () {
        _ if !waits => Processes::Itself(file),
        _ if launcher => Processes::Behind("bash.exe".into()),
        _ => Processes::Seen,
    };
    Ok(OwnShell {
        program,
        args,
        processes,
    })
}

/// The longer path that `text` starts with, when the space in it cut off its
/// first word, of `first` bytes.
fn spaced_program(text: &str, first: usize) -> Option<&str> {
    text.char_indices()
        .filter(|(_, c)| c.is_whitespace())
        .map(|(end, _)| end)
        .chain([text.len()])
        .filter(|&end| end > first)
        .map(|end| text[..end].trim_end())
        .find(|whole| {
            Path::new(whole).is_absolute()
                && (is_program(Path::new(whole)) || is_program(Path::new(&format!("{whole}.exe"))))
        })
}

/// A full path, or a name looked for on `path`.
fn find(name: &str, path: &OsStr) -> Result<PathBuf, String> {
    let file = Path::new(name);
    let candidates = |folder: &Path| {
        let exact = folder.join(name);
        let own = file.extension();
        let runs =
            own.is_some_and(|e| e.eq_ignore_ascii_case("exe") || e.eq_ignore_ascii_case("com"));
        // The dot of `python3.11` starts no extension of a program.
        let added = ["exe", "com"]
            .iter()
            .filter(|_| !runs)
            .map(|extension| folder.join(format!("{name}.{extension}")));
        own.map(|_| exact)
            .into_iter()
            .chain(added)
            .collect::<Vec<_>>()
    };
    let found = if name.contains(['\\', '/', ':']) {
        if !file.is_absolute() {
            return Err(format!("{name} is not a full path"));
        }
        candidates(Path::new(""))
            .into_iter()
            .find(|f| is_program(f))
    } else {
        std::env::split_paths(path)
            .filter(|folder| folder.is_absolute())
            .flat_map(|folder| candidates(&folder))
            .find(|f| is_program(f))
    };
    found.ok_or_else(|| format!("the program {name} was not found"))
}

//! One argument of a command line that a shell reads, so that it reaches the
//! program exactly as it is, or is refused.

use std::ffi::OsStr;
use std::fmt;
use std::path::{Path, PathBuf};

use crate::shell::{self, is_program, Shell, ShellKind};

/// The longest line `cmd` reads.
pub const CMD_LINE_LIMIT: usize = 8191;
const PATHEXT: &str = ".COM;.EXE;.BAT;.CMD";

/// How a shell reads a line.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Dialect {
    /// PowerShell 7.3 or newer.
    Pwsh,
    /// Windows PowerShell 5.1.
    WindowsPowerShell,
    Cmd,
    /// Quoted as POSIX shells do.
    Posix,
}

impl Dialect {
    pub fn of(shell: &Shell) -> Self {
        match shell.kind {
            ShellKind::Cmd => Self::Cmd,
            ShellKind::Other => Self::Posix,
            ShellKind::PowerShell => {
                let stem = shell.path.file_stem().unwrap_or_default();
                if stem.eq_ignore_ascii_case("powershell") {
                    Self::WindowsPowerShell
                } else {
                    Self::Pwsh
                }
            }
        }
    }

    fn name(self) -> &'static str {
        match self {
            Self::Pwsh => "PowerShell",
            Self::WindowsPowerShell => "Windows PowerShell",
            Self::Cmd => "cmd",
            Self::Posix => "this shell",
        }
    }
}

/// What ends up receiving the arguments.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Program {
    /// An `.exe`, which gets the arguments from Windows.
    Exe,
    /// A `.cmd`, `.bat` or `.ps1` launcher, or something not known: it may
    /// read the arguments a second time.
    Script,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Target {
    pub dialect: Dialect,
    pub program: Program,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reason {
    /// A control character, or this one, which would be lost or run.
    Character(char),
    /// PowerShell takes `--%` for itself.
    StopParsing,
    /// Windows PowerShell would split the value: its spaces all follow an odd
    /// number of `"`.
    Spaces,
    Empty,
    TrailingBackslash,
    /// PowerShell expands `~` when a script hands it on to a program.
    Tilde,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Refused {
    pub dialect: Dialect,
    pub reason: Reason,
}

impl fmt::Display for Refused {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let what = match self.reason {
            Reason::Character('\r' | '\n') => "a line break".into(),
            Reason::Character('\t') => "a tab".into(),
            Reason::Character(c) if c.is_control() => "a control character".into(),
            Reason::Character(c) => format!("the character {c}"),
            Reason::StopParsing => "the value --%".into(),
            Reason::Spaces => "spaces and quotes arranged like this".into(),
            Reason::Empty => "an empty value".into(),
            Reason::TrailingBackslash => "a value with spaces that ends in \\".into(),
            Reason::Tilde => "a value that starts with ~".into(),
        };
        write!(
            f,
            "{what} cannot be passed exactly through {}",
            self.dialect.name()
        )
    }
}

impl std::error::Error for Refused {}

/// `arg` as one argument in a line for `target`. A line for `cmd` with such an
/// argument has to be typed into it: its carets are undone by the shell's
/// parser, and `/K` cannot take the quotes as a process argument (see
/// [`crate::shell::launch`], which types it).
pub fn quote_arg(target: Target, arg: &str) -> Result<String, Refused> {
    let Target { dialect, program } = target;
    let refused = |reason| Err(Refused { dialect, reason });
    let script = program == Program::Script;
    let powershell = matches!(dialect, Dialect::Pwsh | Dialect::WindowsPowerShell);
    let bad = |c: char| {
        c == '\0'
            || (c.is_control() && (script || !powershell))
            || (script && matches!(c, '"' | '%' | '&' | '|' | '<' | '>' | '^'))
    };
    if let Some(c) = arg.chars().find(|c| bad(*c)) {
        return refused(Reason::Character(c));
    }
    if powershell && arg == "--%" {
        return refused(Reason::StopParsing);
    }
    let spaces = arg.chars().any(char::is_whitespace);
    if script {
        // What a launcher does with these is up to it.
        if arg.is_empty() {
            return refused(Reason::Empty);
        }
        if powershell && spaces && arg.ends_with('\\') {
            return refused(Reason::TrailingBackslash);
        }
        if powershell && (arg == "~" || arg.starts_with("~/") || arg.starts_with("~\\")) {
            return refused(Reason::Tilde);
        }
    }
    Ok(match dialect {
        Dialect::Pwsh => single_quoted(arg),
        // A `.cmd` or `.bat` gets the same treatment from 5.1, but the strict
        // rule has already refused everything that would need it.
        Dialect::WindowsPowerShell if script => single_quoted(arg),
        Dialect::WindowsPowerShell => match windows_powershell(arg) {
            Some(quoted) => quoted,
            None => return refused(Reason::Spaces),
        },
        Dialect::Cmd => cmd(arg),
        Dialect::Posix => format!("'{}'", arg.replace('\'', r"'\''")),
    })
}

/// Whether Git Bash hands `arg` to a Windows program as it is. MSYS takes parts
/// of an argument for paths by rules of its own, so only shapes are accepted
/// that it was measured to leave alone, alone or after `--option=`.
pub fn msys_keeps(arg: &str) -> bool {
    let value = arg
        .strip_prefix("--")
        .and_then(|rest| rest.split_once('='))
        .filter(|(name, _)| name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'))
        .map_or(arg, |(_, value)| value);
    // A path with a drive letter and no other colon.
    let mut chars = value.chars();
    if chars.next().is_some_and(|c| c.is_ascii_alphabetic())
        && chars.next() == Some(':')
        && matches!(chars.next(), Some('/' | '\\'))
        && !chars.as_str().contains(':')
    {
        return true;
    }
    // Else `:.` becomes `;.`, with or without a `/`.
    if value.contains(":.") {
        return false;
    }
    !value.contains('/')
        || (!value.contains(['=', '"'])
            && !value.contains(":/")
            && (value.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '.')
                || ["~/", "*/", "**/"].iter().any(|s| value.starts_with(s))))
}

/// Splits at white space. Double quotes group, `\"` is a quote, and two
/// backslashes before a quote are one, as Windows programs read them; other
/// backslashes stay. `None` when a quote is not closed.
pub fn split_args(text: &str) -> Option<Vec<String>> {
    let mut args = Vec::new();
    let mut current = String::new();
    let (mut started, mut quoted, mut slashes) = (false, false, 0);
    for c in text.chars() {
        if c == '\\' {
            slashes += 1;
            started = true;
            continue;
        }
        if c == '"' {
            current.extend(std::iter::repeat_n('\\', slashes / 2));
            if slashes % 2 == 1 {
                current.push('"');
            } else {
                quoted = !quoted;
            }
            started = true;
        } else {
            current.extend(std::iter::repeat_n('\\', slashes));
            if c.is_whitespace() && !quoted {
                if started {
                    args.push(std::mem::take(&mut current));
                    started = false;
                }
            } else {
                current.push(c);
                started = true;
            }
        }
        slashes = 0;
    }
    current.extend(std::iter::repeat_n('\\', slashes));
    if started {
        args.push(current);
    }
    (!quoted).then_some(args)
}

/// What a program that reads its command line by rules of its own makes of the
/// quotes in it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LineReader {
    /// `cmd` and `wsl`: every quote means something.
    Raw,
    /// The programs of Git, which also take `'` for a quote and expand what no
    /// quote holds.
    Msys,
}

/// Whether the arguments of `rest`, split as [`split_args`] does and quoted
/// again as a terminal quotes them when it starts a program, still say what is
/// written. Runs of spaces and tabs between arguments become one space.
pub fn arrives_as_written(rest: &str, reader: LineReader) -> bool {
    let Some(args) = split_args(rest) else {
        return false;
    };
    let written = written_args(rest);
    if reader == LineReader::Msys {
        let spaced = rest.contains("  ") && rest.contains('\'');
        return !spaced
            && written.iter().zip(&args).all(|(written, arg)| {
                *written == quoted_to_start(arg)
                    || !arg.contains(['*', '?', '[', ']', '{', '}', '~', '\'', '@'])
            });
    }
    // A line break or an odd kind of space would turn into a plain one.
    let mut quoted = false;
    let mut slashes = 0;
    for c in rest.chars() {
        if c == '"' && slashes % 2 == 0 {
            quoted = !quoted;
        }
        if !quoted && c.is_whitespace() && !matches!(c, ' ' | '\t') {
            return false;
        }
        slashes = if c == '\\' { slashes + 1 } else { 0 };
    }
    written.len() == args.len()
        && written
            .iter()
            .zip(&args)
            .all(|(written, arg)| *written == quoted_to_start(arg))
}

/// The parts of `text` that [`split_args`] makes its arguments of, as written.
fn written_args(text: &str) -> Vec<&str> {
    let mut quoted = false;
    let mut slashes = 0;
    text.split(|c: char| {
        if c == '"' && slashes % 2 == 0 {
            quoted = !quoted;
        }
        slashes = if c == '\\' { slashes + 1 } else { 0 };
        !quoted && c.is_whitespace()
    })
    .filter(|part| !part.is_empty())
    .collect()
}

/// `arg` as `portable-pty` writes it into the command line of a program.
fn quoted_to_start(arg: &str) -> String {
    if !arg.is_empty() && !arg.contains([' ', '\t', '\n', '\x0b', '"']) {
        return arg.into();
    }
    let mut out = format!("\"{}", escape_quotes(arg));
    double_trailing_slashes(&mut out);
    out.push('"');
    out
}

/// The program of a command line and the rest: the first word, or what is in
/// quotes, after an optional `&` of PowerShell. In single quotes a quote is
/// written twice, as PowerShell has it, or `'\''`, as POSIX shells do.
pub fn program_of(line: &str) -> (String, &str) {
    let line = line.trim();
    let line = line.strip_prefix('&').unwrap_or(line).trim_start();
    let single = |c: char| matches!(c, '\'' | '\u{2018}'..='\u{201b}');
    let Some(quote) = line.chars().next().filter(|c| *c == '"' || *c == '\'') else {
        let (word, rest) = line.split_once(char::is_whitespace).unwrap_or((line, ""));
        return (word.into(), rest.trim());
    };
    let mut program = String::new();
    let mut rest = &line[quote.len_utf8()..];
    while let Some(c) = rest.chars().next() {
        rest = &rest[c.len_utf8()..];
        if quote == '"' && c == '"' {
            break;
        }
        if quote == '\'' && single(c) {
            if rest.starts_with(c) {
                rest = &rest[c.len_utf8()..];
            } else if let Some(after) = rest.strip_prefix("\\''") {
                rest = after;
            } else {
                break;
            }
        }
        program.push(c);
    }
    (program, rest.trim())
}

/// The first word of a line: a plain name as it is, anything else as a path.
pub fn quote_program(dialect: Dialect, executable: &str) -> Result<String, Refused> {
    if let Some(c) = executable.chars().find(|c| c.is_control() || *c == '"') {
        return Err(Refused {
            dialect,
            reason: Reason::Character(c),
        });
    }
    let plain = executable.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_')
        && executable
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'));
    Ok(match dialect {
        _ if plain => executable.into(),
        Dialect::Pwsh | Dialect::WindowsPowerShell => {
            format!("& {}", single_quoted(executable))
        }
        // Carets cannot be used here: `cmd` looks for the program before it
        // drops them. One `%` stays as it is, two could name a variable.
        Dialect::Cmd if executable.matches('%').count() > 1 => {
            return Err(Refused {
                dialect,
                reason: Reason::Character('%'),
            })
        }
        Dialect::Cmd => format!("\"{executable}\""),
        Dialect::Posix => format!("'{}'", executable.replace('\'', r"'\''")),
    })
}

fn single_quoted(text: &str) -> String {
    shell::quote(ShellKind::PowerShell, text)
}

/// `\` before a `"` doubled and the `"` escaped, as the C runtime reads them.
fn escape_quotes(text: &str) -> String {
    let mut out = String::new();
    let mut slashes = 0;
    for c in text.chars() {
        if c == '"' {
            out.extend(std::iter::repeat_n('\\', slashes + 1));
        }
        slashes = if c == '\\' { slashes + 1 } else { 0 };
        out.push(c);
    }
    out
}

fn double_trailing_slashes(text: &mut String) {
    let slashes = text.len() - text.trim_end_matches('\\').len();
    text.extend(std::iter::repeat_n('\\', slashes));
}

/// 5.1 passes the value on almost as it is: it puts quotes around it only when
/// it has white space after an even number of `"`, and escapes nothing.
fn windows_powershell(arg: &str) -> Option<String> {
    if arg.is_empty() {
        return Some("'\"\"'".into());
    }
    let mut out = escape_quotes(arg);
    if out.chars().any(char::is_whitespace) {
        let mut quotes = 0;
        let wrapped = out.chars().any(|c| {
            quotes += usize::from(c == '"');
            c.is_whitespace() && quotes % 2 == 0
        });
        if !wrapped {
            return None;
        }
        double_trailing_slashes(&mut out);
    }
    Some(single_quoted(&out))
}

fn cmd(arg: &str) -> String {
    let mut inner = escape_quotes(arg);
    double_trailing_slashes(&mut inner);
    let mut out = String::new();
    let mut after_percent = false;
    for c in format!("\"{inner}\"").chars() {
        // A caret after every `%` too: `%NAME:a=b%` is still expanded when
        // only the `%` signs have one.
        if after_percent || matches!(c, '(' | ')' | '%' | '!' | '^' | '"' | '<' | '>' | '&' | '|') {
            out.push('^');
        }
        out.push(c);
        after_percent = c == '%';
    }
    out
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Resolved {
    pub program: Program,
    /// The file, when it was found.
    pub path: Option<PathBuf>,
}

/// The file `executable` (a name or a full path) stands for in the shell, and
/// what kind of target that makes. Anything not found is a [`Program::Script`].
/// `cwd` is looked in first for `cmd`, as `cmd` does. Functions and aliases of
/// the shell's own are not seen.
pub fn resolve_program(
    executable: &str,
    path: &OsStr,
    pathext: Option<&OsStr>,
    cwd: Option<&Path>,
    dialect: Dialect,
) -> Resolved {
    let name = executable.trim().trim_matches('"');
    let found = find(name, path, pathext, cwd, dialect);
    let exe = found.as_ref().is_some_and(|file| {
        file.extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("exe") || e.eq_ignore_ascii_case("com"))
    });
    Resolved {
        program: if exe { Program::Exe } else { Program::Script },
        path: found,
    }
}

fn find(
    name: &str,
    path: &OsStr,
    pathext: Option<&OsStr>,
    cwd: Option<&Path>,
    dialect: Dialect,
) -> Option<PathBuf> {
    let pathext = pathext.and_then(OsStr::to_str).unwrap_or(PATHEXT);
    let extensions: Vec<&str> = pathext.split(';').filter(|e| e.starts_with('.')).collect();
    let powershell = matches!(dialect, Dialect::Pwsh | Dialect::WindowsPowerShell);
    let complete = Path::new(name).extension().is_some_and(|own| {
        let own = format!(".{}", own.to_string_lossy());
        own.eq_ignore_ascii_case(".ps1") || extensions.iter().any(|e| e.eq_ignore_ascii_case(&own))
    });
    let mut names = Vec::new();
    if complete {
        names.push(name.to_string());
    } else {
        // What each shell tries first in a folder.
        if powershell {
            names.push(format!("{name}.ps1"));
        }
        if dialect == Dialect::Posix {
            names.push(name.to_string());
        }
        names.extend(
            extensions
                .iter()
                .map(|e| format!("{name}{}", e.to_ascii_lowercase())),
        );
    }
    let in_folder = |folder: &Path| {
        names
            .iter()
            .map(|file| folder.join(file))
            .find(|file| is_program(file))
    };
    if name.is_empty() {
        return None;
    }
    if name.contains(['\\', '/', ':']) {
        // Relative to a folder that may not be the one the tab is in later.
        let file = Path::new(name);
        return file
            .is_absolute()
            .then(|| in_folder(Path::new("")))
            .flatten();
    }
    cwd.filter(|_| dialect == Dialect::Cmd)
        .into_iter()
        .map(Path::to_path_buf)
        .chain(std::env::split_paths(path).filter(|folder| folder.is_absolute()))
        .find_map(|folder| in_folder(&folder))
}

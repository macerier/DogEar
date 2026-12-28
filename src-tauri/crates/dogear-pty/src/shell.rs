//! Shell detection and command line.

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

const DEFAULTS: [&str; 3] = ["pwsh", "powershell", "cmd"];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ShellKind {
    PowerShell,
    Cmd,
    Other,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Shell {
    pub path: PathBuf,
    pub kind: ShellKind,
}

/// How a shell is started.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Launch {
    pub args: Vec<String>,
    /// Typed into the terminal once it runs.
    pub input: Option<Vec<u8>>,
}

/// The configured shell (absolute path or bare name), else the first of `pwsh`, `powershell`,
/// `cmd` on `path`. A configured shell that is not found is not replaced by another one.
/// Relative paths and relative `PATH` entries are never used.
pub fn resolve(configured: Option<&str>, path: &OsStr) -> Option<Shell> {
    let configured = configured
        .map(|s| s.trim().trim_matches('"'))
        .filter(|s| !s.is_empty());
    let found = match configured {
        Some(name) => find(name, path),
        None => DEFAULTS.iter().find_map(|name| find(name, path)),
    }?;
    let kind = kind_of(&found);
    Some(Shell { path: found, kind })
}

fn find(name: &str, path: &OsStr) -> Option<PathBuf> {
    if name.contains(['\\', '/', ':']) {
        let candidate = PathBuf::from(name);
        return (candidate.is_absolute() && is_program(&candidate)).then_some(candidate);
    }
    let file = match Path::new(name).extension() {
        Some(_) => name.to_string(),
        None => format!("{name}.exe"),
    };
    std::env::split_paths(path)
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join(&file))
        .find(|candidate| is_program(candidate))
}

pub(crate) fn is_program(path: &Path) -> bool {
    // Store app aliases cannot be followed, only looked at.
    match std::fs::metadata(path) {
        Ok(meta) => meta.is_file(),
        Err(_) => std::fs::symlink_metadata(path).is_ok_and(|meta| !meta.is_dir()),
    }
}

fn kind_of(path: &Path) -> ShellKind {
    let stem = path.file_stem().map(OsString::from).unwrap_or_default();
    match stem.to_string_lossy().to_ascii_lowercase().as_str() {
        "pwsh" | "powershell" => ShellKind::PowerShell,
        "cmd" => ShellKind::Cmd,
        _ => ShellKind::Other,
    }
}

/// `path`, which holds no `"` as no Windows path does, as one argument in a
/// command line of the shell. Other shells than PowerShell get the double quotes
/// of `cmd`. Those that are not `cmd` either also get `/` for `\`: some of them
/// read `\U` inside double quotes as an escape and refuse the line.
pub fn quote(kind: ShellKind, path: &str) -> String {
    match kind {
        ShellKind::PowerShell => {}
        ShellKind::Cmd => return format!("\"{path}\""),
        ShellKind::Other => return format!("\"{}\"", path.replace('\\', "/")),
    }
    let mut out = String::from("'");
    for c in path.chars() {
        out.push(c);
        // PowerShell takes the typographic single quotes for `'` too.
        if matches!(c, '\'' | '\u{2018}'..='\u{201b}') {
            out.push(c);
        }
    }
    out.push('\'');
    out
}

/// Arguments for a shell that optionally runs `command` first and stays open.
///
/// Other shells than PowerShell and `cmd` get no arguments; the command is typed into them,
/// followed by Enter. So is a `cmd` command with quotes: it cannot be passed as an argument,
/// because `cmd` does not understand the `\"` escaping of the C runtime, and only typed text
/// gets its quotes and `%NAME%` references handled as usual.
pub fn launch(kind: ShellKind, command: Option<&str>) -> Launch {
    let command = command.filter(|c| !c.trim().is_empty());
    let mut launch = Launch::default();
    match (kind, command) {
        (ShellKind::PowerShell, _) => {
            launch.args.push("-NoLogo".into());
            if let Some(command) = command {
                launch
                    .args
                    .extend(["-NoExit".into(), "-Command".into(), command.into()]);
            }
        }
        (ShellKind::Cmd, Some(command)) if !command.contains('"') => {
            launch.args.extend(["/K".into(), command.into()]);
        }
        (ShellKind::Cmd | ShellKind::Other, Some(command)) => {
            launch.input = Some(format!("{command}\r").into_bytes());
        }
        (_, None) => {}
    }
    launch
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir_with(files: &[&str]) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        for file in files {
            std::fs::write(dir.path().join(file), "").unwrap();
        }
        dir
    }

    #[test]
    fn default_order_is_pwsh_powershell_cmd() {
        let first = dir_with(&["cmd.exe", "powershell.exe"]);
        let second = dir_with(&["pwsh.exe"]);
        let path = std::env::join_paths([first.path(), second.path()]).unwrap();
        let shell = resolve(None, &path).unwrap();
        assert_eq!(shell.path, second.path().join("pwsh.exe"));
        assert_eq!(shell.kind, ShellKind::PowerShell);
        let shell = resolve(Some("  "), first.path().as_os_str()).unwrap();
        assert_eq!(shell.path, first.path().join("powershell.exe"));
        let only_cmd = dir_with(&["cmd.exe"]);
        assert_eq!(
            resolve(None, only_cmd.path().as_os_str()).unwrap().kind,
            ShellKind::Cmd
        );
    }

    #[test]
    fn configured_shell_by_name_or_path_without_fallback() {
        let dir = dir_with(&["cmd.exe", "nu.exe"]);
        let path = dir.path().as_os_str();
        assert_eq!(resolve(Some("nu"), path).unwrap().kind, ShellKind::Other);
        assert_eq!(resolve(Some("CMD.EXE"), path).unwrap().kind, ShellKind::Cmd);
        let quoted = format!("\"{}\"", dir.path().join("nu.exe").display());
        assert_eq!(
            resolve(Some(&quoted), OsStr::new("")).unwrap().path,
            dir.path().join("nu.exe")
        );
        assert_eq!(resolve(Some("missing"), path), None);
        assert_eq!(resolve(Some(r".\nu.exe"), path), None);
        assert_eq!(resolve(Some("cmd"), OsStr::new(".")), None);
    }

    #[test]
    fn quoting() {
        use ShellKind::*;
        let path = r"C:\O'Brien & co $x (é)\p";
        assert_eq!(quote(PowerShell, path), r"'C:\O''Brien & co $x (é)\p'");
        assert_eq!(quote(PowerShell, "a\u{2019}b"), "'a\u{2019}\u{2019}b'");
        assert_eq!(quote(Cmd, path), format!("\"{path}\""));
        assert_eq!(quote(Other, "a b"), "\"a b\"");
        assert_eq!(quote(Other, r"C:\Users\a b"), "\"C:/Users/a b\"");
    }

    fn args(kind: ShellKind, command: Option<&str>) -> Vec<String> {
        launch(kind, command).args
    }

    #[test]
    fn command_lines() {
        use ShellKind::*;
        assert_eq!(args(PowerShell, None), ["-NoLogo"]);
        assert_eq!(
            args(PowerShell, Some("a \"b c\"")),
            ["-NoLogo", "-NoExit", "-Command", "a \"b c\""]
        );
        assert!(args(Cmd, None).is_empty());
        assert!(args(Cmd, Some(" ")).is_empty());
        assert_eq!(args(Cmd, Some("echo a b")), ["/K", "echo a b"]);
        let quoted = launch(Cmd, Some("\"a b.exe\" x"));
        assert!(quoted.args.is_empty());
        assert_eq!(quoted.input.as_deref(), Some(&b"\"a b.exe\" x\r"[..]));
        let other = launch(Other, Some("ls"));
        assert!(other.args.is_empty());
        assert_eq!(other.input.as_deref(), Some(&b"ls\r"[..]));
        assert_eq!(launch(Other, None), Launch::default());
    }
}

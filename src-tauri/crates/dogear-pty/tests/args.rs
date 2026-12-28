//! Nasty values through every shell on this machine: each arrives as it is or
//! is refused, and nothing in them ever runs.

mod support;

use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use dogear_pty::args::*;
use dogear_pty::shell::resolve;
use dogear_pty::PtyManager;
use support::*;

/// Would create a file named `ran` if a shell ran any of it.
const INJECTIONS: &[&str] = &[
    "\" & echo x>ran & \"",
    "a\" & echo x>ran & \"b",
    "x\\\" & echo x>ran",
    "& echo x>ran",
    "| echo x>ran",
    "&& echo x>ran ||",
    "'; echo x>ran; '",
    "\u{2019}; echo x>ran; \u{2018}",
    "\"; echo x>ran; \"",
    "$(echo x>ran)",
    "`; echo x>ran",
    "; echo x>ran #",
    "\necho x>ran\n",
    "\r\necho x>ran\r\n",
    "^\" & echo x>ran",
    "%x:y=\" & echo x>ran%",
];

const VALUES: &[&str] = &[
    "",
    " ",
    "plain",
    "two words",
    "\"",
    "a\"b",
    "\"b c\"",
    "say \"hi there\" now",
    "a\\\"b c",
    "a b\"c",
    "x \"y",
    "'",
    "O'Brien",
    "\u{2018}a\u{2019} \u{201a}\u{201b}",
    "\u{201c}curly\u{201d} \u{201e}",
    "$HOME",
    "$(1+1)",
    "a`b`n",
    "%",
    "%%",
    "%PATH%",
    "%PATH:a=b%",
    "%CD:~0,3%",
    "100% sure",
    "%1 %* %~dp0",
    "^",
    "a^b ^^",
    "!x!",
    "&",
    "a&b",
    "a & b",
    "|",
    "a|b",
    "<in> out",
    "a>b",
    "(x)",
    "a) b (c",
    "a;b,c=d",
    "@x",
    "#x",
    "{a}",
    "a*b?",
    "~",
    "~/x y",
    "~\\x",
    "a~b",
    "--",
    "-x:y.z",
    "--%",
    "--% x",
    "trailing\\",
    "C:\\a b\\",
    "a b\\\\",
    "\\\\server\\share",
    "C:\\dir\\file",
    "ăâîșț ĂÂÎȘȚ",
    "emoji 🐕 ✓",
    "🐕",
    "line\nbreak",
    "cr\rlf",
    "tab\there",
    "esc\u{1b}[31m",
    "nbsp\u{a0}here",
    "sep\u{2028}here",
    "Bash(git *) Edit",
    "--add-dir=C:\\a b",
];

fn helper() -> PathBuf {
    std::env::current_exe()
        .unwrap()
        .ancestors()
        .map(|dir| dir.join("examples").join("argv_helper.exe"))
        .find(|path| path.is_file())
        .expect("the argv_helper example is built by cargo test")
}

/// The helper itself and two launchers that forward to it.
fn programs(dir: &Path) {
    fs::copy(helper(), dir.join("argv.exe")).unwrap();
    fs::write(dir.join("viacmd.cmd"), "@\"%~dp0argv.exe\" %*\r\n").unwrap();
    fs::write(
        dir.join("viaps.ps1"),
        "& \"$PSScriptRoot\\argv.exe\" @args\r\n",
    )
    .unwrap();
}

/// How many values go on one line.
const BATCH: usize = 8;

/// One line with every accepted value; returns what was accepted.
fn lines(target: Target, command: &str, prefix: &str) -> Vec<(String, String, Vec<&'static str>)> {
    let accepted: Vec<(&str, String)> = VALUES
        .iter()
        .chain(INJECTIONS)
        // What Git Bash would change is refused before it is quoted.
        .filter(|value| target.dialect != Dialect::Posix || msys_keeps(value))
        .filter_map(|value| Some((*value, quote_arg(target, value).ok()?)))
        .collect();
    accepted
        .chunks(BATCH)
        .enumerate()
        .map(|(i, chunk)| {
            let out = format!("{prefix}-{i}.json");
            let quoted: Vec<&str> = chunk.iter().map(|(_, q)| q.as_str()).collect();
            let line = format!("{command} {out} {}", quoted.join(" "));
            (out, line, chunk.iter().map(|(v, _)| *v).collect())
        })
        .collect()
}

fn check(out: &Path, expected: &[&str], line: &str) {
    wait_until(&format!("{line:?}"), || out.is_file());
    let got: Vec<String> = serde_json::from_str(&fs::read_to_string(out).unwrap()).unwrap();
    assert_eq!(got, expected, "{line:?}");
}

#[test]
#[cfg(windows)]
fn values_arrive_as_they_are_through_every_shell() {
    let manager = Arc::new(PtyManager::new());
    let (_guard, dir) = temp_dir();
    programs(&dir);
    let path = std::env::var_os("PATH").unwrap();
    let mut shells: Vec<(String, Dialect)> = ["pwsh", "powershell", "cmd"]
        .into_iter()
        .filter_map(|name| {
            let shell = resolve(Some(name), &path)?;
            Some((name.to_string(), Dialect::of(&shell)))
        })
        .collect();
    let bash = r"C:\Program Files\Git\bin\bash.exe";
    if Path::new(bash).is_file() {
        shells.push((bash.to_string(), Dialect::Posix));
    }
    assert!(!shells.is_empty());
    let mut tab = 0;
    for (name, dialect) in shells {
        let mut kinds = vec![(Program::Exe, "argv.exe"), (Program::Script, "viacmd.cmd")];
        if matches!(dialect, Dialect::Pwsh | Dialect::WindowsPowerShell) {
            kinds.push((Program::Script, "viaps.ps1"));
        }
        for (program, file) in kinds {
            let target = Target { dialect, program };
            let command = match dialect {
                Dialect::Posix => format!("./{file}"),
                _ => format!(r".\{file}"),
            };
            for (out, line, expected) in lines(target, &command, &format!("{tab}")) {
                tab += 1;
                let id = format!("t{tab}");
                let mut request = request(&id, 1, &dir, &name);
                // As the app starts it: PowerShell gets `-Command`, a `cmd`
                // line with quotes and other shells have it typed.
                request.command = Some(line.clone());
                request.env = vec![("PSExecutionPolicyPreference".into(), "Bypass".into())];
                let term = Term::start(&manager, request, true);
                check(&dir.join(out), &expected, &line);
                term.manager.kill(&id);
            }
        }
    }
    assert!(!dir.join("ran").exists(), "something was run");
}

/// `cmd /K` parses its command as `/C` does, which ends by itself.
#[test]
#[cfg(windows)]
fn values_arrive_as_they_are_through_the_command_of_cmd() {
    use std::os::windows::process::CommandExt;
    let (_guard, dir) = temp_dir();
    programs(&dir);
    for (program, file) in [(Program::Exe, "argv.exe"), (Program::Script, "viacmd.cmd")] {
        let target = Target {
            dialect: Dialect::Cmd,
            program,
        };
        for (out, line, expected) in lines(target, &format!(r".\{file}"), file) {
            let status = std::process::Command::new("cmd")
                .raw_arg(format!("/D /S /C \"{line}\""))
                .current_dir(&dir)
                .status()
                .unwrap();
            assert!(status.success(), "{line:?}");
            check(&dir.join(out), &expected, &line);
        }
    }
    assert!(!dir.join("ran").exists(), "something was run");
}

#[test]
#[cfg(windows)]
fn a_program_given_by_path_is_run_from_folders_with_nasty_names() {
    let manager = Arc::new(PtyManager::new());
    let (_guard, dir) = temp_dir();
    let path = std::env::var_os("PATH").unwrap();
    let folder = dir.join("O'Brien & co $x (é) ^ 100% !y!");
    fs::create_dir(&folder).unwrap();
    programs(&folder);
    let mut tab = 0;
    for name in ["pwsh", "powershell", "cmd"] {
        let Some(shell) = resolve(Some(name), &path) else {
            continue;
        };
        for (program, file) in [(Program::Exe, "argv.exe"), (Program::Script, "viacmd.cmd")] {
            let target = Target {
                dialect: Dialect::of(&shell),
                program,
            };
            tab += 1;
            let out = format!("{tab}.json");
            let line = format!(
                "{} {out} {}",
                quote_program(target.dialect, folder.join(file).to_str().unwrap()).unwrap(),
                quote_arg(target, "a b").unwrap()
            );
            let id = format!("p{tab}");
            let mut request = request(&id, 1, &dir, name);
            request.command = Some(line.clone());
            let term = Term::start(&manager, request, true);
            check(&dir.join(out), &["a b"], &line);
            term.manager.kill(&id);
        }
    }
}

fn target(dialect: Dialect, program: Program) -> Target {
    Target { dialect, program }
}

fn reason(dialect: Dialect, program: Program, value: &str) -> Option<Reason> {
    quote_arg(target(dialect, program), value)
        .err()
        .map(|refused| refused.reason)
}

#[test]
fn what_is_refused_names_the_reason() {
    use Dialect::*;
    use Program::*;
    for dialect in [Pwsh, WindowsPowerShell, Cmd, Posix] {
        for c in ['"', '%', '&', '|', '<', '>', '^', '\n', '\r', '\t', '\0'] {
            let value = format!("a{c}b");
            assert_eq!(
                reason(dialect, Script, &value),
                Some(Reason::Character(c)),
                "{dialect:?} {value:?}"
            );
        }
        assert_eq!(reason(dialect, Script, ""), Some(Reason::Empty));
        assert_eq!(reason(dialect, Exe, "a\0"), Some(Reason::Character('\0')));
    }
    for dialect in [Cmd, Posix] {
        assert_eq!(reason(dialect, Exe, "a\nb"), Some(Reason::Character('\n')));
    }
    assert_eq!(reason(Pwsh, Exe, "--%"), Some(Reason::StopParsing));
    assert_eq!(
        reason(WindowsPowerShell, Exe, "\"b c\""),
        Some(Reason::Spaces)
    );
    assert_eq!(
        reason(Pwsh, Script, "a b\\"),
        Some(Reason::TrailingBackslash)
    );
    let refused = quote_arg(target(Cmd, Script), "50%").unwrap_err();
    assert_eq!(
        refused.to_string(),
        "the character % cannot be passed exactly through cmd"
    );
}

#[test]
fn a_name_is_resolved_as_the_shell_would() {
    let (_guard, dir) = temp_dir();
    let [first, second] = ["a", "b"].map(|name| {
        let folder = dir.join(name);
        fs::create_dir(&folder).unwrap();
        folder
    });
    for file in ["npm.cmd", "npm.ps1", "plain"] {
        fs::write(first.join(file), "").unwrap();
    }
    for file in ["npm.exe", "tool.exe", "tool.bat"] {
        fs::write(second.join(file), "").unwrap();
    }
    let path = std::env::join_paths([&first, &second]).unwrap();
    let find = |name: &str, dialect| resolve_program(name, &path, None, None, dialect);
    let is = |name: &str, dialect, program, file: Option<PathBuf>| {
        let found = find(name, dialect);
        assert_eq!(found.program, program, "{name} {dialect:?}");
        assert_eq!(
            found.path.map(|p| p.to_string_lossy().to_lowercase()),
            file.map(|p| p.to_string_lossy().to_lowercase()),
            "{name} {dialect:?}"
        );
    };
    use Dialect::*;
    use Program::*;
    is("npm", Pwsh, Script, Some(first.join("npm.ps1")));
    is("npm", Cmd, Script, Some(first.join("npm.cmd")));
    is("npm.exe", Pwsh, Exe, Some(second.join("npm.exe")));
    is(
        "tool",
        WindowsPowerShell,
        Exe,
        Some(second.join("tool.exe")),
    );
    is("plain", Posix, Script, Some(first.join("plain")));
    is("plain", Cmd, Script, None);
    is("missing", Cmd, Script, None);
    is("", Cmd, Script, None);
    is(r".\tool.exe", Cmd, Script, None);
    let full = second.join("tool.exe");
    let quoted = format!("\"{}\"", full.display());
    is(&quoted, Pwsh, Exe, Some(full.clone()));
    let bare = second.join("tool");
    is(bare.to_str().unwrap(), Cmd, Exe, Some(full));
    let here = |dialect| resolve_program("tool", OsStr::new(""), None, Some(&second), dialect);
    assert_eq!(here(Cmd).program, Exe);
    assert_eq!(here(Pwsh).path, None);
    let order = resolve_program("tool", &path, Some(OsStr::new(".BAT;.EXE")), None, Cmd);
    assert_eq!(order.program, Script);
}

#[test]
fn the_first_word_of_a_line() {
    use Dialect::*;
    assert_eq!(quote_program(Pwsh, "claude").unwrap(), "claude");
    assert_eq!(quote_program(Cmd, "claude.exe").unwrap(), "claude.exe");
    assert_eq!(
        quote_program(Pwsh, r"C:\a b\claude.exe").unwrap(),
        r"& 'C:\a b\claude.exe'"
    );
    assert_eq!(
        quote_program(Cmd, r"C:\a b\claude.exe").unwrap(),
        r#""C:\a b\claude.exe""#
    );
    assert!(quote_program(Cmd, "a\nb").is_err());
    assert!(quote_program(Cmd, r"C:\%a%\x.exe").is_err());
}

/// Without `MSYS_NO_PATHCONV`, as in a tab.
#[test]
#[cfg(windows)]
fn git_bash_gets_only_what_it_leaves_alone() {
    const KEPT: &[&str] = &[
        "Read(/x)",
        "Read(//c/Users/**)",
        "Edit(/src/**)",
        "Bash(cat /etc/passwd)",
        "Bash(git log:*)",
        "src/**",
        "./a b",
        "~/x y",
        "**/*.ts",
        "C:/a b",
        "C:\\dir\\file",
        "--add-dir=C:/a b",
        "--mcp-config=C:/a=b/mcp.json",
        "--allowedTools=Read(/x)",
    ];
    const CHANGED: &[&str] = &[
        "/x",
        "//x",
        "--disallowedTools=Bash(FOO=/etc/x)",
        "--disallowedTools=Bash(--out=/etc)",
        "--disallowedTools=Read(./a:/b)",
        "-n/foo",
        "KEY=/etc/x",
        "(/tmp(",
        "}//x",
        "--add-dir=/x",
        "a\\b:..",
    ];
    assert!(KEPT.iter().all(|v| msys_keeps(v)));
    assert!(!CHANGED.iter().any(|v| msys_keeps(v)));
    let bash = r"C:\Program Files\Git\bin\bash.exe";
    if !Path::new(bash).is_file() {
        return;
    }
    let (_guard, dir) = temp_dir();
    programs(&dir);
    let run = |out: &str, values: &[&str]| -> Vec<String> {
        let target = Target {
            dialect: Dialect::Posix,
            program: Program::Exe,
        };
        let quoted: Vec<String> = values
            .iter()
            .map(|v| quote_arg(target, v).unwrap())
            .collect();
        let status = std::process::Command::new(bash)
            .args(["--noprofile", "--norc", "-c"])
            .arg(format!("./argv.exe {out} {}", quoted.join(" ")))
            .env_remove("MSYS_NO_PATHCONV")
            .env_remove("MSYS2_ARG_CONV_EXCL")
            .current_dir(&dir)
            .status()
            .unwrap();
        assert!(status.success());
        serde_json::from_str(&fs::read_to_string(dir.join(out)).unwrap()).unwrap()
    };
    assert_eq!(run("kept.json", KEPT), KEPT);
    // The refused ones are refused for a reason.
    let changed = run("changed.json", CHANGED);
    for (given, got) in CHANGED.iter().zip(&changed) {
        assert_ne!(given, got);
    }
}

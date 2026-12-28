//! A fake `claude.cmd` in a temp folder; the real one is never run.

use std::ffi::OsString;
use std::fs;
use std::path::Path;
use std::time::{Duration, Instant};

use dogear_claude::version::*;

#[test]
fn versions_are_read_and_compared() {
    assert_eq!(parse("2.1.358 (Claude Code)\r\n"), Some(Version(2, 1, 358)));
    assert_eq!(
        parse("warning: x\n2.0.14 (Claude Code)"),
        Some(Version(2, 0, 14))
    );
    assert_eq!(parse("2.2.0-beta.1 (Claude Code)"), Some(Version(2, 2, 0)));
    for other in ["", "v18.0.0", "2.1 (Claude Code)", "2.1.3.4 (Claude Code)"] {
        assert_eq!(parse(other), None, "{other}");
    }
    assert!(Version(2, 1, 138) < MINIMUM);
    assert!(Version(2, 0, 999) < MINIMUM);
    assert!(Version(1, 9, 200) < MINIMUM);
    assert!(Version(2, 1, 139) >= MINIMUM);
    assert!(Version(2, 2, 0) >= MINIMUM);
    assert_eq!(Version(2, 0, 14).to_string(), "2.0.14");
}

#[test]
fn the_exe_comes_before_the_cmd_in_the_first_folder_that_has_one() {
    let dir = tempfile::tempdir().unwrap();
    let [none, cmd, both] = ["a", "b", "c"].map(|name| {
        let folder = dir.path().join(name);
        fs::create_dir(&folder).unwrap();
        folder
    });
    fs::write(cmd.join("claude.cmd"), "").unwrap();
    fs::write(both.join("claude.cmd"), "").unwrap();
    fs::write(both.join("claude.exe"), "").unwrap();
    let find = |folders: &[&Path]| find_claude(&std::env::join_paths(folders).unwrap());
    assert_eq!(find(&[&none, &both, &cmd]), Some(both.join("claude.exe")));
    assert_eq!(find(&[&cmd, &both]), Some(cmd.join("claude.cmd")));
    assert_eq!(find(&[&none]), None);
}

fn env(folder: &Path) -> Vec<(OsString, OsString)> {
    let windows = std::env::var("SystemRoot").unwrap();
    let path = std::env::join_paths([folder, Path::new(&format!(r"{windows}\System32"))]).unwrap();
    vec![("Path".into(), path), ("SystemRoot".into(), windows.into())]
}

fn fake(folder: &Path, body: &str) {
    fs::write(
        folder.join("claude.cmd"),
        format!("@echo off\r\n{body}\r\n"),
    )
    .unwrap();
}

#[test]
#[cfg(windows)]
fn the_answer_is_kept_until_the_program_changes() {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path();
    let check = VersionCheck::default();
    let wait = Duration::from_secs(10);
    let get = || check.get(&env(folder), None, folder, wait);
    assert_eq!(get(), None, "not found");
    // Counts its runs, and answers only to `--version`.
    fake(
        folder,
        "echo x>>runs.txt\r\nif \"%1\"==\"--version\" echo 2.0.14 (Claude Code)",
    );
    assert_eq!(get(), Some(Version(2, 0, 14)));
    assert_eq!(get(), Some(Version(2, 0, 14)));
    let runs = fs::read_to_string(folder.join("runs.txt")).unwrap();
    assert_eq!(runs.lines().count(), 1);
    fake(folder, "echo 2.1.200 (Claude Code)");
    assert_eq!(get(), Some(Version(2, 1, 200)));
}

#[test]
#[cfg(windows)]
fn a_slow_answer_is_not_waited_for() {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path();
    fake(
        folder,
        "ping -n 3 127.0.0.1 >nul\r\necho 2.1.200 (Claude Code)",
    );
    let check = VersionCheck::default();
    let started = Instant::now();
    let soon = check.get(&env(folder), None, folder, Duration::from_millis(100));
    assert_eq!(soon, None);
    assert!(started.elapsed() < Duration::from_secs(1));
    let later = check.get(&env(folder), None, folder, Duration::from_secs(10));
    assert_eq!(later, Some(Version(2, 1, 200)));
}

#[test]
#[cfg(windows)]
fn a_claude_named_by_its_path_is_the_one_asked() {
    let dir = tempfile::tempdir().unwrap();
    let [first, named] = ["on path", "O'Brien (x86)"].map(|name| {
        let folder = dir.path().join(name);
        fs::create_dir(&folder).unwrap();
        folder
    });
    fake(&first, "echo 2.0.14 (Claude Code)");
    fake(&named, "echo 2.1.200 (Claude Code)");
    fs::write(named.join("other.cmd"), "").unwrap();
    let program = named.join("claude.cmd");
    let path = program.to_str().unwrap();
    for command in [
        format!("\"{path}\""),
        format!("\"{path}\" --model x {{claude_args}}"),
        format!("& \"{path}\""),
        format!("&'{}' --x", path.replace('\'', "''")),
        format!("  & \"{}\"", path.to_uppercase()),
    ] {
        let found = named_claude(&command).unwrap_or_else(|| panic!("{command}"));
        assert!(
            found.to_string_lossy().eq_ignore_ascii_case(path),
            "{command}"
        );
    }
    let other = named.join("other.cmd").display().to_string();
    for command in [
        "claude".to_string(),
        r".\claude.cmd".to_string(),
        format!("\"{other}\""),
        format!("\"{}\"", first.join("claude.exe").display()),
        format!("node \"{path}\""),
        format!("\"{path}"),
        String::new(),
    ] {
        assert_eq!(named_claude(&command), None, "{command}");
    }
    let check = VersionCheck::default();
    let ask =
        |command: &str| check.get(&env(&first), Some(command), &first, Duration::from_secs(10));
    assert_eq!(ask(&format!("& \"{path}\"")), Some(Version(2, 1, 200)));
    assert_eq!(ask("claude"), Some(Version(2, 0, 14)));
}

#[test]
#[cfg(windows)]
fn a_late_answer_takes_the_remembered_one_and_a_failure_is_asked_again() {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path();
    let file = folder.join("versions.json");
    // Slow while `slow.txt` is there, failing while `broken.txt` is.
    fake(
        folder,
        "if exist slow.txt ping -n 3 127.0.0.1 >nul\r\nif not exist broken.txt echo 2.1.200 (Claude Code)",
    );
    let long = Duration::from_secs(10);
    let get = |check: &VersionCheck, wait| check.get(&env(folder), None, folder, wait);

    fs::write(folder.join("broken.txt"), "").unwrap();
    let check = VersionCheck::remembering(file.clone());
    assert_eq!(get(&check, long), None);
    fs::remove_file(folder.join("broken.txt")).unwrap();
    assert_eq!(get(&check, long), Some(Version(2, 1, 200)));

    // Another run of the application, with a slow answer.
    fs::write(folder.join("slow.txt"), "").unwrap();
    let next = VersionCheck::remembering(file);
    assert_eq!(get(&next, Duration::ZERO), Some(Version(2, 1, 200)));
    assert_eq!(get(&VersionCheck::default(), Duration::ZERO), None);
    // Another program file under the same name is not the remembered one.
    fake(folder, "ping -n 3 127.0.0.1 >nul");
    assert_eq!(get(&next, Duration::ZERO), None);
}

const HELP: &str = include_str!("fixtures/claude-help.txt");

#[test]
fn the_help_says_what_claude_knows() {
    use dogear_claude::capabilities::{parse_help, parse_probe};
    for text in [HELP.to_string(), HELP.replace('\n', "\r\n")] {
        let found = parse_help(&text).unwrap();
        for name in [
            "--add-dir",
            "--allowedTools",
            "--allowed-tools",
            "--disallowed-tools",
            "--bg",
            "--background",
            "-c",
            "--continue",
            "-r",
            "-n",
            "--settings",
            "--strict-mcp-config",
        ] {
            assert!(found.has(name), "{name}");
        }
        // Only mentioned in descriptions.
        assert!(!found.options.contains("--system-prompt"));
        assert!(!found.has("--mcp"));
        assert!(found.has("--append-system-prompt-file"), "not asked yet");
        assert_eq!(
            found.permission_modes,
            [
                "acceptEdits",
                "auto",
                "bypassPermissions",
                "manual",
                "dontAsk",
                "plan"
            ]
        );
    }
    assert_eq!(parse_help("not the help\n  --x\n"), None);
    assert_eq!(
        parse_probe("error: unknown option '--append-system-prompt-file'"),
        Some(false)
    );
    assert_eq!(
        parse_probe("error: option '--append-system-prompt-file <file>' argument missing"),
        Some(true)
    );
    assert_eq!(parse_probe("The system cannot find the path"), None);
}

/// A claude that counts its runs and answers `--version`, `--help` and the
/// hidden option.
fn knowing(folder: &Path, version: &str, probe: &str) {
    fs::write(folder.join("help.txt"), HELP).unwrap();
    fake(
        folder,
        &format!(
            "echo %1>>\"%~dp0runs.txt\"\r\n\
             if \"%1\"==\"--version\" echo {version} (Claude Code)\r\n\
             if \"%1\"==\"--help\" type \"%~dp0help.txt\"\r\n\
             if \"%1\"==\"--append-system-prompt-file\" {probe}"
        ),
    );
}

#[test]
#[cfg(windows)]
fn what_claude_knows_is_asked_once_for_each_version() {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path();
    let file = folder.join("versions.json");
    let wait = Duration::from_secs(10);
    let get = |check: &VersionCheck| check.capabilities(&env(folder), None, folder, wait);
    let asked_help = || {
        let runs = fs::read_to_string(folder.join("runs.txt")).unwrap();
        runs.lines().filter(|run| run.trim() == "--help").count()
    };
    assert_eq!(get(&VersionCheck::default()), None, "not found");

    knowing(folder, "2.1.200", "echo error: unknown option '%1' 1>&2");
    // A file written before this was kept.
    let check = VersionCheck::remembering(file.clone());
    assert_eq!(
        check.get(&env(folder), None, folder, wait),
        Some(Version(2, 1, 200))
    );
    let mut old: serde_json::Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    old[0].as_object_mut().unwrap().remove("capabilities");
    fs::write(&file, old.to_string()).unwrap();

    let found = get(&check).unwrap();
    assert_eq!(found.version, Some((2, 1, 200)));
    assert!(found.has("--settings"));
    assert!(!found.has("--append-system-prompt-file"));
    assert_eq!(get(&check), Some(found.clone()));
    // Another run of the application asks the version, not the help.
    let next = VersionCheck::remembering(file.clone());
    assert_eq!(get(&next), Some(found));
    assert_eq!(asked_help(), 1);

    // No answer about the hidden option: it counts as there, and is not kept.
    knowing(folder, "2.1.201", "echo something else 1>&2");
    for _ in 0..2 {
        let found = get(&VersionCheck::remembering(file.clone())).unwrap();
        assert!(found.has("--append-system-prompt-file"));
        assert_eq!(found.version, Some((2, 1, 201)));
    }
    assert_eq!(asked_help(), 3);
}

#[test]
#[cfg(windows)]
fn the_program_of_a_profile_answers_for_itself_or_not_at_all() {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path();
    fake(folder, "echo 2.0.14 (Claude Code)");
    let answers = |name: &str, body: &str| {
        fs::write(folder.join(name), format!("@echo off\r\n{body}\r\n")).unwrap();
    };
    answers("claude-next.cmd", "echo 2.1.200 (Claude Code)");
    answers("claude-mute.cmd", "echo hello");
    answers("other.cmd", "echo x>>ran.txt\r\necho 2.1.300 (Claude Code)");
    let check = VersionCheck::default();
    let get = |program: &str| {
        let wait = Duration::from_secs(10);
        check.get(&env(folder), Asked::Program(program), folder, wait)
    };
    let next = folder.join("claude-next.cmd");
    assert_eq!(get(next.to_str().unwrap()), Some(Version(2, 1, 200)));
    assert_eq!(get("claude-next"), Some(Version(2, 1, 200)));
    assert_eq!(get(""), Some(Version(2, 0, 14)));
    assert_eq!(get("claude"), Some(Version(2, 0, 14)));
    assert_eq!(get("claude-mute"), None);
    assert_eq!(get("claude-none"), None);
    assert_eq!(get("other"), None);
    assert!(!folder.join("ran.txt").exists(), "another program was run");
}

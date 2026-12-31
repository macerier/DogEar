//! A tab whose own shell is the program of its profile: how the command is read,
//! and what such a terminal says about itself.

use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use dogear_pty::own_shell::{resolve, Processes};
use dogear_pty::{PtyError, PtyManager, StartRequest};

mod support;
use support::{request, temp_dir, wait_until, Term};

fn system(file: &str) -> PathBuf {
    PathBuf::from(std::env::var_os("SystemRoot").unwrap())
        .join("System32")
        .join(file)
}

/// A file that stands for a shell; with `cmd`'s content it can also be run.
fn stand_in(root: &Path, file: &str) -> PathBuf {
    let path = root.join(file);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::copy(system("cmd.exe"), &path).unwrap();
    path
}

fn own(line: &str, cwd: &Path) -> StartRequest {
    StartRequest {
        own_shell: Some(line.into()),
        // Never looked at: the default shell plays no part.
        shell: Some("no-such-shell".into()),
        ..request("tab", 1, cwd, "cmd")
    }
}

#[test]
fn the_command_is_split_into_a_program_and_its_arguments() {
    let dir = tempfile::tempdir().unwrap();
    let program = stand_in(dir.path(), r"a folder (x86)\my shell.exe");
    let full = program.to_string_lossy().into_owned();
    let parent = program.parent().unwrap().as_os_str();
    for line in [
        format!("\"{full}\" --login -i \"two words (2)\""),
        format!("& '{full}' --login -i \"two words (2)\""),
        format!("'{full}' --login -i \"two words (2)\""),
        "\"my shell.exe\" --login -i \"two words (2)\"".into(),
    ] {
        let found = resolve(&line, parent, None).unwrap();
        assert_eq!(found.program, program, "{line}");
        assert_eq!(found.args, ["--login", "-i", "two words (2)"], "{line}");
        // No shell that is known: it counts as running.
        assert_eq!(found.processes, Processes::Itself("my shell.exe".into()));
    }
    // A quote in a path, as PowerShell and as POSIX shells write it.
    let odd = stand_in(dir.path(), r"it's\sh ell.exe");
    let odd_text = odd.to_string_lossy();
    for written in [
        odd_text.replace('\'', "''"),
        odd_text.replace('\'', r"'\''"),
    ] {
        let found = resolve(&format!("& '{written}'"), OsStr::new(""), None).unwrap();
        assert_eq!(found.program, odd);
    }
}

#[test]
fn a_command_that_cannot_be_started_as_written_says_why() {
    let dir = tempfile::tempdir().unwrap();
    stand_in(dir.path(), "cmd.exe");
    fs::write(dir.path().join("run.cmd"), "").unwrap();
    let path = dir.path().as_os_str();
    for (line, why) in [
        ("missing-shell", "the program missing-shell was not found"),
        (r#""C:\no\such\shell.exe" -i"#, "was not found"),
        (r".\cmd.exe", "is not a full path"),
        ("run.cmd", "is a script"),
        ("cmd /K \"open", "a double quote is not closed"),
        (r#"cmd /c echo "one&ver""#, "as it is written"),
        (r#"cmd /k cd /d "C:\R&D""#, "as it is written"),
        ("cmd /c echo a\nver", "as it is written"),
    ] {
        let said = resolve(line, path, None).unwrap_err();
        assert!(said.contains(why), "{line}: {said}");
    }
    let notepad = system("notepad.exe");
    let said = resolve(&format!("\"{}\"", notepad.display()), path, None).unwrap_err();
    assert!(said.contains("window of its own"), "{said}");
}

#[test]
fn a_removed_distribution_is_named_and_wsl_is_not_started() {
    let dir = tempfile::tempdir().unwrap();
    // Nothing runs here; an empty file would do.
    stand_in(dir.path(), "wsl.exe");
    let path = dir.path().as_os_str();
    let there = ["Invented".to_string()];
    let said = resolve("wsl -d Imaginary", path, Some(&there)).unwrap_err();
    assert_eq!(said, "the WSL distribution Imaginary is not installed");
    let kept = resolve("wsl --distribution invented", path, Some(&there)).unwrap();
    assert_eq!(kept.processes, Processes::Itself("wsl.exe".into()));
    let said = resolve(r#"wsl echo "a;reboot""#, path, None).unwrap_err();
    assert!(said.contains("as it is written"), "{said}");
    // With no list to go by, `wsl` says it itself.
    assert!(resolve("wsl -d Imaginary", path, None).is_ok());
}

#[test]
fn the_launcher_of_git_and_the_bash_of_wsl_are_told_apart() {
    let dir = tempfile::tempdir().unwrap();
    for file in [
        r"Git\bin\bash.exe",
        r"Git\usr\bin\bash.exe",
        r"Git\cmd\git.exe",
        r"other\bin\bash.exe",
        r"System32\bash.exe",
    ] {
        stand_in(dir.path(), file);
    }
    let of = |file: &str, args: &str| {
        let line = format!("\"{}\" {args}", dir.path().join(file).display());
        resolve(&line, OsStr::new(""), None).unwrap().processes
    };
    let itself = Processes::Itself("bash.exe".into());
    assert_eq!(
        of(r"Git\bin\bash.exe", "--login -i"),
        Processes::Behind("bash.exe".into())
    );
    assert_eq!(of(r"Git\usr\bin\bash.exe", "--login -i"), Processes::Seen);
    for args in ["-c \"sleep 9\"", "script.sh"] {
        assert_eq!(of(r"Git\bin\bash.exe", args), itself, "{args}");
    }
    assert_eq!(of(r"other\bin\bash.exe", "--login -i"), itself);
    assert_eq!(of(r"System32\bash.exe", "--login -i"), itself);
}

#[test]
fn only_a_shell_started_to_be_typed_into_can_be_free() {
    let dir = tempfile::tempdir().unwrap();
    for file in [
        "cmd.exe",
        "pwsh.exe",
        "powershell.exe",
        "ssh.exe",
        "claude.exe",
    ] {
        stand_in(dir.path(), file);
    }
    let path = dir.path().as_os_str();
    let free = |line: &str| resolve(line, path, None).unwrap().processes == Processes::Seen;
    for line in [
        "cmd",
        "cmd /k ver",
        "pwsh -NoLogo",
        "powershell -NoExit -File a.ps1",
    ] {
        assert!(free(line), "{line}");
    }
    for line in [
        "ssh host",
        "claude",
        "cmd /c ver",
        "cmd script.cmd",
        "pwsh -File watch.ps1",
        "powershell -Command \"Start-Sleep 30\"",
    ] {
        assert!(!free(line), "{line}");
    }
}

#[test]
fn a_path_or_a_name_that_is_not_quite_written_says_what_is_missing() {
    let dir = tempfile::tempdir().unwrap();
    let spaced = stand_in(dir.path(), r"a folder\tool.exe");
    stand_in(dir.path(), "tool3.11.exe");
    let path = dir.path().as_os_str();
    let found = resolve("tool3.11 -i", path, None).unwrap();
    assert_eq!(found.program, dir.path().join("tool3.11.exe"));
    let said = resolve(&format!("{} -i", spaced.display()), path, None).unwrap_err();
    assert!(said.starts_with("put the path in quotes"), "{said}");
    // Nor is a program named after the first word started in its place.
    stand_in(dir.path(), "a.exe");
    assert!(resolve(&format!("{} -i", spaced.display()), path, None).is_err());
    let said = resolve(r"C:\no such\shell.exe -i", path, None).unwrap_err();
    assert!(said.ends_with("has to be in quotes"), "{said}");
    let said = resolve(r"%SystemRoot%\System32\cmd.exe", path, None).unwrap_err();
    assert!(said.ends_with("are not expanded"), "{said}");
}

#[test]
fn a_missing_program_fails_the_start_and_nothing_else_is_started() {
    let (_dir, cwd) = temp_dir();
    let manager = Arc::new(PtyManager::new());
    for _ in 0..2 {
        let failed = manager.start(own("no-such-shell-here -i", &cwd), |_| {}, |_| {});
        assert!(matches!(failed, Err(PtyError::OwnShell(_))), "{failed:?}");
        assert!(manager.processes("tab").is_empty());
    }
}

#[test]
fn the_program_is_the_shell_of_the_tab_and_exit_ends_it() {
    let (_dir, cwd) = temp_dir();
    let folder = cwd.join("start in (here)");
    let program = stand_in(&cwd, r"a folder (x86)\cmd.exe");
    fs::create_dir(&folder).unwrap();
    let manager = Arc::new(PtyManager::new());
    let line = format!("\"{}\" /K \"echo ready (1)\"", program.display());
    let term = Term::start(&manager, own(&line, &folder), true);
    term.wait_text("ready (1)");
    term.wait_text("start in (here)>");
    assert!(manager.busy(&["tab"]).is_empty(), "{:?}", term.names());
    term.line("ping -n 6 127.0.0.1");
    wait_until("the program to run", || {
        let busy = manager.busy(&["tab"]);
        busy.iter().any(|b| only_ping(&b.processes))
    });
    wait_until("the prompt", || manager.busy(&["tab"]).is_empty());
    term.line("exit 0");
    wait_until("the exit", || term.exits().len() == 1);
    assert_eq!(term.exits()[0].0, 0);
}

#[test]
fn a_shell_that_ends_with_an_error_leaves_what_it_said() {
    let (_dir, cwd) = temp_dir();
    let manager = Arc::new(PtyManager::new());
    let line = r#"cmd /C "echo there is no such distribution& exit 7""#;
    let term = Term::start(&manager, own(line, &cwd), true);
    wait_until("the exit", || !term.exits().is_empty());
    assert_eq!(term.exits()[0].0, 7);
    term.wait_text("there is no such distribution");
}

#[test]
fn the_launcher_of_git_does_not_count_as_a_running_program() {
    let (_dir, cwd) = temp_dir();
    let outer = stand_in(&cwd, r"Git\bin\bash.exe");
    let inner = stand_in(&cwd, r"Git\usr\bin\bash.exe");
    stand_in(&cwd, r"Git\cmd\git.exe");
    let manager = Arc::new(PtyManager::new());
    let line = format!("\"{}\" --login -i", outer.display());
    let term = Term::start(&manager, own(&line, &cwd), true);
    term.wait_text(">");
    // As Git's does: it starts the shell of the same name and waits for it.
    term.line(&format!("\"{}\"", inner.display()));
    wait_until("the inner shell", || term.names().len() >= 2);
    assert!(manager.busy(&["tab"]).is_empty(), "{:?}", term.names());
    term.line("ping -n 30 127.0.0.1");
    wait_until("the program to run", || {
        let busy = manager.busy(&["tab"]);
        busy.iter().any(|b| only_ping(&b.processes))
    });
}

#[test]
fn a_wsl_tab_counts_as_running_even_when_nothing_is_seen() {
    let (_dir, cwd) = temp_dir();
    let program = stand_in(&cwd, "wsl.exe");
    let manager = Arc::new(PtyManager::new());
    let line = format!("\"{}\" /K echo ready", program.display());
    let term = Term::start(&manager, own(&line, &cwd), true);
    term.wait_text("ready");
    for _ in 0..3 {
        let busy = manager.busy_polled(&["tab"]);
        assert_eq!(busy[0].processes, ["wsl.exe"]);
    }
}

#[test]
fn a_program_that_is_no_shell_counts_as_running_until_it_ends() {
    let (_dir, cwd) = temp_dir();
    let program = stand_in(&cwd, "server.exe");
    let manager = Arc::new(PtyManager::new());
    let line = format!("\"{}\" /K echo ready", program.display());
    let term = Term::start(&manager, own(&line, &cwd), true);
    term.wait_text("ready");
    assert_eq!(manager.busy(&["tab"])[0].processes, ["server.exe"]);
    term.line("exit 3");
    wait_until("the exit", || !term.exits().is_empty());
    assert!(manager.busy(&["tab"]).is_empty());
    for _ in 0..3 {
        assert!(manager.busy_polled(&["tab"]).is_empty());
    }
}

#[test]
fn an_ended_wsl_runs_nothing() {
    let (_dir, cwd) = temp_dir();
    let program = stand_in(&cwd, "wsl.exe");
    let manager = Arc::new(PtyManager::new());
    let line = format!("\"{}\" /c exit 3", program.display());
    let term = Term::start(&manager, own(&line, &cwd), true);
    wait_until("the exit", || !term.exits().is_empty());
    assert_eq!(term.exits()[0].0, 3);
    assert!(manager.busy(&["tab"]).is_empty());
    assert!(manager.busy_polled(&["tab"]).is_empty());
}

#[test]
fn cmd_gets_its_arguments_as_they_are_written() {
    let (_dir, cwd) = temp_dir();
    let manager = Arc::new(PtyManager::new());
    let line = r#"cmd /k echo [one^&two] "three & four" "say \"x\"" C:\a\"#;
    let term = Term::start(&manager, own(line, &cwd), true);
    term.wait_text(r#"[one&two] "three & four" "say \"x\"" C:\a\"#);
}

/// A batch file runs inside `cmd` itself, so it shows as nothing, in a Shell
/// tab as much as in a `cmd` that a profile keeps open.
#[test]
fn a_batch_file_waiting_inside_a_free_cmd_is_not_seen() {
    let (_dir, cwd) = temp_dir();
    fs::write(cwd.join("ask.cmd"), "@set /p answer=question? \r\n").unwrap();
    let manager = Arc::new(PtyManager::new());
    let term = Term::start(&manager, request("tab", 1, &cwd, "cmd"), true);
    term.wait_text(">");
    term.line(r".\ask.cmd");
    term.wait_text("question?");
    assert!(manager.busy(&["tab"]).is_empty());
}

/// Git's programs take single quotes for quotes when Windows starts them.
#[test]
fn git_bash_keeps_single_quoted_words_together() {
    let Some(root) = std::env::var_os("ProgramFiles").map(|p| PathBuf::from(p).join("Git")) else {
        return;
    };
    if !root.join(r"bin\bash.exe").is_file() {
        return;
    }
    let (_dir, cwd) = temp_dir();
    for (tab, folder) in [("launcher", "bin"), ("shell", r"usr\bin")] {
        let manager = Arc::new(PtyManager::new());
        let line = format!(
            "\"{}\" -c 'echo got two words; sleep 30'",
            root.join(folder).join("bash.exe").display()
        );
        let mut start = own(&line, &cwd);
        start.tab_id = tab.into();
        let term = Term::start(&manager, start, true);
        term.wait_text("got two words");
        assert!(!manager.busy(&[tab]).is_empty());
    }
}

fn only_ping(processes: &[String]) -> bool {
    processes.len() == 1 && processes[0].eq_ignore_ascii_case("ping.exe")
}

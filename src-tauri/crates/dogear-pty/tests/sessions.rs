//! Real ConPTY sessions. Run with `--test-threads=2`.

mod support;

use std::ffi::OsString;
use std::sync::Arc;
use std::time::{Duration, Instant};

use dogear_pty::env::{RegistryVar, Sources};
use dogear_pty::flow::HIGH_WATERMARK;
use dogear_pty::{PtyError, PtyManager};
use support::*;

fn manager() -> Arc<PtyManager> {
    Arc::new(PtyManager::new())
}

fn cmd(manager: &Arc<PtyManager>, tab: &str) -> (tempfile::TempDir, Term) {
    let (guard, dir) = temp_dir();
    let term = Term::start(manager, request(tab, 1, &dir, "cmd"), true);
    term.wait_text(">");
    (guard, term)
}

#[test]
fn start_echo_and_exit_code() {
    let manager = manager();
    let (_dir, term) = cmd(&manager, "t");
    term.line("echo MARK^ER-ONE");
    term.wait_text("MARKER-ONE");
    term.line("echo LAST^-LINE& exit 7");
    wait_until("exit", || !term.exits().is_empty());
    std::thread::sleep(Duration::from_millis(300));
    let exits = term.exits();
    assert_eq!(exits.len(), 1);
    assert_eq!(exits[0].0, 7);
    assert!(term.text().contains("LAST-LINE"));
    assert_eq!(
        exits[0].1,
        term.len(),
        "output delivered after the exit callback"
    );
}

#[test]
fn a_burst_before_exit_arrives_completely() {
    let manager = manager();
    let (_dir, term) = cmd(&manager, "t");
    term.line("(for /L %i in (1,1,3000) do @echo row-%i-end) & exit 0");
    wait_until("exit", || !term.exits().is_empty());
    assert!(term.text().contains("row-3000-end"));
}

#[test]
fn resize_is_seen_by_the_shell() {
    let manager = manager();
    let (_guard, dir) = temp_dir();
    let term = Term::start(&manager, request("t", 1, &dir, powershell()), true);
    term.wait_text("PS ");
    term.manager.resize("t", 1, 97, 33);
    term.line("'SIZE={0}x{1};' -f [Console]::WindowWidth, [Console]::WindowHeight");
    term.wait_text("SIZE=97x33;");
    manager.kill_all();
}

#[test]
fn kill_leaves_no_orphans_including_grandchildren() {
    let manager = manager();
    let (_dir, term) = cmd(&manager, "t");
    term.line("cmd /c ping -n 60 127.0.0.1 >nul");
    wait_until("ping", || term.names().contains(&"ping.exe".into()));
    let processes = term.handles();
    assert!(processes.len() >= 3, "shell, child, grandchild");
    manager.kill("t");
    assert_all_gone(&processes);
    std::thread::sleep(Duration::from_millis(200));
    assert!(
        term.exits().is_empty(),
        "no exit callback after an explicit kill"
    );
    assert!(term.names().is_empty());
}

#[test]
fn flow_pauses_resumes_and_kill_unblocks() {
    let manager = manager();
    let (_guard, dir) = temp_dir();
    let line = format!("{}\r\n", "x".repeat(98));
    std::fs::write(dir.join("big.txt"), line.repeat(15_000)).unwrap();
    for kill_while_paused in [false, true] {
        let tab = format!("t{kill_while_paused}");
        let term = Term::start(&manager, request(&tab, 1, &dir, "cmd"), false);
        term.wait_text(">");
        term.line("start /b ping -n 60 127.0.0.1 >nul");
        wait_until("ping", || term.names().contains(&"ping.exe".into()));
        term.line("type big.txt & echo DO^NE");
        wait_until("pause", || term.len() >= HIGH_WATERMARK);
        std::thread::sleep(Duration::from_millis(700));
        let paused_at = term.len();
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(term.len(), paused_at, "still reading while unacknowledged");
        assert!(paused_at < HIGH_WATERMARK + 128 * 1024);
        assert!(!term.text().contains("DONE"));
        if kill_while_paused {
            let processes = term.handles();
            assert!(processes.len() >= 2);
            let started = Instant::now();
            manager.kill_all();
            assert!(
                started.elapsed() < Duration::from_secs(3),
                "kill_all waited the full bound"
            );
            assert_all_gone(&processes);
        } else {
            let mut acked = 0;
            wait_until("rest of the output", || {
                let now = term.len();
                term.manager.ack(&tab, 1, now - acked);
                acked = now;
                term.text().contains("DONE")
            });
            manager.kill(&tab);
        }
    }
}

#[test]
fn exit_while_paused_still_reports() {
    let manager = manager();
    let (_guard, dir) = temp_dir();
    let line = format!("{}\r\n", "y".repeat(98));
    std::fs::write(dir.join("big.txt"), line.repeat(15_000)).unwrap();
    let term = Term::start(&manager, request("t", 1, &dir, "cmd"), false);
    term.wait_text(">");
    let shell = manager.processes("t")[0].pid;
    term.line("type big.txt");
    wait_until("pause", || term.len() >= HIGH_WATERMARK);
    std::thread::sleep(Duration::from_millis(500));
    assert!(term.exits().is_empty());
    // A blocked console client cannot exit by itself, so end the shell from outside.
    terminate(shell);
    wait_until("exit", || !term.exits().is_empty());
    assert_eq!(term.exits()[0].0, 3);
}

#[test]
fn terminals_are_independent_and_generations_are_checked() {
    let manager = manager();
    let (_a_dir, a) = cmd(&manager, "a");
    let (_b_dir, b) = cmd(&manager, "b");
    a.line("echo ONLY^-A");
    b.line("echo ONLY^-B");
    a.wait_text("ONLY-A");
    b.wait_text("ONLY-B");
    assert!(!a.text().contains("ONLY-B") && !b.text().contains("ONLY-A"));

    let old = a.handles();
    let (_guard, dir) = temp_dir();
    let newer = Term::start(&manager, request("a", 2, &dir, "cmd"), true);
    newer.wait_text(">");
    assert_all_gone(&old);
    // Calls for the replaced generation do nothing.
    manager.write("a", 1, b"echo ST^ALE\r".to_vec());
    manager.resize("a", 1, 40, 10);
    manager.ack("a", 1, 10);
    newer.line("echo FRE^SH");
    newer.wait_text("FRESH");
    assert!(!newer.text().contains("STALE"));
    assert!(a.exits().is_empty());

    manager.kill("a");
    b.line("echo STILL^-B");
    b.wait_text("STILL-B");
    manager.kill_all();
}

#[test]
fn an_older_start_is_ignored() {
    let manager = manager();
    let (_guard, dir) = temp_dir();
    let current = Term::start(&manager, request("t", 5, &dir, "cmd"), true);
    let stale = Term::start(&manager, request("t", 4, &dir, "cmd"), true);
    current.wait_text(">");
    current.line("echo AL^IVE");
    current.wait_text("ALIVE");
    assert_eq!(stale.len(), 0);
    manager.kill_all();
}

#[test]
fn missing_folder_and_shell_are_typed_errors() {
    let manager = manager();
    let (_guard, dir) = temp_dir();
    let gone = dir.join("gone");
    let error = manager
        .start(request("t", 1, &gone, "cmd"), |_| {}, |_| {})
        .unwrap_err();
    assert!(matches!(error, PtyError::MissingCwd(path) if path == gone));
    let error = manager
        .start(request("t", 2, &dir, "no-such-shell-here"), |_| {}, |_| {})
        .unwrap_err();
    assert!(matches!(error, PtyError::ShellNotFound(_)));
    assert!(manager.processes("t").is_empty());
}

#[test]
fn folder_with_diacritics_and_spaces() {
    let manager = manager();
    let (_guard, dir) = temp_dir();
    let folder = dir.join("Folder with spaces ăâîșț");
    std::fs::create_dir(&folder).unwrap();
    let term = Term::start(&manager, request("t", 1, &folder, powershell()), true);
    term.wait_text("PS ");
    term.line("'CWD=' + (Get-Location).Path");
    term.wait_text("Folder with spaces ăâîșț");
    manager.kill_all();
}

#[test]
fn multibyte_output_stays_valid_utf8() {
    let manager = manager();
    let (_guard, dir) = temp_dir();
    let line = format!("{}\r\n", "ăîșț€".repeat(15));
    std::fs::write(dir.join("u.txt"), line.repeat(1500) + "END\r\n").unwrap();
    let term = Term::start(&manager, request("t", 1, &dir, "cmd"), true);
    term.wait_text(">");
    // `cmd` applies a new code page only from the next line on.
    term.line("chcp 65001");
    term.wait_text("65001");
    term.line("type u.txt");
    term.wait_text("END");
    let bytes = term.seen.lock().unwrap().output.clone();
    let text = String::from_utf8(bytes).expect("bytes were altered or lost at a chunk boundary");
    // ConPTY may skip a few lines while scrolling fast; what arrives must be intact.
    assert!(text.matches('€').count() >= 1500 * 15 * 9 / 10);
    manager.kill_all();
}

#[test]
fn environment_reaches_the_shell() {
    let manager = Arc::new(PtyManager::with_env_source(|| {
        let mut inherited: Vec<(OsString, OsString)> = std::env::vars_os().collect();
        for name in [
            "WT_SESSION",
            "DOGEAR_OLD",
            "CLAUDE_INHERITED",
            "CLAUDE_MINE",
        ] {
            inherited.push((name.into(), "inherited".into()));
        }
        let registry = vec![RegistryVar {
            name: "CLAUDE_MINE".into(),
            value: "registry".into(),
            expand: false,
        }];
        Sources {
            inherited,
            registry,
        }
    }));
    let (_guard, dir) = temp_dir();
    let mut request = request("tab-42", 1, &dir, "cmd");
    request.env = vec![("PROFILE_VAR".into(), "profile".into())];
    let term = Term::start(&manager, request, true);
    term.wait_text(">");
    term.line("set DOGEAR_ & set CLAUDE & set PROFILE_VAR & set TERM & set WT_ & echo EN^D");
    term.wait_text("END");
    let text = term.text();
    for expected in [
        "DOGEAR_TAB_ID=tab-42",
        "DOGEAR_STATE_DIR=",
        "CLAUDE_MINE=registry",
        "PROFILE_VAR=profile",
        "TERM=xterm-256color",
    ] {
        assert!(text.contains(expected), "missing {expected}");
    }
    for removed in ["WT_SESSION=", "DOGEAR_OLD=", "CLAUDE_INHERITED="] {
        assert!(!text.contains(removed), "kept {removed}");
    }
    manager.kill_all();
}

#[test]
fn busy_and_free() {
    let manager = manager();
    let (_dir, term) = cmd(&manager, "t");
    let tabs = vec!["t".to_string(), "unknown".to_string()];
    assert!(manager.busy(&tabs).is_empty());
    term.line("ping -n 4 127.0.0.1 >nul");
    wait_until("busy", || !manager.busy(&tabs).is_empty());
    let busy = manager.busy(&tabs);
    assert_eq!(busy.len(), 1);
    assert_eq!(busy[0].tab_id, "t");
    assert_eq!(busy[0].processes, vec!["PING.EXE".to_string()]);
    wait_until("free again", || manager.busy(&tabs).is_empty());

    // The poll keeps up as the processes come and go.
    assert!(manager.busy_polled(&tabs).is_empty());
    term.line("ping -n 4 127.0.0.1 >nul");
    wait_until("busy, polled", || !manager.busy_polled(&tabs).is_empty());
    assert_eq!(manager.busy_polled(&tabs), manager.busy(&tabs));
    wait_until("free, polled", || manager.busy_polled(&tabs).is_empty());
    manager.kill_all();
}

#[test]
fn startup_command_with_quotes_runs_in_cmd() {
    let manager = manager();
    let (_guard, dir) = temp_dir();
    let folder = dir.join("a b");
    std::fs::create_dir(&folder).unwrap();
    std::fs::write(folder.join("run me.cmd"), "@echo \"GOT[%~1]\"\r\n").unwrap();
    let mut request = request("t", 1, &dir, "cmd");
    request.command = Some(format!(
        "\"{}\" \"x & y\"",
        folder.join("run me.cmd").display()
    ));
    let term = Term::start(&manager, request, true);
    term.wait_text("GOT[x & y]");
    term.line("echo AF^TER");
    term.wait_text("AFTER");
    manager.kill_all();
}

#[test]
fn startup_command_in_powershell_and_cmd_stays_open() {
    let manager = manager();
    let (_guard, dir) = temp_dir();
    for (tab, shell, command) in [
        ("p", powershell(), "Write-Output (\"RAN {0}\" -f \"a b\")"),
        ("c", "cmd", "echo RAN a b"),
    ] {
        let mut request = request(tab, 1, &dir, shell);
        request.command = Some(command.into());
        let term = Term::start(&manager, request, true);
        term.wait_text("RAN a b");
        term.wait_text(">");
        assert!(term.exits().is_empty());
    }
    manager.kill_all();
}

#[test]
fn a_large_write_does_not_block_the_caller() {
    let manager = manager();
    let (_dir, term) = cmd(&manager, "t");
    term.line("ping -n 30 127.0.0.1 >nul");
    wait_until("ping", || term.names().contains(&"ping.exe".into()));
    let processes = term.handles();
    let started = Instant::now();
    manager.write("t", 1, vec![b'z'; 1024 * 1024]);
    assert!(started.elapsed() < Duration::from_millis(200));
    manager.kill_all();
    assert_all_gone(&processes);
}

#[test]
fn dropping_the_manager_kills_everything() {
    let manager = manager();
    let (_dir, term) = cmd(&manager, "t");
    let processes = term.handles();
    assert!(!processes.is_empty());
    drop(term);
    drop(manager);
    assert_all_gone(&processes);
}

#[test]
fn variables_expand_in_a_cmd_command_with_quotes() {
    let manager = manager();
    let (_guard, dir) = temp_dir();
    let folder = dir.join("ă î");
    std::fs::create_dir(&folder).unwrap();
    std::fs::write(folder.join("run.cmd"), "@echo GOT[%~1][%~2]\r\n").unwrap();
    let mut request = request("t", 1, &dir, "cmd");
    request.command = Some(format!(
        "\"{}\" \"q r\" %OS%",
        folder.join("run.cmd").display()
    ));
    let term = Term::start(&manager, request, true);
    term.wait_text("GOT[q r][Windows_NT]");
    manager.kill_all();
}

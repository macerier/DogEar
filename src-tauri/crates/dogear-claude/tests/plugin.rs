//! Temp folders only: nothing here may touch a real Claude folder.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use dogear_claude::hook_config::*;
use serde_json::{json, Value};

fn paths(root: &Path) -> HookPaths {
    let bundled_exe = root.join("app").join(EXE_NAME);
    fs::create_dir_all(bundled_exe.parent().unwrap()).unwrap();
    fs::write(&bundled_exe, b"hook v1").unwrap();
    HookPaths {
        claude_dir: root.join("claude"),
        state_dir: root.join("state"),
        bundled_exe,
    }
}

fn json_at(path: PathBuf) -> Value {
    serde_json::from_slice(&fs::read(path).unwrap()).unwrap()
}

fn manifest(paths: &HookPaths) -> PathBuf {
    paths
        .plugin_dir()
        .join(".claude-plugin")
        .join("plugin.json")
}

fn hooks(paths: &HookPaths) -> PathBuf {
    paths.plugin_dir().join("hooks").join("hooks.json")
}

fn leftovers(paths: &HookPaths) -> usize {
    fs::read_dir(paths.installed_exe().parent().unwrap())
        .unwrap()
        .count()
        - 1
}

#[test]
fn the_files_are_written_and_repaired() {
    let root = tempfile::tempdir().unwrap();
    let paths = paths(root.path());
    ensure(&paths, "1.2.3").unwrap();
    assert_eq!(paths.plugin_dir(), paths.state_dir.join("claude-plugin"));
    assert_eq!(fs::read(paths.installed_exe()).unwrap(), b"hook v1");
    let plugin = json_at(manifest(&paths));
    assert_eq!(plugin["name"], "dogear");
    assert_eq!(plugin["version"], "1.2.3");
    let exe = paths.installed_exe().to_str().unwrap().replace('\\', "/");
    let group = json!([{"hooks": [
        {"type": "command", "command": exe, "args": ["--plugin"], "timeout": 5}
    ]}]);
    let mut events: Vec<&str> = "SessionStart SessionEnd UserPromptSubmit PermissionRequest \
         PostToolUse PostToolUseFailure PostToolBatch Stop StopFailure SubagentStart \
         SubagentStop Notification"
        .split_whitespace()
        .collect();
    let with = |events: &[&str]| {
        let map: serde_json::Map<String, Value> = events
            .iter()
            .map(|event| (event.to_string(), group.clone()))
            .collect();
        json!({ "hooks": map })
    };
    let wanted = with(&events);
    assert_eq!(json_at(hooks(&paths)), wanted);
    events.push("Interrupt");
    let interrupt = paths
        .interrupt_plugin_dir()
        .join("hooks")
        .join("hooks.json");
    assert_eq!(json_at(interrupt), with(&events));
    // Only a version known to take an unknown event is given one.
    let version = |text| dogear_claude::version::parse(&format!("{text} (Claude Code)"));
    for old in [None, version("2.1.139"), version("2.1.256")] {
        assert_eq!(paths.plugin_dir_for(old), paths.plugin_dir());
    }
    for new in [version("2.1.257"), version("3.0.0")] {
        assert_eq!(paths.plugin_dir_for(new), paths.interrupt_plugin_dir());
    }
    // Nothing of Claude's.
    assert!(!paths.claude_dir.exists());

    let written = fs::metadata(hooks(&paths)).unwrap().modified().unwrap();
    std::thread::sleep(std::time::Duration::from_millis(30));
    ensure(&paths, "1.2.3").unwrap();
    let again = fs::metadata(hooks(&paths)).unwrap().modified().unwrap();
    assert_eq!(written, again, "written although nothing differs");

    fs::write(manifest(&paths), "old").unwrap();
    fs::remove_file(hooks(&paths)).unwrap();
    fs::write(&paths.bundled_exe, b"hook v2").unwrap();
    ensure(&paths, "1.2.4").unwrap();
    assert_eq!(json_at(manifest(&paths))["version"], "1.2.4");
    assert_eq!(json_at(hooks(&paths)), wanted);
    assert_eq!(fs::read(paths.installed_exe()).unwrap(), b"hook v2");
}

#[test]
fn a_new_hook_program_makes_an_installed_global_hook_current() {
    let root = tempfile::tempdir().unwrap();
    let paths = paths(root.path());
    fs::create_dir_all(&paths.claude_dir).unwrap();
    let preview = preview(&paths, HookAction::Install).unwrap();
    apply(&paths, HookAction::Install, &preview.fingerprint).unwrap();
    fs::write(&paths.bundled_exe, b"hook v2").unwrap();
    assert_eq!(status(&paths).state, HookState::Outdated);
    ensure(&paths, "1").unwrap();
    assert_eq!(status(&paths).state, HookState::Installed);
}

#[test]
fn without_the_shipped_program_the_one_there_serves() {
    let root = tempfile::tempdir().unwrap();
    let paths = paths(root.path());
    fs::remove_file(&paths.bundled_exe).unwrap();
    assert!(ensure(&paths, "1").is_err());
    fs::create_dir_all(paths.installed_exe().parent().unwrap()).unwrap();
    fs::write(paths.installed_exe(), b"earlier").unwrap();
    ensure(&paths, "1").unwrap();
    assert!(hooks(&paths).is_file());
}

#[test]
fn a_folder_that_cannot_be_written_is_an_error() {
    let root = tempfile::tempdir().unwrap();
    let paths = paths(root.path());
    fs::create_dir_all(&paths.state_dir).unwrap();
    fs::write(paths.plugin_dir(), "in the way").unwrap();
    assert!(ensure(&paths, "1").is_err());
}

#[test]
#[cfg(windows)]
fn a_hook_program_that_runs_is_renamed_aside() {
    let root = tempfile::tempdir().unwrap();
    let paths = paths(root.path());
    let exe = paths.installed_exe();
    fs::create_dir_all(exe.parent().unwrap()).unwrap();
    let windows = std::env::var("SystemRoot").unwrap();
    fs::copy(format!(r"{windows}\System32\ping.exe"), &exe).unwrap();
    let mut running = Command::new(&exe)
        .args(["-n", "30", "127.0.0.1"])
        .stdout(Stdio::null())
        .spawn()
        .unwrap();
    let outcome = ensure(&paths, "1");
    let replaced = fs::read(&exe);
    let aside = leftovers(&paths);
    running.kill().unwrap();
    running.wait().unwrap();
    outcome.unwrap();
    assert_eq!(replaced.unwrap(), b"hook v1");
    assert_eq!(aside, 1);
    // Gone once it no longer runs.
    ensure(&paths, "1").unwrap();
    assert_eq!(leftovers(&paths), 0);
}

#[test]
#[cfg(windows)]
fn a_hook_program_that_cannot_be_moved_stays() {
    use std::os::windows::fs::OpenOptionsExt;
    const SHARE_READ: u32 = 1;
    let root = tempfile::tempdir().unwrap();
    let paths = paths(root.path());
    ensure(&paths, "1").unwrap();
    fs::write(&paths.bundled_exe, b"hook v2").unwrap();
    // Held without sharing delete: neither replaced nor renamed.
    let held = fs::OpenOptions::new()
        .read(true)
        .share_mode(SHARE_READ)
        .open(paths.installed_exe())
        .unwrap();
    ensure(&paths, "1").unwrap();
    assert_eq!(fs::read(paths.installed_exe()).unwrap(), b"hook v1");
    assert_eq!(leftovers(&paths), 0);
    drop(held);
    ensure(&paths, "1").unwrap();
    assert_eq!(fs::read(paths.installed_exe()).unwrap(), b"hook v2");
}

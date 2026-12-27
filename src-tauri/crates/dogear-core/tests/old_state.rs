//! The one-time copy of the state the application left under its old name.
//! Temp folders only.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use dogear_core::copy_old_state;

/// Every file under `dir` with its bytes; folders end in `/`.
fn contents(dir: &Path) -> BTreeMap<String, Vec<u8>> {
    let mut found = BTreeMap::new();
    let mut folders = vec![dir.to_path_buf()];
    while let Some(folder) = folders.pop() {
        for entry in fs::read_dir(folder).unwrap() {
            let path = entry.unwrap().path();
            let name = path
                .strip_prefix(dir)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            if path.is_dir() {
                found.insert(format!("{name}/"), Vec::new());
                folders.push(path);
            } else {
                found.insert(name, fs::read(&path).unwrap());
            }
        }
    }
    found
}

fn put(dir: &Path, name: &str, text: &str) {
    let path = dir.join(name);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

/// The folder of all data, and the old and the new state folder in it.
fn folders() -> (tempfile::TempDir, PathBuf, PathBuf) {
    let root = tempfile::tempdir().unwrap();
    let old = root.path().join("Organisator");
    let new = root.path().join("DogEar");
    (root, old, new)
}

fn fill(old: &Path) {
    put(old, "state.json", "{\"version\":1,\"projects\":[]}");
    put(old, "settings.json", "{\"version\":2}");
    put(old, "sessions/a.json", "{\"a\":1}");
    put(old, "sessions/b.json", "{\"b\":1}");
    for other in [
        "sessions/a.json.12.0.tmp",
        "sessions/deeper/c.json",
        "hook/organisator-hook.exe",
        "claude-plugin/hooks/hooks.json",
        "instance.lock",
        "app.log",
        "state.corrupt-1.json",
        "settings.corrupt-1.json",
        "state.json.12.0.tmp",
        "webview/x",
    ] {
        put(old, other, "not to be copied");
    }
}

fn names(dir: &Path) -> Vec<String> {
    contents(dir).into_keys().collect()
}

#[test]
fn state_settings_and_sessions_are_copied_and_nothing_else() {
    let (root, old, new) = folders();
    fill(&old);
    let before = contents(&old);
    assert!(copy_old_state(&old, &new).unwrap());
    assert_eq!(
        names(&new),
        [
            "sessions/",
            "sessions/a.json",
            "sessions/b.json",
            "settings.json",
            "state.json"
        ]
    );
    for (name, bytes) in contents(&new) {
        assert_eq!(bytes, before[&name], "{name}");
    }
    assert_eq!(contents(&old), before, "the old folder is never changed");
    // No temporary folder is left next to the two.
    assert_eq!(fs::read_dir(root.path()).unwrap().count(), 2);
}

#[test]
fn it_is_copied_once() {
    let (_root, old, new) = folders();
    fill(&old);
    assert!(copy_old_state(&old, &new).unwrap());
    put(&old, "state.json", "later");
    put(&old, "sessions/later.json", "{}");
    let copied = contents(&new);
    assert!(!copy_old_state(&old, &new).unwrap());
    assert_eq!(contents(&new), copied);
}

#[test]
fn a_new_folder_that_exists_is_left_as_it_is() {
    let (_root, old, new) = folders();
    fill(&old);
    fs::create_dir(&new).unwrap();
    assert!(!copy_old_state(&old, &new).unwrap());
    assert!(names(&new).is_empty());
}

#[test]
fn without_the_old_folder_there_is_nothing_to_do() {
    let (_root, old, new) = folders();
    assert!(!copy_old_state(&old, &new).unwrap());
    assert!(!new.exists() && !old.exists());
}

#[test]
fn an_old_folder_without_sessions_or_settings_is_copied_too() {
    let (_root, old, new) = folders();
    put(&old, "state.json", "{}");
    assert!(copy_old_state(&old, &new).unwrap());
    assert_eq!(names(&new), ["state.json"]);
}

#[cfg(windows)]
fn hold(path: &Path) -> fs::File {
    use std::os::windows::fs::OpenOptionsExt;
    fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(path)
        .unwrap()
}

#[test]
#[cfg(windows)]
fn a_failed_copy_leaves_no_new_folder() {
    let (root, old, new) = folders();
    fill(&old);
    let before = contents(&old);
    // The last file to be read, so that others are copied already.
    let held = hold(&old.join("sessions/b.json"));
    assert!(copy_old_state(&old, &new).is_err());
    drop(held);
    assert!(!new.exists());
    assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
    assert_eq!(contents(&old), before);
}

#[test]
#[cfg(windows)]
fn a_file_held_for_a_moment_is_waited_for() {
    let (_root, old, new) = folders();
    fill(&old);
    let held = hold(&old.join("state.json"));
    let release = std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(150));
        drop(held);
    });
    assert!(copy_old_state(&old, &new).unwrap());
    release.join().unwrap();
    assert!(new.join("state.json").is_file());
}

mod common;

use std::fs;
use std::io;
use std::path::Path;

use common::*;
use dogear_core::model::{Project, Seen, State, Tab, STATE_VERSION};
use dogear_core::{load_state, load_state_with, LoadOptions, LoadOutcome, LoadedState};
use uuid::Uuid;

fn load(content: &[u8]) -> (tempfile::TempDir, LoadedState) {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("state.json"), content).unwrap();
    let loaded = load_state(dir.path());
    (dir, loaded)
}

fn codes(loaded: &LoadedState) -> Vec<&str> {
    loaded.notices.iter().map(|n| n.code.as_str()).collect()
}

fn sample() -> State {
    let tab = Tab {
        cwd: r"C:\work".into(),
        title: Some("build".into()),
        claude_session_id: Some("abc".into()),
        ..Tab::default()
    };
    let project = Project {
        name: "work".into(),
        path: r"C:\work".into(),
        active_tab_id: Some(tab.id),
        tabs: vec![tab],
        ..Project::default()
    };
    State {
        active_project_id: Some(project.id),
        projects: vec![project],
        ..State::default()
    }
}

#[test]
fn round_trip_with_and_without_bom() {
    let json = serde_json::to_vec(&sample()).unwrap();
    for content in [json.clone(), [b"\xEF\xBB\xBF".as_slice(), &json].concat()] {
        let (_dir, loaded) = load(&content);
        assert_eq!(loaded.outcome, LoadOutcome::Ok);
        assert_eq!(
            loaded.state.projects[0].tabs[0].title.as_deref(),
            Some("build")
        );
        assert!(loaded.saving_enabled && !loaded.repaired);
        assert!(loaded.notices.is_empty());
    }
    let original = sample();
    let (_dir, loaded) = load(&serde_json::to_vec(&original).unwrap());
    assert_eq!(loaded.state, original);
}

#[test]
fn missing_file_starts_empty() {
    let dir = tempfile::tempdir().unwrap();
    let loaded = load_state(dir.path());
    assert_eq!(loaded.outcome, LoadOutcome::Missing);
    assert_eq!(loaded.state, State::default());
    assert!(loaded.saving_enabled);
    assert!(loaded.notices.is_empty());
}

#[test]
fn corrupt_files_are_copied_aside() {
    let cases: [&[u8]; 6] = [
        b"",
        b"{\"version\":1,\"proj",
        b"not json",
        b"[]",
        b"{\"projects\":5}",
        b"\xFF\xFE\x00",
    ];
    for content in cases {
        let (dir, loaded) = load(content);
        assert_eq!(loaded.outcome, LoadOutcome::Corrupt, "{content:?}");
        assert_eq!(loaded.state, State::default());
        assert!(loaded.saving_enabled);
        assert_eq!(codes(&loaded), ["state_corrupt"]);
        let copy = file_names(dir.path())
            .into_iter()
            .find(|n| n.starts_with("state.corrupt-"))
            .unwrap();
        assert_eq!(fs::read(dir.path().join(copy)).unwrap(), content);
        assert_eq!(fs::read(dir.path().join("state.json")).unwrap(), content);
    }
}

#[test]
fn repeated_backups_do_not_overwrite_each_other() {
    let (dir, _) = load(b"bad");
    load_state(dir.path());
    load_state(dir.path());
    assert_eq!(file_names(dir.path()).len(), 4);
}

#[test]
fn newer_version_is_copied_aside() {
    let (dir, loaded) = load(br#"{"version":7,"projects":{"new":"shape"}}"#);
    assert_eq!(loaded.outcome, LoadOutcome::NewerVersion);
    assert_eq!(loaded.state, State::default());
    assert!(loaded.saving_enabled);
    assert_eq!(codes(&loaded), ["state_newer_version"]);
    assert!(file_names(dir.path())
        .iter()
        .any(|n| n.starts_with("state.v7-")));
}

#[test]
fn older_version_and_missing_fields_get_defaults() {
    let (_dir, loaded) = load(br#"{"version":0,"projects":[{"path":"C:\\work","tabs":[{}]}]}"#);
    assert_eq!(loaded.outcome, LoadOutcome::Ok);
    assert_eq!(loaded.state.version, STATE_VERSION);
    let project = &loaded.state.projects[0];
    assert_eq!(project.name, "work");
    assert_eq!(project.tabs[0].profile_id, "shell");
    assert_eq!(project.tabs[0].cwd, r"C:\work");
    assert_eq!(loaded.state.active_project_id, Some(project.id));
    assert_eq!(project.active_tab_id, Some(project.tabs[0].id));
    assert!(loaded.repaired);
}

#[test]
fn semantic_damage_is_normalised() {
    let mut state = sample();
    let copy = state.projects[0].clone();
    state.projects.push(copy);
    state.active_project_id = Some(Uuid::new_v4());
    state.projects[0].active_tab_id = Some(Uuid::new_v4());
    let (_dir, loaded) = load(&serde_json::to_vec(&state).unwrap());
    assert_eq!(loaded.outcome, LoadOutcome::Ok);
    assert_eq!(codes(&loaded), ["state_repaired"]);
    let [first, second] = &loaded.state.projects[..] else {
        panic!("both projects are kept");
    };
    assert_ne!(first.id, second.id);
    assert_ne!(first.tabs[0].id, second.tabs[0].id);
    assert_eq!(loaded.state.active_project_id, Some(first.id));
    assert_eq!(first.active_tab_id, Some(first.tabs[0].id));
    assert_eq!(second.active_tab_id, Some(second.tabs[0].id));
}

#[test]
fn out_of_range_numbers_are_normalised() {
    let (_dir, loaded) = load(
        br#"{"panels":{"sidebarWidth":1e30,"bottomHeight":-5.5},
             "window":{"x":99999999999,"y":1.6,"width":800,"height":600}}"#,
    );
    assert_eq!(loaded.outcome, LoadOutcome::Ok);
    assert_eq!(loaded.state.panels.sidebar_width, 720);
    assert_eq!(loaded.state.panels.bottom_height, 80);
    let window = loaded.state.window.unwrap();
    assert_eq!((window.x, window.y), (i32::MAX, 2));

    let (_dir, loaded) = load(br#"{"window":{"width":0,"height":600}}"#);
    assert_eq!(loaded.state.window, None);
}

#[test]
fn a_fractional_height_of_the_files_is_rounded() {
    let (_dir, loaded) = load(br#"{"projects":[],"panels":{"filesHeight":300.6}}"#);
    assert_eq!(loaded.outcome, LoadOutcome::Ok);
    assert_eq!(loaded.state.panels.files_height, 301);
}

#[cfg(windows)]
#[test]
fn unreadable_file_disables_saving_and_is_left_alone() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("state.json");
    fs::write(&path, "precious").unwrap();
    let lock = lock_exclusively(&path);
    let options = LoadOptions {
        retry: fast_retry(),
        ..LoadOptions::default()
    };
    let loaded = load_state_with(dir.path(), &options);
    drop(lock);
    assert_eq!(loaded.outcome, LoadOutcome::Unreadable);
    assert_eq!(loaded.state, State::default());
    assert!(!loaded.saving_enabled);
    assert_eq!(codes(&loaded), ["state_unreadable"]);
    assert_eq!(fs::read(&path).unwrap(), b"precious");
}

#[test]
fn failed_backup_disables_saving() {
    fn refuse(_: &Path, _: &[u8]) -> io::Result<()> {
        Err(io::ErrorKind::PermissionDenied.into())
    }
    for content in [&b"bad"[..], br#"{"version":9}"#] {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("state.json"), content).unwrap();
        let options = LoadOptions {
            backup: refuse,
            ..LoadOptions::default()
        };
        let loaded = load_state_with(dir.path(), &options);
        assert!(!loaded.saving_enabled);
        assert_eq!(codes(&loaded)[1], "state_backup_failed");
    }
}

fn backups(dir: &Path, prefix: &str) -> Vec<Vec<u8>> {
    fs::read_dir(dir)
        .unwrap()
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().starts_with(prefix))
        .map(|e| fs::read(e.path()).unwrap())
        .collect()
}

#[test]
fn a_repaired_state_is_copied_before_it_is_replaced() {
    let content = br#"{"projects":[{"path":"C:\\a"}]}"#;
    let (dir, loaded) = load(content);
    assert!(loaded.repaired && loaded.saving_enabled);
    assert_eq!(backups(dir.path(), "state.repaired-"), [content.to_vec()]);
    assert_eq!(codes(&loaded), ["state_repaired"]);
}

#[test]
fn a_repaired_state_without_a_copy_is_not_saved() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(
        dir.path().join("state.json"),
        r#"{"projects":[{"path":"C:\\a"}]}"#,
    )
    .unwrap();
    let options = LoadOptions {
        backup: |_, _| Err(io::Error::other("no room")),
        ..LoadOptions::default()
    };
    let loaded = load_state_with(dir.path(), &options);
    assert!(!loaded.saving_enabled);
    assert_eq!(loaded.state.projects.len(), 1);
    assert_eq!(codes(&loaded), ["state_repaired", "state_backup_failed"]);
}

#[test]
fn an_object_without_projects_but_with_other_content_is_not_an_empty_state() {
    for content in [
        br#"{"version":1,"projcts":[{"path":"C:\\a"}]}"#.as_slice(),
        br#"{"window":null}"#,
    ] {
        let (dir, loaded) = load(content);
        assert!(loaded.repaired);
        assert_eq!(codes(&loaded), ["state_repaired"]);
        assert_eq!(backups(dir.path(), "state.repaired-"), [content.to_vec()]);
    }
    for content in [b"{}".as_slice(), br#"{"version":1}"#] {
        let (_dir, loaded) = load(content);
        assert_eq!(loaded.outcome, LoadOutcome::Ok);
        assert!(loaded.notices.is_empty());
    }
}

#[test]
fn the_seen_mark_is_read_leniently() {
    let mut state = sample();
    state.projects[0].tabs[0].seen = Some(Seen {
        session_id: Some("abc".into()),
        at: 7,
    });
    let json = serde_json::to_value(&state).unwrap();
    let (_dir, loaded) = load(json.to_string().as_bytes());
    assert_eq!(loaded.state, state);

    // As 0.1.0 wrote it, then with something else in its place, and with a field of later on.
    for seen in [
        None,
        Some(serde_json::json!(5)),
        Some(serde_json::json!({})),
    ] {
        let mut json = json.clone();
        let tab = json["projects"][0]["tabs"][0].as_object_mut().unwrap();
        tab.remove("seen");
        tab.insert("unknownField".into(), true.into());
        if let Some(seen) = seen {
            tab.insert("seen".into(), seen);
        }
        let (_dir, loaded) = load(json.to_string().as_bytes());
        assert_eq!(loaded.outcome, LoadOutcome::Ok);
        assert_eq!(loaded.state.projects[0].tabs[0].seen, None);
    }
}

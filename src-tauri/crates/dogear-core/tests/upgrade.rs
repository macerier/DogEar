//! State and settings files written by earlier builds (the `stage1`, `stage2` and `stage2b`
//! fixtures, oldest first) read by the current version, and the copies made
//! of them before anything is written in the new format.

mod common;

use std::fs;
use std::path::Path;

use common::*;
use dogear_core::model::{Settings, SETTINGS_VERSION, STATE_VERSION};
use dogear_core::{
    load_settings, load_state, save_settings, LoadOutcome, StateStore, StoreOptions,
};

const STATES: [&str; 3] = [
    include_str!("fixtures/stage1-state.json"),
    include_str!("fixtures/stage2-state.json"),
    include_str!("fixtures/stage2b-state.json"),
];
const SETTINGS: [&str; 3] = [
    include_str!("fixtures/stage1-settings.json"),
    include_str!("fixtures/stage2-settings.json"),
    include_str!("fixtures/stage2b-settings.json"),
];

fn folder(name: &str, content: &str) -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join(name), content).unwrap();
    dir
}

fn read(dir: &Path, name: &str) -> String {
    fs::read_to_string(dir.join(name)).unwrap()
}

#[test]
fn old_states_are_read_without_loss() {
    for content in STATES {
        let dir = folder("state.json", content);
        let loaded = load_state(dir.path());
        assert_eq!(loaded.outcome, LoadOutcome::Ok);
        assert!(loaded.saving_enabled && !loaded.repaired, "{content}");
        assert!(loaded.notices.is_empty());
        assert_eq!(loaded.state.version, STATE_VERSION);
        // Everything that was in the file is still there.
        let old: serde_json::Value = serde_json::from_str(content).unwrap();
        let now = serde_json::to_value(&loaded.state).unwrap();
        contains(&now, &old, "state");
        for project in &loaded.state.projects {
            assert!(project.groups.is_empty());
            assert!(project.tabs.iter().all(|t| t.group_id.is_none()));
        }
        assert_eq!(read(dir.path(), "state.json"), content);
        assert_eq!(read(dir.path(), "state.v1.json"), content);
    }
}

fn contains(now: &serde_json::Value, old: &serde_json::Value, at: &str) {
    use serde_json::Value;
    match old {
        Value::Object(map) => {
            for (key, value) in map.iter().filter(|(key, _)| *key != "version") {
                contains(&now[key], value, &format!("{at}.{key}"));
            }
        }
        Value::Array(items) => {
            assert_eq!(now.as_array().map(Vec::len), Some(items.len()), "{at}");
            for (i, value) in items.iter().enumerate() {
                contains(&now[i], value, &format!("{at}[{i}]"));
            }
        }
        _ => assert_eq!(now, old, "{at}"),
    }
}

#[test]
fn the_copy_is_there_before_the_new_state_and_is_never_replaced() {
    let dir = folder("state.json", STATES[1]);
    let loaded = load_state(dir.path());
    // As after a crash here: the copy exists, the old file is still in place.
    let again = load_state(dir.path());
    assert!(again.saving_enabled);
    let store = StateStore::new(dir.path(), loaded, StoreOptions::default(), |_| {});
    store
        .mutate(
            |_| false,
            |s| {
                s.panels.bottom_visible = true;
                Ok::<_, ()>(())
            },
        )
        .unwrap();
    store.flush().unwrap();
    assert!(read(dir.path(), "state.json").contains("\"version\": 3"));
    assert_eq!(read(dir.path(), "state.v1.json"), STATES[1]);
    // A later old file, written after going back to the old application.
    fs::write(dir.path().join("state.json"), STATES[0]).unwrap();
    assert!(load_state(dir.path()).saving_enabled);
    assert_eq!(read(dir.path(), "state.v1.json"), STATES[1]);
}

#[test]
fn a_state_that_cannot_be_copied_is_not_replaced() {
    let dir = folder("state.json", STATES[0]);
    fs::create_dir(dir.path().join("state.v1.json")).unwrap();
    let loaded = load_state(dir.path());
    assert!(!loaded.saving_enabled);
    assert_eq!(loaded.state.projects.len(), 1);
    assert_eq!(loaded.notices[0].code, "state_backup_failed");
}

#[test]
fn a_current_state_is_not_copied() {
    let dir = folder(
        "state.json",
        r#"{"version":3,"projects":[],"projectGroups":[],"windows":[]}"#,
    );
    load_state(dir.path());
    assert_eq!(file_names(dir.path()), ["state.json"]);
}

#[test]
fn old_settings_are_migrated_after_a_copy() {
    for content in SETTINGS {
        let dir = folder("settings.json", content);
        let loaded = load_settings(dir.path());
        assert!(loaded.notices.is_empty(), "{:?}", loaded.notices);
        let settings = loaded.settings;
        assert_eq!(settings.version, SETTINGS_VERSION);
        assert!(!settings.appearance_imported);
        let defaults = Settings::default();
        assert_eq!(settings.color_scheme, defaults.color_scheme);
        assert_eq!(settings.cursor_shape, "block");
        assert_eq!(settings.font_weight, "normal");
        assert!(!settings.copy_on_select);
        let old: serde_json::Value = serde_json::from_str(content).unwrap();
        assert_eq!(settings.scrollback, old["scrollback"].as_i64().unwrap());
        assert_eq!(settings.font_size, old["fontSize"].as_f64().unwrap());
        assert_eq!(read(dir.path(), "settings.v2.json"), content);
        assert!(read(dir.path(), "settings.json").contains("\"version\": 3"));
    }
}

#[test]
fn the_copy_of_the_settings_is_never_replaced() {
    let dir = folder("settings.json", SETTINGS[1]);
    fs::write(dir.path().join("settings.v2.json"), "first").unwrap();
    load_settings(dir.path());
    assert_eq!(read(dir.path(), "settings.v2.json"), "first");
}

#[test]
fn settings_that_cannot_be_copied_are_not_replaced() {
    let dir = folder("settings.json", SETTINGS[2]);
    fs::create_dir(dir.path().join("settings.v2.json")).unwrap();
    let loaded = load_settings(dir.path());
    assert_eq!(loaded.notices[0].code, "settings_migrate_failed");
    let mut seen = loaded.content;
    assert!(save_settings(dir.path(), &loaded.settings, &mut seen).is_err());
    assert_eq!(read(dir.path(), "settings.json"), SETTINGS[2]);
}

#[test]
fn a_later_old_state_is_copied_under_a_name_of_its_own() {
    let dir = folder("state.json", STATES[1]);
    load_state(dir.path());
    // Written by the old application after going back to it.
    fs::write(dir.path().join("state.json"), STATES[0]).unwrap();
    let loaded = load_state(dir.path());
    assert!(loaded.converted && loaded.saving_enabled);
    assert_eq!(read(dir.path(), "state.v1.json"), STATES[1]);
    let others = || -> Vec<String> {
        let names = file_names(dir.path()).into_iter();
        names.filter(|n| n.starts_with("state.v1-")).collect()
    };
    let copies = others();
    assert_eq!(copies.len(), 1, "{copies:?}");
    assert_eq!(read(dir.path(), &copies[0]), STATES[0]);
    // Nothing new for the same content again.
    load_state(dir.path());
    assert_eq!(others(), copies);
}

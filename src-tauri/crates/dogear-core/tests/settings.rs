mod common;

use std::fs;

use common::*;
use dogear_core::model::{Settings, SHELL_PROFILE_ID};
use dogear_core::{load_settings, save_settings, LoadedSettings, SettingsError};

fn load(content: &str) -> (tempfile::TempDir, LoadedSettings) {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("settings.json"), content).unwrap();
    let loaded = load_settings(dir.path());
    (dir, loaded)
}

#[test]
fn missing_file_is_created_with_defaults() {
    let dir = tempfile::tempdir().unwrap();
    let loaded = load_settings(&dir.path().join("new"));
    assert_eq!(loaded.settings, Settings::default());
    assert!(loaded.notices.is_empty());
    let written = fs::read(dir.path().join("new").join("settings.json")).unwrap();
    assert_eq!(
        serde_json::from_slice::<Settings>(&written).unwrap(),
        Settings::default()
    );
}

#[test]
fn existing_file_is_clamped_in_memory_and_never_written() {
    let content = "\u{FEFF}{\"scrollback\":1e12,\"webglLimit\":-3,\"fontSize\":500,\"profiles\":[{\"id\":\"x\",\"name\":\"X\"}]}";
    let (dir, loaded) = load(content);
    let settings = loaded.settings;
    assert_eq!(
        (
            settings.scrollback,
            settings.webgl_limit,
            settings.font_size
        ),
        (100_000, 0, 72.0)
    );
    let ids: Vec<&str> = settings.profiles.iter().map(|p| p.id.as_str()).collect();
    assert_eq!(ids, [SHELL_PROFILE_ID, "x"]);
    assert_eq!(
        fs::read_to_string(dir.path().join("settings.json")).unwrap(),
        content
    );
    assert_eq!(file_names(dir.path()), ["settings.json"]);
}

#[test]
fn lower_limits() {
    let (_dir, loaded) = load(r#"{"scrollback":-1,"webglLimit":99,"fontSize":1}"#);
    let settings = loaded.settings;
    assert_eq!(
        (
            settings.scrollback,
            settings.webgl_limit,
            settings.font_size
        ),
        (0, 16, 6.0)
    );
}

#[test]
fn invalid_file_stays_untouched() {
    for content in ["", "{oops", "[1]", r#"{"profiles":3}"#] {
        let (dir, loaded) = load(content);
        assert_eq!(loaded.settings, Settings::default());
        assert_eq!(loaded.notices[0].code, "settings_invalid");
        assert_eq!(
            fs::read_to_string(dir.path().join("settings.json")).unwrap(),
            content
        );
    }
}

#[test]
fn unreadable_file_gives_defaults_and_a_notice() {
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir(dir.path().join("settings.json")).unwrap();
    let loaded = load_settings(dir.path());
    assert_eq!(loaded.settings, Settings::default());
    assert_eq!(loaded.notices[0].code, "settings_unreadable");
}

#[test]
fn unknown_profile_resolves_to_shell() {
    let (_dir, loaded) = load(r#"{"defaultProfileId":"gone"}"#);
    let settings = loaded.settings;
    assert_eq!(settings.default_profile_id, SHELL_PROFILE_ID);
    assert_eq!(settings.resolve_profile("gone").id, SHELL_PROFILE_ID);
    assert_eq!(settings.resolve_profile("shell").name, "Shell");
}

#[test]
fn a_file_changed_by_hand_since_it_was_read_is_not_replaced() {
    let (dir, loaded) = load(r#"{"version":3,"profiles":[{"id":"a","name":"A"}]}"#);
    let file = dir.path().join("settings.json");
    let edited = r#"{"version":3,"profiles":[{"id":"a","name":"A"},{"id":"b","name":"B"}]}"#;
    fs::write(&file, edited).unwrap();
    let mut seen = loaded.content;
    assert!(matches!(
        save_settings(dir.path(), &loaded.settings, &mut seen),
        Err(SettingsError::Changed)
    ));
    assert_eq!(fs::read_to_string(&file).unwrap(), edited);
    assert_eq!(file_names(dir.path()), ["settings.json"]);

    // Loaded again, the change can be repeated; the one after it needs no load.
    let again = load_settings(dir.path());
    let mut seen = again.content;
    let mut settings = save_settings(dir.path(), &again.settings, &mut seen).unwrap();
    settings.scrollback = 7;
    save_settings(dir.path(), &settings, &mut seen).unwrap();
}

#[test]
fn a_file_that_could_not_be_read_at_start_is_not_replaced() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("settings.json");
    let content = r#"{"version":3,"profiles":[{"id":"a","name":"A"}]}"#;
    fs::write(&file, content).unwrap();
    let held = lock_exclusively(&file);
    let loaded = load_settings(dir.path());
    assert_eq!(loaded.notices[0].code, "settings_unreadable");
    drop(held);
    let mut seen = loaded.content;
    assert!(save_settings(dir.path(), &loaded.settings, &mut seen).is_err());
    assert_eq!(fs::read_to_string(&file).unwrap(), content);
}

#[test]
fn saving_over_repeated_ids_keeps_a_copy() {
    let content = r#"{"version":3,"profiles":[{"id":"a","name":"One"},{"id":"a","name":"Two"}]}"#;
    let (dir, loaded) = load(content);
    let mut seen = loaded.content;
    save_settings(dir.path(), &loaded.settings, &mut seen).unwrap();
    let names = file_names(dir.path());
    assert!(names[0].starts_with("settings.corrupt"), "{names:?}");
}

#[test]
fn the_first_profile_of_an_id_is_kept_and_the_others_are_named() {
    let content = r#"{"version":3,"profiles":[{"id":"a","name":"One"},{"id":"a","name":"Two"}]}"#;
    let (dir, loaded) = load(content);
    let names: Vec<&str> = loaded
        .settings
        .profiles
        .iter()
        .map(|p| p.name.as_str())
        .collect();
    assert_eq!(names, ["Shell", "One"]);
    assert_eq!(loaded.notices[0].code, "settings_duplicate_profile");
    assert!(loaded.notices[0].detail.contains("Two"));
    assert_eq!(
        fs::read_to_string(dir.path().join("settings.json")).unwrap(),
        content
    );
}

#[test]
fn a_claude_profile_without_a_command_is_named() {
    let (_dir, loaded) =
        load(r#"{"version":3,"profiles":[{"id":"c","name":"Bare","kind":"claude"}]}"#);
    assert_eq!(loaded.notices[0].code, "settings_claude_without_command");
    assert!(loaded.notices[0].detail.contains("Bare"));
}

#[test]
fn trimming_claude_indentation_is_on_unless_turned_off() {
    let (dir, mut loaded) = load(r#"{"version":3}"#);
    assert!(loaded.settings.trim_claude_indent);
    loaded.settings.trim_claude_indent = false;
    save_settings(dir.path(), &loaded.settings, &mut loaded.content).unwrap();
    assert!(!load_settings(dir.path()).settings.trim_claude_indent);
    let written = fs::read_to_string(dir.path().join("settings.json")).unwrap();
    assert!(written.contains(r#""trimClaudeIndent": false"#));
}

#[test]
fn cleaning_copied_text_is_on_unless_turned_off() {
    let (dir, mut loaded) = load(r#"{"version":3}"#);
    assert!(loaded.settings.clean_copied_text);
    loaded.settings.clean_copied_text = false;
    save_settings(dir.path(), &loaded.settings, &mut loaded.content).unwrap();
    assert!(!load_settings(dir.path()).settings.clean_copied_text);
}

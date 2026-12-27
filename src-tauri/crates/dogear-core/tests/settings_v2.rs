mod common;

use std::collections::BTreeMap;
use std::fs;

use common::*;
use dogear_core::model::{
    Profile, ProfileKind, Settings, CLAUDE_PROFILE_ID, DEFAULT_RESUME_TEMPLATE, SHELL_PROFILE_ID,
};
use dogear_core::{load_settings, save_settings, LoadedSettings, SettingsError};
use serde_json::{json, Value};

fn folder(content: &str) -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("settings.json"), content).unwrap();
    dir
}

fn load(content: &str) -> (tempfile::TempDir, LoadedSettings) {
    let dir = folder(content);
    let loaded = load_settings(dir.path());
    (dir, loaded)
}

/// Saves as an application that has just read what is there.
fn save(folder: &std::path::Path, settings: &Settings) -> Result<Settings, SettingsError> {
    let mut seen = fs::read(folder.join("settings.json")).ok();
    save_settings(folder, settings, &mut seen)
}

fn text(dir: &tempfile::TempDir) -> String {
    fs::read_to_string(dir.path().join("settings.json")).unwrap()
}

fn on_disk(dir: &tempfile::TempDir) -> Value {
    serde_json::from_str(&text(dir)).unwrap()
}

fn ids(settings: &Settings) -> Vec<&str> {
    settings.profiles.iter().map(|p| p.id.as_str()).collect()
}

fn custom(id: &str) -> Profile {
    Profile {
        id: id.into(),
        name: "Custom".into(),
        ..Profile::default()
    }
}

fn with(profile: Profile) -> Settings {
    let mut settings = Settings::default();
    settings.profiles.push(profile);
    settings
}

#[test]
fn defaults_have_shell_and_claude() {
    let settings = Settings::default();
    assert_eq!(settings.version, 3);
    assert_eq!(ids(&settings), [SHELL_PROFILE_ID, CLAUDE_PROFILE_ID]);
    assert_eq!(settings.default_profile_id, SHELL_PROFILE_ID);
    let claude = &settings.profiles[1];
    assert_eq!(claude.name, "Claude");
    assert_eq!(claude.command.as_deref(), Some("claude"));
    assert_eq!(claude.kind, ProfileKind::Claude);
    assert_eq!(
        claude.resume_template.as_deref(),
        Some("{command} --resume {session_id} {claude_args}")
    );
    assert_eq!(claude.launch_template, None);
}

#[test]
fn a_launch_template_is_optional_and_survives_a_save() {
    let (dir, loaded) = load(
        r#"{"version":2,"profiles":[{"id":"a","name":"A","kind":"claude","command":"c"},
        {"id":"b","name":"B","kind":"claude","command":"c","launchTemplate":"{command} -v"}]}"#,
    );
    let templates = |s: &Settings| {
        let of = |id: &str| s.resolve_profile(id).launch_template;
        (of("a"), of("b"))
    };
    let wanted = (None, Some("{command} -v".to_string()));
    assert_eq!(templates(&loaded.settings), wanted);
    // Without `{command}` it is not refused: the default is used at launch.
    let mut settings = loaded.settings;
    settings.profiles[2].launch_template = Some("run".into());
    save(dir.path(), &settings).unwrap();
    assert_eq!(on_disk(&dir)["version"], 3);
    let reloaded = load_settings(dir.path()).settings;
    assert_eq!(templates(&reloaded), (None, Some("run".to_string())));
}

#[test]
fn null_or_blank_resume_template_means_the_default() {
    let mut profile = Profile::claude();
    for template in [None, Some("  ".to_string())] {
        profile.resume_template = template;
        assert_eq!(profile.effective_resume_template(), DEFAULT_RESUME_TEMPLATE);
    }
    profile.resume_template = Some("x {session_id}".into());
    assert_eq!(profile.effective_resume_template(), "x {session_id}");
}

#[test]
fn version_1_is_migrated_and_written_at_once() {
    let (dir, loaded) = load(
        r#"{"version":1,"scrollback":1e12,"extra":{"a":1},"profiles":[{"id":"x","name":"X","more":true}]}"#,
    );
    assert!(loaded.notices.is_empty());
    assert_eq!(loaded.settings.version, 3);
    assert_eq!(ids(&loaded.settings), ["shell", "x", "claude"]);
    let written = on_disk(&dir);
    assert_eq!(written["version"], 3);
    assert_eq!(written["extra"], json!({"a": 1}));
    assert_eq!(written["scrollback"], json!(1e12));
    assert_eq!(
        written["profiles"][0],
        json!({"id":"x","name":"X","more":true})
    );
    assert_eq!(written["profiles"][1]["id"], "claude");
    assert_eq!(written["profiles"].as_array().unwrap().len(), 2);
    assert_eq!(
        file_names(dir.path()),
        ["settings.json", "settings.v2.json"]
    );
    assert_eq!(load_settings(dir.path()).settings, loaded.settings);
}

#[test]
fn migration_adds_no_second_claude_profile() {
    for profile in [
        r#"{"id":"claude","name":"Mine"}"#,
        r#"{"id":"c2","name":"Mine","kind":"claude","command":"c"}"#,
    ] {
        let (dir, loaded) = load(&format!(r#"{{"version":1,"profiles":[{profile}]}}"#));
        assert_eq!(loaded.settings.profiles.len(), 2, "{profile}");
        assert_eq!(on_disk(&dir)["version"], 3);
        assert_eq!(on_disk(&dir)["profiles"].as_array().unwrap().len(), 1);
    }
}

#[test]
fn a_removed_claude_profile_does_not_come_back() {
    let content = r#"{"version":3,"profiles":[{"id":"shell","name":"Shell"}]}"#;
    let (dir, loaded) = load(content);
    assert_eq!(ids(&loaded.settings), ["shell"]);
    assert_eq!(text(&dir), content);
}

#[test]
fn a_newer_version_is_read_but_never_written() {
    let content = r#"{"version":4,"scrollback":7,"fontSize":"big","profiles":[{"id":"x","name":"X"},{"id":"y","name":"Y","kind":"robot"}]}"#;
    let (dir, loaded) = load(content);
    assert_eq!(loaded.notices[0].code, "settings_newer_version");
    assert_eq!(loaded.settings.version, 4);
    assert_eq!(loaded.settings.scrollback, 7);
    assert_eq!(loaded.settings.font_size, 14.0);
    assert_eq!(ids(&loaded.settings), ["shell", "x"]);
    assert!(matches!(
        save(dir.path(), &Settings::default()),
        Err(SettingsError::NewerVersion(4))
    ));
    assert_eq!(text(&dir), content);
    assert_eq!(file_names(dir.path()), ["settings.json"]);
}

#[test]
fn save_creates_a_missing_file() {
    let dir = tempfile::tempdir().unwrap();
    let saved = save(dir.path(), &Settings::default()).unwrap();
    assert_eq!(saved, Settings::default());
    assert_eq!(load_settings(dir.path()).settings, saved);
}

#[test]
fn save_keeps_unknown_top_level_fields() {
    let dir = folder(r#"{"version":3,"future":[1,2],"scrollback":10}"#);
    let settings = Settings {
        scrollback: 20,
        ..Settings::default()
    };
    save(dir.path(), &settings).unwrap();
    let written = on_disk(&dir);
    assert_eq!(written["future"], json!([1, 2]));
    assert_eq!(written["scrollback"], 20);
    assert_eq!(file_names(dir.path()), ["settings.json"]);
}

#[test]
fn save_keeps_unknown_fields_of_the_profiles() {
    let (dir, loaded) = load(
        r##"{"version":2,"profiles":[{"id":"shell","name":"Shell"},
            {"id":"a","name":"A","command":"run","color":"#aabbcc","note":"mine"},
            {"id":"b","name":"B","note":"goes with it"}]}"##,
    );
    let mut settings = loaded.settings;
    settings.profiles.retain(|p| p.id != "b");
    settings.profiles.swap(0, 1);
    settings.profiles[0].color = None;
    save(dir.path(), &settings).unwrap();
    let written = &on_disk(&dir)["profiles"];
    assert_eq!(written.as_array().unwrap().len(), 2);
    assert_eq!(written[0]["note"], "mine");
    assert_eq!(written[0]["color"], Value::Null);
    assert_eq!(written[1].get("note"), None);
}

#[test]
fn save_copies_an_invalid_file_first() {
    for content in ["{oops", r#"{"profiles":3,"future":1}"#] {
        let dir = folder(content);
        save(dir.path(), &Settings::default()).unwrap();
        let names = file_names(dir.path());
        assert_eq!(names.len(), 2, "{names:?}");
        assert!(names[0].starts_with("settings.corrupt-"));
        assert_eq!(
            fs::read_to_string(dir.path().join(&names[0])).unwrap(),
            content
        );
        assert_eq!(load_settings(dir.path()).settings, Settings::default());
    }
}

#[test]
fn save_refuses_an_unreadable_file() {
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir(dir.path().join("settings.json")).unwrap();
    assert!(matches!(
        save(dir.path(), &Settings::default()),
        Err(SettingsError::Io(_))
    ));
}

#[test]
fn save_normalises() {
    let dir = tempfile::tempdir().unwrap();
    let mut settings = with(Profile {
        id: " c ".into(),
        name: " Mine ".into(),
        command: Some("  run  ".into()),
        kind: ProfileKind::Claude,
        resume_template: Some("  ".into()),
        launch_template: Some(" {command} -x ".into()),
        color: Some(" #A0b1C2 ".into()),
        icon: Some(String::new()),
        env: BTreeMap::from([(" KEY ".into(), " v ".into())]),
    });
    settings.version = 1;
    settings.shell = Some("  ".into());
    settings.default_profile_id = "gone".into();
    settings.scrollback = -5;
    settings.webgl_limit = 99;
    settings.font_size = f64::NAN;
    settings.font_family = " ".into();
    settings.profiles[0].command = Some(" ".into());

    let saved = save(dir.path(), &settings).unwrap();
    let defaults = Settings::default();
    assert_eq!(saved.version, 3);
    assert_eq!(saved.shell, None);
    assert_eq!(saved.default_profile_id, SHELL_PROFILE_ID);
    assert_eq!((saved.scrollback, saved.webgl_limit), (0, 16));
    assert_eq!(saved.font_size, defaults.font_size);
    assert_eq!(saved.font_family, defaults.font_family);
    assert_eq!(saved.profiles[0].command, None);
    let profile = &saved.profiles[2];
    assert_eq!((profile.id.as_str(), profile.name.as_str()), ("c", "Mine"));
    assert_eq!(profile.command.as_deref(), Some("run"));
    assert_eq!(profile.resume_template, None);
    assert_eq!(profile.launch_template.as_deref(), Some("{command} -x"));
    assert_eq!(profile.color.as_deref(), Some("#A0b1C2"));
    assert_eq!(profile.icon, None);
    assert_eq!(profile.env, BTreeMap::from([("KEY".into(), " v ".into())]));
    assert_eq!(load_settings(dir.path()).settings, saved);
}

#[test]
fn save_rejects_invalid_settings_and_writes_nothing() {
    let claude = |change: fn(&mut Profile)| {
        let mut profile = Profile {
            id: "c".into(),
            ..Profile::claude()
        };
        change(&mut profile);
        with(profile)
    };
    let env = |name: &str| {
        with(Profile {
            env: BTreeMap::from([(name.to_string(), "v".to_string())]),
            ..custom("e")
        })
    };
    let mut no_shell = Settings::default();
    no_shell.profiles.remove(0);
    let mut shell_command = Settings::default();
    shell_command.profiles[0].command = Some("dir".into());

    let cases = [
        (claude(|p| p.name = "  ".into()), "name"),
        (claude(|p| p.command = Some(" ".into())), "command"),
        (
            claude(|p| p.resume_template = Some("run".into())),
            "{session_id}",
        ),
        (claude(|p| p.color = Some("red".into())), "#rrggbb"),
        (claude(|p| p.color = Some("#12345g".into())), "#rrggbb"),
        (env("  "), "variable"),
        (env("A=B"), "A=B"),
        (env("dogear_tab_id"), "DOGEAR_"),
        (env("Organisator_Tab_Id"), "ORGANISATOR_"),
        (with(custom(CLAUDE_PROFILE_ID)), "more than one"),
        (with(custom(" ")), "id"),
        (no_shell, "Shell profile"),
        (shell_command, "Shell profile"),
    ];
    let dir = folder("{oops");
    for (settings, expected) in cases {
        match save(dir.path(), &settings) {
            Err(SettingsError::Invalid(message)) => {
                assert!(message.contains(expected), "{message:?} / {expected}")
            }
            other => panic!("{expected}: {other:?}"),
        }
    }
    assert_eq!(text(&dir), "{oops");
    assert_eq!(file_names(dir.path()), ["settings.json"]);
}

#[test]
fn a_version_3_file_from_before_the_history_switch_has_it_on() {
    let (dir, loaded) = load(r#"{"version":3,"scrollback":100}"#);
    assert!(loaded.settings.save_terminal_history);
    assert_eq!(text(&dir), r#"{"version":3,"scrollback":100}"#);
    let off = Settings {
        save_terminal_history: false,
        ..loaded.settings
    };
    save(dir.path(), &off).unwrap();
    assert_eq!(on_disk(&dir)["saveTerminalHistory"], false);
}

#[test]
fn the_idle_time_defaults_to_an_hour_and_stays_between_a_minute_and_a_week() {
    let (dir, loaded) = load(r#"{"version":3,"scrollback":100}"#);
    assert_eq!(loaded.settings.idle_after_minutes, 60);
    assert_eq!(text(&dir), r#"{"version":3,"scrollback":100}"#);
    for (written, read) in [("0", 1), ("-3", 1), ("15", 15), ("99999999", 10_080)] {
        let (_dir, loaded) = load(&format!(r#"{{"version":3,"idleAfterMinutes":{written}}}"#));
        assert_eq!(loaded.settings.idle_after_minutes, read, "{written}");
    }
    let changed = Settings {
        idle_after_minutes: 0,
        ..loaded.settings
    };
    assert_eq!(save(dir.path(), &changed).unwrap().idle_after_minutes, 1);
    assert_eq!(on_disk(&dir)["idleAfterMinutes"], 1);
}

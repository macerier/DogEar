//! The appearance fields of the settings.

mod common;

use std::fs;

use common::*;
use dogear_core::model::{ColorScheme, Settings};
use dogear_core::{builtin_schemes, load_settings, save_settings, SettingsError};

fn load(content: &str) -> (tempfile::TempDir, dogear_core::LoadedSettings) {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("settings.json"), content).unwrap();
    let loaded = load_settings(dir.path());
    (dir, loaded)
}

fn scheme(name: &str) -> ColorScheme {
    ColorScheme {
        name: name.into(),
        ..builtin_schemes()[1].clone()
    }
}

#[test]
fn what_cannot_be_used_in_a_file_falls_back() {
    let (_dir, loaded) =
        load(r#"{"version":3,"fontWeight":"450","cursorShape":"ring","colorScheme":" "}"#);
    let s = loaded.settings;
    assert_eq!(
        (
            s.font_weight.as_str(),
            s.cursor_shape.as_str(),
            s.color_scheme.as_str()
        ),
        ("normal", "block", "DogEar")
    );
    let (_dir, loaded) = load(r#"{"version":3,"fontWeight":600}"#);
    assert_eq!(loaded.settings.font_weight, "600");
    assert!(loaded.notices.is_empty());
}

#[test]
fn a_scheme_that_cannot_be_used_is_left_out_and_kept_in_a_copy() {
    let good = serde_json::to_string(&scheme("Mine")).unwrap();
    let content = format!(r#"{{"version":3,"customSchemes":[{{"name":"Half"}},{good}]}}"#);
    let (dir, loaded) = load(&content);
    assert_eq!(loaded.settings.custom_schemes, [scheme("Mine")]);
    assert_eq!(loaded.notices[0].code, "settings_invalid_scheme");
    let mut seen = loaded.content;
    save_settings(dir.path(), &loaded.settings, &mut seen).unwrap();
    let copy = file_names(dir.path())
        .into_iter()
        .find(|n| n.starts_with("settings.corrupt-"))
        .unwrap();
    assert_eq!(fs::read_to_string(dir.path().join(copy)).unwrap(), content);
}

#[test]
fn a_repeated_scheme_name_keeps_the_first_and_does_not_block_saving() {
    let first = serde_json::to_string(&scheme("Mine")).unwrap();
    let again = serde_json::to_string(&scheme(" Mine ")).unwrap();
    let content = format!(r#"{{"version":3,"customSchemes":[{first},{again}]}}"#);
    let (dir, loaded) = load(&content);
    assert_eq!(loaded.settings.custom_schemes, [scheme("Mine")]);
    assert_eq!(loaded.notices[0].code, "settings_invalid_scheme");
    let mut seen = loaded.content;
    save_settings(dir.path(), &loaded.settings, &mut seen).unwrap();
}

#[test]
fn saving_normalises_and_refuses_bad_schemes() {
    let dir = tempfile::tempdir().unwrap();
    let save = |settings: &Settings| {
        let mut seen = fs::read(dir.path().join("settings.json")).ok();
        save_settings(dir.path(), settings, &mut seen)
    };
    let saved = save(&Settings {
        font_weight: "x".into(),
        cursor_shape: "x".into(),
        color_scheme: " ".into(),
        custom_schemes: vec![scheme(" Mine ")],
        ..Settings::default()
    })
    .unwrap();
    assert_eq!(saved.font_weight, "normal");
    assert_eq!(saved.cursor_shape, "block");
    assert_eq!(saved.color_scheme, "DogEar");
    assert_eq!(saved.custom_schemes, [scheme("Mine")]);
    assert_eq!(load_settings(dir.path()).settings, saved);

    let mut bad_color = scheme("Mine");
    bad_color.red = "red".into();
    for (schemes, expected) in [
        (vec![bad_color], "#rrggbb"),
        (vec![scheme(" ")], "name"),
        (vec![scheme("a"), scheme("a")], "more than one"),
    ] {
        let settings = Settings {
            custom_schemes: schemes,
            ..Settings::default()
        };
        match save(&settings) {
            Err(SettingsError::Invalid(message)) => {
                assert!(message.contains(expected), "{message}")
            }
            other => panic!("{expected}: {other:?}"),
        }
    }
}

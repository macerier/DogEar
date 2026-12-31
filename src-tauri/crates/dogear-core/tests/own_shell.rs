//! "Run as the tab's shell" in the settings file: a flag that is left out when
//! off, so the version of the format stays.

use std::fs;

use dogear_core::model::{Profile, ProfileKind, Settings, SETTINGS_VERSION};
use dogear_core::{load_settings, save_settings};

fn file(folder: &std::path::Path) -> String {
    fs::read_to_string(folder.join("settings.json")).unwrap()
}

#[test]
fn a_profile_that_exists_has_it_off_and_it_can_be_turned_on_and_off() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(
        dir.path().join("settings.json"),
        r#"{"version":3,"profiles":[{"id":"w","name":"W","command":"wsl -d X","ownShell":"yes","later":1}]}"#,
    )
    .unwrap();
    let mut loaded = load_settings(dir.path());
    assert!(loaded.understood(), "{:?}", loaded.notices);
    let mine = |settings: &Settings| {
        let found = settings.profiles.iter().find(|p| p.id == "w");
        found.unwrap().clone()
    };
    assert!(!mine(&loaded.settings).own_shell);
    assert_eq!(mine(&loaded.settings).own_shell_command(), None);

    for on in [true, false] {
        let mut settings = loaded.settings.clone();
        for profile in &mut settings.profiles {
            profile.own_shell = profile.id == "w" && on;
        }
        save_settings(dir.path(), &settings, &mut loaded.content).unwrap();
        // Off is not written, and the old value does not come back from the file.
        assert_eq!(file(dir.path()).contains("ownShell"), on);
        assert!(file(dir.path()).contains("\"later\": 1"));
        let again = load_settings(dir.path());
        assert_eq!(again.settings.version, SETTINGS_VERSION);
        assert_eq!(mine(&again.settings).own_shell, on);
        loaded = again;
    }
}

#[test]
fn only_a_command_profile_that_is_not_shell_can_have_it() {
    let dir = tempfile::tempdir().unwrap();
    let mut settings = Settings::default();
    for profile in &mut settings.profiles {
        profile.own_shell = true;
    }
    settings.profiles.push(Profile {
        id: "blank".into(),
        name: "Blank".into(),
        own_shell: true,
        ..Profile::default()
    });
    let saved = save_settings(dir.path(), &settings, &mut None).unwrap();
    assert!(saved.profiles.iter().all(|p| !p.own_shell), "{saved:?}");
    let claude = Profile {
        own_shell: true,
        ..Profile::claude()
    };
    assert_eq!(claude.kind, ProfileKind::Claude);
    assert_eq!(claude.own_shell_command(), None);
}

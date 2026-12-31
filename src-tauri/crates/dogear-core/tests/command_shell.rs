//! "Shell for commands" in the settings file: an added field with a default, so
//! the version of the format stays.

use dogear_core::model::{ClaudeOptions, CommandShell, Profile, ProfileKind, SETTINGS_VERSION};
use dogear_core::{load_settings, save_settings};

#[test]
fn an_older_file_loads_without_it_and_a_chosen_one_keeps_the_version() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(
        dir.path().join("settings.json"),
        r#"{"version":3,"profiles":[{"id":"w","name":"W","kind":"claude","command":"claude","claudeOptions":{"model":"opus"}}]}"#,
    )
    .unwrap();
    let mut loaded = load_settings(dir.path());
    assert!(loaded.notices.is_empty(), "{:?}", loaded.notices);
    let of = |profiles: &[Profile]| {
        let profile = profiles.iter().find(|p| p.kind == ProfileKind::Claude);
        profile.and_then(|p| p.claude_options.clone()).unwrap()
    };
    assert_eq!(of(&loaded.settings.profiles).command_shell, None);

    let mut settings = loaded.settings.clone();
    let chosen = ClaudeOptions {
        command_shell: Some(CommandShell::Bash),
        ..of(&settings.profiles)
    };
    settings.profiles[1].claude_options = Some(chosen.clone());
    save_settings(dir.path(), &settings, &mut loaded.content).unwrap();
    let again = load_settings(dir.path());
    assert!(again.notices.is_empty(), "{:?}", again.notices);
    assert_eq!(again.settings.version, SETTINGS_VERSION);
    assert_eq!(SETTINGS_VERSION, 3);
    assert_eq!(of(&again.settings.profiles), chosen);
}

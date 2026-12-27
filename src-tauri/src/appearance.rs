//! Where the settings of Windows Terminal are, and the import at the first start.
//! They are only read.

use std::path::{Path, PathBuf};

use dogear_core::model::{Settings, SETTINGS_VERSION};
use dogear_core::{
    apply_import, find_wt_settings, import_appearance, save_settings, Appearance, LoadedSettings,
    Notice,
};
use serde::Serialize;

pub struct WtSettings {
    /// `--wt-settings`: the only place looked at when given.
    flag: Option<PathBuf>,
    local_appdata: Option<PathBuf>,
    /// A test or a second state folder must not take the user's own look unasked.
    at_first_start: bool,
}

#[derive(Debug, Serialize)]
pub struct ImportPreview {
    path: String,
    appearance: Appearance,
}

impl WtSettings {
    pub fn new(
        flag: Option<PathBuf>,
        local_appdata: Option<PathBuf>,
        default_folder: bool,
    ) -> Self {
        Self {
            at_first_start: default_folder || flag.is_some(),
            flag,
            local_appdata,
        }
    }

    /// `None` when there is no file, or none that can be read.
    pub fn preview(&self) -> Option<ImportPreview> {
        let file = self
            .flag
            .clone()
            .or_else(|| find_wt_settings(self.local_appdata.as_deref()?))?;
        let text = std::fs::read_to_string(&file).ok()?;
        Some(ImportPreview {
            appearance: import_appearance(&text, &Settings::default())?,
            path: file.to_string_lossy().into_owned(),
        })
    }
}

/// Once for each settings file: what is still at its default takes the look of
/// Windows Terminal. A file that was not understood is left for a later start.
pub fn import_at_first_start(folder: &Path, wt: &WtSettings, loaded: &mut LoadedSettings) {
    let unclear = loaded.notices.iter().any(|n| {
        matches!(
            n.code.as_str(),
            "settings_invalid" | "settings_duplicate_profile"
        )
    });
    if !wt.at_first_start
        || unclear
        || loaded.content.is_none()
        || loaded.settings.appearance_imported
        || loaded.settings.version != SETTINGS_VERSION
    {
        return;
    }
    let mut settings = loaded.settings.clone();
    if let Some(found) = wt.preview() {
        apply_import(&mut settings, &found.appearance);
    }
    settings.appearance_imported = true;
    match save_settings(folder, &settings, &mut loaded.content) {
        Ok(saved) => loaded.settings = saved,
        Err(error) => {
            // In use for this run, and tried again at the next start.
            settings.appearance_imported = false;
            loaded.settings = settings;
            loaded.notices.push(Notice {
                code: "settings_import_not_saved".into(),
                detail: error.to_string(),
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use dogear_core::load_settings;
    use std::fs;

    fn wt(dir: &Path, text: Option<&str>) -> WtSettings {
        let file = dir.join("wt.json");
        if let Some(text) = text {
            fs::write(&file, text).unwrap();
        }
        WtSettings::new(Some(file), None, false)
    }

    fn start(dir: &Path, wt: &WtSettings) -> LoadedSettings {
        let mut loaded = load_settings(dir);
        import_at_first_start(dir, wt, &mut loaded);
        loaded
    }

    #[test]
    fn the_first_start_imports_once_over_the_defaults_only() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("settings.json");
        fs::write(&file, r#"{"version":2,"fontSize":20}"#).unwrap();
        let there = wt(dir.path(), Some(r#"{"copyOnSelect":true}"#));
        let settings = start(dir.path(), &there).settings;
        assert_eq!(settings.font_size, 20.0);
        assert_eq!(settings.color_scheme, "Campbell");
        assert!(settings.copy_on_select && settings.appearance_imported);
        assert!(dir.path().join("settings.v2.json").is_file());
        assert_eq!(load_settings(dir.path()).settings, settings);

        fs::write(dir.path().join("wt.json"), r#"{"copyOnSelect":false}"#).unwrap();
        assert!(start(dir.path(), &there).settings.copy_on_select);
    }

    #[test]
    fn without_a_readable_file_the_import_counts_as_tried() {
        for text in [None, Some("{oops")] {
            let dir = tempfile::tempdir().unwrap();
            let loaded = start(dir.path(), &wt(dir.path(), text));
            assert!(loaded.notices.is_empty());
            let tried = Settings {
                appearance_imported: true,
                ..Settings::default()
            };
            assert_eq!(loaded.settings, tried);
        }
    }

    #[test]
    fn a_settings_file_that_was_not_understood_is_not_replaced() {
        for content in ["{oops", r#"{"version":9}"#] {
            let dir = tempfile::tempdir().unwrap();
            fs::write(dir.path().join("settings.json"), content).unwrap();
            start(dir.path(), &wt(dir.path(), Some("{}")));
            let now = fs::read_to_string(dir.path().join("settings.json")).unwrap();
            assert_eq!(now, content);
        }
    }

    #[test]
    fn a_failed_save_keeps_the_look_for_this_run_and_tries_again() {
        let dir = tempfile::tempdir().unwrap();
        let there = wt(dir.path(), Some("{}"));
        let mut loaded = load_settings(dir.path());
        // Changed by someone else between the load and the save.
        fs::write(dir.path().join("settings.json"), r#"{"version":3}"#).unwrap();
        import_at_first_start(dir.path(), &there, &mut loaded);
        assert_eq!(loaded.settings.color_scheme, "Campbell");
        assert!(!loaded.settings.appearance_imported);
        assert_eq!(loaded.notices[0].code, "settings_import_not_saved");
        assert!(start(dir.path(), &there).settings.appearance_imported);
    }

    #[test]
    fn another_state_folder_imports_only_from_a_file_it_was_given() {
        let local = tempfile::tempdir().unwrap();
        let folder = local.path().join(r"Microsoft\Windows Terminal");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("settings.json"), "{}").unwrap();
        let found = |default| {
            let wt = WtSettings::new(None, Some(local.path().into()), default);
            let dir = tempfile::tempdir().unwrap();
            let imported = start(dir.path(), &wt).settings.appearance_imported;
            (imported, wt.preview().is_some())
        };
        assert_eq!(found(true), (true, true));
        // Asked for, the preview reads it from anywhere.
        assert_eq!(found(false), (false, true));
    }
}

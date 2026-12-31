//! The commands about settings, the hook and Claude's past sessions.

use std::ffi::OsStr;

use dogear_claude::background;
use dogear_claude::hook_config::{self, HookAction, HookApplied, HookPreview, HookStatus};
use dogear_claude::launch::is_uuid;
use dogear_claude::transcripts::{list_sessions, SessionSummary};
use dogear_core::model::{Profile, Settings};
use dogear_core::Snapshot;
use dogear_pty::env::{self, Sources, TabEnv};
use dogear_pty::shell;
use serde::Serialize;
use tauri::{AppHandle, Emitter};
use uuid::Uuid;

use crate::background_tabs;
use crate::claude::TabNotice;
use crate::commands::{blocking, refresh_active, Answer, Store};
use crate::profiles::{capabilities_of, refused_fields};
use crate::sessions;
use crate::state::{lock, SaveFailure, Shared, INVALID_KEPT};

pub const SESSION_UNTRACKED: &str = "session_untracked";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PastSession {
    #[serde(flatten)]
    session: SessionSummary,
    /// The tab that already holds it.
    tab_id: Option<Uuid>,
    /// `working` or `waiting`, when it runs as a background session now.
    background: Option<&'static str>,
}

/// What was known at the start of a tab about why its session might go
/// unrecorded.
#[derive(Debug, Clone, Copy, Default)]
pub struct Causes {
    /// Claude Code is too old for the plugin.
    pub outdated: bool,
    /// The application's own files could not be written.
    pub files: bool,
    /// The template used has no `{claude_args}`.
    pub no_args: bool,
}

impl Causes {
    /// The one to name; `disabled` is whether Claude's settings turn hooks off.
    fn name(self, disabled: bool) -> &'static str {
        if self.outdated {
            "outdated"
        } else if disabled {
            "disabled"
        } else if self.files {
            "files"
        } else if self.no_args {
            "no_args"
        } else {
            // A launcher that drops arguments, or a session that has not begun.
            "launcher"
        }
    }
}

/// Says that the session of a tab is not being recorded, and why as far as can
/// be told.
pub fn session_untracked(app: &Shared, handle: &AppHandle, tab_id: Uuid, causes: Causes) {
    let notice = TabNotice {
        code: SESSION_UNTRACKED,
        detail: causes.name(app.claude.status().hooks_disabled).into(),
        tab_id: tab_id.to_string(),
    };
    let _ = handle.emit("notice", notice);
}

#[tauri::command]
pub async fn settings_save(
    handle: AppHandle,
    app: Store<'_>,
    settings: Settings,
) -> Answer<Settings> {
    let app = app.inner().clone();
    blocking(move || {
        let known = |profile: &Profile| capabilities_of(&app, profile);
        if let Some(why) = refused_fields(&settings, &app.settings(), known) {
            return Err(why);
        }
        match app.save_settings(&settings) {
            Ok(saved) => Ok(saved),
            Err(SaveFailure::Reloaded(loaded)) => {
                // The page first drops what was said about the old file.
                let broken = loaded.notices.iter().any(|n| n.code == INVALID_KEPT);
                let _ = handle.emit("settings", loaded.settings);
                for notice in loaded.notices {
                    let _ = handle.emit("notice", notice);
                }
                Err(if broken {
                    "settings.json was changed outside DogEar and contains an error. Correct \
                 the file, or repeat the change to replace it; a copy is kept."
                } else {
                    "settings.json was changed outside DogEar. It has been loaded again; \
                 repeat the change."
                }
                .to_string())
            }
            Err(SaveFailure::Failed(error)) => Err(error.to_string()),
        }
    })
    .await?
}

#[tauri::command]
pub async fn shells_available(app: Store<'_>) -> Answer<Vec<&'static str>> {
    let app = app.inner().clone();
    blocking(move || {
        // The `PATH` a new terminal would get.
        let tab = TabEnv {
            tab_id: "",
            state_dir: OsStr::new(""),
            profile: &[],
        };
        let vars = env::build(&Sources::with_inherited(app.inherited.clone()), &tab);
        let path = vars
            .iter()
            .find(|(name, _)| name.eq_ignore_ascii_case("PATH"))
            .map(|(_, value)| value.as_os_str())
            .unwrap_or_default();
        ["pwsh", "powershell", "cmd"]
            .into_iter()
            .filter(|name| shell::resolve(Some(name), path).is_some())
            .collect()
    })
    .await
}

#[tauri::command]
pub async fn hook_status(app: Store<'_>) -> Answer<HookStatus> {
    let app = app.inner().clone();
    blocking(move || app.claude.status()).await
}

#[tauri::command]
pub async fn hook_preview(app: Store<'_>, action: HookAction) -> Answer<HookPreview> {
    let app = app.inner().clone();
    blocking(move || hook_config::preview(&app.claude.hook, action).map_err(|e| e.to_string()))
        .await?
}

#[tauri::command]
pub async fn hook_apply(
    app: Store<'_>,
    action: HookAction,
    fingerprint: String,
) -> Answer<HookApplied> {
    let app = app.inner().clone();
    blocking(move || {
        app.claude.may_apply()?;
        let mut applied = hook_config::apply(&app.claude.hook, action, &fingerprint)
            .map_err(|e| e.to_string())?;
        applied.status = app.claude.status();
        Ok(applied)
    })
    .await?
}

#[tauri::command]
pub async fn sessions_list(app: Store<'_>, project_id: Uuid) -> Answer<Vec<PastSession>> {
    let app = app.inner().clone();
    blocking(move || {
        let path = app
            .store
            .read(|state| {
                let project = state.projects.iter().find(|p| p.id == project_id)?;
                Some(project.path.clone())
            })
            .ok_or_else(|| format!("unknown project: {project_id}"))?;
        let found = list_sessions(&app.claude.dir, &path, &mut lock(&app.claude.cache));
        let behind = background::live_here(&app.claude.dir).sessions;
        Ok(app.store.read(|state| {
            found
                .into_iter()
                .map(|session| {
                    let tab_id = state
                        .projects
                        .iter()
                        .flat_map(|p| &p.tabs)
                        .find(|tab| {
                            tab.claude_session_id
                                .as_deref()
                                .is_some_and(|id| id.eq_ignore_ascii_case(&session.id))
                        })
                        .map(|tab| tab.id);
                    let background = behind
                        .iter()
                        .find(|live| live.session_id.eq_ignore_ascii_case(&session.id))
                        .map(background_tabs::activity);
                    PastSession {
                        session,
                        tab_id,
                        background,
                    }
                })
                .collect()
        }))
    })
    .await?
}

#[tauri::command]
pub async fn session_open(
    app: Store<'_>,
    project_id: Uuid,
    profile_id: String,
    session_id: String,
) -> Answer<Snapshot> {
    if !is_uuid(&session_id) {
        return Err("not a session id".into());
    }
    if !sessions::is_claude(&app.settings(), &profile_id) {
        return Err(format!("not a Claude profile: {profile_id}"));
    }
    let snapshot = app
        .change(|state| {
            let id = state.open_session(project_id, &profile_id, &session_id)?;
            // A listed session has a conversation: losing its transcript is worth a message.
            let title = state
                .projects
                .iter()
                .flat_map(|p| &p.tabs)
                .find(|tab| tab.id == id)
                .and_then(|tab| tab.session_title.clone());
            state
                .set_tab_session(id, Some(session_id.clone()), title, true)
                .map(drop)
        })
        .map_err(|e| e.to_string())?;
    refresh_active(&app, &snapshot);
    Ok(snapshot)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_cause_named_is_the_first_that_holds() {
        let all = Causes {
            outdated: true,
            files: true,
            no_args: true,
        };
        let files = Causes {
            outdated: false,
            ..all
        };
        let no_args = Causes {
            files: false,
            ..files
        };
        assert_eq!(all.name(true), "outdated");
        assert_eq!(files.name(true), "disabled");
        assert_eq!(files.name(false), "files");
        assert_eq!(no_args.name(false), "no_args");
        assert_eq!(Causes::default().name(false), "launcher");
        assert_eq!(Causes::default().name(true), "disabled");
    }
}

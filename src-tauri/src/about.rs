//! What Settings shows under About.

use std::time::Duration;

use dogear_claude::version::{find_claude, Asked, Version, MINIMUM};
use serde::Serialize;
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;

use crate::commands::{blocking, Answer, Store};
use crate::state::Shared;
use crate::update::{self, Update};

const UPDATE_LIMIT: Duration = Duration::from_secs(10);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct About {
    version: &'static str,
    /// Both are set for a release only, see `scripts/release.mjs`.
    build_date: Option<&'static str>,
    commit: Option<&'static str>,
    data_dir: String,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct DetectedClaude {
    found: bool,
    /// Null when the program did not say.
    version: Option<String>,
    outdated: bool,
    minimum: String,
}

fn detected(found: bool, version: Option<Version>) -> DetectedClaude {
    DetectedClaude {
        found: found || version.is_some(),
        version: version.map(|v| v.to_string()),
        outdated: version.is_some_and(|v| v < MINIMUM),
        minimum: MINIMUM.to_string(),
    }
}

#[tauri::command]
pub async fn about_info(app: Store<'_>) -> Answer<About> {
    Ok(About {
        version: env!("CARGO_PKG_VERSION"),
        build_date: option_env!("DOGEAR_BUILD_DATE"),
        commit: option_env!("DOGEAR_COMMIT"),
        data_dir: app.state_dir.to_string_lossy().into_owned(),
    })
}

/// The Claude Code on the `PATH` of a terminal.
#[tauri::command]
pub async fn about_claude(handle: AppHandle) -> Answer<DetectedClaude> {
    blocking(move || {
        let app = handle.state::<Shared>();
        let env = app.ptys.environment(&[]);
        let found = env
            .iter()
            .find(|(name, _)| name.eq_ignore_ascii_case("PATH"))
            .and_then(|(_, path)| find_claude(path))
            .is_some();
        detected(found, app.claude.version(Asked::Path, &env))
    })
    .await
}

/// The state folder in Explorer; the page does not name it.
#[tauri::command]
pub async fn data_folder_open(handle: AppHandle) -> Answer<()> {
    blocking(move || {
        let dir = handle.state::<Shared>().state_dir.clone();
        handle
            .opener()
            .open_path(dir.to_string_lossy(), None::<&str>)
            .map_err(|e| e.to_string())
    })
    .await?
}

/// The test build takes the address from outside, and without one asks nobody.
fn update_address() -> String {
    if cfg!(feature = "e2e") {
        std::env::var("DOGEAR_E2E_UPDATE_URL").unwrap_or_else(|_| "http://127.0.0.1:9/".into())
    } else {
        update::LATEST.into()
    }
}

#[tauri::command]
pub async fn update_check() -> Answer<Update> {
    blocking(|| update::check(&update_address(), env!("CARGO_PKG_VERSION"), UPDATE_LIMIT)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claude_not_found_unknown_old_and_new() {
        let of = |found, version| {
            let d = detected(found, version);
            (d.found, d.version, d.outdated)
        };
        assert_eq!(of(false, None), (false, None, false));
        assert_eq!(of(true, None), (true, None, false));
        let old = Some(Version(2, 1, 138));
        assert_eq!(of(true, old), (true, Some("2.1.138".into()), true));
        assert_eq!(
            of(true, Some(MINIMUM)),
            (true, Some("2.1.139".into()), false)
        );
    }
}

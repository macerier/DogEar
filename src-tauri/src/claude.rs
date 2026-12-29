//! Claude's folder, the hook next to the application and the rules around both.

use std::ffi::{OsStr, OsString};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::Mutex;
use std::time::Duration;

use dogear_claude::capabilities::Capabilities;
use dogear_claude::hook_config::{self, HookPaths, HookState, HookStatus, EXE_NAME};
use dogear_claude::transcripts::SessionCache;
use dogear_claude::version::{Asked, Version, VersionCheck, MINIMUM};
use dogear_core::path_key;
use dogear_pty::env::{self, Sources, TabEnv};
use dogear_pty::shell;
use serde::Serialize;

use crate::state::lock;

const CONFIG_DIR: &str = "CLAUDE_CONFIG_DIR";
/// Longest a tab start waits to learn the version of Claude Code.
const VERSION_WAIT: Duration = Duration::from_secs(5);

/// A notice about one tab. Sent to the page, not kept for later pages.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TabNotice {
    pub code: &'static str,
    pub detail: String,
    pub tab_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoticeCleared {
    pub code: &'static str,
    pub tab_id: String,
}

/// What the application adds to the command of a Claude tab.
#[derive(Debug, Default)]
pub struct Arguments {
    /// What `{claude_args}` stands for; empty when nothing can be added.
    pub text: String,
    /// The application's own files could not be written.
    pub files_failed: bool,
    /// The version found, when it is too old.
    pub outdated: Option<Version>,
}

/// DogEar's plugin for one start, or why there is none.
#[derive(Debug, Default)]
pub struct Plugin {
    pub dir: Option<PathBuf>,
    pub files_failed: bool,
    pub outdated: Option<Version>,
}

pub struct Claude {
    /// The folder with `settings.json` and the transcripts.
    pub dir: PathBuf,
    pub hook: HookPaths,
    pub cache: Mutex<SessionCache>,
    /// `claude_outdated` is said once per run.
    pub outdated_said: AtomicBool,
    version: VersionCheck,
    /// Held while the files of the plugin are written.
    files: Mutex<()>,
    /// `--claude-dir`.
    flag: Option<PathBuf>,
    /// The folders the user's own Claude may use.
    real: Vec<PathBuf>,
}

/// The variable as a terminal would see it: from the user's Windows environment, never from
/// the environment this process inherited.
fn config_dir(sources: &Sources) -> Option<String> {
    let tab = TabEnv {
        tab_id: "",
        state_dir: OsStr::new(""),
        profile: &[],
    };
    env::build(sources, &tab)
        .into_iter()
        .find(|(name, _)| name.eq_ignore_ascii_case(CONFIG_DIR))
        .and_then(|(_, value)| value.into_string().ok())
        .filter(|value| !value.is_empty())
}

impl Claude {
    pub fn new(
        flag: Option<PathBuf>,
        state_dir: &Path,
        inherited: &[(OsString, OsString)],
    ) -> Self {
        let configured = config_dir(&Sources::with_inherited(inherited.to_vec()));
        #[allow(deprecated)]
        let home = std::env::home_dir().unwrap_or_default();
        let dir = hook_config::resolve_claude_dir(flag.as_deref(), configured.as_deref(), &home);
        let mut real = vec![home.join(".claude")];
        real.extend(configured.map(PathBuf::from));
        real.extend(
            inherited
                .iter()
                .find(|(name, _)| name.eq_ignore_ascii_case(CONFIG_DIR))
                .map(|(_, value)| PathBuf::from(value)),
        );
        let exe = std::env::current_exe().unwrap_or_default();
        Self {
            hook: HookPaths {
                claude_dir: dir.clone(),
                state_dir: state_dir.to_path_buf(),
                bundled_exe: exe.with_file_name(EXE_NAME),
            },
            dir,
            cache: Mutex::default(),
            outdated_said: AtomicBool::new(false),
            version: VersionCheck::remembering(state_dir.join("claude-versions.json")),
            files: Mutex::default(),
            flag,
            real,
        }
    }

    pub fn status(&self) -> HookStatus {
        checked(hook_config::status(&self.hook), &self.hook.bundled_exe)
    }

    /// Writes what is missing or old of the plugin and the hook program.
    fn write_files(&self) -> bool {
        let _writing = lock(&self.files);
        hook_config::ensure(&self.hook, env!("CARGO_PKG_VERSION")).is_ok()
    }

    /// At application start: the files, and the question about the version, so
    /// that the answer is there when the first tab starts. `env` is that of a tab.
    pub fn prepare(&self, env: &[(OsString, OsString)]) {
        self.write_files();
        self.version
            .get(env, None, &self.hook.state_dir, Duration::ZERO);
    }

    pub fn version(&self, asked: Asked, env: &[(OsString, OsString)]) -> Option<Version> {
        self.version
            .get(env, asked, &self.hook.state_dir, VERSION_WAIT)
    }

    /// What the installed Claude Code knows, where that can be found out.
    pub fn capabilities(&self, asked: Asked, env: &[(OsString, OsString)]) -> Option<Capabilities> {
        self.version
            .capabilities(env, asked, &self.hook.state_dir, VERSION_WAIT)
    }

    /// The plugin a tab about to start the Claude `asked` for in `env` gets.
    pub fn plugin(&self, asked: Asked, env: &[(OsString, OsString)]) -> Plugin {
        let version = self.version(asked, env);
        let outdated = version.filter(|version| *version < MINIMUM);
        if outdated.is_some() {
            return Plugin {
                outdated,
                ..Plugin::default()
            };
        }
        let dir = self.hook.plugin_dir_for(version);
        if dir.to_str().is_none() || !self.write_files() {
            return Plugin {
                files_failed: true,
                ..Plugin::default()
            };
        }
        Plugin {
            dir: Some(dir),
            ..Plugin::default()
        }
    }

    /// For a tab about to start the Claude of `command` in `env` with the
    /// configured shell.
    pub fn arguments(
        &self,
        command: &str,
        shell: Option<&str>,
        env: &[(OsString, OsString)],
    ) -> Arguments {
        let plugin = self.plugin(Asked::Command(command), env);
        let Some(dir) = plugin.dir.as_deref().and_then(Path::to_str) else {
            return Arguments {
                outdated: plugin.outdated,
                files_failed: plugin.files_failed,
                ..Arguments::default()
            };
        };
        let path = env
            .iter()
            .find(|(name, _)| name.eq_ignore_ascii_case("PATH"))
            .map(|(_, value)| value.as_os_str())
            .unwrap_or_default();
        // Without a shell the start fails and says why.
        let text = shell::resolve(shell, path)
            .map(|shell| format!("--plugin-dir {}", shell::quote(shell.kind, dir)))
            .unwrap_or_default();
        Arguments {
            text,
            ..Arguments::default()
        }
    }

    /// The test build must never change the user's own settings.
    pub fn may_apply(&self) -> Result<(), String> {
        if cfg!(feature = "e2e") {
            apply_allowed(self.flag.as_deref(), &self.real)?;
        }
        Ok(())
    }
}

/// Says so when the hook program was not shipped with the application.
pub fn checked(mut status: HookStatus, bundled: &Path) -> HookStatus {
    if !bundled.is_file() {
        if status.state == HookState::Installed {
            status.state = HookState::Outdated;
        }
        let missing = format!(
            "The hook program is missing next to the application: {}",
            bundled.display()
        );
        status.detail = match status.detail.is_empty() {
            true => missing,
            false => format!("{} {missing}", status.detail),
        };
    }
    status
}

/// The same folder however it is spelled, through links, whether or not it exists yet.
pub(crate) fn canonical(path: &Path) -> String {
    let path = std::path::absolute(path).unwrap_or_else(|_| path.to_path_buf());
    let mut base = path.as_path();
    let mut rest = Vec::new();
    loop {
        if let Ok(mut real) = fs::canonicalize(base) {
            real.extend(rest.iter().rev());
            return path_key(&real.to_string_lossy());
        }
        match (base.parent(), base.file_name()) {
            (Some(parent), Some(name)) => {
                rest.push(name);
                base = parent;
            }
            _ => return path_key(&path.to_string_lossy()),
        }
    }
}

fn apply_allowed(flag: Option<&Path>, real: &[PathBuf]) -> Result<(), String> {
    let Some(flag) = flag else {
        return Err("a test build changes settings.json only under --claude-dir".into());
    };
    let flag = canonical(flag);
    let inside = |folder: &PathBuf| {
        let folder = canonical(folder);
        let folder = folder.trim_end_matches('\\');
        flag.strip_prefix(folder)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with('\\'))
    };
    match real.iter().any(inside) {
        true => Err("a test build does not change the real Claude folder".into()),
        false => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use dogear_pty::env::RegistryVar;

    #[test]
    fn the_claude_folder_comes_from_the_windows_environment_only() {
        let mut sources = Sources {
            inherited: vec![
                (CONFIG_DIR.into(), r"C:\inherited".into()),
                ("HOMEDIR".into(), r"C:\home".into()),
            ],
            registry: Vec::new(),
        };
        assert_eq!(config_dir(&sources), None);
        sources.registry.push(RegistryVar {
            name: CONFIG_DIR.into(),
            value: r"%HOMEDIR%\claude".into(),
            expand: true,
        });
        assert_eq!(config_dir(&sources).as_deref(), Some(r"C:\home\claude"));
    }

    #[test]
    fn a_test_build_only_writes_to_a_folder_that_is_not_the_real_one() {
        let dir = tempfile::tempdir().unwrap();
        let real = dir.path().join("Real");
        fs::create_dir_all(real.join("sub")).unwrap();
        let folders = [real.clone(), dir.path().join("not-yet")];
        assert!(apply_allowed(None, &folders).is_err());
        for spelled in [
            real.clone(),
            PathBuf::from(real.to_string_lossy().to_uppercase() + r"\"),
            real.join("sub").join(".."),
            PathBuf::from(real.to_string_lossy().replace('\\', "/")),
            dir.path().join("NOT-YET"),
            real.join("sub"),
            real.join("new").join("deeper"),
            dir.path().join("not-yet").join("inside"),
        ] {
            assert!(
                apply_allowed(Some(&spelled), &folders).is_err(),
                "{spelled:?}"
            );
        }
        for outside in ["other", "Real-not", "not-yet-2"] {
            let outside = dir.path().join(outside);
            assert!(apply_allowed(Some(&outside), &folders).is_ok());
        }
    }

    #[test]
    fn a_hook_program_that_was_not_shipped_is_reported() {
        let status = |state| HookStatus {
            state,
            settings_path: String::new(),
            detail: String::new(),
            hooks_disabled: false,
        };
        let nowhere = Path::new(r"C:\no\such\dogear-hook.exe");
        let missing = checked(status(HookState::Missing), nowhere);
        assert_eq!(missing.state, HookState::Missing);
        assert!(missing.detail.contains("missing next to the application"));
        let installed = checked(status(HookState::Installed), nowhere);
        assert_eq!(installed.state, HookState::Outdated);
        let here = std::env::current_exe().unwrap();
        assert!(checked(status(HookState::Installed), &here)
            .detail
            .is_empty());
    }
}

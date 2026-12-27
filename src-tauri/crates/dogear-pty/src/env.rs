//! Environment of a terminal process.

use std::collections::BTreeMap;
use std::ffi::{OsStr, OsString};

/// A variable as stored in the Windows environment in the registry.
#[derive(Clone, Debug)]
pub struct RegistryVar {
    pub name: String,
    pub value: String,
    /// `REG_EXPAND_SZ`: `%NAME%` references still have to be expanded.
    pub expand: bool,
}

/// What the environment of a new terminal is built from.
#[derive(Clone, Debug, Default)]
pub struct Sources {
    pub inherited: Vec<(OsString, OsString)>,
    /// Machine variables first, then user variables: the later one wins.
    pub registry: Vec<RegistryVar>,
}

impl Sources {
    /// This process's environment and the `CLAUDE*` variables of the registry (read-only).
    pub fn current() -> Sources {
        Sources::with_inherited(std::env::vars_os().collect())
    }

    /// The same, for a process that has changed its own environment since it started.
    pub fn with_inherited(inherited: Vec<(OsString, OsString)>) -> Sources {
        Sources {
            inherited,
            registry: read_registry(),
        }
    }
}

pub struct TabEnv<'a> {
    pub tab_id: &'a str,
    pub state_dir: &'a OsStr,
    pub profile: &'a [(String, String)],
}

/// Names are case-insensitive on Windows.
type Vars = BTreeMap<String, (OsString, OsString)>;

fn key(name: &OsStr) -> String {
    name.to_string_lossy().to_uppercase()
}

fn set(vars: &mut Vars, name: impl Into<OsString>, value: impl Into<OsString>) {
    let name = name.into();
    vars.insert(key(&name), (name, value.into()));
}

fn is_claude(name: &str) -> bool {
    name.starts_with("CLAUDE")
}

fn is_removed(name: &str) -> bool {
    is_claude(name)
        || name.starts_with("DOGEAR_")
        // Left by a tab of the application under its old name.
        || name.starts_with("ORGANISATOR_")
        || name.starts_with("TERM_PROGRAM")
        || name == "WT_SESSION"
        || name == "WT_PROFILE_ID"
}

pub fn build(sources: &Sources, tab: &TabEnv<'_>) -> Vec<(OsString, OsString)> {
    let mut vars = Vars::new();
    for (name, value) in &sources.inherited {
        if !is_removed(&key(name)) {
            set(&mut vars, name, value);
        }
    }
    for var in &sources.registry {
        if is_claude(&var.name.to_uppercase()) {
            let value = if var.expand {
                expand(&var.value, &sources.inherited)
            } else {
                var.value.clone().into()
            };
            set(&mut vars, &var.name, value);
        }
    }
    set(&mut vars, "TERM", "xterm-256color");
    set(&mut vars, "COLORTERM", "truecolor");
    for (name, value) in tab.profile {
        // An empty name or one with `=` would corrupt the environment block.
        if !name.is_empty() && !name.contains(['=', '\0']) && !value.contains('\0') {
            set(&mut vars, name, value);
        }
    }
    set(&mut vars, "DOGEAR_TAB_ID", tab.tab_id);
    set(&mut vars, "DOGEAR_STATE_DIR", tab.state_dir);
    // The hook tells by it whether it was started from the tab itself.
    set(&mut vars, "DOGEAR_PID", std::process::id().to_string());
    vars.into_values().collect()
}

/// `%NAME%` expansion as Windows does it: unknown references stay as written.
fn expand(value: &str, vars: &[(OsString, OsString)]) -> OsString {
    let mut out = OsString::new();
    let mut rest = value;
    while let Some(start) = rest.find('%') {
        out.push(&rest[..start]);
        let after = &rest[start + 1..];
        let Some(end) = after.find('%') else {
            out.push(&rest[start..]);
            return out;
        };
        let wanted = after[..end].to_uppercase();
        match vars.iter().find(|(name, _)| key(name) == wanted) {
            Some((_, found)) if end > 0 => {
                out.push(found);
                rest = &after[end + 1..];
            }
            _ => {
                out.push("%");
                out.push(&after[..end]);
                rest = &after[end..];
            }
        }
    }
    out.push(rest);
    out
}

#[cfg(windows)]
fn read_registry() -> Vec<RegistryVar> {
    use winreg::enums::{RegType, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ};
    use winreg::RegKey;

    let locations = [
        (
            HKEY_LOCAL_MACHINE,
            r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment",
        ),
        (HKEY_CURRENT_USER, "Environment"),
    ];
    let mut found = Vec::new();
    for (root, path) in locations {
        let Ok(subkey) = RegKey::predef(root).open_subkey_with_flags(path, KEY_READ) else {
            continue;
        };
        for (name, raw) in subkey.enum_values().flatten() {
            let expand = raw.vtype == RegType::REG_EXPAND_SZ;
            if !is_claude(&name.to_uppercase()) || !(expand || raw.vtype == RegType::REG_SZ) {
                continue;
            }
            let wide: Vec<u16> = raw
                .bytes
                .as_chunks::<2>()
                .0
                .iter()
                .map(|pair| u16::from_le_bytes(*pair))
                .take_while(|unit| *unit != 0)
                .collect();
            found.push(RegistryVar {
                name,
                value: String::from_utf16_lossy(&wide),
                expand,
            });
        }
    }
    found
}

#[cfg(not(windows))]
fn read_registry() -> Vec<RegistryVar> {
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn built(inherited: &[(&str, &str)], registry: &[(&str, &str, bool)]) -> Vars {
        built_with(inherited, registry, &[])
    }

    fn built_with(
        inherited: &[(&str, &str)],
        registry: &[(&str, &str, bool)],
        profile: &[(&str, &str)],
    ) -> Vars {
        let sources = Sources {
            inherited: inherited
                .iter()
                .map(|(n, v)| (n.into(), v.into()))
                .collect(),
            registry: registry
                .iter()
                .map(|(n, v, expand)| RegistryVar {
                    name: n.to_string(),
                    value: v.to_string(),
                    expand: *expand,
                })
                .collect(),
        };
        let profile: Vec<(String, String)> = profile
            .iter()
            .map(|(n, v)| (n.to_string(), v.to_string()))
            .collect();
        let tab = TabEnv {
            tab_id: "id-1",
            state_dir: OsStr::new("S"),
            profile: &profile,
        };
        let mut vars = Vars::new();
        for (name, value) in build(&sources, &tab) {
            assert!(!vars.contains_key(&key(&name)), "duplicate name");
            set(&mut vars, name, value);
        }
        vars
    }

    fn get<'a>(vars: &'a Vars, name: &str) -> Option<&'a str> {
        vars.get(name).and_then(|(_, value)| value.to_str())
    }

    #[test]
    fn removes_inherited_variables_whatever_their_case() {
        let vars = built(
            &[
                ("Path", "p"),
                ("dogear_old", "1"),
                ("DogEar_Pid", "1"),
                ("Wt_Session", "1"),
                ("WT_PROFILE_ID", "1"),
                ("TERM_PROGRAM", "1"),
                ("term_program_version", "1"),
                ("ClaudeCode", "1"),
                ("CLAUDE_CODE_ENTRYPOINT", "1"),
                ("WT_OTHER", "kept"),
            ],
            &[],
        );
        let names: Vec<&str> = vars.keys().map(String::as_str).collect();
        assert_eq!(
            names,
            [
                "COLORTERM",
                "DOGEAR_PID",
                "DOGEAR_STATE_DIR",
                "DOGEAR_TAB_ID",
                "PATH",
                "TERM",
                "WT_OTHER"
            ]
        );
        assert_eq!(vars["PATH"].0, "Path", "original spelling is kept");
    }

    #[test]
    fn what_a_tab_of_the_old_version_left_is_removed() {
        let vars = built(
            &[
                ("ORGANISATOR_TAB_ID", "old"),
                ("Organisator_State_Dir", "old"),
                ("organisator_pid", "1"),
                ("ORGANISATOR_OTHER", "1"),
                ("Path", "p"),
            ],
            &[],
        );
        assert!(!vars.keys().any(|name| name.starts_with("ORGANISATOR")));
        assert_eq!(get(&vars, "DOGEAR_TAB_ID"), Some("id-1"));
    }

    #[test]
    fn adds_terminal_and_tab_variables() {
        let vars = built(&[("term", "dumb")], &[]);
        assert_eq!(get(&vars, "TERM"), Some("xterm-256color"));
        assert_eq!(get(&vars, "COLORTERM"), Some("truecolor"));
        assert_eq!(get(&vars, "DOGEAR_TAB_ID"), Some("id-1"));
        assert_eq!(get(&vars, "DOGEAR_STATE_DIR"), Some("S"));
        let own = std::process::id().to_string();
        assert_eq!(get(&vars, "DOGEAR_PID"), Some(own.as_str()));
    }

    #[test]
    fn claude_variables_of_the_registry_win_with_their_value() {
        let vars = built(
            &[
                ("claude_config_dir", "from-parent"),
                ("USERPROFILE", r"C:\U"),
            ],
            &[
                ("CLAUDE_CONFIG_DIR", "machine", false),
                ("Claude_Config_Dir", r"%userprofile%\c;%NOPE%;100%", true),
                ("CLAUDE_PLAIN", "%USERPROFILE%", false),
                ("OTHER", "ignored", false),
            ],
        );
        assert_eq!(get(&vars, "CLAUDE_CONFIG_DIR"), Some(r"C:\U\c;%NOPE%;100%"));
        assert_eq!(get(&vars, "CLAUDE_PLAIN"), Some("%USERPROFILE%"));
        assert_eq!(get(&vars, "OTHER"), None);
    }

    #[test]
    fn profile_overrides_but_not_the_tab_identity() {
        let vars = built_with(
            &[("Editor", "a")],
            &[],
            &[
                ("EDITOR", "b"),
                ("TERM", "vt100"),
                ("DOGEAR_TAB_ID", "x"),
                ("A=B", "c"),
            ],
        );
        assert_eq!(get(&vars, "EDITOR"), Some("b"));
        assert_eq!(get(&vars, "TERM"), Some("vt100"));
        assert_eq!(get(&vars, "DOGEAR_TAB_ID"), Some("id-1"));
        assert_eq!(get(&vars, "A=B"), None);
    }
}

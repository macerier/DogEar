//! What the installed Claude Code knows, read from its `--help`.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

/// Options with a value that `--help` does not list; each is tried by itself.
pub const HIDDEN: [&str; 1] = ["--append-system-prompt-file"];
/// The variable that chooses between fullscreen and the classic renderer. `--help`
/// says nothing about it, so it goes by the version.
pub const NO_FLICKER: &str = "CLAUDE_CODE_NO_FLICKER";
/// The only version it was tried with.
pub const NO_FLICKER_SINCE: (u32, u32, u32) = (2, 1, 358);
/// The settings key that chooses the shell of `!`; it goes by the version too.
pub const DEFAULT_SHELL: &str = "defaultShell";
/// The only version it was tried with.
pub const DEFAULT_SHELL_SINCE: (u32, u32, u32) = (2, 1, 358);

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Capabilities {
    pub version: Option<(u32, u32, u32)>,
    /// Long names, their aliases and short forms, as `--help` lists them.
    pub options: BTreeSet<String>,
    /// The choices of `--permission-mode`; empty when not listed.
    pub permission_modes: Vec<String>,
    /// Whether each of [`HIDDEN`] that could be asked about is there.
    pub hidden: BTreeMap<String, bool>,
}

impl Capabilities {
    /// An option nothing could be learned about counts as there.
    pub fn has(&self, name: &str) -> bool {
        let from = |since| self.version.is_none_or(|version| version >= since);
        if name == NO_FLICKER {
            from(NO_FLICKER_SINCE)
        } else if name == DEFAULT_SHELL {
            from(DEFAULT_SHELL_SINCE)
        } else if HIDDEN.contains(&name) {
            self.options.contains(name) || self.hidden.get(name).copied().unwrap_or(true)
        } else {
            self.options.contains(name)
        }
    }

    pub(crate) fn complete(&self) -> bool {
        HIDDEN.iter().all(|name| self.hidden.contains_key(*name))
    }
}

/// `None` when the text lists no options, so it is not the help of Claude.
pub fn parse_help(help: &str) -> Option<Capabilities> {
    let mut found = Capabilities::default();
    let mut inside = false;
    // The description of `--permission-mode`, over the lines it takes.
    let mut modes = String::new();
    let mut in_modes = false;
    for line in help.lines() {
        if !line.starts_with(' ') && !line.is_empty() {
            inside = line.trim_end() == "Options:";
            in_modes = false;
            continue;
        }
        if !inside {
            continue;
        }
        if let Some(names) = line.strip_prefix("  ").filter(|l| l.starts_with('-')) {
            in_modes = false;
            for word in names.split_whitespace() {
                let name = word.trim_end_matches(',');
                if !name.starts_with('-') {
                    break;
                }
                in_modes |= name == "--permission-mode";
                found.options.insert(name.to_string());
                if !word.ends_with(',') {
                    break;
                }
            }
        }
        if in_modes {
            modes.push_str(line.trim());
            modes.push(' ');
        }
    }
    if let Some((_, choices)) = modes.split_once("(choices:") {
        let choices = choices.split(')').next().unwrap_or_default();
        found.permission_modes = choices
            .split('"')
            .skip(1)
            .step_by(2)
            .map(String::from)
            .collect();
    }
    (!found.options.is_empty()).then_some(found)
}

/// From the error of an option given without its value; `None` when the text
/// says neither.
pub fn parse_probe(errors: &str) -> Option<bool> {
    if errors.contains("unknown option") {
        Some(false)
    } else if errors.contains("argument missing") {
        Some(true)
    } else {
        None
    }
}

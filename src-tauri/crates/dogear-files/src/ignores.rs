//! Which files git would leave alone: every `.gitignore` from the root of the repository down,
//! and its `info/exclude`. Outside a repository the `.gitignore` files still count.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use ignore::gitignore::{Gitignore, GitignoreBuilder};
use ignore::Match;

use crate::{lookup, paths};

/// The rules that hold inside one folder.
#[derive(Clone, Default)]
pub(crate) struct Rules {
    /// Shallow first; the last one that has an opinion wins.
    stack: Vec<Arc<Gitignore>>,
    /// The folder itself is ignored, and with it everything below.
    closed: bool,
}

impl Rules {
    pub(crate) fn ignores(&self, path: &Path, is_dir: bool) -> bool {
        if self.closed || path.file_name().is_some_and(|name| name == ".git") {
            return true;
        }
        for rules in self.stack.iter().rev() {
            match rules.matched(path, is_dir) {
                Match::Ignore(_) => return true,
                Match::Whitelist(_) => return false,
                Match::None => {}
            }
        }
        false
    }

    /// Adds what `folder` holds. `is_repo` and `has_rules` spare a look at the disk when the
    /// caller has just listed the folder.
    pub(crate) fn enter(&mut self, folder: &Path, is_repo: bool, has_rules: bool) {
        if is_repo {
            // A repository of its own: the rules above it are not its rules.
            self.stack.clear();
            if let Some(git) = common_dir(&folder.join(".git")) {
                self.add(folder, &git.join("info").join("exclude"));
            }
        }
        if has_rules {
            self.add(folder, &folder.join(".gitignore"));
        }
    }

    fn add(&mut self, folder: &Path, file: &Path) {
        if !file.is_file() {
            return;
        }
        let mut builder = GitignoreBuilder::new(folder);
        // git on Windows matches without case.
        let _ = builder.case_insensitive(true);
        // A line that cannot be read is left out, as git does.
        let _ = builder.add(file);
        if let Ok(rules) = builder.build() {
            self.stack.push(Arc::new(rules));
        }
    }

    /// The rules inside `folder`, a child of the one these belong to.
    pub(crate) fn child(&self, folder: &Path, is_repo: bool, has_rules: bool) -> Rules {
        let mut inner = self.clone();
        inner.closed = self.ignores(folder, true);
        if !inner.closed {
            inner.enter(folder, is_repo, has_rules);
        }
        inner
    }

    /// The rules inside `folder`, starting at the repository that holds `project`. The project
    /// folder and those above it are never ignored themselves.
    pub(crate) fn at(project: &Path, folder: &Path) -> Rules {
        let project = paths::plain(project);
        let folder = paths::plain(folder);
        let base = repository_of(&project)
            .filter(|repo| folder.starts_with(repo))
            .or_else(|| folder.starts_with(&project).then(|| project.clone()))
            .or_else(|| repository_of(&folder))
            .unwrap_or_else(|| folder.clone());
        let mut rules = Rules::default();
        rules.enter(&base, has_git(&base), true);
        let mut at = base.clone();
        for part in folder.strip_prefix(&base).unwrap_or(Path::new("")).iter() {
            at.push(part);
            let inside = paths::key(&at);
            let around_project = paths::key(&project)
                .strip_prefix(&inside)
                .is_some_and(|rest| rest.is_empty() || rest.starts_with('\\'));
            if around_project {
                rules.enter(&at, has_git(&at), true);
            } else {
                rules = rules.child(&at, has_git(&at), true);
            }
        }
        rules
    }
}

fn has_git(folder: &Path) -> bool {
    folder.join(".git").exists()
}

fn repository_of(folder: &Path) -> Option<PathBuf> {
    folder
        .ancestors()
        .find(|at| has_git(at))
        .map(Path::to_path_buf)
}

/// Where `info/exclude` lives: `.git` itself, or what a linked worktree or submodule points at.
/// A pointer off this machine is not followed: an unpacked archive can hold any.
fn common_dir(git: &Path) -> Option<PathBuf> {
    if git.is_dir() {
        return Some(git.to_path_buf());
    }
    let pointer = fs::read_to_string(git).ok()?;
    let own = git.parent()?.join(pointer.strip_prefix("gitdir:")?.trim());
    if !lookup::is_local(&own) {
        return None;
    }
    let Ok(common) = fs::read_to_string(own.join("commondir")) else {
        return Some(own);
    };
    let common = own.join(common.trim());
    lookup::is_local(&common).then_some(common)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pointed(pointer: &str, commondir: Option<&str>) -> Option<PathBuf> {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir(dir.path().join("own")).unwrap();
        if let Some(common) = commondir {
            fs::write(dir.path().join("own").join("commondir"), common).unwrap();
        }
        fs::write(dir.path().join(".git"), format!("gitdir: {pointer}\n")).unwrap();
        common_dir(&dir.path().join(".git"))
    }

    #[test]
    fn a_pointer_to_a_network_or_device_path_is_not_followed() {
        assert!(pointed("own", None).is_some());
        for away in [
            r"\\server.invalid\share",
            "//server.invalid/share",
            r"\\?\UNC\server.invalid\share",
            r"\\.\pipe\x",
        ] {
            assert_eq!(pointed(away, None), None, "{away}");
            assert_eq!(pointed("own", Some(away)), None, "commondir {away}");
        }
    }
}

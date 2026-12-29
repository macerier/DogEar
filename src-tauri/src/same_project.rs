//! Whether a folder is one that a tab works in.

use std::fs;
use std::path::{Path, PathBuf};

use dogear_core::model::{Project, State, Tab};
use dogear_core::path_key;

use crate::claude::canonical;

/// The ways a folder is written: as it is, and with links and mapped drives resolved.
fn keys(folder: &str, there: bool) -> Vec<String> {
    let mut keys = vec![path_key(folder)];
    if there {
        keys.push(canonical(Path::new(folder)));
    }
    keys
}

fn inside(folder: &str, parent: &str) -> bool {
    folder
        .strip_prefix(parent.trim_end_matches('\\'))
        .is_some_and(|rest| rest.is_empty() || rest.starts_with('\\'))
}

/// The project whose folder holds this one; the innermost, when one project is in another.
fn project_of<'a>(state: &'a State, keys: &[String]) -> Option<&'a Project> {
    let holding = state.projects.iter().filter_map(|project| {
        let root = path_key(&project.path);
        let holds = keys.iter().any(|key| inside(key, &root));
        holds.then_some((root.len(), project))
    });
    holding.max_by_key(|(length, _)| *length).map(|(_, p)| p)
}

/// The Git folder shared by all worktrees of the repository that `folder` is in.
fn repository(folder: &Path) -> Option<PathBuf> {
    let git = folder
        .ancestors()
        .map(|dir| dir.join(".git"))
        .find(|git| git.exists())?;
    if git.is_dir() {
        return git.canonicalize().ok();
    }
    let pointer = fs::read_to_string(&git).ok()?;
    let own = git
        .parent()?
        .join(pointer.trim().strip_prefix("gitdir:")?.trim());
    let common = fs::read_to_string(own.join("commondir")).ok()?;
    own.join(common.trim()).canonicalize().ok()
}

/// Whether `folder`, which exists, is the tab's: its working folder under any name, in its
/// project, or, outside every project, above or below its folder or in the same repository.
pub fn belongs(state: &State, tab: &Tab, folder: &str, there: impl Fn(&str) -> bool) -> bool {
    let tab_there = there(&tab.cwd);
    let theirs = keys(folder, true);
    let own = keys(&tab.cwd, tab_there);
    if theirs.iter().any(|key| own.contains(key)) {
        return true;
    }
    if let Some(project) = project_of(state, &theirs) {
        return project.tabs.iter().any(|t| t.id == tab.id)
            || project_of(state, &own).is_some_and(|p| p.id == project.id);
    }
    let nested = |a: &String, b: &String| inside(a, b) || inside(b, a);
    theirs.iter().any(|a| own.iter().any(|b| nested(a, b)))
        || tab_there
            && repository(Path::new(folder))
                .is_some_and(|one| repository(Path::new(&tab.cwd)) == Some(one))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;
    use uuid::Uuid;

    fn text(path: &Path) -> String {
        path.to_string_lossy().into_owned()
    }

    fn project(path: &Path, tabs: &[Uuid]) -> Project {
        Project {
            id: Uuid::new_v4(),
            path: text(path),
            tabs: tabs
                .iter()
                .map(|&id| Tab {
                    id,
                    cwd: text(path),
                    ..Tab::default()
                })
                .collect(),
            ..Project::default()
        }
    }

    #[test]
    fn a_folder_of_the_tab_by_any_name() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let root = PathBuf::from(text(&root).trim_start_matches(r"\\?\"));
        let folder = |name: &str| {
            let path = root.join(name);
            fs::create_dir_all(&path).unwrap();
            path
        };
        let (mine, other) = (folder("mine"), folder("other"));
        let (sub, inner) = (folder(r"mine\sub"), folder(r"mine\inner"));
        let loose = folder("loose");
        let link = root.join("link");
        let made = Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .args([&link, &mine])
            .output()
            .unwrap();
        assert!(made.status.success());

        let id = Uuid::new_v4();
        let mut state = State {
            projects: vec![project(&mine, &[id]), project(&other, &[Uuid::new_v4()])],
            ..State::default()
        };
        state.projects.push(project(&inner, &[Uuid::new_v4()]));
        let at = |cwd: &Path| Tab {
            id,
            cwd: text(cwd),
            ..Tab::default()
        };
        let is =
            |cwd: &Path, theirs: &str| belongs(&state, &at(cwd), theirs, |f| Path::new(f).is_dir());
        assert!(is(&mine, &text(&mine).to_uppercase()));
        assert!(is(&mine, &text(&link)));
        assert!(is(&link, &text(&mine)));
        assert!(is(&mine, &text(&sub)));
        assert!(is(&sub, &text(&mine)));
        assert!(!is(&mine, &text(&other)));
        assert!(!is(&mine, &text(&inner)), "a project inside the tab's");
        assert!(!is(&mine, &text(&loose)));
        assert!(!is(&link, &text(&other)));
        // A tab opened outside its project.
        assert!(is(&loose, &text(&mine)));
        assert!(is(&loose, &text(&loose)));
        assert!(!is(&loose, &text(&other)));
        // The folder of the tab is gone.
        assert!(!is(&root.join("gone"), &text(&other)));
    }

    #[test]
    fn a_worktree_is_of_the_repository_unless_it_is_a_project_itself() {
        let dir = tempfile::tempdir().unwrap();
        let folder = |name: &str| {
            let path = dir.path().join(name);
            fs::create_dir_all(&path).unwrap();
            path
        };
        let repo = folder("repo");
        let common = folder(r"repo\.git");
        let tree = folder("tree");
        let own = folder(r"repo\.git\worktrees\tree");
        fs::write(own.join("commondir"), "../..\n").unwrap();
        let pointer = text(&own).replace('\\', "/");
        fs::write(tree.join(".git"), format!("gitdir: {pointer}\n")).unwrap();
        folder(r"apart\.git");
        assert_eq!(repository(&tree), common.canonicalize().ok());

        let id = Uuid::new_v4();
        let mut state = State {
            projects: vec![project(&repo, &[id])],
            ..State::default()
        };
        let tab = state.projects[0].tabs[0].clone();
        let is = |state: &State, folder: &Path| belongs(state, &tab, &text(folder), |_| true);
        assert!(is(&state, &tree));
        assert!(!is(&state, &dir.path().join("apart")));
        state.projects.push(project(&tree, &[Uuid::new_v4()]));
        assert!(!is(&state, &tree));
    }
}

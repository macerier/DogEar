use dogear_core::model::{Panels, State, WindowState};
use dogear_core::{path_key, RegistryError, Snapshot};
use uuid::Uuid;

fn three_projects() -> (State, [Uuid; 3]) {
    let mut state = State::default();
    let ids = [r"C:\a", r"C:\b", r"C:\c"].map(|p| state.add_project(p).unwrap());
    (state, ids)
}

fn three_tabs() -> (State, Uuid, [Uuid; 3]) {
    let mut state = State::default();
    let project = state.add_project(r"C:\a").unwrap();
    let tabs = [0; 3].map(|_| state.create_tab(project, None, "shell").unwrap());
    (state, project, tabs)
}

fn order(state: &State) -> Vec<Uuid> {
    state.projects.iter().map(|p| p.id).collect()
}

#[test]
fn add_stores_a_clean_path_and_a_folder_name() {
    let mut state = State::default();
    for (given, path, name) in [
        (r"\\?\C:/Work/.\x\..\My App\\", r"C:\Work\My App", "My App"),
        (r"d:\", r"d:\", "d:"),
        ("e:", r"e:\", "e:"),
        (r"\\srv\share\", r"\\srv\share", "share"),
        (r"\\?\UNC\srv\other\dir", r"\\srv\other\dir", "dir"),
    ] {
        let id = state.add_project(given).unwrap();
        let project = state.projects.iter().find(|p| p.id == id).unwrap();
        assert_eq!((project.path.as_str(), project.name.as_str()), (path, name));
        assert_eq!(state.active_project_id, Some(id));
    }
}

#[test]
fn add_rejects_paths_that_are_not_absolute() {
    let mut state = State::default();
    for path in ["", "  ", "work", r"..\work", r"\work", "C:work", r"\\srv"] {
        assert!(
            matches!(state.add_project(path), Err(RegistryError::InvalidPath(_))),
            "{path:?}"
        );
    }
    assert!(state.projects.is_empty());
}

#[test]
fn duplicate_path_activates_the_existing_project() {
    let mut state = State::default();
    let first = state.add_project(r"C:\Work\Șantier").unwrap();
    state.add_project(r"C:\other").unwrap();
    for other in [
        r"c:\work\șantier",
        "C:/Work/Șantier/",
        r"\\?\C:\Work\Șantier\\",
        r"C:\Work\.\tmp\..\Șantier",
    ] {
        assert_eq!(state.add_project(other).unwrap(), first, "{other}");
        assert_eq!(state.active_project_id, Some(first));
    }
    assert_eq!(state.projects.len(), 2);
    assert_ne!(path_key(r"C:\a"), path_key(r"D:\a"));
}

#[test]
fn rename_trims_and_rejects_empty() {
    let (mut state, [a, ..]) = three_projects();
    state.rename_project(a, "  New  ").unwrap();
    assert_eq!(state.projects[0].name, "New");
    assert_eq!(state.rename_project(a, "  "), Err(RegistryError::EmptyName));
    let unknown = Uuid::new_v4();
    assert_eq!(
        state.rename_project(unknown, "x"),
        Err(RegistryError::UnknownProject(unknown))
    );
}

#[test]
fn removing_the_active_project_activates_a_neighbour() {
    let (mut state, [a, b, c]) = three_projects();
    state.activate_project(b).unwrap();
    assert_eq!(state.remove_project(b).unwrap().id, b);
    assert_eq!(state.active_project_id, Some(c));
    state.remove_project(c).unwrap();
    assert_eq!(state.active_project_id, Some(a));
    state.remove_project(a).unwrap();
    assert_eq!(state.active_project_id, None);
}

#[test]
fn removing_another_project_keeps_the_active_one() {
    let (mut state, [a, _, c]) = three_projects();
    state.remove_project(a).unwrap();
    assert_eq!(state.active_project_id, Some(c));
}

#[test]
fn move_projects() {
    let (mut state, [a, b, c]) = three_projects();
    state.move_project(a, None, None).unwrap();
    assert_eq!(order(&state), [b, c, a]);
    state.move_project(a, None, Some(b)).unwrap();
    assert_eq!(order(&state), [a, b, c]);
}

#[test]
fn new_tabs_use_the_project_path_and_become_active() {
    let (mut state, [a, _, c]) = three_projects();
    let first = state.create_tab(a, None, "claude").unwrap();
    let second = state.create_tab(a, Some("custom"), "claude").unwrap();
    let project = &state.projects[0];
    assert_eq!(project.tabs[0].id, first);
    assert_eq!(project.tabs[0].profile_id, "claude");
    assert_eq!(project.tabs[1].profile_id, "custom");
    assert_eq!(project.tabs[1].cwd, r"C:\a");
    assert_eq!(project.active_tab_id, Some(second));
    assert_eq!(state.active_project_id, Some(c));
}

#[test]
fn closing_the_active_tab_prefers_the_right_neighbour() {
    let (mut state, _, [a, b, c]) = three_tabs();
    state.activate_tab(b).unwrap();
    state.close_tab(b).unwrap();
    assert_eq!(state.projects[0].active_tab_id, Some(c));
    state.close_tab(c).unwrap();
    assert_eq!(state.projects[0].active_tab_id, Some(a));
    state.close_tab(a).unwrap();
    assert_eq!(state.projects[0].active_tab_id, None);
    assert_eq!(state.close_tab(a), Err(RegistryError::UnknownTab(a)));
}

#[test]
fn closing_an_inactive_tab_keeps_the_active_one() {
    let (mut state, _, [a, _, c]) = three_tabs();
    state.close_tab(a).unwrap();
    assert_eq!(state.projects[0].active_tab_id, Some(c));
}

#[test]
fn activating_a_tab_does_not_switch_projects() {
    let (mut state, project, [a, ..]) = three_tabs();
    let other = state.add_project(r"C:\b").unwrap();
    state.activate_tab(a).unwrap();
    assert_eq!(state.projects[0].id, project);
    assert_eq!(state.projects[0].active_tab_id, Some(a));
    assert_eq!(state.active_project_id, Some(other));
}

#[test]
fn rename_and_move_tabs() {
    let (mut state, _, [a, b, c]) = three_tabs();
    state.rename_tab(a, Some(" logs ")).unwrap();
    assert_eq!(state.projects[0].tabs[0].title.as_deref(), Some("logs"));
    state.rename_tab(a, Some("  ")).unwrap();
    assert_eq!(state.projects[0].tabs[0].title, None);
    state.rename_tab(a, None).unwrap();
    state.move_tab(a, None, None).unwrap();
    let ids: Vec<Uuid> = state.projects[0].tabs.iter().map(|t| t.id).collect();
    assert_eq!(ids, [b, c, a]);
}

#[test]
fn panels_and_window_are_normalised() {
    let mut state = State::default();
    state.set_panels(Panels {
        sidebar_width: 1,
        bottom_visible: true,
        bottom_height: 99_999,
        files_height: 1,
        sections: Vec::new(),
    });
    assert_eq!(
        (state.panels.sidebar_width, state.panels.bottom_height),
        (160, 1200)
    );
    assert_eq!(state.panels.files_height, 80);
    // Wide enough for long session names, and no wider.
    state.set_panels(Panels {
        sidebar_width: 10_000,
        bottom_visible: true,
        bottom_height: 200,
        files_height: 10_000,
        sections: Vec::new(),
    });
    assert_eq!(state.panels.sidebar_width, 720);
    assert_eq!(state.panels.files_height, 1200);
    let window = WindowState {
        x: -10,
        y: 5,
        width: 800,
        height: 600,
        maximized: true,
    };
    state.set_window(Some(window.clone()));
    assert_eq!(state.window, Some(window));
    state.set_window(Some(WindowState::default()));
    assert_eq!(state.window, None);
}

#[test]
fn snapshot_matches_the_contract() {
    let (state, ..) = three_tabs();
    let snapshot = Snapshot::new(&state, 3, |path| path == r"C:\a");
    let json = serde_json::to_value(&snapshot).unwrap();
    let keys = |v: &serde_json::Value| {
        let mut keys: Vec<String> = v.as_object().unwrap().keys().cloned().collect();
        keys.sort();
        keys
    };
    assert_eq!(
        keys(&json),
        [
            "activeProjectId",
            "panels",
            "projectGroups",
            "projects",
            "revision",
            "version",
            "windows"
        ]
    );
    assert_eq!(
        keys(&json["projects"][0]),
        [
            "activeTabId",
            "groups",
            "id",
            "lastClaudeProfileId",
            "missing",
            "name",
            "panes",
            "path",
            "projectGroupId",
            "tabs"
        ]
    );
    assert_eq!(json["projects"][0]["missing"], true);
    assert_eq!(json["revision"], 3);
}

#[test]
fn panels_of_an_older_state_get_the_height_of_the_file_tree() {
    let old = r#"{"sidebarWidth":300,"bottomVisible":false,"bottomHeight":200}"#;
    let panels: Panels = serde_json::from_str(old).unwrap();
    assert_eq!((panels.sidebar_width, panels.files_height), (300, 220));
}

#[test]
fn a_tab_can_be_started_below_the_project_folder() {
    let mut state = State::default();
    let project = state.add_project("C:\\work\\app").unwrap();
    let tab = state.create_tab(project, None, "shell").unwrap();
    state.set_tab_folder(tab, "C:\\work\\app\\src").unwrap();
    assert_eq!(
        state.projects[0].tabs.last().unwrap().cwd,
        "C:\\work\\app\\src"
    );
}

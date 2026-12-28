//! Tabs that show a file: the saved form, the migration and the operations on them.

mod common;

use std::fs;

use common::file_names;
use dogear_core::model::{FileTab, State, Tab, SHELL_PROFILE_ID, STATE_VERSION};
use dogear_core::{load_state, LoadOutcome, LoadedState, RegistryError, StateStore, StoreOptions};
use uuid::Uuid;

const RELEASED: [&str; 2] = [
    include_str!("fixtures/v0.1.0-state.json"),
    include_str!("fixtures/v0.1.1-state.json"),
];

fn load(content: &str) -> (tempfile::TempDir, LoadedState) {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("state.json"), content).unwrap();
    let loaded = load_state(dir.path());
    (dir, loaded)
}

fn contains(now: &serde_json::Value, old: &serde_json::Value, at: &str) {
    use serde_json::Value;
    match old {
        Value::Object(map) => {
            for (key, value) in map.iter().filter(|(key, _)| *key != "version") {
                contains(&now[key], value, &format!("{at}.{key}"));
            }
        }
        Value::Array(items) => {
            assert_eq!(now.as_array().map(Vec::len), Some(items.len()), "{at}");
            for (i, value) in items.iter().enumerate() {
                contains(&now[i], value, &format!("{at}[{i}]"));
            }
        }
        _ => assert_eq!(now, old, "{at}"),
    }
}

#[test]
fn released_states_are_read_without_loss_and_copied_before_the_first_write() {
    assert_eq!(STATE_VERSION, 3);
    for content in RELEASED {
        let (dir, loaded) = load(content);
        assert_eq!(loaded.outcome, LoadOutcome::Ok);
        assert!(loaded.saving_enabled && !loaded.repaired, "{content}");
        assert!(loaded.notices.is_empty(), "{:?}", loaded.notices);
        let old: serde_json::Value = serde_json::from_str(content).unwrap();
        contains(&serde_json::to_value(&loaded.state).unwrap(), &old, "state");
        assert!(loaded.state.projects[0]
            .tabs
            .iter()
            .all(|t| t.file.is_none()));
        assert_eq!(
            fs::read_to_string(dir.path().join("state.v2.json")).unwrap(),
            content
        );
        assert_eq!(file_names(dir.path()), ["state.json", "state.v2.json"]);

        let store = StateStore::new(dir.path(), loaded, StoreOptions::default(), |_| {});
        store
            .mutate(
                |_| false,
                |s| {
                    s.panels.sidebar_width = 300;
                    Ok::<_, ()>(())
                },
            )
            .unwrap();
        store.flush().unwrap();
        let written = fs::read_to_string(dir.path().join("state.json")).unwrap();
        assert!(written.contains("\"version\": 3") && written.contains("\"file\": null"));
        assert_eq!(
            fs::read_to_string(dir.path().join("state.v2.json")).unwrap(),
            content
        );
    }
}

fn with_tabs(tabs: &str) -> String {
    format!(
        r#"{{"version":3,"projects":[{{"id":"bbbbbbbb-0000-4000-8000-000000000001","name":"a","path":"C:\\a","tabs":[{tabs}]}}]}}"#
    )
}

fn tab_json(n: u32, file: &str) -> String {
    format!(
        r#"{{"id":"bbbbbbbb-0000-4000-8000-0000000000{n:02}","profileId":"shell","cwd":"C:\\a","title":"t{n}","file":{file}}}"#
    )
}

#[test]
fn an_unknown_or_broken_file_field_loses_no_tab() {
    for broken in [
        "7",
        "\"x\"",
        "[]",
        "{}",
        r#"{"path":5}"#,
        r#"{"path":"relative.txt"}"#,
        r#"{"kind":"diff","left":"a"}"#,
    ] {
        let good = tab_json(
            1,
            r#"{"path":"C:\\a\\x.rs","line":4,"column":2,"topLine":1}"#,
        );
        let content = with_tabs(&[good, tab_json(2, broken), tab_json(3, "null")].join(","));
        let (dir, loaded) = load(&content);
        assert_eq!(loaded.outcome, LoadOutcome::Ok, "{broken}");
        let tabs = &loaded.state.projects[0].tabs;
        assert_eq!(tabs.len(), 3, "{broken}");
        assert_eq!(tabs[0].file.as_ref().unwrap().line, 4);
        assert!(
            tabs[1].file.is_none() && tabs[1].title.as_deref() == Some("t2"),
            "{broken}"
        );
        // What could not be understood is kept.
        assert!(loaded.repaired, "{broken}");
        let names = file_names(dir.path());
        assert!(
            names.iter().any(|n| n.starts_with("state.repaired-")),
            "{names:?}"
        );
    }
}

#[test]
fn a_broken_view_keeps_the_file() {
    let file = r#"{"path":"C:\\a\\x.rs","line":-1,"column":"b","extra":true}"#;
    let (_dir, loaded) = load(&with_tabs(&tab_json(1, file)));
    let found = loaded.state.projects[0].tabs[0].file.clone().unwrap();
    assert_eq!(found, file_tab(r"C:\a\x.rs"));
}

#[test]
fn a_file_tab_holds_nothing_of_a_terminal() {
    let tab = r#"{"id":"bbbbbbbb-0000-4000-8000-000000000001","profileId":"claude","cwd":"","claudeSessionId":"cccccccc-0000-4000-8000-000000000001","sessionTitle":"s","hadConversation":true,"file":{"path":"C:\\a\\sub\\x.rs"}}"#;
    let (_dir, loaded) = load(&with_tabs(tab));
    let tab = &loaded.state.projects[0].tabs[0];
    assert_eq!(
        (tab.profile_id.as_str(), tab.cwd.as_str()),
        (SHELL_PROFILE_ID, r"C:\a\sub")
    );
    assert!(
        tab.claude_session_id.is_none() && tab.session_title.is_none() && !tab.had_conversation
    );
}

fn file_tab(path: &str) -> FileTab {
    FileTab {
        path: path.into(),
        line: 0,
        column: 0,
        top_line: 0,
    }
}

/// Two projects, each with a terminal tab.
fn two_projects() -> (State, Uuid, Uuid) {
    let mut state = State::default();
    let a = state.add_project(r"C:\a").unwrap();
    let b = state.add_project(r"C:\b").unwrap();
    for project in [a, b] {
        state.create_tab(project, None, SHELL_PROFILE_ID).unwrap();
    }
    (state, a, b)
}

fn open(state: &mut State, project: Uuid, path: &str) -> Uuid {
    state
        .open_file(project, path, None, Uuid::new_v4())
        .unwrap()
}

fn tab(state: &State, id: Uuid) -> &Tab {
    let mut tabs = state.projects.iter().flat_map(|p| &p.tabs);
    tabs.find(|t| t.id == id).unwrap()
}

#[test]
fn a_file_opens_as_the_active_tab_in_its_group() {
    let (mut state, a, _) = two_projects();
    let first = state.projects[0].tabs[0].id;
    let group = state.create_group(a, "g", None, &[first]).unwrap();
    state.create_tab(a, None, SHELL_PROFILE_ID).unwrap();
    let id = Uuid::new_v4();
    let opened = state
        .open_file(a, "C:/a/src/main.rs", Some(group), id)
        .unwrap();
    assert_eq!(opened, id);
    let project = &state.projects[0];
    assert_eq!(project.tabs[1].id, id);
    assert_eq!(project.active_tab_id, Some(id));
    assert_eq!(state.active_project_id, Some(a));
    let tab = tab(&state, id);
    assert_eq!(tab.file, Some(file_tab(r"C:\a\src\main.rs")));
    assert_eq!(
        (tab.cwd.as_str(), tab.profile_id.as_str()),
        (r"C:\a\src", SHELL_PROFILE_ID)
    );
    assert_eq!(tab.group_id, Some(group));
}

#[test]
fn a_path_open_in_another_project_activates_that_tab() {
    let (mut state, a, b) = two_projects();
    let id = open(&mut state, a, r"C:\a\Notes.txt");
    state.activate_tab(state.projects[0].tabs[0].id).unwrap();
    state.activate_project(b).unwrap();
    let again = state
        .open_file(b, "c:/A/notes.TXT", None, Uuid::new_v4())
        .unwrap();
    assert_eq!(again, id);
    assert_eq!(state.active_project_id, Some(a));
    assert_eq!(state.projects[0].active_tab_id, Some(id));
    assert_eq!(state.projects[1].tabs.len(), 1);
}

#[test]
fn a_file_that_cannot_be_opened_changes_nothing() {
    let (mut state, a, _) = two_projects();
    let taken = state.projects[0].tabs[0].id;
    let before = state.clone();
    let nowhere = Uuid::new_v4();
    assert_eq!(
        state.open_file(nowhere, r"C:\a\x", None, Uuid::new_v4()),
        Err(RegistryError::UnknownProject(nowhere))
    );
    assert_eq!(
        state.open_file(a, r"C:\a\x", Some(nowhere), Uuid::new_v4()),
        Err(RegistryError::UnknownGroup(nowhere))
    );
    assert_eq!(
        state.open_file(a, r"C:\a\x", None, taken),
        Err(RegistryError::TabExists(taken))
    );
    assert!(matches!(
        state.open_file(a, "x.txt", None, Uuid::new_v4()),
        Err(RegistryError::InvalidPath(_))
    ));
    assert_eq!(state, before);
}

#[test]
fn the_view_is_kept_for_file_tabs_only() {
    let (mut state, a, _) = two_projects();
    let id = open(&mut state, a, r"C:\a\x");
    state.set_file_view(id, 9, 3, 5).unwrap();
    let file = tab(&state, id).file.clone().unwrap();
    assert_eq!((file.line, file.column, file.top_line), (9, 3, 5));
    let terminal = state.projects[0].tabs[0].id;
    assert_eq!(
        state.set_file_view(terminal, 1, 1, 1),
        Err(RegistryError::NotAFileTab(terminal))
    );
}

#[test]
fn a_renamed_folder_moves_what_is_under_it_and_nothing_else() {
    let (mut state, a, b) = two_projects();
    let inside = open(&mut state, a, r"C:\a\Src\deep\x.rs");
    let elsewhere = open(&mut state, b, r"C:\a\src\y.rs");
    let beside = open(&mut state, a, r"C:\a\src2\z.rs");
    let longer = open(&mut state, a, r"C:\a\src.rs");
    state.rename_files("c:/a/src", r"C:\a\lib").unwrap();
    let path = |state: &State, id| tab(state, id).file.clone().unwrap().path;
    assert_eq!(path(&state, inside), r"C:\a\lib\deep\x.rs");
    assert_eq!(tab(&state, inside).cwd, r"C:\a\lib\deep");
    assert_eq!(path(&state, elsewhere), r"C:\a\lib\y.rs");
    assert_eq!(path(&state, beside), r"C:\a\src2\z.rs");
    assert_eq!(path(&state, longer), r"C:\a\src.rs");
    // A file itself, and only the case of it.
    state.rename_files(r"C:\a\src.rs", r"C:\a\SRC.rs").unwrap();
    assert_eq!(path(&state, longer), r"C:\a\SRC.rs");
    assert!(state.rename_files("src", r"C:\a\lib").is_err());
}

#[test]
fn terminal_and_file_tabs_are_told_apart() {
    let (mut state, a, _) = two_projects();
    let id = open(&mut state, a, r"C:\a\x");
    assert_eq!(state.file_tabs().map(|t| t.id).collect::<Vec<_>>(), [id]);
    assert_eq!(state.terminal_tabs().count(), 2);
    assert!(state.terminal_tabs().all(|t| t.id != id));
}

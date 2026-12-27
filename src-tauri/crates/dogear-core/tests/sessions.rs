use dogear_core::model::State;
use dogear_core::{RegistryError, Snapshot};
use uuid::Uuid;

const SESSION: &str = "0f8fad5b-d9cb-469f-a165-70867728950e";
const OTHER: &str = "7c9e6679-7425-40de-944b-e07fc1f90ae7";

fn two_projects() -> (State, Uuid, Uuid) {
    let mut state = State::default();
    let a = state.add_project(r"C:\a").unwrap();
    let b = state.add_project(r"C:\b").unwrap();
    (state, a, b)
}

#[test]
fn open_session_creates_an_active_tab() {
    let (mut state, a, _) = two_projects();
    state.create_tab(a, None, "shell").unwrap();
    let tab = state.open_session(a, "claude", SESSION).unwrap();

    assert_eq!(state.active_project_id, Some(a));
    let project = &state.projects[0];
    assert_eq!(project.active_tab_id, Some(tab));
    assert_eq!(project.last_claude_profile_id.as_deref(), Some("claude"));
    let tab = &project.tabs[1];
    assert_eq!(tab.profile_id, "claude");
    assert_eq!(tab.cwd, r"C:\a");
    assert_eq!(tab.claude_session_id.as_deref(), Some(SESSION));
    assert_eq!(
        (tab.session_title.as_deref(), tab.had_conversation),
        (None, false)
    );
}

#[test]
fn open_session_goes_to_the_tab_that_has_it() {
    let (mut state, a, b) = two_projects();
    let tab = state.open_session(a, "claude", SESSION).unwrap();
    state.create_tab(a, None, "shell").unwrap();
    state.activate_project(b).unwrap();

    let found = state
        .open_session(b, "other", &SESSION.to_uppercase())
        .unwrap();
    assert_eq!(found, tab);
    assert_eq!(state.active_project_id, Some(a));
    assert_eq!(state.projects[0].active_tab_id, Some(tab));
    assert_eq!(state.projects[0].tabs.len(), 2);
    assert!(state.projects[1].tabs.is_empty());
    assert_eq!(state.projects[1].last_claude_profile_id, None);
}

#[test]
fn unknown_ids_change_nothing() {
    let (mut state, a, _) = two_projects();
    state.open_session(a, "claude", SESSION).unwrap();
    let before = state.clone();
    let none = Uuid::new_v4();
    let unknown = Err(RegistryError::UnknownProject(none));
    assert_eq!(state.open_session(none, "claude", SESSION), unknown);
    assert_eq!(
        state.record_claude_profile(none, "claude"),
        Err(RegistryError::UnknownProject(none))
    );
    assert_eq!(
        state.set_tab_session(none, None, None, false),
        Err(RegistryError::UnknownTab(none))
    );
    assert_eq!(state, before);
}

#[test]
fn record_claude_profile_remembers_the_latest() {
    let (mut state, a, _) = two_projects();
    state.record_claude_profile(a, "one").unwrap();
    state.record_claude_profile(a, "two").unwrap();
    assert_eq!(
        state.projects[0].last_claude_profile_id.as_deref(),
        Some("two")
    );
}

#[test]
fn set_tab_session_reports_changes() {
    let (mut state, a, _) = two_projects();
    let tab = state.create_tab(a, Some("claude"), "shell").unwrap();
    let mut set = |id: Option<&str>, title: Option<&str>, had| {
        let changed = state
            .set_tab_session(tab, id.map(String::from), title.map(String::from), had)
            .unwrap();
        let tab = &state.projects[0].tabs[0];
        (
            changed,
            tab.claude_session_id.clone(),
            tab.session_title.clone(),
            tab.had_conversation,
        )
    };
    let owned = |s: &str| Some(s.to_string());

    assert_eq!(set(None, None, false), (false, None, None, false));
    assert_eq!(
        set(Some(SESSION), None, false),
        (true, owned(SESSION), None, false)
    );
    assert_eq!(
        set(Some(SESSION), Some(" Fix "), true),
        (true, owned(SESSION), owned("Fix"), true)
    );
    assert_eq!(
        set(Some(SESSION), Some("Fix"), true),
        (false, owned(SESSION), owned("Fix"), true)
    );
    assert_eq!(
        set(Some(OTHER), Some(" "), false),
        (true, owned(OTHER), None, false)
    );
    assert_eq!(set(None, Some("stale"), true), (true, None, None, false));
}

#[test]
fn old_state_loads_unchanged_and_the_new_fields_reach_the_snapshot() {
    let dir = tempfile::tempdir().unwrap();
    let project = Uuid::new_v4();
    let tab = Uuid::new_v4();
    let content = serde_json::json!({
        "version": 1,
        "activeProjectId": project,
        "projects": [{
            "id": project, "name": "a", "path": r"C:\a", "activeTabId": tab,
            "tabs": [{ "id": tab, "profileId": "shell", "cwd": r"C:\a" }]
        }]
    });
    std::fs::write(dir.path().join("state.json"), content.to_string()).unwrap();
    let loaded = dogear_core::load_state(dir.path());
    assert!(!loaded.repaired && loaded.notices.is_empty());
    let mut state = loaded.state;
    assert_eq!(state.projects[0].last_claude_profile_id, None);

    state.record_claude_profile(project, "claude").unwrap();
    state
        .set_tab_session(tab, Some(SESSION.into()), Some("T".into()), true)
        .unwrap();
    let json = serde_json::to_value(Snapshot::new(&state, 1, |_| false)).unwrap();
    let project = &json["projects"][0];
    assert_eq!(project["lastClaudeProfileId"], "claude");
    assert_eq!(project["tabs"][0]["sessionTitle"], "T");
    assert_eq!(project["tabs"][0]["hadConversation"], true);
}

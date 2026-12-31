mod common;

use std::fs;

use common::*;
use dogear_core::model::{GroupPatch, State, SHELL_PROFILE_ID};
use dogear_core::{load_state, LoadOutcome, LoadedState, RegistryError, Snapshot};
use serde_json::{json, Value};
use uuid::Uuid;

/// A state with a project for each letter; a capital before it names its group.
fn state(spec: &str) -> State {
    let mut state = State::default();
    for word in spec.split_whitespace() {
        let (group, name) = word.split_at(word.len() - 1);
        let group = (!group.is_empty()).then(|| {
            let found = state.project_groups.iter().find(|g| g.name == group);
            match found.map(|g| g.id) {
                Some(id) => id,
                None => state.create_project_group(group, None, &[]).unwrap(),
            }
        });
        state.add_project_in(&format!(r"C:\{name}"), group).unwrap();
    }
    state
}

fn shown(state: &State) -> String {
    let words: Vec<String> = state
        .projects
        .iter()
        .map(|p| {
            let group = state
                .project_groups
                .iter()
                .find(|g| Some(g.id) == p.project_group_id);
            group.map_or(String::new(), |g| g.name.clone()) + &p.name
        })
        .collect();
    words.join(" ")
}

fn project(state: &State, name: &str) -> Uuid {
    state.projects.iter().find(|p| p.name == name).unwrap().id
}

fn group(state: &State, name: &str) -> Uuid {
    let groups = &state.project_groups;
    groups.iter().find(|g| g.name == name).unwrap().id
}

#[test]
fn a_new_project_goes_to_the_end_of_its_group() {
    let mut s = state("Ga Gb c");
    let g = group(&s, "G");
    s.add_project_in(r"C:\d", Some(g)).unwrap();
    assert_eq!(shown(&s), "Ga Gb Gd c");
    s.add_project(r"C:\e").unwrap();
    assert_eq!(shown(&s), "Ga Gb Gd c e");
    // A folder already listed is only activated.
    let id = s.add_project_in(r"C:\c", Some(g)).unwrap();
    assert_eq!(s.active_project_id, Some(id));
    assert_eq!(shown(&s), "Ga Gb Gd c e");
    let before = s.clone();
    let unknown = Uuid::new_v4();
    assert_eq!(
        s.add_project_in(r"C:\f", Some(unknown)),
        Err(RegistryError::UnknownProjectGroup(unknown))
    );
    assert_eq!(s, before);
}

#[test]
fn a_project_moves_as_a_tab_does() {
    // What is moved, into which group, before what, and the result.
    for (name, into, before, result) in [
        ("a", None, None, "Gb Gc d a"),
        ("d", None, Some("a"), "d a Gb Gc"),
        // Outside a group, a place inside one means before all of it.
        ("d", None, Some("c"), "a d Gb Gc"),
        ("a", Some("G"), None, "Gb Gc Ga d"),
        ("a", Some("G"), Some("c"), "Gb Ga Gc d"),
        ("a", Some("G"), Some("d"), "Gb Gc Ga d"),
        ("b", Some("G"), Some("b"), "a Gb Gc d"),
        ("b", None, Some("b"), "a b Gc d"),
    ] {
        let mut s = state("a Gb Gc d");
        let into = into.map(|g| group(&s, g));
        let before = before.map(|p| project(&s, p));
        s.move_project(project(&s, name), into, before).unwrap();
        assert_eq!(shown(&s), result, "{name} {before:?}");
    }
}

#[test]
fn groups_are_made_moved_and_deleted_around_their_projects() {
    let mut s = state("a b c d");
    let ids = [project(&s, "d"), project(&s, "b")];
    let g = s
        .create_project_group(" G ", Some(" #112233 "), &ids)
        .unwrap();
    assert_eq!(shown(&s), "a Gb Gd c");
    assert_eq!(s.project_groups[0].color.as_deref(), Some("#112233"));
    let patch: GroupPatch =
        serde_json::from_value(json!({"name": "H", "color": null, "collapsed": true})).unwrap();
    s.update_project_group(g, patch).unwrap();
    assert_eq!(shown(&s), "a Hb Hd c");
    assert!(s.project_groups[0].collapsed && s.project_groups[0].color.is_none());
    s.move_project_group(g, None).unwrap();
    assert_eq!(shown(&s), "a c Hb Hd");
    s.move_project_group(g, Some(project(&s, "a"))).unwrap();
    assert_eq!(shown(&s), "Hb Hd a c");
    // Before one of its own projects it stays.
    s.move_project_group(g, Some(project(&s, "d"))).unwrap();
    assert_eq!(shown(&s), "Hb Hd a c");
    s.delete_project_group(g).unwrap();
    assert_eq!(shown(&s), "b d a c");
    assert!(s.project_groups.is_empty());
}

#[test]
fn a_group_stays_when_its_last_project_leaves() {
    let mut s = state("Ga Hb");
    s.remove_project(project(&s, "a")).unwrap();
    s.move_project(project(&s, "b"), None, None).unwrap();
    assert_eq!(s.project_groups.len(), 2);
    assert_eq!(shown(&s), "b");
}

#[test]
fn a_refused_operation_changes_nothing() {
    let mut s = state("Ga b");
    let (a, g, no) = (project(&s, "a"), group(&s, "G"), Uuid::new_v4());
    let before = s.clone();
    assert_eq!(
        s.move_project(no, None, None),
        Err(RegistryError::UnknownProject(no))
    );
    assert!(s.move_project(a, Some(no), None).is_err());
    assert!(s.move_project(a, None, Some(no)).is_err());
    assert!(s.create_project_group(" ", None, &[a]).is_err());
    assert!(s.create_project_group("x", None, &[a, no]).is_err());
    let blank = serde_json::from_value(json!({"name": " "})).unwrap();
    assert_eq!(
        s.update_project_group(g, blank),
        Err(RegistryError::EmptyName)
    );
    assert!(s.delete_project_group(no).is_err());
    assert!(s.move_project_group(no, None).is_err());
    assert!(s.move_project_group(g, Some(no)).is_err());
    assert_eq!(s, before);
}

#[test]
fn the_snapshot_has_the_groups() {
    let s = state("Ga b");
    let sent = serde_json::to_value(Snapshot::new(&s, 1, |_| false)).unwrap();
    assert_eq!(sent["projectGroups"][0]["name"], "G");
    assert_eq!(
        sent["projects"][0]["projectGroupId"],
        sent["projectGroups"][0]["id"]
    );
    assert_eq!(sent["projects"][1]["projectGroupId"], Value::Null);
    let empty = serde_json::to_value(State::default()).unwrap();
    assert_eq!(empty["projectGroups"], json!([]));
}

fn load(content: &Value) -> (tempfile::TempDir, LoadedState) {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("state.json"), content.to_string()).unwrap();
    let loaded = load_state(dir.path());
    (dir, loaded)
}

/// As 0.3.0 wrote it: no groups of projects, no sections.
fn released(state: &State) -> Value {
    let mut file = serde_json::to_value(state).unwrap();
    file.as_object_mut().unwrap().remove("projectGroups");
    file["panels"].as_object_mut().unwrap().remove("sections");
    for project in file["projects"].as_array_mut().unwrap() {
        project.as_object_mut().unwrap().remove("projectGroupId");
    }
    file
}

#[test]
fn a_file_of_the_last_release_is_not_a_corrected_one_and_is_copied() {
    let mut s = state("a b");
    s.create_tab(project(&s, "a"), None, SHELL_PROFILE_ID)
        .unwrap();
    s.panels.files_height = 300;
    s.panels.sections.clear();
    let file = released(&s);
    let (dir, loaded) = load(&file);
    assert_eq!(loaded.outcome, LoadOutcome::Ok);
    assert!(loaded.saving_enabled && !loaded.repaired && !loaded.converted);
    assert!(loaded.notices.is_empty(), "{:?}", loaded.notices);
    assert_eq!(loaded.state.panels.files_height, 300);
    assert_eq!(loaded.state.panels.sections[2].height, 300);
    assert_eq!(file_names(dir.path()), ["state.json", "state.v3.json"]);
    let copy = fs::read_to_string(dir.path().join("state.v3.json")).unwrap();
    assert_eq!(copy, file.to_string());
}

#[test]
fn a_copy_left_by_an_earlier_version_stays() {
    let dir = tempfile::tempdir().unwrap();
    let file = released(&state("a")).to_string();
    fs::write(dir.path().join("state.json"), &file).unwrap();
    fs::write(dir.path().join("state.v3.json"), "older").unwrap();
    let loaded = load_state(dir.path());
    assert!(loaded.saving_enabled && loaded.notices.is_empty());
    let names = file_names(dir.path());
    assert_eq!(names.len(), 3, "{names:?}");
    assert_eq!(
        fs::read_to_string(dir.path().join("state.v3.json")).unwrap(),
        "older"
    );
    let own = names.iter().find(|n| n.starts_with("state.v3-")).unwrap();
    assert_eq!(fs::read_to_string(dir.path().join(own)).unwrap(), file);
}

#[test]
fn what_is_written_is_read_back_without_a_copy() {
    let mut s = state("Ga Gb c");
    s.create_project_group("Empty", None, &[]).unwrap();
    let (dir, loaded) = load(&serde_json::to_value(&s).unwrap());
    assert!(!loaded.repaired, "{:?}", loaded.notices);
    assert_eq!(loaded.state, s);
    assert_eq!(file_names(dir.path()), ["state.json"]);
}

/// Loads, expects a repair with the original kept, and that what is written needs none.
fn repaired(file: &Value) -> State {
    let (dir, loaded) = load(file);
    assert_eq!(loaded.outcome, LoadOutcome::Ok, "{file}");
    assert!(loaded.saving_enabled && loaded.repaired, "{file}");
    let names = file_names(dir.path());
    assert!(
        names.iter().any(|n| n.starts_with("state.repaired-")),
        "{names:?}"
    );
    let (_dir, again) = load(&serde_json::to_value(&loaded.state).unwrap());
    assert!(!again.repaired, "{file}");
    assert_eq!(again.state, loaded.state);
    loaded.state
}

#[test]
fn groups_that_cannot_be_read_do_not_spoil_the_file() {
    let good = serde_json::to_value(state("Ga b")).unwrap();
    for list in [json!(5), json!("x"), json!(null), json!({}), json!([7])] {
        let mut file = good.clone();
        file["projectGroups"] = list;
        let state = repaired(&file);
        assert_eq!(shown(&state), "a b");
        assert!(state.project_groups.is_empty());
    }
    for field in [json!(5), json!("x"), json!([]), json!(Uuid::new_v4())] {
        let mut file = good.clone();
        file["projects"][1]["projectGroupId"] = field;
        assert_eq!(shown(&repaired(&file)), "Ga b");
    }
    let mut file = good.clone();
    file["projectGroups"]
        .as_array_mut()
        .unwrap()
        .push(json!({"name": 3}));
    assert_eq!(shown(&repaired(&file)), "Ga b");
}

#[test]
fn projects_of_a_group_come_together_and_ids_are_not_shared() {
    let mut s = state("Ga b c");
    s.projects[2].project_group_id = Some(group(&s, "G"));
    let tab = s
        .create_tab(project(&s, "b"), None, SHELL_PROFILE_ID)
        .unwrap();
    let of_tabs = s.create_group(project(&s, "b"), "t", None, &[tab]).unwrap();
    assert_eq!(
        shown(&repaired(&serde_json::to_value(&s).unwrap())),
        "Ga Gc b"
    );

    let mut copied = s.project_groups[0].clone();
    copied.name = " ".into();
    s.project_groups.push(copied);
    // The same id as a group of tabs, which keeps it.
    let g = group(&s, "G");
    s.project_groups[0].id = of_tabs;
    s.project_groups[1].id = of_tabs;
    for p in &mut s.projects {
        if p.project_group_id == Some(g) {
            p.project_group_id = Some(of_tabs);
        }
    }
    let read = repaired(&serde_json::to_value(&s).unwrap());
    assert_eq!(shown(&read), "Ga Gc b");
    assert_eq!(read.project_groups[1].name, "Project group");
    assert_eq!(read.projects[2].groups[0].id, of_tabs);
    let ids: Vec<Uuid> = read.project_groups.iter().map(|g| g.id).collect();
    assert!(!ids.contains(&of_tabs) && ids[0] != ids[1]);
}

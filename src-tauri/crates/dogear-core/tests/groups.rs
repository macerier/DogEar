use dogear_core::model::{Group, GroupPatch, Project, State, Tab};
use dogear_core::RegistryError;
use uuid::Uuid;

/// A state with one project holding a tab for each letter; a capital says the
/// tab is in the group of that letter, as in `a Gb Gc d`.
fn state(spec: &str) -> State {
    let mut groups: Vec<Group> = Vec::new();
    let tabs = spec
        .split_whitespace()
        .map(|word| {
            let (group, name) = word.split_at(word.len() - 1);
            let group_id =
                (!group.is_empty()).then(|| match groups.iter().find(|g| g.name == group) {
                    Some(g) => g.id,
                    None => {
                        groups.push(Group {
                            name: group.into(),
                            ..Group::default()
                        });
                        groups.last().unwrap().id
                    }
                });
            Tab {
                title: Some(name.into()),
                group_id,
                ..Tab::default()
            }
        })
        .collect::<Vec<_>>();
    let project = Project {
        name: "p".into(),
        path: r"C:\p".into(),
        active_tab_id: tabs.first().map(|t| t.id),
        tabs,
        groups,
        ..Project::default()
    };
    State {
        active_project_id: Some(project.id),
        projects: vec![project],
        ..State::default()
    }
}

fn shown(state: &State) -> String {
    let project = &state.projects[0];
    let group = |id: Option<Uuid>| {
        id.map_or(String::new(), |id| {
            project
                .groups
                .iter()
                .find(|g| g.id == id)
                .unwrap()
                .name
                .clone()
        })
    };
    let words: Vec<String> = project
        .tabs
        .iter()
        .map(|t| group(t.group_id) + t.title.as_deref().unwrap_or("+"))
        .collect();
    words.join(" ")
}

fn tab(state: &State, name: &str) -> Uuid {
    let tabs = &state.projects[0].tabs;
    tabs.iter()
        .find(|t| t.title.as_deref() == Some(name))
        .unwrap()
        .id
}

fn group(state: &State, name: &str) -> Uuid {
    let groups = &state.projects[0].groups;
    groups.iter().find(|g| g.name == name).unwrap().id
}

fn active(state: &State) -> String {
    let project = &state.projects[0];
    let id = project.active_tab_id;
    let tab = project.tabs.iter().find(|t| Some(t.id) == id);
    tab.and_then(|t| t.title.clone()).unwrap_or_default()
}

#[test]
fn a_new_group_gathers_its_tabs_where_the_first_one_is() {
    let mut s = state("a b c d e");
    let ids = [tab(&s, "d"), tab(&s, "b")];
    let project = s.projects[0].id;
    s.create_group(project, " G ", Some("#112233"), &ids)
        .unwrap();
    assert_eq!(shown(&s), "a Gb Gd c e");
    assert_eq!(s.projects[0].groups[0].color.as_deref(), Some("#112233"));

    // Taken from the middle of another group, the block follows that group.
    let mut s = state("Ax Ay Az w");
    let project = s.projects[0].id;
    let ids = [tab(&s, "y"), tab(&s, "w")];
    s.create_group(project, "B", None, &ids).unwrap();
    assert_eq!(shown(&s), "Ax Az By Bw");

    s.create_group(project, "Empty", None, &[]).unwrap();
    assert_eq!(s.projects[0].groups.len(), 3);
    assert_eq!(
        s.create_group(project, "  ", None, &[]),
        Err(RegistryError::EmptyName)
    );
    let stranger = Uuid::new_v4();
    assert_eq!(
        s.create_group(project, "C", None, &[stranger]),
        Err(RegistryError::UnknownTab(stranger))
    );
}

#[test]
fn only_the_given_fields_of_a_group_change() {
    let mut s = state("Ga");
    let id = group(&s, "G");
    let patch = |json: &str| serde_json::from_str::<GroupPatch>(json).unwrap();
    s.update_group(id, patch(r##"{"color":"#abcdef","collapsed":true}"##))
        .unwrap();
    s.update_group(id, patch(r#"{"name":" H "}"#)).unwrap();
    let g = s.projects[0].groups[0].clone();
    assert_eq!((g.name.as_str(), g.collapsed), ("H", true));
    assert_eq!(g.color.as_deref(), Some("#abcdef"));
    s.update_group(id, patch(r#"{"color":null}"#)).unwrap();
    assert_eq!(s.projects[0].groups[0].color, None);
    assert_eq!(
        s.update_group(id, patch(r#"{"name":""}"#)),
        Err(RegistryError::EmptyName)
    );
}

#[test]
fn deleting_a_group_keeps_its_tabs_and_closing_it_does_not() {
    let mut s = state("a Gb Gc d");
    s.delete_group(group(&s, "G")).unwrap();
    assert_eq!(shown(&s), "a b c d");
    assert!(s.projects[0].groups.is_empty());

    let mut s = state("a Gb Gc d");
    s.activate_tab(tab(&s, "b")).unwrap();
    let ids = [tab(&s, "b"), tab(&s, "c")];
    let g = group(&s, "G");
    for shown_before in [&ids[..1], &[ids[0], ids[1], tab(&s, "d")]] {
        let refused = s.close_group(g, shown_before).unwrap_err();
        assert_eq!(refused, RegistryError::GroupChanged);
    }
    assert_eq!(shown(&s), "a Gb Gc d");
    // In any order.
    assert_eq!(s.close_group(g, &[ids[1], ids[0]]).unwrap(), ids);
    assert_eq!(shown(&s), "a d");
    assert!(s.projects[0].groups.is_empty());
    assert_eq!(active(&s), "d");
}

#[test]
fn a_group_stays_when_its_last_tab_is_gone() {
    let mut s = state("Ga b");
    s.close_tab(tab(&s, "a")).unwrap();
    assert_eq!(s.projects[0].groups.len(), 1);
}

#[test]
fn a_group_moves_as_a_block() {
    let start = "a Gb Gc d He Hf";
    let cases = [
        (Some("a"), "Gb Gc a d He Hf"),
        (Some("f"), "a d Gb Gc He Hf"),
        (Some("c"), "a Gb Gc d He Hf"),
        (None, "a d He Hf Gb Gc"),
    ];
    for (before, expected) in cases {
        let mut s = state(start);
        let before = before.map(|name| tab(&s, name));
        s.move_group(group(&s, "G"), before).unwrap();
        assert_eq!(shown(&s), expected);
    }
}

#[test]
fn a_tab_moves_into_out_of_and_between_groups() {
    let start = "a Gb Gc d He";
    let cases: [(&str, Option<&str>, Option<&str>, &str); 9] = [
        ("a", Some("G"), Some("c"), "Gb Ga Gc d He"),
        ("a", Some("G"), None, "Gb Gc Ga d He"),
        // A tab outside the group says nothing about the place in it.
        ("a", Some("G"), Some("d"), "Gb Gc Ga d He"),
        ("e", Some("G"), Some("b"), "a Ge Gb Gc d"),
        ("b", None, None, "a Gc d He b"),
        ("d", None, Some("c"), "a d Gb Gc He"),
        ("c", None, Some("a"), "c a Gb d He"),
        ("c", None, Some("c"), "a Gb c d He"),
        ("a", None, Some("e"), "Gb Gc d a He"),
    ];
    for (name, into, before, expected) in cases {
        let mut s = state(start);
        let into = into.map(|g| group(&s, g));
        let before = before.map(|t| tab(&s, t));
        s.move_tab(tab(&s, name), into, before).unwrap();
        assert_eq!(shown(&s), expected, "{name} {into:?} {before:?}");
    }
}

#[test]
fn a_new_tab_goes_to_the_end_of_its_group() {
    let mut s = state("Ga Gb c");
    let project = s.projects[0].id;
    let id = s
        .create_tab_in(project, None, "shell", Some(group(&s, "G")))
        .unwrap();
    assert_eq!(shown(&s), "Ga Gb G+ c");
    assert_eq!(s.projects[0].active_tab_id, Some(id));
    s.create_tab(project, None, "shell").unwrap();
    assert_eq!(shown(&s), "Ga Gb G+ c +");
    let stranger = Uuid::new_v4();
    assert_eq!(
        s.create_tab_in(project, None, "shell", Some(stranger)),
        Err(RegistryError::UnknownGroup(stranger))
    );
}

#[test]
fn a_group_of_another_project_is_not_a_target() {
    let mut s = state("Ga");
    let other = s.add_project(r"C:\other").unwrap();
    let tab = s.create_tab(other, None, "shell").unwrap();
    let g = group(&s, "G");
    assert_eq!(
        s.move_tab(tab, Some(g), None),
        Err(RegistryError::UnknownGroup(g))
    );
    let before = s.projects[0].tabs[0].id;
    assert_eq!(
        s.move_tab(tab, None, Some(before)),
        Err(RegistryError::UnknownTab(before))
    );
    assert_eq!(
        s.create_group(other, "B", None, &[before]),
        Err(RegistryError::UnknownTab(before))
    );
}

#[test]
fn several_tabs_close_at_once() {
    let mut s = state("a b c d e");
    s.activate_tab(tab(&s, "c")).unwrap();
    let ids = [tab(&s, "c"), tab(&s, "d"), tab(&s, "a")];
    s.close_tabs(&ids).unwrap();
    assert_eq!((shown(&s).as_str(), active(&s).as_str()), ("b e", "e"));
    s.activate_tab(tab(&s, "e")).unwrap();
    s.close_tabs(&[tab(&s, "e")]).unwrap();
    assert_eq!(active(&s), "b");
    let stranger = Uuid::new_v4();
    let ids = [tab(&s, "b"), stranger];
    assert_eq!(s.close_tabs(&ids), Err(RegistryError::UnknownTab(stranger)));
}

#[test]
fn loading_restores_the_invariants_of_groups() {
    use dogear_core::{load_state, LoadOutcome};
    let mut s = state("Ga b Gc He");
    s.projects[0].tabs[3].group_id = Some(Uuid::new_v4());
    let copy = s.projects[0].clone();
    s.projects.push(copy);
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(
        dir.path().join("state.json"),
        serde_json::to_vec(&s).unwrap(),
    )
    .unwrap();
    let loaded = load_state(dir.path());
    assert_eq!(loaded.outcome, LoadOutcome::Ok);
    assert!(loaded.repaired);
    assert_eq!(shown(&loaded.state), "Ga Gc b e");
    // The copied project got groups of its own.
    let [first, second] = &loaded.state.projects[..] else {
        panic!("both are kept");
    };
    assert_ne!(first.groups[0].id, second.groups[0].id);
    assert_eq!(second.tabs[0].group_id, Some(second.groups[0].id));
}

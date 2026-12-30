//! Panes and secondary windows: the registry operations and the saved form.

mod common;

use std::collections::HashSet;
use std::fs;

use common::file_names;
use dogear_core::model::{State, WindowState, SHELL_PROFILE_ID, STATE_VERSION};
use dogear_core::{
    load_state, AreaId, LoadOutcome, LoadedState, OpenAt, PaneError, PaneNode, RegistryError, Side,
    Snapshot, StateStore, StoreOptions, WindowTarget,
};
use uuid::Uuid;

const RELEASED: &str = include_str!("fixtures/v0.2.0-state.json");

fn bounds() -> WindowState {
    WindowState {
        x: 1,
        y: 2,
        width: 800,
        height: 600,
        maximized: false,
    }
}

fn project(tabs: usize) -> (State, Uuid, Vec<Uuid>) {
    let mut state = State::default();
    let id = state.add_project(r"C:\a").unwrap();
    let tabs = (0..tabs)
        .map(|_| state.create_tab(id, None, SHELL_PROFILE_ID).unwrap())
        .collect();
    (state, id, tabs)
}

fn leaf(tab: Uuid) -> PaneNode {
    PaneNode::Leaf { tab }
}

fn shown(panes: &Option<PaneNode>) -> Vec<Uuid> {
    panes.as_ref().map(PaneNode::tabs).unwrap_or_default()
}

#[test]
fn a_tab_of_a_window_is_activated_there() {
    let (mut state, p, t) = project(3);
    let other = state.add_project(r"C:\b").unwrap();
    let b = state.create_tab(other, None, SHELL_PROFILE_ID).unwrap();
    let window = state
        .move_to_window(t[0], WindowTarget::New(bounds()))
        .unwrap();
    state
        .move_to_window(b, WindowTarget::Window(window))
        .unwrap();
    assert_eq!(state.window_of(b), Some(window));
    assert_eq!(state.windows[0].active_tab_id, Some(b));
    assert_eq!(state.projects[0].active_tab_id, Some(t[2]));
    state.activate_project(p).unwrap();
    state.activate_tab(t[0]).unwrap();
    assert_eq!(state.windows[0].active_tab_id, Some(t[0]));
    assert_eq!(state.projects[0].active_tab_id, Some(t[2]));
    assert_eq!(state.active_project_id, Some(p));
}

#[test]
fn opening_what_a_window_shows_leaves_the_main_window() {
    let (mut state, p, t) = project(2);
    state
        .set_tab_session(t[0], Some("abc".into()), None, true)
        .unwrap();
    let file = state.open_file(p, r"C:\a\x", None, Uuid::new_v4()).unwrap();
    state
        .move_to_window(t[0], WindowTarget::New(bounds()))
        .unwrap();
    let window = state.window_of(t[0]).unwrap();
    state
        .move_to_window(file, WindowTarget::Window(window))
        .unwrap();
    let other = state.add_project(r"C:\b").unwrap();
    assert_eq!(state.open_session(other, "claude", "ABC"), Ok(t[0]));
    assert_eq!(state.windows[0].active_tab_id, Some(t[0]));
    assert_eq!(state.active_project_id, Some(other));
    let again = state.open_file(other, r"c:\A\x", None, Uuid::new_v4());
    assert_eq!(again, Ok(file));
    assert_eq!(state.windows[0].active_tab_id, Some(file));
    assert_eq!(state.active_project_id, Some(other));
    assert_eq!(state.projects[0].active_tab_id, Some(t[1]));
}

#[test]
fn a_project_with_every_tab_in_windows_keeps_an_active_tab() {
    let (mut state, p, t) = project(2);
    for tab in &t {
        state
            .move_to_window(*tab, WindowTarget::New(bounds()))
            .unwrap();
        assert!(state.projects[0].active_tab_id.is_some());
    }
    assert_eq!(state.windows.len(), 2);
    let snapshot = Snapshot::new(&state, 1, |_| false);
    assert_eq!(snapshot.projects[0].active_tab_id, None);
    assert_eq!(snapshot.windows, state.windows);
    // A new tab is all the main area has.
    let new = state.create_tab(p, None, SHELL_PROFILE_ID).unwrap();
    assert_eq!(state.projects[0].active_tab_id, Some(new));
    state.close_tab(new).unwrap();
    let stored = state.projects[0].active_tab_id;
    assert!(t.iter().any(|t| Some(*t) == stored), "{stored:?}");
    state.move_to_main(t[1]).unwrap();
    assert_eq!(state.projects[0].active_tab_id, Some(t[1]));
    assert_eq!(state.windows.len(), 1);
    let snapshot = Snapshot::new(&state, 2, |_| false);
    assert_eq!(snapshot.projects[0].active_tab_id, Some(t[1]));
}

#[test]
fn closing_a_window_closes_no_tab_and_keeps_what_is_shown() {
    let (mut state, _, t) = project(4);
    state.split_pane(t[3], Side::Right, t[2]).unwrap();
    let before = state.projects[0].panes.clone();
    let window = state
        .move_to_window(t[0], WindowTarget::New(bounds()))
        .unwrap();
    state
        .move_to_window(t[1], WindowTarget::Window(window))
        .unwrap();
    state.split_pane(t[1], Side::Down, t[0]).unwrap();
    state.close_window(window).unwrap();
    assert!(state.windows.is_empty());
    assert_eq!(state.projects[0].tabs.len(), 4);
    assert_eq!(state.projects[0].panes, before);
    assert_eq!(state.projects[0].active_tab_id, Some(t[2]));
}

#[test]
fn closed_tabs_leave_their_panes_and_windows() {
    let (mut state, p, t) = project(5);
    state.split_pane(t[4], Side::Right, t[3]).unwrap();
    let window = state
        .move_to_window(t[0], WindowTarget::New(bounds()))
        .unwrap();
    state
        .move_to_window(t[1], WindowTarget::Window(window))
        .unwrap();
    state.split_pane(t[1], Side::Left, t[0]).unwrap();
    // Both panes of the main area go; the one hidden tab takes the place of one.
    state.close_tabs(&[t[3], t[4], t[1]]).unwrap();
    assert_eq!(state.projects[0].panes, None);
    assert_eq!(state.projects[0].active_tab_id, Some(t[2]));
    assert_eq!(state.windows[0].tabs, [t[0]]);
    assert_eq!(state.windows[0].panes, None);
    assert_eq!(state.windows[0].active_tab_id, Some(t[0]));
    let removed = state.remove_project(p).unwrap();
    assert_eq!(removed.tabs.len(), 2);
    assert!(state.windows.is_empty());
}

#[test]
fn a_group_is_closed_with_its_tabs_in_windows() {
    let (mut state, p, t) = project(3);
    let group = state.create_group(p, "g", None, &[t[0], t[1]]).unwrap();
    state
        .move_to_window(t[1], WindowTarget::New(bounds()))
        .unwrap();
    assert_eq!(
        state.close_group(group, &[t[0], t[1]]),
        Ok(vec![t[0], t[1]])
    );
    assert!(state.windows.is_empty() && state.projects[0].groups.is_empty());
}

#[test]
fn a_refused_operation_changes_nothing() {
    let (mut state, _, t) = project(3);
    let window = state
        .move_to_window(t[0], WindowTarget::New(bounds()))
        .unwrap();
    let before = state.clone();
    let none = Uuid::new_v4();
    let pane = |error| Err(RegistryError::Pane(error));
    assert_eq!(state.place_tab(t[1], t[2]), pane(PaneError::NotShown(t[1])));
    assert_eq!(state.close_pane(t[2]), pane(PaneError::OnlyPane));
    assert_eq!(
        state.resize_panes(AreaId::Window(window), &[], &[1.0]),
        pane(PaneError::BadPath)
    );
    assert_eq!(state.close_pane(none), Err(RegistryError::UnknownTab(none)));
    let unknown = Err(RegistryError::UnknownWindow(none));
    assert_eq!(state.close_window(none), unknown);
    assert_eq!(state.set_window_bounds(none, bounds()), unknown);
    assert_eq!(
        state.move_to_window(t[1], WindowTarget::Window(none)),
        Err(RegistryError::UnknownWindow(none))
    );
    assert_eq!(state, before);
    state
        .set_window_bounds(window, WindowState::default())
        .unwrap();
    assert_eq!(state.windows[0].bounds, bounds());
}

/// Two projects and a window: `a` has the tabs `t`, the window shows `t[0]` and one of `b`.
fn spread() -> (State, [Uuid; 2], Vec<Uuid>, Uuid, Uuid) {
    let (mut state, a, t) = project(4);
    let b = state.add_project(r"C:\b").unwrap();
    let other = state.create_tab(b, None, SHELL_PROFILE_ID).unwrap();
    let window = state
        .move_to_window(t[0], WindowTarget::New(bounds()))
        .unwrap();
    state
        .move_to_window(other, WindowTarget::Window(window))
        .unwrap();
    state.activate_project(a).unwrap();
    (state, [a, b], t, other, window)
}

#[test]
fn a_tab_of_another_area_joins_that_of_the_target() {
    let (mut state, _, t, other, window) = spread();
    // Main to window: its pane in the main area shows the next hidden tab.
    state.split_pane(other, Side::Right, t[3]).unwrap();
    assert_eq!(state.windows[0].tabs, [t[0], other, t[3]]);
    assert_eq!(shown(&state.windows[0].panes), [other, t[3]]);
    assert_eq!(state.windows[0].active_tab_id, Some(t[3]));
    assert_eq!(state.projects[0].active_tab_id, Some(t[2]));
    // Window to main: what was in the pane stays in the main area, hidden.
    state.place_tab(t[2], t[3]).unwrap();
    assert_eq!(state.windows[0].tabs, [t[0], other]);
    // Its pane in the window shows the hidden tab there.
    assert_eq!(shown(&state.windows[0].panes), [other, t[0]]);
    assert_eq!(state.windows[0].active_tab_id, Some(t[0]));
    assert_eq!(state.projects[0].panes, None);
    assert_eq!(state.projects[0].active_tab_id, Some(t[3]));
    assert_eq!(state.window_of(t[2]), None);
    // A window that empties goes away.
    let second = state
        .move_to_window(t[2], WindowTarget::New(bounds()))
        .unwrap();
    state.place_tab(other, t[2]).unwrap();
    assert_eq!(state.windows.len(), 1);
    assert_eq!(state.windows[0].id, window);
    assert_ne!(window, second);
    assert_eq!(state.window_of(t[2]), Some(window));
    assert_eq!(shown(&state.windows[0].panes), [t[2], t[0]]);
    assert_eq!(state.windows[0].active_tab_id, Some(t[2]));
}

#[test]
fn the_tabs_of_a_window_have_an_order_of_their_own() {
    let (mut state, _, t, other, window) = spread();
    state
        .move_to_window(t[1], WindowTarget::Window(window))
        .unwrap();
    state.split_pane(t[1], Side::Right, other).unwrap();
    let before = state.clone();
    for (tab, to, order) in [
        (t[1], Some(t[0]), [t[1], t[0], other]),
        (t[1], None, [t[0], other, t[1]]),
        (t[0], Some(t[1]), [other, t[0], t[1]]),
        (t[0], Some(t[0]), [other, t[0], t[1]]),
        (t[1], None, [other, t[0], t[1]]),
    ] {
        state.move_in_window(tab, to).unwrap();
        assert_eq!(state.windows[0].tabs, order);
    }
    // Nothing else moves: not the project, nor what the window shows.
    assert_eq!(state.projects, before.projects);
    assert_eq!(state.windows[0].panes, before.windows[0].panes);
    assert_eq!(state.windows[0].active_tab_id, Some(other));
    let now = state.clone();
    for (tab, to, wrong) in [(t[2], None, t[2]), (t[0], Some(t[2]), t[2])] {
        let refused = Err(RegistryError::NotInWindow(wrong));
        assert_eq!(state.move_in_window(tab, to), refused);
    }
    assert_eq!(state, now);
}

#[test]
fn a_refused_move_between_areas_changes_nothing() {
    let (mut state, _, t, other, _) = spread();
    let before = state.clone();
    let foreign = Err(RegistryError::OtherProject(other));
    assert_eq!(state.split_pane(t[3], Side::Right, other), foreign);
    assert_eq!(state.place_tab(t[3], other), foreign);
    // The target is hidden: the tab has not left its area.
    let hidden = Err(RegistryError::Pane(PaneError::NotShown(t[1])));
    assert_eq!(state.place_tab(t[1], t[0]), hidden);
    assert_eq!(state.split_pane(t[1], Side::Up, t[0]), hidden);
    assert_eq!(state, before);
}

#[test]
fn a_new_tab_opens_where_asked() {
    let (mut state, [a, b], t, _, window) = spread();
    let new = |state: &mut State, project, at| {
        state.create_tab_at(project, None, SHELL_PROFILE_ID, None, at)
    };
    let beside = OpenAt::Split {
        target: t[3],
        side: Side::Right,
    };
    let split = new(&mut state, a, beside).unwrap();
    assert_eq!(shown(&state.projects[0].panes), [t[3], split]);
    assert_eq!(state.projects[0].active_tab_id, Some(split));
    let there = new(&mut state, a, OpenAt::Pane(t[3])).unwrap();
    assert_eq!(shown(&state.projects[0].panes), [there, split]);
    assert_eq!(state.projects[0].active_tab_id, Some(there));
    let main = state.projects[0].panes.clone();
    // Any project goes into a window, by name or by a tab in it.
    state.activate_project(b).unwrap();
    let joined = new(&mut state, a, OpenAt::Window(window)).unwrap();
    assert_eq!(state.windows[0].active_tab_id, Some(joined));
    let pane = new(&mut state, b, OpenAt::Pane(joined)).unwrap();
    assert_eq!(state.window_of(pane), Some(window));
    assert_eq!(state.windows[0].active_tab_id, Some(pane));
    assert_eq!(state.projects[0].panes, main);
    assert_eq!(state.projects[0].active_tab_id, Some(there));
    assert_eq!(state.active_project_id, Some(b));
    // A project whose first tab goes to a window still has an active one.
    let c = state.add_project(r"C:\c").unwrap();
    let only = new(&mut state, c, OpenAt::Window(window)).unwrap();
    assert_eq!(state.projects[2].active_tab_id, Some(only));
}

#[test]
fn a_new_file_opens_where_asked_and_an_open_one_where_it_is() {
    let (mut state, [a, b], t, _, window) = spread();
    state.activate_project(b).unwrap();
    let file = state
        .open_file_at(a, r"C:\a\x", None, Uuid::new_v4(), OpenAt::Window(window))
        .unwrap();
    assert_eq!(state.window_of(file), Some(window));
    assert_eq!(state.active_project_id, Some(b));
    let beside = OpenAt::Split {
        target: t[3],
        side: Side::Down,
    };
    let again = state.open_file_at(a, r"C:\a\x", None, Uuid::new_v4(), beside);
    assert_eq!(again, Ok(file));
    assert_eq!(state.projects[0].panes, None);
    let second = state
        .open_file_at(a, r"C:\a\y", None, Uuid::new_v4(), beside)
        .unwrap();
    assert_eq!(shown(&state.projects[0].panes), [t[3], second]);
    assert_eq!(state.active_project_id, Some(a));
}

#[test]
fn a_tab_that_cannot_be_shown_there_is_not_opened() {
    let (mut state, [a, b], t, _, _) = spread();
    let before = state.clone();
    let none = Uuid::new_v4();
    for (project, at, error) in [
        (b, OpenAt::Pane(t[3]), None),
        (
            a,
            OpenAt::Pane(t[1]),
            Some(PaneError::NotShown(t[1]).into()),
        ),
        (a, OpenAt::Pane(none), Some(RegistryError::UnknownTab(none))),
        (
            a,
            OpenAt::Window(none),
            Some(RegistryError::UnknownWindow(none)),
        ),
    ] {
        let id = Uuid::new_v4();
        let found = state.open_file_at(project, r"C:\z", None, id, at);
        assert_eq!(
            found,
            Err(error.clone().unwrap_or(RegistryError::OtherProject(id)))
        );
        let made = state.create_tab_at(project, None, SHELL_PROFILE_ID, None, at);
        match error {
            Some(error) => assert_eq!(made, Err(error)),
            None => assert!(matches!(made, Err(RegistryError::OtherProject(_)))),
        }
    }
    assert_eq!(state, before);
}

#[test]
fn the_place_of_a_new_tab_is_named_as_the_page_sends_it() {
    let id = Uuid::from_u128(1);
    let split = format!(r#"{{"split":{{"target":"{id}","side":"left"}}}}"#);
    for (json, at) in [
        (r#""active""#.to_string(), OpenAt::Active),
        (format!(r#"{{"pane":"{id}"}}"#), OpenAt::Pane(id)),
        (format!(r#"{{"window":"{id}"}}"#), OpenAt::Window(id)),
        (
            split,
            OpenAt::Split {
                target: id,
                side: Side::Left,
            },
        ),
    ] {
        assert_eq!(serde_json::from_str::<OpenAt>(&json).unwrap(), at, "{json}");
    }
}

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
            for (key, value) in map {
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

fn save_a_change(dir: &std::path::Path, loaded: LoadedState) {
    let store = StateStore::new(dir, loaded, StoreOptions::default(), |_| {});
    store
        .mutate(
            |_| false,
            |s| {
                s.panels.sidebar_width += 1;
                Ok::<_, ()>(())
            },
        )
        .unwrap();
    store.flush().unwrap();
}

#[test]
fn a_state_without_windows_is_copied_before_it_is_saved_over() {
    assert_eq!(STATE_VERSION, 3);
    let (dir, loaded) = load(RELEASED);
    assert_eq!(loaded.outcome, LoadOutcome::Ok);
    assert!(loaded.saving_enabled && !loaded.repaired && !loaded.converted);
    assert!(loaded.notices.is_empty(), "{:?}", loaded.notices);
    assert!(loaded.state.windows.is_empty());
    assert!(loaded.state.projects.iter().all(|p| p.panes.is_none()));
    let old: serde_json::Value = serde_json::from_str(RELEASED).unwrap();
    contains(&serde_json::to_value(&loaded.state).unwrap(), &old, "state");
    assert_eq!(file_names(dir.path()), ["state.json", "state.v3.json"]);
    let copy = || fs::read(dir.path().join("state.v3.json")).unwrap();
    assert_eq!(copy(), RELEASED.as_bytes());
    save_a_change(dir.path(), loaded);
    let written = fs::read_to_string(dir.path().join("state.json")).unwrap();
    assert!(written.contains("\"windows\": []") && written.contains("\"panes\": null"));
    // The file has the key now.
    load_state(dir.path());
    assert_eq!(file_names(dir.path()), ["state.json", "state.v3.json"]);
    assert_eq!(copy(), RELEASED.as_bytes());
}

#[test]
fn a_state_without_windows_that_cannot_be_copied_is_not_replaced() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("state.json"), RELEASED).unwrap();
    fs::create_dir(dir.path().join("state.v3.json")).unwrap();
    let loaded = load_state(dir.path());
    assert!(!loaded.saving_enabled);
    assert_eq!(loaded.notices[0].code, "state_backup_failed");
}

#[test]
fn a_new_install_makes_no_copy() {
    let dir = tempfile::tempdir().unwrap();
    let mut loaded = load_state(dir.path());
    loaded.state.add_project(r"C:\a").unwrap();
    save_a_change(dir.path(), loaded);
    load_state(dir.path());
    assert_eq!(file_names(dir.path()), ["state.json"]);
}

#[test]
fn panes_and_windows_are_read_as_they_were_written() {
    let (mut state, _, t) = project(5);
    state.split_pane(t[4], Side::Right, t[3]).unwrap();
    state.split_pane(t[3], Side::Down, t[2]).unwrap();
    let window = state
        .move_to_window(t[0], WindowTarget::New(bounds()))
        .unwrap();
    state
        .move_to_window(t[1], WindowTarget::Window(window))
        .unwrap();
    state.split_pane(t[1], Side::Up, t[0]).unwrap();
    let (_dir, loaded) = load(&serde_json::to_string(&state).unwrap());
    assert!(!loaded.repaired, "{:?}", loaded.notices);
    assert_eq!(loaded.state, state);
}

fn id(n: u32) -> Uuid {
    Uuid::from_u128(u128::from(n))
}

/// One project with tabs 1 to 4.
fn written(active: u32, panes: &str, windows: &str) -> String {
    let tabs: Vec<String> = (1..=4)
        .map(|n| format!(r#"{{"id":"{}","cwd":"C:\\a"}}"#, id(n)))
        .collect();
    format!(
        r#"{{"version":3,"activeProjectId":"{0}","projects":[{{"id":"{0}","name":"a","path":"C:\\a","activeTabId":"{1}","tabs":[{2}],"panes":{panes}}}],"windows":{windows}}}"#,
        id(100),
        id(active),
        tabs.join(",")
    )
}

fn pair(a: u32, b: u32) -> String {
    format!(
        r#"{{"split":"row","children":[{{"tab":"{}"}},{{"tab":"{}"}}],"sizes":[0.5,0.5]}}"#,
        id(a),
        id(b)
    )
}

fn window(n: u32, tabs: &[u32], active: u32, panes: &str) -> String {
    let tabs: Vec<String> = tabs.iter().map(|t| format!("\"{}\"", id(*t))).collect();
    format!(
        r#"{{"id":"{}","bounds":{{"x":0,"y":0,"width":500,"height":400}},"tabs":[{}],"activeTabId":"{}","panes":{panes}}}"#,
        id(n),
        tabs.join(","),
        id(active)
    )
}

/// Loads, expects a repair with a copy, and checks that what is written then needs none.
fn repaired(content: &str) -> State {
    let (dir, loaded) = load(content);
    assert_eq!(loaded.outcome, LoadOutcome::Ok, "{content}");
    assert!(loaded.saving_enabled && loaded.repaired, "{content}");
    let names = file_names(dir.path());
    assert!(
        names.iter().any(|n| n.starts_with("state.repaired-")),
        "{names:?}"
    );
    let state = loaded.state;
    let (_dir, again) = load(&serde_json::to_string(&state).unwrap());
    assert!(!again.repaired, "{content}");
    assert_eq!(again.state, state);
    state
}

#[test]
fn a_window_naming_tabs_that_are_gone_loses_them() {
    let windows = [
        window(201, &[9, 2], 9, &pair(9, 2)),
        window(202, &[8], 8, "null"),
    ];
    let state = repaired(&written(1, "null", &format!("[{}]", windows.join(","))));
    assert_eq!(state.windows.len(), 1);
    assert_eq!(state.windows[0].tabs, [id(2)]);
    assert_eq!(state.windows[0].active_tab_id, Some(id(2)));
    assert_eq!(state.windows[0].panes, None);
}

#[test]
fn a_tab_in_two_windows_stays_in_the_first() {
    let windows = [
        window(201, &[2, 2], 2, "null"),
        window(201, &[2, 3], 2, &pair(2, 3)),
    ];
    let state = repaired(&written(1, "null", &format!("[{}]", windows.join(","))));
    assert_eq!(state.windows[0].tabs, [id(2)]);
    assert_eq!(state.windows[1].tabs, [id(3)]);
    assert_eq!(state.windows[1].active_tab_id, Some(id(3)));
    assert_eq!(state.windows[1].panes, None);
    assert_ne!(state.windows[0].id, state.windows[1].id);
}

#[test]
fn a_tab_in_a_window_and_in_the_tree_of_its_project_is_in_the_window() {
    let windows = format!("[{}]", window(201, &[2], 2, "null"));
    let three = format!(
        r#"{{"split":"row","children":[{{"tab":"{}"}},{},{{"tab":"{}"}}],"sizes":[0.2,0.5,0.3]}}"#,
        id(1),
        pair(2, 3).replace("row", "column"),
        id(2)
    );
    let state = repaired(&written(2, &three, &windows));
    let project = &state.projects[0];
    assert_eq!(
        project.panes,
        Some(PaneNode::Split {
            split: dogear_core::Axis::Row,
            children: vec![leaf(id(1)), leaf(id(3))],
            sizes: vec![0.2, 0.8],
        })
    );
    assert_eq!(project.active_tab_id, Some(id(1)));
}

#[test]
fn an_active_tab_in_a_window_is_kept_only_when_the_main_area_is_empty() {
    let some = format!("[{}]", window(201, &[2], 2, "null"));
    let state = repaired(&written(2, "null", &some));
    assert_eq!(state.projects[0].active_tab_id, Some(id(1)));
    let all = format!("[{}]", window(201, &[1, 2, 3, 4], 1, "null"));
    let (_dir, loaded) = load(&written(3, "null", &all));
    assert!(!loaded.repaired);
    assert_eq!(loaded.state.projects[0].active_tab_id, Some(id(3)));
    // A tree left over from before the tabs went into the window.
    let state = repaired(&written(3, &pair(1, 2), &all));
    assert_eq!(state.projects[0].panes, None);
}

#[test]
fn inconsistent_trees_are_put_right() {
    for (panes, expected) in [
        (format!(r#"{{"tab":"{}"}}"#, id(1)), vec![]),
        (pair(9, 1), vec![]),
        (pair(3, 3), vec![]),
        (pair(3, 4), vec![id(3), id(4)]),
        (pair(1, 2).replace("0.5,0.5", "2,-1"), vec![id(1), id(2)]),
        (pair(1, 2).replace("0.5,0.5", "1"), vec![id(1), id(2)]),
    ] {
        let state = repaired(&written(1, &panes, "[]"));
        let project = &state.projects[0];
        assert_eq!(shown(&project.panes), expected, "{panes}");
        let active = project.active_tab_id.unwrap();
        assert!(expected.is_empty() || expected.contains(&active), "{panes}");
        if let Some(PaneNode::Split { sizes, .. }) = &project.panes {
            assert_eq!(sizes, &[0.5, 0.5], "{panes}");
        }
    }
}

#[test]
fn unreadable_values_lose_no_tab_and_no_other_window() {
    for broken in [
        "7",
        "\"x\"",
        "[]",
        "{}",
        r#"{"split":"diagonal","children":[]}"#,
    ] {
        let state = repaired(&written(1, broken, "[]"));
        assert_eq!(state.projects[0].panes, None, "{broken}");
        let windows = format!("[{}]", window(201, &[2], 2, broken));
        let state = repaired(&written(1, "null", &windows));
        assert_eq!(state.windows[0].tabs, [id(2)], "{broken}");
    }
    for broken in ["7", "null", "{}", r#"{"tabs":["x"]}"#] {
        let good = window(201, &[2], 2, "null");
        let state = repaired(&written(1, "null", &format!("[{broken},{good}]")));
        assert_eq!(state.windows.len(), 1, "{broken}");
        assert_eq!(state.projects[0].tabs.len(), 4);
    }
    for broken in ["7", "null", "{}"] {
        let state = repaired(&written(1, "null", broken));
        assert!(state.windows.is_empty());
    }
}

struct Random(u64);

impl Random {
    /// xorshift: the same run every time.
    fn below(&mut self, n: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % n as u64) as usize
    }

    fn of<T: Copy>(&mut self, items: &[T]) -> T {
        if items.is_empty() {
            panic!("nothing to pick from");
        }
        items[self.below(items.len())]
    }
}

fn check_tree(panes: &Option<PaneNode>, active: Option<Uuid>, area: &[Uuid], at: &str) {
    fn node(tree: &PaneNode, at: &str) {
        let PaneNode::Split {
            split,
            children,
            sizes,
        } = tree
        else {
            return;
        };
        assert!(children.len() >= 2 && children.len() == sizes.len(), "{at}");
        assert!(sizes.iter().all(|s| *s > 0.0), "{at}: {sizes:?}");
        assert!(
            (sizes.iter().sum::<f64>() - 1.0).abs() < 1e-9,
            "{at}: {sizes:?}"
        );
        for child in children {
            assert!(
                !matches!(child, PaneNode::Split { split: inner, .. } if inner == split),
                "{at}: not flat"
            );
            node(child, at);
        }
    }
    let Some(tree) = panes else { return };
    assert!(
        matches!(tree, PaneNode::Split { .. }),
        "{at}: a single leaf"
    );
    node(tree, at);
    let tabs = tree.tabs();
    let distinct: HashSet<Uuid> = tabs.iter().copied().collect();
    assert_eq!(distinct.len(), tabs.len(), "{at}: repeated");
    assert!(tabs.iter().all(|t| area.contains(t)), "{at}: foreign");
    assert!(
        active.is_some_and(|t| tabs.contains(&t)),
        "{at}: active hidden"
    );
}

fn check(state: &State, at: &str) {
    let mut placed = HashSet::new();
    let all: HashSet<Uuid> = state
        .projects
        .iter()
        .flat_map(|p| p.tabs.iter().map(|t| t.id))
        .collect();
    for window in &state.windows {
        assert!(!window.tabs.is_empty(), "{at}: empty window");
        for &tab in &window.tabs {
            assert!(all.contains(&tab) && placed.insert(tab), "{at}: {tab}");
        }
        let active = window.active_tab_id;
        assert!(active.is_some_and(|t| window.tabs.contains(&t)), "{at}");
        check_tree(&window.panes, active, &window.tabs, at);
    }
    for project in &state.projects {
        let tabs: Vec<Uuid> = project.tabs.iter().map(|t| t.id).collect();
        let main: Vec<Uuid> = tabs
            .iter()
            .copied()
            .filter(|t| !placed.contains(t))
            .collect();
        let active = project.active_tab_id;
        assert_eq!(active.is_some(), !tabs.is_empty(), "{at}");
        let among = if main.is_empty() { &tabs } else { &main };
        assert!(active.is_none_or(|t| among.contains(&t)), "{at}");
        check_tree(&project.panes, active, &main, at);
    }
}

/// One operation on things picked at random; many are refused.
fn step(state: &mut State, random: &mut Random) -> Result<(), RegistryError> {
    let projects: Vec<Uuid> = state.projects.iter().map(|p| p.id).collect();
    let tabs: Vec<Uuid> = state
        .projects
        .iter()
        .flat_map(|p| p.tabs.iter().map(|t| t.id))
        .collect();
    let windows: Vec<Uuid> = state.windows.iter().map(|w| w.id).collect();
    if projects.is_empty() || (projects.len() < 3 && random.below(20) == 0) {
        let path = format!(r"C:\p{}", random.below(1000));
        return state.add_project(&path).map(drop);
    }
    let project = random.of(&projects);
    if !tabs.is_empty() && tabs.len() < 12 && random.below(8) == 0 {
        let target = random.of(&tabs);
        let side = random.of(&[Side::Left, Side::Right, Side::Up, Side::Down]);
        let at = match random.below(4) {
            0 => OpenAt::Active,
            1 => OpenAt::Pane(target),
            2 if !windows.is_empty() => OpenAt::Window(random.of(&windows)),
            _ => OpenAt::Split { target, side },
        };
        return if random.below(2) == 0 {
            let path = format!(r"C:\f\{}", random.below(8));
            state
                .open_file_at(project, &path, None, Uuid::new_v4(), at)
                .map(drop)
        } else {
            state
                .create_tab_at(project, None, SHELL_PROFILE_ID, None, at)
                .map(drop)
        };
    }
    if tabs.is_empty() || (tabs.len() < 12 && random.below(5) == 0) {
        return match random.below(3) {
            0 => {
                let path = format!(r"C:\f\{}", random.below(8));
                state
                    .open_file(project, &path, None, Uuid::new_v4())
                    .map(drop)
            }
            1 => {
                let session = random.below(8).to_string();
                state.open_session(project, "claude", &session).map(drop)
            }
            _ => state.create_tab(project, None, SHELL_PROFILE_ID).map(drop),
        };
    }
    let tab = random.of(&tabs);
    // Mostly a second tab of the same area; another one moves there or is refused.
    let area = state.area_of(tab)?;
    let near: Vec<Uuid> = tabs
        .iter()
        .copied()
        .filter(|t| state.area_of(*t) == Ok(area))
        .collect();
    let other = if random.below(5) == 0 {
        random.of(&tabs)
    } else {
        random.of(&near)
    };
    let side = random.of(&[Side::Left, Side::Right, Side::Up, Side::Down]);
    match random.below(18) {
        0..=3 => state.split_pane(tab, side, other),
        4 => state.place_tab(tab, other),
        5 => state.close_pane(tab),
        6 => {
            let sizes: Vec<f64> = (0..2 + random.below(2))
                .map(|_| 1.0 + random.below(9) as f64)
                .collect();
            state.resize_panes(area, &[], &sizes)
        }
        7 => state.activate_tab(tab),
        8 => {
            let target = if windows.is_empty() || random.below(3) == 0 {
                WindowTarget::New(bounds())
            } else {
                WindowTarget::Window(random.of(&windows))
            };
            state.move_to_window(tab, target).map(drop)
        }
        9 => state.move_to_main(tab),
        10 if !windows.is_empty() => state.close_window(random.of(&windows)),
        11 => state.close_tab(tab),
        12 => state.close_tabs(&[tab, other]),
        13 => {
            let group = state.create_group(project, "g", None, &[])?;
            let tabs = &state.projects.iter().find(|p| p.id == project);
            match tabs.and_then(|p| p.tabs.first()).map(|t| t.id) {
                Some(first) => state.move_tab(first, Some(group), None),
                None => Ok(()),
            }
        }
        14 => {
            let group = state.projects.iter().flat_map(|p| &p.groups).next();
            let Some(group) = group.map(|g| g.id) else {
                return Ok(());
            };
            let members: Vec<Uuid> = state
                .projects
                .iter()
                .flat_map(|p| &p.tabs)
                .filter(|t| t.group_id == Some(group))
                .map(|t| t.id)
                .collect();
            state.close_group(group, &members).map(drop)
        }
        16 => {
            let before = (random.below(4) > 0).then_some(other);
            state.move_in_window(tab, before)
        }
        15 if random.below(8) == 0 => state.remove_project(project).map(drop),
        _ => state.activate_project(project),
    }
}

#[test]
fn any_run_of_operations_keeps_the_invariants() {
    for seed in [1, 0x9E37_79B9_7F4A_7C15, 12_345] {
        let mut random = Random(seed);
        let mut state = State::default();
        let mut deepest = 0;
        let mut windows = 0;
        for n in 0..4000 {
            let before = state.clone();
            let at = format!("seed {seed}, step {n}");
            if step(&mut state, &mut random).is_err() {
                assert_eq!(state, before, "{at}");
            }
            check(&state, &at);
            deepest = state
                .projects
                .iter()
                .map(|p| shown(&p.panes).len())
                .chain(state.windows.iter().map(|w| shown(&w.panes).len()))
                .fold(deepest, usize::max);
            windows = windows.max(state.windows.len());
            if n % 500 == 499 {
                let (_dir, loaded) = load(&serde_json::to_string(&state).unwrap());
                assert!(!loaded.repaired, "{at}");
            }
        }
        // The run reaches the states worth checking.
        assert!(deepest >= 4 && windows >= 2, "{deepest} {windows}");
    }
}

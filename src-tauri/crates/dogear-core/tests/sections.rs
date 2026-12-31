use std::fs;

use dogear_core::model::{Panels, SectionId, SidebarSection, State};
use dogear_core::{load_state, LoadOutcome, LoadedState};
use serde_json::{json, Value};

/// Each section as its name, `-` when collapsed, `x` when hidden, and its height.
fn shown(panels: &Panels) -> String {
    let word = |s: &SidebarSection| {
        let name = match s.id {
            SectionId::Projects => "projects",
            SectionId::Past => "past",
            SectionId::Files => "files",
        };
        let collapsed = if s.collapsed { "-" } else { "" };
        let hidden = if s.hidden { "x" } else { "" };
        format!("{name}{collapsed}{hidden}:{}", s.height)
    };
    let words: Vec<String> = panels.sections.iter().map(word).collect();
    words.join(" ")
}

fn section(id: &str, height: i64) -> Value {
    json!({"id": id, "collapsed": false, "hidden": false, "height": height})
}

fn load(panels: Value) -> LoadedState {
    let dir = tempfile::tempdir().unwrap();
    let file = json!({"version": 3, "projects": [], "projectGroups": [], "panels": panels});
    fs::write(dir.path().join("state.json"), file.to_string()).unwrap();
    load_state(dir.path())
}

fn set(sections: Value) -> Panels {
    let panels = serde_json::from_value(json!({"filesHeight": 300, "sections": sections})).unwrap();
    let mut state = State::default();
    state.set_panels(panels);
    state.panels
}

#[test]
fn the_default_sections() {
    let state = State::default();
    assert_eq!(shown(&state.panels), "projects:0 past-:220 files:220");
    let written = serde_json::to_value(&state.panels).unwrap();
    assert_eq!(written["sections"][1]["id"], "past");
}

#[test]
fn a_list_that_is_set_has_each_section_once_within_limits() {
    for (given, result) in [
        (json!([]), "projects:0 past-:220 files:300"),
        // Missing ones go before the first that follows them by default, else to the end.
        (
            json!([section("files", 90)]),
            "projects:0 past-:220 files:90",
        ),
        (json!([section("past", 90)]), "projects:0 past:90 files:300"),
        (
            json!([section("files", 400), section("projects", 7)]),
            "past-:220 files:400 projects:0",
        ),
        (
            json!([
                section("files", 1),
                section("other", 100),
                section("files", 500),
                {"id": "projects", "collapsed": true, "hidden": true, "height": 9},
                section("past", 5000),
            ]),
            "files:80 projects-:0 past:1200",
        ),
    ] {
        let panels = set(given.clone());
        assert_eq!(shown(&panels), result, "{given}");
        let files = panels.sections.iter().find(|s| s.id == SectionId::Files);
        assert_eq!(panels.files_height, files.unwrap().height, "{given}");
    }
}

#[test]
fn what_cannot_be_read_counts_as_missing_and_is_no_correction() {
    for sections in [
        json!(null),
        json!(5),
        json!("x"),
        json!({}),
        json!([1, null, {"id": "files"}, {"id": 4}]),
        json!([{"id": "past", "collapsed": "no", "hidden": false, "height": 100}]),
    ] {
        let loaded = load(json!({"filesHeight": 300, "sections": sections}));
        assert_eq!(loaded.outcome, LoadOutcome::Ok, "{sections}");
        assert!(!loaded.repaired, "{sections}");
        assert!(loaded.notices.is_empty(), "{:?}", loaded.notices);
        assert_eq!(
            shown(&loaded.state.panels),
            "projects:0 past-:220 files:300",
            "{sections}"
        );
    }
    let loaded = load(json!({"sections": [section("files", 100), section("past", 0)]}));
    assert_eq!(shown(&loaded.state.panels), "projects:0 files:100 past:80");
    assert_eq!(loaded.state.panels.files_height, 100);
    assert!(!loaded.repaired);
    let loaded = load(json!({"sections": [{"id": "files", "collapsed": false,
        "hidden": false, "height": 150.6}]}));
    assert_eq!(loaded.state.panels.files_height, 151);
}

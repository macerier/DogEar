//! The cases shared with the tests of the page: `fixtures/panes.json`.

use dogear_core::{activate, close_pane, leave, place, resize, split, PaneError, PaneNode, Side};
use serde_json::Value;
use uuid::Uuid;

const CASES: &str = include_str!("fixtures/panes.json");

/// The short names of the cases stand for ids.
fn id(name: &Value) -> Uuid {
    let name = name.as_str().expect("a tab name");
    Uuid::from_u128(u128::from(name.as_bytes()[0]))
}

fn tree(value: &Value) -> Option<PaneNode> {
    fn with_ids(value: &mut Value) {
        if let Some(tab) = value.get_mut("tab") {
            *tab = id(tab).to_string().into();
        }
        if let Some(Value::Array(children)) = value.get_mut("children") {
            children.iter_mut().for_each(with_ids);
        }
    }
    let mut value = value.clone();
    with_ids(&mut value);
    serde_json::from_value(value).expect("a tree or null")
}

fn same(a: &Option<PaneNode>, b: &Option<PaneNode>) -> bool {
    fn node(a: &PaneNode, b: &PaneNode) -> bool {
        match (a, b) {
            (
                PaneNode::Split {
                    split: a_axis,
                    children: a_children,
                    sizes: a_sizes,
                },
                PaneNode::Split {
                    split: b_axis,
                    children: b_children,
                    sizes: b_sizes,
                },
            ) => {
                a_axis == b_axis
                    && a_children.len() == b_children.len()
                    && a_children.iter().zip(b_children).all(|(a, b)| node(a, b))
                    && a_sizes.len() == b_sizes.len()
                    && a_sizes
                        .iter()
                        .zip(b_sizes)
                        .all(|(a, b)| (a - b).abs() < 1e-9)
            }
            (a, b) => a == b,
        }
    }
    match (a, b) {
        (Some(a), Some(b)) => node(a, b),
        (None, None) => true,
        _ => false,
    }
}

fn run(
    case: &Value,
    panes: &mut Option<PaneNode>,
    active: &mut Option<Uuid>,
) -> Result<(), PaneError> {
    let tabs: Vec<Uuid> = case["tabs"].as_array().unwrap().iter().map(id).collect();
    let op = &case["op"];
    match op["type"].as_str().unwrap() {
        "split" => {
            let side: Side = serde_json::from_value(op["side"].clone()).unwrap();
            split(
                panes,
                active,
                &tabs,
                id(&op["target"]),
                side,
                id(&op["tab"]),
            )
        }
        "place" => place(panes, active, &tabs, id(&op["target"]), id(&op["tab"])),
        "closePane" => close_pane(panes, active, id(&op["tab"])),
        "resize" => {
            let path: Vec<usize> = serde_json::from_value(op["path"].clone()).unwrap();
            let sizes: Vec<f64> = serde_json::from_value(op["sizes"].clone()).unwrap();
            resize(panes, &path, &sizes)
        }
        "activate" => activate(panes, active, &tabs, id(&op["tab"])),
        "leave" => {
            leave(panes, active, &tabs, &[id(&op["tab"])]);
            Ok(())
        }
        other => panic!("unknown operation: {other}"),
    }
}

#[test]
fn the_shared_cases_hold() {
    let cases: Vec<Value> = serde_json::from_str(CASES).unwrap();
    let optional = |value: &Value| (!value.is_null()).then(|| id(value));
    for case in &cases {
        let name = case["name"].as_str().unwrap();
        let (mut panes, mut active) = (tree(&case["panes"]), optional(&case["active"]));
        let before = (panes.clone(), active);
        let result = run(case, &mut panes, &mut active);
        match case["result"].get("error") {
            Some(error) => {
                assert_eq!(
                    result.map_err(|e| e.code()),
                    Err(error.as_str().unwrap()),
                    "{name}"
                );
                assert_eq!((panes, active), before, "{name}: changed");
            }
            None => {
                assert_eq!(result, Ok(()), "{name}");
                let expected = &case["result"];
                assert!(same(&panes, &tree(&expected["panes"])), "{name}: {panes:?}");
                assert_eq!(active, optional(&expected["active"]), "{name}");
            }
        }
    }
}

//! Adding and removing our entries as text edits.
//!
//! `remove` has to give back the exact bytes `add` started from, so the layout
//! says which containers were created here:
//! - a container created here has white space on both sides of its content;
//! - content put into a container that was already empty touches its closing
//!   bracket, and only the content is removed again.

use serde_json::{Map, Value};

use super::jsonc::{self, Document, Kind, Node};

pub const EXE_NAME: &str = "dogear-hook.exe";
/// The program under the old name of the application: its entries are ours to
/// replace or remove.
const OLD_EXE_NAME: &str = "organisator-hook.exe";
pub const EVENTS: [&str; 2] = ["SessionStart", "SessionEnd"];
const TIMEOUT: u64 = 5;

/// The whole command has to be a path to our program: a shell line of the user
/// may end in the same name.
pub fn is_ours(command: &str) -> bool {
    let command = command.trim_matches(['"', '\'']).replace('\\', "/");
    let path = command.strip_prefix("//?/").unwrap_or(&command);
    let (drive, path) = match path.as_bytes() {
        [letter, b':', b'/', ..] if letter.is_ascii_alphabetic() => (true, &path[2..]),
        _ => (false, path),
    };
    path.rsplit('/')
        .next()
        .is_some_and(|name| {
            [EXE_NAME, OLD_EXE_NAME]
                .iter()
                .any(|ours| name.eq_ignore_ascii_case(ours))
        })
        && !path.contains(['"', '<', '>', ':', '|', '?', '*'])
        // Windows has no names that end like this; "sh /x" or "a.exe && ./x" do.
        && path
            .split('/')
            .all(|part| matches!(part, "." | "..") || !part.ends_with([' ', '.']))
        && (drive || path.starts_with("//") || !path.contains(' '))
}

pub fn entry(command: &str) -> Value {
    serde_json::json!({"type": "command", "command": command, "args": [], "timeout": TIMEOUT})
}

/// Parses and refuses the structures that cannot be edited safely.
pub fn read(body: &str) -> Result<Document, String> {
    let document = jsonc::parse(body)?;
    let root = &document.root;
    if !root.is_object() {
        return Err("the file does not hold a JSON object".into());
    }
    let hooks: Vec<_> = root
        .children
        .iter()
        .filter(|c| c.key.as_deref() == Some("hooks"))
        .collect();
    if hooks.len() > 1 {
        return Err("\"hooks\" appears more than once".into());
    }
    if let Some(hooks) = hooks.first().map(|c| &c.value) {
        if !hooks.is_object() {
            return Err("\"hooks\" is not an object".into());
        }
        let mut names = std::collections::HashSet::new();
        for event in &hooks.children {
            let name = event.key.as_deref().unwrap_or_default();
            if !names.insert(name) {
                return Err(format!("\"hooks.{name}\" appears more than once"));
            }
            if EVENTS.contains(&name) && !event.value.is_array() {
                return Err(format!("\"hooks.{name}\" is not a list"));
            }
        }
    }
    Ok(document)
}

/// An entry of ours, by position in `hooks`.
pub struct Found<'a> {
    pub event: usize,
    pub group: usize,
    pub entry: usize,
    pub name: &'a str,
    pub matcher: Option<&'a Node>,
    pub node: &'a Node,
}

pub fn find(root: &Node) -> Vec<Found<'_>> {
    let mut found = Vec::new();
    let Some(hooks) = root.get("hooks") else {
        return found;
    };
    for (event, member) in hooks.children.iter().enumerate() {
        if !member.value.is_array() {
            continue;
        }
        for (group, item) in member.value.children.iter().enumerate() {
            let Some(list) = item.value.get("hooks").filter(|l| l.is_array()) else {
                continue;
            };
            for (entry, child) in list.children.iter().enumerate() {
                let command = child.value.get("command").and_then(Node::scalar);
                if command.and_then(Value::as_str).is_some_and(is_ours) {
                    found.push(Found {
                        event,
                        group,
                        entry,
                        name: member.key.as_deref().unwrap_or_default(),
                        matcher: item.value.get("matcher"),
                        node: &child.value,
                    });
                }
            }
        }
    }
    found
}

fn blank(text: &str) -> bool {
    !text.is_empty() && text.trim_matches([' ', '\t', '\r', '\n']).is_empty()
}

fn created_here(body: &str, node: &Node) -> bool {
    let [child] = node.children.as_slice() else {
        return false;
    };
    let end = child.comma.map_or(child.value.end, |c| c + 1);
    blank(&body[node.start + 1..child.start]) && blank(&body[end..node.end - 1])
}

fn remove_child(body: &str, document: &Document, node: &Node, index: usize) -> String {
    let child = &node.children[index];
    let end = child.value.end;
    let mut start = child.start;
    let sole = node.children.len() == 1;
    if !sole || created_here(body, node) {
        let back = body[..start]
            .trim_end_matches([' ', '\t', '\r', '\n'])
            .len();
        // The line break that ends a `//` comment has to stay.
        let ends_comment = document.line_comments.iter().any(|c| c.end == back);
        // The comma right after goes too, so look past it.
        let next = end + usize::from(child.comma == Some(end));
        if !ends_comment || body[next..].starts_with(['\r', '\n']) {
            start = back;
        }
    }
    let mut cuts = Vec::new();
    cuts.push(start..end);
    if let Some(comma) = child.comma {
        cuts.push(comma..comma + 1);
    } else if !sole && index > 0 && index + 1 == node.children.len() {
        let comma = node.children[index - 1].comma.expect("parsed with a comma");
        cuts.insert(0, comma..comma + 1);
    }
    let mut out = body.to_string();
    for cut in cuts.into_iter().rev() {
        out.replace_range(cut, "");
    }
    out
}

/// Removes our entries, and the containers that only existed to hold them.
pub fn remove(body: &str) -> Result<String, String> {
    let mut body = body.to_string();
    loop {
        let document = read(&body)?;
        // From the last one, the reverse of the order they were added in.
        let Some(found) = find(&document.root).pop() else {
            return Ok(body);
        };
        let root = &document.root;
        let hooks_index = root
            .children
            .iter()
            .position(|c| c.key.as_deref() == Some("hooks"))
            .expect("found under hooks");
        let hooks = &root.children[hooks_index].value;
        let groups = &hooks.children[found.event].value;
        let group = &groups.children[found.group].value;
        let list = group.get("hooks").expect("found in a group");
        let group_is_only_ours = list.children.len() == 1
            && group
                .children
                .iter()
                .all(|c| matches!(c.key.as_deref(), Some("hooks" | "matcher")));
        body = if !group_is_only_ours {
            remove_child(&body, &document, list, found.entry)
        } else if !created_here(&body, groups) {
            remove_child(&body, &document, groups, found.group)
        } else if !created_here(&body, hooks) {
            remove_child(&body, &document, hooks, found.event)
        } else {
            remove_child(&body, &document, root, hooks_index)
        };
    }
}

enum Json {
    Text(String),
    Number(u64),
    Array(Vec<Json>),
    Object(Vec<(&'static str, Json)>),
}

struct Style {
    eol: &'static str,
    unit: String,
    compact: bool,
}

impl Style {
    fn of(body: &str) -> Self {
        let unit = body
            .lines()
            .map(|line| &line[..line.len() - line.trim_start_matches([' ', '\t']).len()])
            .find(|indent| !indent.is_empty() && (indent.len() > 1 || *indent == "\t"))
            .unwrap_or("  ");
        let trimmed = body.trim();
        Self {
            eol: if body.contains("\r\n") { "\r\n" } else { "\n" },
            unit: unit.to_string(),
            compact: !trimmed.contains('\n') && trimmed.len() > 2,
        }
    }

    /// `key` with its value. `outer` marks a container that `remove` may take
    /// away again, which in one line needs the spaces that pretty layout has anyway.
    fn member(&self, key: Option<&str>, value: &Json, indent: &str, outer: bool) -> String {
        let value = self.render(value, indent, outer);
        match key {
            Some(key) if self.compact => format!("\"{key}\":{value}"),
            Some(key) => format!("\"{key}\": {value}"),
            None => value,
        }
    }

    fn render(&self, value: &Json, indent: &str, outer: bool) -> String {
        let inner = format!("{indent}{}", self.unit);
        let (open, close, items): (_, _, Vec<String>) = match value {
            Json::Text(text) => return Value::from(text.as_str()).to_string(),
            Json::Number(n) => return n.to_string(),
            Json::Array(items) => (
                '[',
                ']',
                items
                    .iter()
                    .map(|v| self.member(None, v, &inner, false))
                    .collect(),
            ),
            // The event lists inside a new "hooks" can be taken away as well.
            Json::Object(members) => (
                '{',
                '}',
                members
                    .iter()
                    .map(|(k, v)| self.member(Some(k), v, &inner, outer))
                    .collect(),
            ),
        };
        if items.is_empty() {
            format!("{open}{close}")
        } else if self.compact {
            let space = if outer { " " } else { "" };
            format!("{open}{space}{}{space}{close}", items.join(","))
        } else {
            let eol = self.eol;
            let items = items.join(&format!(",{eol}{inner}"));
            format!("{open}{eol}{inner}{items}{eol}{indent}{close}")
        }
    }
}

fn line_indent(body: &str, at: usize) -> &str {
    let line = &body[body[..at].rfind('\n').map_or(0, |i| i + 1)..];
    &line[..line.len() - line.trim_start_matches([' ', '\t']).len()]
}

/// Adds one member or element at the end of `node`.
fn append(
    body: &str,
    document: &Document,
    style: &Style,
    node: &Node,
    key: Option<&str>,
    value: &Json,
) -> String {
    let mut out = body.to_string();
    let Some(last) = node.children.last() else {
        let indent = line_indent(body, node.start);
        out.insert_str(node.end - 1, &style.member(key, value, indent, true));
        return out;
    };
    let indent = line_indent(body, last.start);
    let after = last.comma.map_or(last.value.end, |c| c + 1);
    // Comments on the same line stay with what they follow.
    let mut at = after;
    let mut line_comment = false;
    loop {
        let next = body.len() - body[at..].trim_start_matches([' ', '\t']).len();
        if let Some(c) = document.line_comments.iter().find(|c| c.start == next) {
            at = c.end;
            line_comment = true;
        } else if let Some(c) = document.block_comments.iter().find(|c| c.start == next) {
            at = c.end;
        } else {
            break;
        }
    }
    let own_line = body[..last.start]
        .trim_end_matches([' ', '\t'])
        .ends_with('\n');
    let separator = if style.compact {
        String::new()
    } else if own_line || line_comment {
        format!("{}{indent}", style.eol)
    } else {
        " ".to_string()
    };
    let item = format!("{separator}{}", style.member(key, value, indent, true));
    if last.comma.is_some() {
        out.insert_str(at, &format!("{item},"));
    } else if at == after {
        out.insert_str(at, &format!(",{item}"));
    } else {
        out.insert_str(at, &item);
        out.insert(last.value.end, ',');
    }
    out
}

fn group(command: &str) -> Json {
    Json::Object(vec![(
        "hooks",
        Json::Array(vec![Json::Object(vec![
            ("type", Json::Text("command".into())),
            ("command", Json::Text(command.into())),
            ("args", Json::Array(Vec::new())),
            ("timeout", Json::Number(TIMEOUT)),
        ])]),
    )])
}

/// Adds our group to both events of a body that has none of our entries.
pub fn add(body: &str, command: &str) -> Result<String, String> {
    if body.trim().is_empty() {
        let style = Style::of("");
        let events = EVENTS
            .map(|event| (event, Json::Array(vec![group(command)])))
            .into();
        let hooks = ("hooks", Json::Object(events));
        let text = style.render(&Json::Object(vec![hooks]), "", true);
        return Ok(format!("{text}{}", style.eol));
    }
    let style = Style::of(body);
    let mut body = body.to_string();
    for event in EVENTS {
        let document = read(&body)?;
        let root = &document.root;
        let list = Json::Array(vec![group(command)]);
        body = match root.get("hooks") {
            None => {
                let hooks = Json::Object(vec![(event, list)]);
                append(&body, &document, &style, root, Some("hooks"), &hooks)
            }
            Some(hooks) => match hooks.get(event) {
                None => append(&body, &document, &style, hooks, Some(event), &list),
                Some(groups) => append(&body, &document, &style, groups, None, &group(command)),
            },
        };
    }
    Ok(body)
}

/// Whether exactly the entry we would write is at both events and nowhere else.
pub fn is_current(root: &Node, command: &str) -> bool {
    let found = find(root);
    let wanted = entry(command);
    found.len() == EVENTS.len()
        && EVENTS
            .iter()
            .all(|event| found.iter().filter(|f| f.name == *event).count() == 1)
        && found.iter().all(|f| {
            f.node.to_value() == wanted
                && f.matcher
                    .is_none_or(|m| matches!(m.scalar().and_then(Value::as_str), Some("" | "*")))
        })
}

/// Comments and trailing commas out, so that another parser can check the result.
fn strip(body: &str, document: &Document) -> String {
    let mut bytes = body.as_bytes().to_vec();
    for comment in document
        .line_comments
        .iter()
        .chain(&document.block_comments)
    {
        bytes[comment.clone()].fill(b' ');
    }
    fn commas(node: &Node, bytes: &mut [u8]) {
        if let Some(comma) = node.children.last().and_then(|c| c.comma) {
            bytes[comma] = b' ';
        }
        node.children.iter().for_each(|c| commas(&c.value, bytes));
    }
    commas(&document.root, &mut bytes);
    String::from_utf8_lossy(&bytes).into_owned()
}

/// The settings without our entries and without empty hook containers.
fn without_ours(body: &str) -> Result<Value, String> {
    if body.trim().is_empty() {
        return Ok(Value::Object(Map::new()));
    }
    let document = read(body)?;
    let mut value: Value =
        serde_json::from_str(&strip(body, &document)).map_err(|e| e.to_string())?;
    let Some(root) = value.as_object_mut() else {
        return Err("not an object".into());
    };
    if let Some(hooks) = root.get_mut("hooks").and_then(Value::as_object_mut) {
        for groups in hooks.values_mut().filter_map(Value::as_array_mut) {
            groups.retain_mut(|group| {
                let Some(group) = group.as_object_mut() else {
                    return true;
                };
                let only_hooks = group.keys().all(|k| k == "hooks" || k == "matcher");
                let Some(list) = group.get_mut("hooks").and_then(Value::as_array_mut) else {
                    return true;
                };
                list.retain(|h| !h["command"].as_str().is_some_and(is_ours));
                !(list.is_empty() && only_hooks)
            });
        }
        hooks.retain(|_, v| v.as_array().is_none_or(|a| !a.is_empty()));
        if hooks.is_empty() {
            root.remove("hooks");
        }
    }
    Ok(value)
}

/// Where `rest` is: the root, "hooks", the list of an event, a group, its
/// list, or anywhere else.
const ROOT: u8 = 0;
const GROUP: u8 = 3;
const LIST: u8 = 4;
const OTHER: u8 = 5;

/// What `without_ours` compares, but as written: a `Value` forgets repeated
/// keys, order and digits.
fn rest(body: &str, node: &Node, place: u8) -> String {
    let (open, close) = match node.kind {
        Kind::Object => ('{', '}'),
        Kind::Array => ('[', ']'),
        Kind::Scalar(_) => return body[node.start..node.end].to_string(),
    };
    let mut out = String::from(open);
    let mut has_list = false;
    let mut only_empty_lists = true;
    for child in &node.children {
        let key = child.key.as_deref();
        let inside = match place {
            ROOT | GROUP if key != Some("hooks") => OTHER,
            LIST | OTHER => OTHER,
            _ => place + 1,
        };
        let command = child.value.get("command").and_then(Node::scalar);
        if place == LIST && command.and_then(Value::as_str).is_some_and(is_ours) {
            continue;
        }
        let text = rest(body, &child.value, inside);
        if place < GROUP && inside != OTHER && matches!(text.as_str(), "" | "{}" | "[]") {
            continue;
        }
        has_list |= inside == LIST;
        only_empty_lists &= key == Some("matcher") || inside == LIST && text == "[]";
        out.push_str(&format!("{key:?}:{text},"));
    }
    if place == GROUP && has_list && only_empty_lists {
        return String::new();
    }
    out.push(close);
    out
}

/// Checked on every edit before anything is written. `command` is `None` for an
/// uninstall.
pub fn verify(before: &str, after: &str, command: Option<&str>) -> Result<(), String> {
    let document = read(after)?;
    let as_written = |body: &str| -> Result<String, String> {
        match body.trim().is_empty() {
            true => Ok("{}".into()),
            false => Ok(rest(body, &read(body)?.root, ROOT)),
        }
    };
    if without_ours(before)? != without_ours(after)? || as_written(before)? != as_written(after)? {
        return Err("other settings would change".into());
    }
    let strict = |text: &str| serde_json::from_str::<IgnoredValue>(text).is_ok();
    if strict(before) && !strict(after) {
        return Err("the result would not be strict JSON".into());
    }
    match command {
        None if !find(&document.root).is_empty() => Err("our entries would remain".into()),
        Some(command) if !is_current(&document.root, command) => {
            Err("our entries would not be in place".into())
        }
        Some(_) if !before.trim().is_empty() && remove(after)? != remove(before)? => {
            Err("uninstalling would not give back the same file".into())
        }
        _ => Ok(()),
    }
}

type IgnoredValue = serde::de::IgnoredAny;

#[cfg(test)]
mod tests {
    use super::*;
    /// The places between two tokens.
    fn boundaries(text: &str) -> Vec<usize> {
        let (mut string, mut escaped, mut comment) = (false, false, false);
        let mut out = Vec::new();
        for (i, c) in text.char_indices() {
            if comment {
                comment = c != '\n';
            } else if string {
                escaped = !escaped && c == '\\';
                if c == '"' && !text[..i].ends_with('\\') {
                    string = false;
                    out.push(i + 1);
                }
            } else if c == '"' {
                string = true;
                out.push(i);
            } else if c == '/' {
                comment = text[i..].starts_with("//");
            } else if "{}[],:".contains(c) {
                out.extend([i, i + 1]);
            }
        }
        out.sort_unstable();
        out.dedup();
        out
    }

    const NOISE: [&str; 6] = [" ", "\n", "\r\n\t", "/*c*/", " // c\n", "\n  // c\n  "];

    fn bases() -> Vec<String> {
        let user = r#"{"type":"command","command":"mine"}"#;
        vec![
            "{}".into(),
            r#"{"a":1}"#.into(),
            r#"{"hooks":{}}"#.into(),
            r#"{"hooks":{"SessionStart":[]}}"#.into(),
            r#"{"hooks":{"Stop":[]},"a":[1]}"#.into(),
            format!(r#"{{"hooks":{{"SessionEnd":[{{"hooks":[{user}]}}]}}}}"#),
            "{\n  \"a\": 1,\n  \"hooks\": {\n    \"SessionStart\": [\n    ]\n  }\n}\n".into(),
        ]
    }

    #[test]
    fn comments_and_line_breaks_anywhere_survive_a_round_trip() {
        let command = "C:/s/hook/dogear-hook.exe";
        let mut cases = 0;
        for base in bases() {
            let places = boundaries(&base);
            for &first in &places {
                for noise in NOISE {
                    let mut text = base.clone();
                    text.insert_str(first, noise);
                    let mut variants = vec![text.clone()];
                    // A second one, to get combinations around the same container.
                    for &second in &boundaries(&text) {
                        let mut twice = text.clone();
                        twice.insert_str(second, " // d\n");
                        variants.push(twice);
                    }
                    // Trailing commas before every closing bracket that can take one.
                    for (i, _) in text.match_indices(['}', ']']) {
                        let before = text[..i].trim_end();
                        if !before.ends_with(['{', '[', ',', '/']) && !before.ends_with(" c") {
                            let mut comma = text.clone();
                            comma.insert(before.len(), ',');
                            variants.push(comma);
                        }
                    }
                    for variant in variants {
                        if read(&variant).is_err() {
                            continue;
                        }
                        cases += 1;
                        let fail = |e: String| -> String { panic!("{e}: {variant:?}") };
                        let installed = add(&variant, command).unwrap_or_else(fail);
                        verify(&variant, &installed, Some(command))
                            .unwrap_or_else(|e| panic!("{e}: {variant:?}\n{installed:?}"));
                        let restored = remove(&installed).unwrap_or_else(fail);
                        assert_eq!(restored, variant, "installed: {installed:?}");

                        // Edited by hand after the install: still removable.
                        let hand = if variant == text {
                            boundaries(&installed)
                        } else {
                            Vec::new()
                        };
                        for &place in &hand {
                            for noise in [" // e\n", "/*e*/", "\n"] {
                                let mut edited = installed.clone();
                                edited.insert_str(place, noise);
                                if read(&edited).is_err() {
                                    continue;
                                }
                                let left =
                                    remove(&edited).unwrap_or_else(|e| panic!("{e}: {edited:?}"));
                                verify(&edited, &left, None)
                                    .unwrap_or_else(|e| panic!("{e}: {edited:?}\n{left:?}"));
                            }
                        }
                    }
                }
            }
        }
        assert!(cases > 1000, "{cases}");
    }

    #[test]
    fn our_entry_among_the_users_is_replaced_and_removed_alone() {
        let command = "C:/s/hook/dogear-hook.exe";
        let ours = r#"{"type":"command","command":"D:/old/dogear-hook.exe"}"#;
        let user = r#"{"type":"command","command":"mine"}"#;
        let mut cases = 0;
        for lists in [
            format!(r#"[{{"matcher":"startup","hooks":[{ours},{user}]}}]"#),
            format!(r#"[{{"hooks":[{user},{ours},{user}],"matcher":"x"}},{{"hooks":[{ours}]}}]"#),
            format!(r#"[{{"note":1,"hooks":[{ours}]}},{{"hooks":[{user}]}},{{"hooks":[]}}]"#),
        ] {
            let base = format!(r#"{{"hooks":{{"Stop":{lists},"SessionStart":{lists}}},"a":1.0}}"#);
            for place in boundaries(&base) {
                for noise in NOISE {
                    let mut text = base.clone();
                    text.insert_str(place, noise);
                    cases += 1;
                    let left = remove(&text).unwrap();
                    verify(&text, &left, None).unwrap_or_else(|e| panic!("{e}: {text:?}"));
                    assert_eq!(left.matches("mine").count(), text.matches("mine").count());
                    let installed = add(&left, command).unwrap();
                    verify(&text, &installed, Some(command))
                        .unwrap_or_else(|e| panic!("{e}: {text:?}\n{installed:?}"));
                }
            }
        }
        assert!(cases > 500, "{cases}");
    }
}

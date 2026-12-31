//! The text of a transcript line that is searched, and who wrote it.

use std::borrow::Cow;

use serde::{de::IgnoredAny, Deserialize, Serialize};
use serde_json::Value;

use super::line::unicode_escape;

/// Who wrote a piece of text.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Source {
    User,
    Claude,
    Tool,
}

/// Whether a piece is a message that was typed while Claude worked, which a transcript
/// may hold twice.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Echo {
    No,
    /// Taken from the queue.
    Queued,
    /// A `user` line that says it came from the queue.
    Repeat,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Line {
    r#type: Option<Value>,
    is_meta: Option<Value>,
    is_compact_summary: Option<Value>,
    is_sidechain: Option<Value>,
    tool_use_result: Option<IgnoredAny>,
    message: Option<Value>,
    attachment: Option<Value>,
    origin: Option<Value>,
    prompt_source: Option<Value>,
    subtype: Option<Value>,
    content: Option<Value>,
}

/// Claude Code cuts long output in the middle of a surrogate pair and writes the half
/// as an escape, which `serde_json` refuses.
fn without_lone_surrogates(line: &str) -> Option<String> {
    let bytes = line.as_bytes();
    let mut out = String::new();
    let (mut copied, mut at) = (0, 0);
    while at < bytes.len() {
        if bytes[at] != b'\\' {
            at += 1;
            continue;
        }
        match (bytes.get(at + 1), unicode_escape(bytes, at)) {
            (Some(b'u'), Some((c, len))) => {
                if c == '\u{fffd}' && len == 6 {
                    out.push_str(&line[copied..at]);
                    out.push_str("\\ufffd");
                    copied = at + 6;
                }
                at += len;
            }
            _ => at += 2,
        }
    }
    (copied > 0).then(|| out + &line[copied..])
}

fn parse(line: &[u8]) -> Option<Line> {
    let text: Cow<str> = String::from_utf8_lossy(line);
    serde_json::from_str(&text)
        .ok()
        .or_else(|| serde_json::from_str(&without_lone_surrogates(&text)?).ok())
}

/// The tags Claude Code and IDEs open a line of their own with.
const WRITTEN: &[&str] = &[
    "agent-message",
    "bash-input",
    "bash-stderr",
    "bash-stdout",
    "command-args",
    "command-message",
    "command-name",
    "cross-session-message",
    "ide_diagnostics",
    "ide_opened_file",
    "ide_selection",
    "local-command-caveat",
    "local-command-stderr",
    "local-command-stdout",
    "system-reminder",
    "task-notification",
    "teammate-message",
    "user-memory-input",
    "user-prompt-submit-hook",
];
const INTERRUPTED: [&str; 2] = [
    "[Request interrupted by user]",
    "[Request interrupted by user for tool use]",
];

/// Not what Claude Code writes itself. Stricter rules, as the one for the title, would
/// lose a message that starts with pasted markup.
fn typed(text: &str) -> bool {
    let text = text.trim();
    let tag = text.strip_prefix('<').is_some_and(|rest| {
        WRITTEN.iter().any(|name| {
            rest.strip_prefix(name).is_some_and(|after| {
                after.starts_with(|c: char| c == '>' || c == '/' || c.is_whitespace())
            })
        })
    });
    !tag && !INTERRUPTED.contains(&text)
}

/// What stands between `<tag>` and the last `</tag>`.
fn inside<'a>(text: &'a str, tag: &str) -> Option<&'a str> {
    let from = text.find(&format!("<{tag}>"))? + tag.len() + 2;
    let to = from + text[from..].rfind(&format!("</{tag}>"))?;
    Some(text[from..to].trim())
}

/// A slash command as it was typed: its name and what followed it.
fn command(text: &str) -> Option<String> {
    let text = text.trim_start();
    if !text.starts_with("<command-message>") && !text.starts_with("<command-name>") {
        return None;
    }
    let part = |tag| inside(text, tag).unwrap_or("");
    let typed = format!("{} {}", part("command-name"), part("command-args"));
    Some(typed.trim().to_string())
}

/// What the user typed in this text, without the tags Claude Code puts around a command.
fn by_user(text: &str) -> Option<Cow<'_, str>> {
    if let Some(command) = command(text) {
        return (!command.is_empty()).then_some(Cow::Owned(command));
    }
    if text.trim_start().starts_with("<bash-input>") {
        return inside(text, "bash-input").map(Cow::Borrowed);
    }
    typed(text).then_some(Cow::Borrowed(text))
}

/// What a `!` command printed, when that is what the text is.
fn printed(text: &str) -> Option<impl Iterator<Item = &str>> {
    let start = text.trim_start();
    let tags = ["bash-stdout", "bash-stderr"];
    let output = tags.iter().any(|tag| {
        start
            .strip_prefix('<')
            .is_some_and(|rest| rest.starts_with(tag))
    });
    output.then(|| {
        tags.into_iter()
            .filter_map(move |tag| inside(start, tag))
            .filter(|part| !part.is_empty())
    })
}

/// A string, or the text blocks of an array.
fn texts(value: &Value) -> impl Iterator<Item = &str> {
    let blocks = value.as_array().into_iter().flatten();
    value
        .as_str()
        .into_iter()
        .chain(blocks.filter_map(|b| b["text"].as_str()))
}

/// Every string in a value, except the data of images and other files.
fn strings(value: &Value, take: &mut impl FnMut(&str)) {
    match value {
        Value::String(text) => take(text),
        Value::Array(items) => items.iter().for_each(|v| strings(v, take)),
        Value::Object(map) => {
            let base64 = map.get("type").is_some_and(|t| t == "base64");
            map.iter()
                .filter(|(key, _)| {
                    *key != "type" && *key != "base64" && !(base64 && *key == "data")
                })
                .for_each(|(_, v)| strings(v, take));
        }
        _ => {}
    }
}

fn flagged(value: &Option<Value>) -> bool {
    value.as_ref().is_some_and(|v| v == &Value::Bool(true))
}

fn is(value: &Option<Value>, text: &str) -> bool {
    value.as_ref().is_some_and(|v| v == text)
}

/// An attachment is mostly Claude Code's own notes and lists, so only the kinds known
/// to carry the user's words or files are taken.
fn attached(line: &Line, tool_output: bool, take: &mut impl FnMut(Source, &str, Echo)) {
    let Some(attachment) = &line.attachment else {
        return;
    };
    match attachment["type"].as_str() {
        Some("queued_command") => {
            let origin = &attachment["origin"];
            match origin["kind"].as_str() {
                Some("human") if !flagged(&line.is_sidechain) => texts(&attachment["prompt"])
                    .filter_map(by_user)
                    .for_each(|text| take(Source::User, &text, Echo::Queued)),
                Some("peer") if tool_output => {
                    let body = origin.get("body").filter(|b| b.is_string());
                    texts(body.unwrap_or(&attachment["prompt"]))
                        .for_each(|text| take(Source::Tool, text, Echo::No));
                }
                _ => {}
            }
        }
        Some("file") if tool_output => {
            for key in ["filename", "content"] {
                strings(&attachment[key], &mut |text| {
                    take(Source::Tool, text, Echo::No)
                });
            }
        }
        _ => {}
    }
}

/// Gives `take` the text of the line that is searched.
pub(super) fn pieces(line: &[u8], tool_output: bool, take: &mut impl FnMut(Source, &str, Echo)) {
    let Some(line) = parse(line) else { return };
    let kind = line.r#type.as_ref().and_then(Value::as_str);
    let user = match kind {
        Some("user") => true,
        Some("assistant") => false,
        Some("attachment") => return attached(&line, tool_output, take),
        // Older versions keep some slash commands this way, `/rename` for one.
        Some("system") => {
            let local = is(&line.subtype, "local_command")
                && !flagged(&line.is_meta)
                && !flagged(&line.is_sidechain);
            let content = line.content.as_ref().and_then(Value::as_str);
            if let Some(text) = content.filter(|_| local).and_then(command) {
                take(Source::User, &text, Echo::No);
            }
            return;
        }
        _ => return,
    };
    let content = line.message.as_ref().and_then(|m| m.get("content"));
    // A message of another session is neither the user's nor this Claude's.
    let origin = line.origin.as_ref().filter(|o| user && o["kind"] == "peer");
    if let Some(origin) = origin {
        if tool_output {
            let body = origin.get("body").filter(|b| b.is_string());
            if let Some(text) = body.or(content) {
                texts(text).for_each(|text| take(Source::Tool, text, Echo::No));
            }
        }
        return;
    }
    if user && (flagged(&line.is_meta) || flagged(&line.is_compact_summary)) {
        return;
    }
    let Some(content) = content else { return };
    let again = if is(&line.prompt_source, "queued") {
        Echo::Repeat
    } else {
        Echo::No
    };
    let said = |text: &str, take: &mut dyn FnMut(Source, &str, Echo)| {
        if !user {
            take(Source::Claude, text, Echo::No);
        } else if line.tool_use_result.is_some() {
            if tool_output {
                take(Source::Tool, text, Echo::No);
            }
        } else if let Some(output) = printed(text) {
            if tool_output {
                output.for_each(|text| take(Source::Tool, text, Echo::No));
            }
        } else if !flagged(&line.is_sidechain) {
            if let Some(text) = by_user(text) {
                take(Source::User, &text, again);
            }
        }
    };
    if let Some(text) = content.as_str() {
        said(text, take);
    }
    for block in content.as_array().into_iter().flatten() {
        match block["type"].as_str() {
            Some("text") => {
                if let Some(text) = block["text"].as_str() {
                    said(text, take);
                }
            }
            Some("tool_use") if tool_output => strings(&block["input"], &mut |text| {
                take(Source::Tool, text, Echo::No)
            }),
            Some("tool_result") if tool_output => {
                texts(&block["content"]).for_each(|text| take(Source::Tool, text, Echo::No))
            }
            _ => {}
        }
    }
}

//! `<state dir>\sessions\<tab id>.events`: one line for each hook event of a tab.
//!
//! The hook only appends; hooks of one session run at the same time, so a file that is
//! read, changed and written would lose events. A line holds ids, flags and type names,
//! never anything of the conversation.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::launch::is_uuid;
use crate::record::SESSIONS_DIR;

/// A file this long is started anew by the application, once it has read all of it.
pub const SIZE_LIMIT: u64 = 256 << 10;
/// The last resort, for when no application reads: the hook empties the file.
pub const HARD_LIMIT: u64 = 16 << 20;
const ID_LIMIT: usize = 64;
const AGENTS_LIMIT: usize = 64;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Startup,
    Resume,
    Clear,
    Compact,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "e", rename_all = "lowercase")]
pub enum Event {
    Start {
        source: Source,
    },
    End {
        /// Another session follows in the same Claude: `/clear`, `/resume`.
        follows: bool,
    },
    Prompt {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        prompt: Option<String>,
        /// Claude Code woke the session itself: a background task reports.
        task: bool,
    },
    /// A permission or a question is on screen.
    Ask {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tool: Option<String>,
    },
    /// A tool ran to its end.
    Tool {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tool: Option<String>,
        /// The id of the command the tool left running in the background.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        started: Option<String>,
    },
    Batch,
    Stop {
        /// The subagents still running; `None` on versions that do not say.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        agents: Option<Vec<String>>,
        /// The commands still running in the background, a session-wide list.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        commands: Option<Vec<String>>,
    },
    Failure,
    Interrupt,
    AgentStart,
    AgentStop {
        /// Claude Code's internal agents have no type.
        typed: bool,
        /// As for `Stop`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        commands: Option<Vec<String>>,
    },
    /// Claude says it has waited a minute for the next message.
    Idle,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Line {
    /// When the hook started, in Unix milliseconds.
    #[serde(rename = "t")]
    pub at: u64,
    #[serde(rename = "s")]
    pub session: String,
    /// Set for what a subagent does.
    #[serde(rename = "a", default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    /// Written by the application's plugin, which tells every event. The hook
    /// installed in Claude's settings tells only the start and the end.
    #[serde(rename = "p")]
    pub plugin: bool,
    #[serde(flatten)]
    pub event: Event,
}

/// What is looked at in a payload; the rest is skipped while parsing.
#[derive(Default, Deserialize)]
#[serde(default)]
struct Payload {
    session_id: Option<Value>,
    hook_event_name: Option<Value>,
    source: Option<Value>,
    reason: Option<Value>,
    prompt_id: Option<Value>,
    prompt: Option<Value>,
    agent_id: Option<Value>,
    agent_type: Option<Value>,
    tool_name: Option<Value>,
    tool_response: Option<Value>,
    notification_type: Option<Value>,
    background_tasks: Option<Value>,
}

fn text(value: &Option<Value>) -> Option<&str> {
    value.as_ref().and_then(Value::as_str)
}

/// An id as Claude Code writes them; anything else does not reach the file.
fn id(value: Option<&str>) -> Option<String> {
    value
        .filter(|id| {
            !id.is_empty()
                && id.len() <= ID_LIMIT
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
        })
        .map(String::from)
}

/// The ids of the running background tasks of one kind: subagents, or the rest.
fn running(payload: &Payload, subagents: bool) -> Option<Vec<String>> {
    let tasks = payload.background_tasks.as_ref()?.as_array()?;
    let ids = tasks
        .iter()
        .filter(|task| (task["type"] == "subagent") == subagents && task["status"] == "running")
        .filter_map(|task| id(task["id"].as_str()))
        .take(AGENTS_LIMIT)
        .collect();
    Some(ids)
}

/// A shell moved to the background, or a Monitor. Other tools use `taskId` for other things.
fn started(payload: &Payload) -> Option<String> {
    let response = payload.tool_response.as_ref()?;
    let monitor = text(&payload.tool_name) == Some("Monitor");
    let task = response["backgroundTaskId"]
        .as_str()
        .or_else(|| response["taskId"].as_str().filter(|_| monitor));
    id(task)
}

/// The line for a hook's payload, or `None` when the event says nothing about the state.
pub fn line(payload: &[u8], at: u64, plugin: bool) -> Option<Line> {
    let payload: Payload = serde_json::from_slice(payload).ok()?;
    let session = text(&payload.session_id)
        .filter(|id| is_uuid(id))?
        .to_string();
    let event = match text(&payload.hook_event_name)? {
        "SessionStart" => Event::Start {
            // A source not known yet is still a start.
            source: payload
                .source
                .clone()
                .and_then(|source| serde_json::from_value(source).ok())
                .unwrap_or(Source::Startup),
        },
        "SessionEnd" => Event::End {
            follows: matches!(text(&payload.reason), Some("clear" | "resume")),
        },
        "UserPromptSubmit" => Event::Prompt {
            prompt: id(text(&payload.prompt_id)),
            task: text(&payload.prompt)
                .is_some_and(|p| p.trim_start().starts_with("<task-notification>")),
        },
        "PermissionRequest" => Event::Ask {
            tool: id(text(&payload.tool_name)),
        },
        "PostToolUse" | "PostToolUseFailure" => Event::Tool {
            tool: id(text(&payload.tool_name)),
            started: started(&payload),
        },
        "PostToolBatch" => Event::Batch,
        "Stop" => Event::Stop {
            agents: running(&payload, true),
            commands: running(&payload, false),
        },
        "StopFailure" => Event::Failure,
        "Interrupt" => Event::Interrupt,
        "SubagentStart" => Event::AgentStart,
        "SubagentStop" => Event::AgentStop {
            typed: text(&payload.agent_type).is_some_and(|t| !t.is_empty()),
            commands: running(&payload, false),
        },
        "Notification" if text(&payload.notification_type) == Some("idle_prompt") => Event::Idle,
        _ => return None,
    };
    Some(Line {
        at,
        session,
        agent: id(text(&payload.agent_id)),
        plugin,
        event,
    })
}

/// `None` when the tab id is not a UUID, so it can never name another folder.
pub fn path(state_dir: &Path, tab_id: &str) -> Option<PathBuf> {
    is_uuid(tab_id).then(|| {
        state_dir
            .join(SESSIONS_DIR)
            .join(format!("{tab_id}.events"))
    })
}

/// One write of one line, so that hooks running at once do not mix theirs.
pub fn append(state_dir: &Path, tab_id: &str, line: &Line) -> io::Result<()> {
    let target = path(state_dir, tab_id).ok_or(io::ErrorKind::InvalidInput)?;
    let mut bytes = serde_json::to_vec(line)?;
    bytes.push(b'\n');
    if fs::metadata(&target).is_ok_and(|m| m.len() >= HARD_LIMIT) {
        File::create(&target)?;
    }
    let open = || OpenOptions::new().append(true).create(true).open(&target);
    let mut file = open().or_else(|_| {
        fs::create_dir_all(state_dir.join(SESSIONS_DIR))?;
        open()
    })?;
    file.write_all(&bytes)
}

pub fn remove(state_dir: &Path, tab_id: &str) -> io::Result<()> {
    let target = path(state_dir, tab_id).ok_or(io::ErrorKind::InvalidInput)?;
    for file in [set_aside(&target), target] {
        match fs::remove_file(file) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
            _ => {}
        }
    }
    Ok(())
}

/// Where a full file goes while its last lines are read.
fn set_aside(file: &Path) -> PathBuf {
    file.with_extension("events.old")
}

/// Reads a tab's file from where it left off.
#[derive(Debug, Default)]
pub struct Reader {
    /// Always just after a line break.
    offset: u64,
}

impl Reader {
    /// The whole lines added since the last call. Broken and foreign ones are left
    /// out; an unfinished one is read when its end is there.
    /// A full file that has been read is started anew: it is moved away first,
    /// so that a line appended meanwhile is read from there.
    pub fn read(&mut self, file: &Path) -> Vec<Line> {
        let mut lines = self.added(file);
        let old = set_aside(file);
        if self.offset >= SIZE_LIMIT && fs::rename(file, &old).is_ok() {
            loop {
                let before = self.offset;
                lines.extend(self.added(&old));
                if self.offset == before {
                    break;
                }
            }
            let _ = fs::remove_file(old);
            self.offset = 0;
        }
        lines
    }

    fn added(&mut self, file: &Path) -> Vec<Line> {
        // Asked first: with nothing new, the file is not even opened.
        let Ok(length) = fs::metadata(file).map(|m| m.len()) else {
            self.offset = 0;
            return Vec::new();
        };
        if length < self.offset {
            self.offset = 0;
        }
        if length == self.offset {
            return Vec::new();
        }
        let mut bytes = Vec::new();
        let read = File::open(file).and_then(|mut file| {
            file.seek(SeekFrom::Start(self.offset))?;
            file.take(SIZE_LIMIT).read_to_end(&mut bytes)
        });
        if read.is_err() {
            return Vec::new();
        }
        let whole = match bytes.iter().rposition(|b| *b == b'\n') {
            Some(end) => end + 1,
            // No line is that long: skip what can not be one.
            None if bytes.len() as u64 == SIZE_LIMIT => bytes.len(),
            None => 0,
        };
        self.offset += whole as u64;
        bytes[..whole]
            .split(|b| *b == b'\n')
            .filter_map(|line| serde_json::from_slice(line).ok())
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TAB: &str = "0f8fad5b-d9cb-469f-a165-70867728950e";
    const A: &str = "11111111-1111-4111-8111-111111111111";

    fn payload(event: &str, more: &str) -> Vec<u8> {
        format!(r#"{{"session_id":"{A}","hook_event_name":"{event}"{more}}}"#).into_bytes()
    }

    #[test]
    fn a_line_holds_nothing_of_the_conversation() {
        let secret = "SECRET";
        for (event, more) in [
            (
                "UserPromptSubmit",
                r#","prompt":"SECRET","prompt_id":"p-1""#,
            ),
            (
                "Stop",
                r#","last_assistant_message":"SECRET","background_tasks":[
                    {"id":"a1","type":"subagent","status":"running","description":"SECRET"},
                    {"id":"b1","type":"shell","status":"running","command":"SECRET"}]"#,
            ),
            (
                "PostToolUse",
                r#","tool_input":{"x":"SECRET"},"tool_response":"SECRET""#,
            ),
            (
                "PermissionRequest",
                r#","tool_input":{"x":"SECRET"},"agent_id":"a1""#,
            ),
        ] {
            let found = line(&payload(event, more), 7, true).unwrap();
            let written = serde_json::to_string(&found).unwrap();
            assert!(!written.contains(secret), "{written}");
            assert!(written.len() < 200, "{written}");
            assert_eq!(serde_json::from_str::<Line>(&written).unwrap(), found);
        }
    }

    #[test]
    fn the_hook_works_out_the_answers() {
        let event = |name: &str, more: &str| line(&payload(name, more), 1, true).map(|l| l.event);
        assert_eq!(
            event("UserPromptSubmit", r#","prompt":"  <task-notification>x""#),
            Some(Event::Prompt {
                prompt: None,
                task: true
            })
        );
        assert_eq!(
            event(
                "Stop",
                r#","background_tasks":[{"id":"s","type":"shell","status":"running"},
                    {"id":"a1","type":"subagent","status":"running"},
                    {"id":"a2","type":"subagent","status":"completed"}]"#
            ),
            Some(Event::Stop {
                agents: Some(vec!["a1".into()]),
                commands: Some(vec!["s".into()])
            })
        );
        assert_eq!(
            event("Stop", ""),
            Some(Event::Stop {
                agents: None,
                commands: None
            })
        );
        assert_eq!(
            event("SubagentStop", r#","agent_type":"""#),
            Some(Event::AgentStop {
                typed: false,
                commands: None
            })
        );
        assert_eq!(
            event("Notification", r#","notification_type":"idle_prompt""#),
            Some(Event::Idle)
        );
        assert_eq!(
            event(
                "Notification",
                r#","notification_type":"permission_prompt""#
            ),
            None
        );
        assert_eq!(event("PreToolUse", ""), None);
        let started = Some(Event::Start {
            source: Source::Startup,
        });
        assert_eq!(event("SessionStart", r#","source":"other""#), started);
        assert!(line(br#"{"session_id":"x","hook_event_name":"Stop"}"#, 1, true).is_none());
        assert!(line(b"{oops", 1, true).is_none());
    }

    #[test]
    fn the_ids_of_commands_in_the_background() {
        let started = |tool: &str, response: &str| {
            let more = format!(r#","tool_name":"{tool}","tool_response":{response}"#);
            match line(&payload("PostToolUse", &more), 1, true).unwrap().event {
                Event::Tool { started, .. } => started,
                other => panic!("{other:?}"),
            }
        };
        let id = |id: &str| Some(id.to_string());
        for shell in ["Bash", "PowerShell"] {
            assert_eq!(started(shell, r#"{"backgroundTaskId":"b1"}"#), id("b1"));
        }
        assert_eq!(started("Monitor", r#"{"taskId":"m1"}"#), id("m1"));
        for (tool, response) in [
            ("TaskUpdate", r#"{"taskId":"7"}"#),
            ("TaskStop", r#"{"task_id":"a1","task_type":"local_agent"}"#),
            ("SendMessage", r#"{"resumedAgentId":"a1"}"#),
            ("Agent", r#"{"agentId":"a1","status":"async_launched"}"#),
            ("Bash", r#"{"stdout":"backgroundTaskId"}"#),
            ("Bash", r#"{"backgroundTaskId":"not an id"}"#),
            ("Bash", r#""text""#),
        ] {
            assert_eq!(started(tool, response), None, "{tool} {response}");
        }

        let tasks = r#","background_tasks":[{"id":"a1","type":"subagent","status":"running"},
            {"id":"b1","type":"shell","status":"running","command":"SECRET"},
            {"id":"m1","type":"monitor","status":"running"},
            {"id":"b2","type":"shell","status":"completed"}]"#;
        let both = Some(vec!["b1".to_string(), "m1".to_string()]);
        for name in ["Stop", "SubagentStop"] {
            match line(&payload(name, tasks), 1, true).unwrap().event {
                Event::Stop { commands, .. } | Event::AgentStop { commands, .. } => {
                    assert_eq!(commands, both)
                }
                other => panic!("{other:?}"),
            }
        }
    }

    #[test]
    fn reading_skips_broken_lines_and_waits_for_the_end_of_one() {
        let dir = tempfile::tempdir().unwrap();
        let file = path(dir.path(), TAB).unwrap();
        let mut reader = Reader::default();
        assert!(reader.read(&file).is_empty());

        let first = line(&payload("Stop", ""), 1, true).unwrap();
        append(dir.path(), TAB, &first).unwrap();
        let raw = |text: &str| {
            let mut open = OpenOptions::new().append(true).open(&file).unwrap();
            open.write_all(text.as_bytes()).unwrap();
        };
        raw("not a line\n{\"t\":1}\n\n{\"t\":2,\"s\":\"x\",\"p\":true,\"e\":\"new\"}\n");
        let second =
            serde_json::to_string(&line(&payload("Interrupt", ""), 2, true).unwrap()).unwrap();
        raw(&second[..10]);
        assert_eq!(reader.read(&file), std::slice::from_ref(&first));
        assert!(reader.read(&file).is_empty());
        raw(&format!("{}\n", &second[10..]));
        assert_eq!(reader.read(&file)[0].event, Event::Interrupt);
    }

    #[test]
    fn a_file_read_to_its_end_past_the_limit_is_started_anew() {
        let dir = tempfile::tempdir().unwrap();
        let file = path(dir.path(), TAB).unwrap();
        let one = line(&payload("Stop", ""), 1, true).unwrap();
        append(dir.path(), TAB, &one).unwrap();
        let mut bytes = vec![b'\n'; SIZE_LIMIT as usize];
        bytes.extend(fs::read(&file).unwrap());
        fs::write(&file, bytes).unwrap();
        // The hook only appends.
        append(dir.path(), TAB, &one).unwrap();
        assert!(fs::metadata(&file).unwrap().len() > SIZE_LIMIT);
        let mut reader = Reader::default();
        // The first call takes what one read takes, then the rest of the file.
        assert_eq!(reader.read(&file), [one.clone(), one.clone()]);
        assert!(!file.exists() && !set_aside(&file).exists());
        append(dir.path(), TAB, &one).unwrap();
        assert_eq!(reader.read(&file), std::slice::from_ref(&one));

        // Without a reader, the hook is the last resort.
        fs::write(&file, vec![b'\n'; HARD_LIMIT as usize]).unwrap();
        append(dir.path(), TAB, &one).unwrap();
        assert!(fs::metadata(&file).unwrap().len() < 200);
        remove(dir.path(), TAB).unwrap();
        assert!(!file.exists());
        assert!(path(dir.path(), r"..\x").is_none());
    }
}

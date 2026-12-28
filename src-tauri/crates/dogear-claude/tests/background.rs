//! Commands left in the background, replayed from what Claude Code 2.1.358 sent its hooks
//! (`fixtures/background`, numbered as the probe's scenarios), and in the orders hooks can
//! arrive in.

use dogear_claude::events::{self, Line};
use dogear_claude::status::{Machine, SessionState, Status, COMMAND_COUNTS_MS};
use serde_json::{json, Value};

const S: &str = "11111111-1111-4111-8111-111111111111";
const T0: u64 = 1_000_000_000;
const LIMIT: u64 = COMMAND_COUNTS_MS;

/// `w` waiting, `W` working, `B` background, `E` ended; `!` a question; `c` a command left.
fn short(status: Status) -> String {
    let state = match status.state {
        SessionState::Unknown => ".",
        _ if status.attention => "!",
        SessionState::Working if status.background => "B",
        SessionState::Working => "W",
        SessionState::Waiting => "w",
        SessionState::Ended => "E",
    };
    let left = if status.command_since.is_some() {
        "c"
    } else {
        ""
    };
    format!("{state}{left}")
}

fn line(at: u64, mut payload: Value) -> Line {
    if payload.get("session_id").is_none() {
        payload["session_id"] = S.into();
    }
    events::line(payload.to_string().as_bytes(), at, true).expect("a line")
}

/// Feeds a recorded scenario through the hook's line format and checks the state after each
/// event. Returns the machine and when each event happened.
#[track_caller]
fn replay(recorded: &str, wanted: &str) -> (Machine, Vec<u64>) {
    let mut machine = Machine::default();
    let mut times = Vec::new();
    let mut seen = Vec::new();
    for (i, raw) in recorded.lines().enumerate() {
        let event: Value = serde_json::from_str(raw).unwrap();
        let at = T0 + (event["at"].as_f64().unwrap() * 1000.0) as u64;
        let payload = event["payload"].clone();
        if i == 0 && payload["hook_event_name"] != "SessionStart" {
            let start = json!({"session_id": payload["session_id"],
                "hook_event_name": "SessionStart", "source": "startup"});
            machine.event(&line(at, start), None);
        }
        // Through the file's format and back, as the application reads it.
        let written = serde_json::to_string(&line(at, payload)).unwrap();
        machine.event(&serde_json::from_str(&written).unwrap(), None);
        times.push(at);
        seen.push(short(machine.status()));
    }
    let wanted: Vec<&str> = wanted.split_whitespace().collect();
    let differs = (0..seen.len().max(wanted.len()))
        .find(|i| seen.get(*i).map(String::as_str) != wanted.get(*i).copied());
    assert_eq!(differs, None, "first difference; seen: {}", seen.join(" "));
    (machine, times)
}

macro_rules! scenario {
    ($n:literal) => {
        include_str!(concat!("fixtures/background/", $n, ".jsonl"))
    };
}

#[test]
fn a_background_subagent_that_finishes() {
    replay(scenario!("02"), "W W W W B B B B w w W W w w");
}

/// The defect of 28.12.2026: the session read as waiting at the subagent's first
/// `SubagentStop`, though it started again a minute later.
#[test]
fn a_subagent_that_waits_for_its_shell() {
    replay(
        scenario!("03"),
        "w W W W W B B B B B B W W B W W B B B w W w w",
    );
}

#[test]
fn a_subagent_that_leaves_a_server() {
    replay(
        scenario!("04"),
        "W W W W B B B B B B W W B W B B B B W B B B B w W w w w",
    );
}

#[test]
fn a_server_of_the_main_session() {
    let (machine, times) = replay(scenario!("06"), "W W W wc wc W wc wc W w w");
    assert_eq!(machine.status().command_since, None);
    let (machine, _) = replay(
        &scenario!("06")
            .lines()
            .take(8)
            .collect::<Vec<_>>()
            .join("\n"),
        "W W W wc wc W wc wc",
    );
    assert_eq!(machine.status().command_since, Some(times[1]));
}

#[test]
fn one_subagent_waits_while_another_finishes() {
    replay(
        scenario!("07"),
        "W W W W W W B B B B W W W W B B B B W W B W W B B B B B w W w w",
    );
}

#[test]
fn a_subagent_that_waits_with_monitor() {
    replay(
        scenario!("08"),
        "W W W W B B B B B B B B W W B B B w w W W w w",
    );
}

#[test]
fn a_message_to_a_finished_subagent() {
    replay(scenario!("09"), "W W W W W W B w w w w W W w w");
}

#[test]
fn esc_and_exit_while_a_subagent_waits() {
    replay(scenario!("10"), "W W W W B B B B B W B B W B B B W B B E");
}

#[test]
fn a_waiting_subagent_stopped_in_the_tasks_view() {
    replay(scenario!("12"), "W W W W B B B B W W B B W w w");
}

#[test]
fn a_waiting_subagent_stopped_by_the_session() {
    replay(scenario!("13"), "W W W W B B B B B W B B W W W W W w w");
}

#[test]
fn a_finished_subagent_beside_a_server_of_the_main_session() {
    let (machine, times) = replay(scenario!("14"), "W W W W W W wc W wc wc wc");
    assert_eq!(machine.status().command_since, Some(times[1]));
}

// --- what the recordings do not have ---------------------------------------------------------

struct Tab(Machine);

impl Tab {
    /// A tab whose turn has left the subagent `a1` running.
    fn with_agent() -> Self {
        let mut tab = Tab::started();
        tab.hook(
            2,
            "UserPromptSubmit",
            json!({"prompt_id": "p1", "prompt": "go"}),
        );
        tab.agent(3, "SubagentStart", "a1");
        tab.stop(4, &[("subagent", "a1")]);
        tab
    }

    fn started() -> Self {
        let mut tab = Tab(Machine::default());
        tab.hook(1, "SessionStart", json!({"source": "startup"}));
        tab
    }

    fn hook(&mut self, at: u64, event: &str, mut payload: Value) -> &mut Self {
        payload["hook_event_name"] = event.into();
        self.0.event(&line(T0 + at, payload), None);
        self
    }

    fn agent(&mut self, at: u64, event: &str, id: &str) -> &mut Self {
        self.hook(
            at,
            event,
            json!({"agent_id": id, "agent_type": "general-purpose"}),
        )
    }

    /// A shell started by `agent`, or by the main session.
    fn shell(&mut self, at: u64, agent: Option<&str>, id: &str) -> &mut Self {
        let mut payload = json!({"tool_name": "Bash", "tool_response": {"backgroundTaskId": id}});
        if let Some(agent) = agent {
            payload["agent_id"] = agent.into();
        }
        self.hook(at, "PostToolUse", payload)
    }

    fn stop(&mut self, at: u64, running: &[(&str, &str)]) -> &mut Self {
        self.hook(at, "Stop", json!({"background_tasks": tasks(running)}))
    }

    fn agent_stop(&mut self, at: u64, id: &str, running: &[(&str, &str)]) -> &mut Self {
        let payload = json!({"agent_id": id, "agent_type": "general-purpose",
            "background_tasks": tasks(running)});
        self.hook(at, "SubagentStop", payload)
    }

    fn tick(&mut self, at: u64) -> &mut Self {
        self.0.tick(T0 + at);
        self
    }

    #[track_caller]
    fn is(&mut self, wanted: &str) -> &mut Self {
        assert_eq!(short(self.0.status()), wanted);
        self
    }

    fn since(&self) -> Option<u64> {
        self.0.status().since.map(|at| at - T0)
    }

    fn command_since(&self) -> Option<u64> {
        self.0.status().command_since.map(|at| at - T0)
    }
}

fn tasks(running: &[(&str, &str)]) -> Value {
    running
        .iter()
        .map(|(kind, id)| json!({"type": kind, "id": id, "status": "running"}))
        .collect()
}

const SHELL: &[(&str, &str)] = &[("shell", "s1")];

/// `a1` waits for the shell it started at 100; the turn is over.
fn waiting_agent() -> Tab {
    let mut tab = Tab::with_agent();
    tab.shell(100, Some("a1"), "s1")
        .agent_stop(200, "a1", &[("subagent", "a1"), ("shell", "s1")])
        .is("B");
    tab
}

#[test]
fn a_command_counts_as_work_for_half_an_hour_from_its_start() {
    let mut tab = waiting_agent();
    let since = tab.since();
    tab.tick(100 + LIMIT - 1).is("B");
    assert_eq!(tab.since(), since);
    tab.tick(100 + LIMIT + 150).is("wc");
    assert_eq!(
        (tab.since(), tab.command_since()),
        (Some(100 + LIMIT + 150), Some(100))
    );
    // Later lists that still have it change nothing.
    tab.stop(LIMIT + 5_000, SHELL).is("wc");
    tab.tick(LIMIT + 20_000).is("wc");
    assert_eq!(tab.since(), Some(100 + LIMIT + 150));
    // The subagent's next run leaves it: still not work.
    tab.agent(LIMIT + 30_000, "SubagentStart", "a1").is("B");
    tab.agent_stop(LIMIT + 31_000, "a1", SHELL).is("wc");
    tab.stop(LIMIT + 40_000, &[]).is("w");
    assert_eq!(tab.since(), Some(LIMIT + 31_000));
}

#[test]
fn the_limit_after_the_computer_slept() {
    let mut tab = waiting_agent();
    tab.tick(5 * 3_600_000).is("wc");
    // The wait begins when it is noticed, so the session is counted and not already idle.
    assert_eq!(tab.since(), Some(5 * 3_600_000));
    // The same when an event is read before the next look at the clock.
    let mut tab = waiting_agent();
    tab.stop(5 * 3_600_000, SHELL).is("wc");
    assert_eq!(tab.since(), Some(5 * 3_600_000));
}

#[test]
fn the_limit_when_the_clock_is_set_back() {
    let back = 3 * 3_600_000;
    let at = |now: u64| now.wrapping_sub(back);
    let mut tab = waiting_agent();
    // Counted again from the new time, not only after the hours that were taken back.
    tab.0.tick(at(T0 + 1000));
    tab.is("B");
    tab.0.tick(at(T0 + 1000 + LIMIT));
    tab.is("wc");
    // What is past the limit stays so.
    let mut tab = waiting_agent();
    tab.tick(100 + LIMIT);
    tab.0.tick(at(T0));
    tab.is("wc");
}

/// A start far ahead of the end of the turn is from before the clock was set back.
#[test]
fn a_subagent_the_list_no_longer_has_after_the_clock_is_set_back() {
    let mut tab = Tab::started();
    tab.agent(3_600_000, "SubagentStart", "a1");
    tab.stop(100, &[]).is("w");
}

#[test]
fn an_old_command_does_not_count_when_its_subagent_ends_later() {
    let mut tab = Tab::with_agent();
    tab.shell(100, Some("a1"), "s1").tick(100 + LIMIT).is("B");
    tab.agent_stop(LIMIT + 500, "a1", SHELL).is("wc");
}

#[test]
fn a_second_end_of_one_run() {
    let mut tab = Tab::with_agent();
    tab.agent_stop(100, "a1", &[("subagent", "a1")]).is("w");
    // The subagent goes on without a start, and leaves a command this time.
    tab.shell(200, Some("a1"), "s1")
        .agent_stop(300, "a1", SHELL)
        .is("B");
    tab.agent_stop(400, "a1", &[]).is("w");
}

#[test]
fn a_list_without_the_command_ends_the_wait() {
    // The session's next turn, and another subagent's end.
    waiting_agent().stop(300, &[]).is("w");
    waiting_agent().agent_stop(300, "a2", &[]).is("w");
    waiting_agent()
        .hook(
            300,
            "SubagentStop",
            json!({"agent_id": "x", "agent_type": "", "background_tasks": []}),
        )
        .is("w");
    waiting_agent()
        .hook(300, "SessionEnd", json!({"reason": "other"}))
        .is("E");
    // A version that sends no list says nothing.
    waiting_agent().hook(300, "Stop", json!({})).is("B");
}

#[test]
fn hooks_a_little_out_of_order() {
    // The subagent's end is written before the tool that started the command.
    let mut tab = Tab::with_agent();
    tab.agent_stop(200, "a1", SHELL)
        .shell(150, Some("a1"), "s1")
        .is("B");
    // A list made before the command started does not end it.
    let mut tab = waiting_agent();
    tab.stop(90, &[]).is("B");
    // A list older than one that has been read brings nothing back.
    let mut tab = waiting_agent();
    tab.stop(400, &[]).agent_stop(300, "a2", SHELL).is("w");
    // A start that arrives after the end.
    let mut tab = waiting_agent();
    tab.agent(195, "SubagentStart", "a1").stop(300, &[]).is("w");
    // A clock set back does not make the next start look late.
    let mut tab = Tab::with_agent();
    tab.agent_stop(60_000, "a1", &[])
        .agent(1_000, "SubagentStart", "a1")
        .is("B");
}

#[test]
fn a_command_of_the_main_session_is_marked_but_not_counted_as_work() {
    let mut tab = Tab::started();
    tab.hook(
        2,
        "UserPromptSubmit",
        json!({"prompt_id": "p1", "prompt": "go"}),
    );
    tab.shell(100, None, "s1").is("W");
    tab.stop(200, SHELL).is("wc");
    assert_eq!(tab.command_since(), Some(100));
    // One whose start was not seen: since it was first listed. The oldest is told.
    tab.stop(300, &[("monitor", "m1"), ("shell", "s1")])
        .is("wc");
    assert_eq!(tab.command_since(), Some(100));
    tab.stop(400, &[("monitor", "m1")]).is("wc");
    assert_eq!(tab.command_since(), Some(300));
    assert_eq!(tab.since(), Some(200), "the wait does not start anew");
    tab.hook(
        500,
        "UserPromptSubmit",
        json!({"prompt_id": "p2", "prompt": "go"}),
    )
    .is("W");
    tab.stop(600, &[]).is("w");
}

#[test]
fn a_question_beside_a_left_command() {
    let mut tab = Tab::started();
    tab.hook(
        2,
        "UserPromptSubmit",
        json!({"prompt_id": "p1", "prompt": "go"}),
    );
    tab.shell(100, None, "s1");
    tab.stop(200, SHELL);
    tab.hook(300, "PermissionRequest", json!({})).is("!c");
}

// --- the file's format -----------------------------------------------------------------------

/// Lines written by the hook of 0.1.1 are read, and the subagent counts as finished, as then.
#[test]
fn old_lines() {
    let old = [
        r#"{"t":1,"s":"11111111-1111-4111-8111-111111111111","p":true,"e":"start","source":"startup"}"#,
        r#"{"t":2,"s":"11111111-1111-4111-8111-111111111111","a":"a1","p":true,"e":"agentstart"}"#,
        r#"{"t":3,"s":"11111111-1111-4111-8111-111111111111","p":true,"e":"stop","agents":["a1"]}"#,
        r#"{"t":4,"s":"11111111-1111-4111-8111-111111111111","a":"a1","p":true,"e":"tool","tool":"Bash"}"#,
        r#"{"t":5,"s":"11111111-1111-4111-8111-111111111111","a":"a1","p":true,"e":"agentstop","typed":true}"#,
    ];
    let mut machine = Machine::default();
    for text in old {
        machine.event(&serde_json::from_str(text).expect(text), None);
    }
    assert_eq!(short(machine.status()), "w");
}

/// What 0.1.1 reads of a line: the fields it does not know are left out.
#[test]
fn an_old_reader_reads_new_lines() {
    #[derive(serde::Deserialize, Debug, PartialEq)]
    #[serde(tag = "e", rename_all = "lowercase")]
    enum Old {
        Tool { tool: Option<String> },
        Stop { agents: Option<Vec<String>> },
        AgentStop { typed: bool },
    }
    #[derive(serde::Deserialize)]
    struct OldLine {
        #[serde(flatten)]
        event: Old,
    }
    let read = |event: &str, more: Value| {
        let mut payload = more;
        payload["hook_event_name"] = event.into();
        let written = serde_json::to_string(&line(1, payload)).unwrap();
        serde_json::from_str::<OldLine>(&written).unwrap().event
    };
    let shell = json!([{"type": "shell", "id": "s1", "status": "running"}]);
    assert_eq!(
        read(
            "PostToolUse",
            json!({"tool_name": "Bash", "tool_response": {"backgroundTaskId": "s1"}})
        ),
        Old::Tool {
            tool: Some("Bash".into())
        }
    );
    assert_eq!(
        read("Stop", json!({"background_tasks": shell})),
        Old::Stop {
            agents: Some(vec![])
        }
    );
    assert_eq!(
        read(
            "SubagentStop",
            json!({"agent_type": "x", "background_tasks": shell})
        ),
        Old::AgentStop { typed: true }
    );
}

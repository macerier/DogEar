//! The sequences seen with Claude Code 2.1.358 (recorded from its hook events), fed through
//! the hook's line format into the state machine.

use dogear_claude::background::{Activity, Asks};
use dogear_claude::events;
use dogear_claude::status::{Machine, SessionState, Status};

use SessionState::{Ended, Unknown, Waiting, Working};

const S: &str = "11111111-1111-4111-8111-111111111111";
const T: &str = "7c9e6679-7425-40de-944b-e07fc1f90ae7";

struct Tab {
    machine: Machine,
    session: &'static str,
    now: u64,
}

impl Tab {
    /// A tab whose Claude has just started.
    fn started() -> Self {
        let mut tab = Tab::silent();
        tab.hook("SessionStart", r#","source":"startup""#);
        tab
    }

    fn silent() -> Self {
        Tab {
            machine: Machine::default(),
            session: S,
            now: 1000,
        }
    }

    fn at(&mut self, at: u64, event: &str, more: &str) -> &mut Self {
        let payload = format!(
            r#"{{"session_id":"{}","hook_event_name":"{event}"{more}}}"#,
            self.session
        );
        if let Some(line) = events::line(payload.as_bytes(), at, true) {
            self.machine.event(&line, None);
        }
        self
    }

    fn hook(&mut self, event: &str, more: &str) -> &mut Self {
        self.now += 100;
        self.at(self.now, event, more)
    }

    fn prompt(&mut self, id: &str) -> &mut Self {
        self.hook(
            "UserPromptSubmit",
            &format!(r#","prompt_id":"{id}","prompt":"go""#),
        )
    }

    fn wake(&mut self, id: &str) -> &mut Self {
        let more = format!(r#","prompt_id":"{id}","prompt":"<task-notification>done""#);
        self.hook("UserPromptSubmit", &more)
    }

    fn stop(&mut self, running: &[&str]) -> &mut Self {
        let tasks: Vec<String> = running
            .iter()
            .map(|id| format!(r#"{{"id":"{id}","type":"subagent","status":"running"}}"#))
            .collect();
        self.hook(
            "Stop",
            &format!(r#","background_tasks":[{}]"#, tasks.join(",")),
        )
    }

    /// The internal agent that ends about a second after almost every turn.
    fn internal(&mut self) -> &mut Self {
        self.hook("SubagentStop", r#","agent_id":"x9","agent_type":"""#)
    }

    fn agent(&mut self, event: &str, id: &str) -> &mut Self {
        let more = format!(r#","agent_id":"{id}","agent_type":"general-purpose""#);
        self.hook(event, &more)
    }

    fn answer(&mut self) -> &mut Self {
        self.now += 100;
        self.machine.answered(self.now);
        self
    }

    #[track_caller]
    fn is(&mut self, state: SessionState, attention: bool, background: bool) -> &mut Self {
        let now = self.machine.status();
        assert_eq!(
            (now.state, now.attention, now.background),
            (state, attention, background)
        );
        self
    }

    #[track_caller]
    fn working(&mut self) -> &mut Self {
        self.is(Working, false, false)
    }

    #[track_caller]
    fn waiting(&mut self) -> &mut Self {
        self.is(Waiting, false, false)
    }

    #[track_caller]
    fn asking(&mut self) -> &mut Self {
        self.is(Waiting, true, false)
    }

    #[track_caller]
    fn background(&mut self) -> &mut Self {
        self.is(Working, false, true)
    }

    fn since(&self) -> Option<u64> {
        self.machine.status().since
    }
}

#[test]
fn nothing_is_known_before_the_first_event() {
    let mut tab = Tab::silent();
    assert_eq!(tab.machine.status(), Status::default());
    tab.prompt("1").is(Unknown, false, false);
    tab.answer().is(Unknown, false, false);
    tab.machine.child_gone(5000);
    tab.is(Unknown, false, false);
}

#[test]
fn a_start_and_a_plain_turn() {
    let mut tab = Tab::started();
    tab.waiting();
    assert_eq!(tab.since(), Some(1100));
    tab.prompt("1").working();
    tab.stop(&[]).waiting();
    let since = tab.since();
    tab.internal().waiting();
    tab.hook("Notification", r#","notification_type":"idle_prompt""#)
        .waiting();
    assert_eq!(
        tab.since(),
        since,
        "idle time starts with the end of the turn"
    );
}

#[test]
fn an_allowed_tool_and_a_failing_one() {
    let mut tab = Tab::started();
    tab.prompt("1");
    tab.hook("PostToolUse", "")
        .hook("PostToolUseFailure", "")
        .hook("PostToolBatch", "")
        .working();
    tab.stop(&[]).internal().waiting();
    tab.prompt("2")
        .hook("StopFailure", r#","error":"server_error""#)
        .waiting();
}

#[test]
fn a_permission_accepted_shows_working_from_the_answer() {
    let mut tab = Tab::started();
    tab.prompt("1").hook("PermissionRequest", "").asking();
    let since = tab.since();
    tab.hook(
        "Notification",
        r#","notification_type":"permission_prompt""#,
    )
    .asking();
    assert_eq!(tab.since(), since);
    tab.answer().working();
    tab.hook("PostToolUse", "")
        .hook("PostToolBatch", "")
        .stop(&[])
        .waiting();
}

#[test]
fn a_permission_refused_or_left_with_esc() {
    let mut tab = Tab::started();
    tab.prompt("1").hook("PermissionRequest", "").asking();
    tab.hook("Interrupt", r#","reason":"permission_denied""#)
        .waiting();
    // "No" with feedback: the turn goes on.
    tab.prompt("2")
        .hook("PermissionRequest", "")
        .hook("PostToolBatch", "")
        .working();
}

#[test]
fn a_question_and_a_plan_are_dialogs_like_the_others() {
    let mut tab = Tab::started();
    tab.prompt("1")
        .hook("PermissionRequest", r#","tool_name":"AskUserQuestion""#)
        .asking();
    tab.hook("PostToolUse", r#","tool_name":"AskUserQuestion""#)
        .working();
    tab.hook("PermissionRequest", r#","tool_name":"ExitPlanMode""#)
        .asking();
    tab.hook("Interrupt", r#","reason":"permission_denied""#)
        .waiting();
}

#[test]
fn a_key_does_not_close_a_question_or_a_plan() {
    for tool in ["AskUserQuestion", "ExitPlanMode"] {
        let more = format!(r#","tool_name":"{tool}""#);
        let mut tab = Tab::started();
        tab.prompt("1").hook("PermissionRequest", &more);
        tab.answer().answer().asking();
        tab.hook("PostToolUse", &more).working();
        // A subagent's likewise.
        let by = format!(r#"{more},"agent_id":"a1","agent_type":"general-purpose""#);
        tab.hook("PermissionRequest", &by).answer().asking();
    }
}

#[test]
fn two_dialogs_of_one_response() {
    let mut tab = Tab::started();
    tab.prompt("1")
        .hook("PermissionRequest", "")
        .answer()
        .working();
    tab.hook("PostToolUse", "")
        .hook("PermissionRequest", "")
        .asking();
    tab.answer().working();
}

#[test]
fn esc_in_an_answer() {
    let mut tab = Tab::started();
    tab.prompt("1")
        .hook("Interrupt", r#","reason":"stop""#)
        .waiting();
    // While an accepted tool runs.
    tab.prompt("2").hook("PermissionRequest", "").answer();
    tab.hook("Interrupt", r#","reason":"stop""#).waiting();
}

#[test]
fn a_message_queued_in_a_turn_without_tools_runs_after_it() {
    let mut tab = Tab::started();
    tab.prompt("1").prompt("1").working();
    // The turn of the queued message starts with no event of its own.
    tab.stop(&[]).internal().working();
    tab.stop(&[]).waiting();
}

#[test]
fn a_second_message_queued_in_the_turn_of_the_first_also_runs() {
    let mut tab = Tab::started();
    tab.prompt("1").prompt("1").stop(&[]).internal().working();
    // Sent with the id of the queued turn, which nothing has told before.
    tab.prompt("2").working();
    tab.stop(&[]).internal().working();
    tab.stop(&[]).waiting();
}

#[test]
fn a_task_report_in_mid_turn_keeps_the_queued_message() {
    let mut tab = Tab::started();
    tab.prompt("1").prompt("1").wake("2").stop(&[]).working();
    tab.stop(&[]).waiting();
}

#[test]
fn a_message_taken_into_the_turn_leaves_a_doubt_that_the_transcript_settles() {
    let mut tab = Tab::started();
    tab.prompt("p1").prompt("p1").prompt("p1");
    assert_eq!(tab.machine.doubt(), None, "the turn still runs");
    tab.stop(&[]).working();
    let doubt = tab.machine.doubt().unwrap();
    assert_eq!(
        (
            doubt.session.as_str(),
            doubt.queued,
            doubt.end,
            doubt.interrupted
        ),
        (S, (1300, 1400), 1500, false)
    );
    // The internal agent's end says nothing about the turn.
    tab.internal().working();
    tab.machine.settle(&doubt);
    tab.waiting();
    assert_eq!(tab.machine.status().since, Some(1500));
    assert_eq!(tab.machine.doubt(), None);
    // The next message is an ordinary one.
    tab.prompt("p2").working().stop(&[]).waiting();

    tab.prompt("p3")
        .prompt("p3")
        .hook("Interrupt", "")
        .working();
    let doubt = tab.machine.doubt().unwrap();
    assert!(doubt.interrupted);
    tab.machine.settle(&doubt);
    tab.waiting();

    tab.prompt("p4").prompt("p4").stop(&["a1"]);
    let doubt = tab.machine.doubt().unwrap();
    tab.machine.settle(&doubt);
    tab.is(Working, false, true);
}

#[test]
fn a_later_event_takes_the_doubt_away() {
    let doubted = || {
        let mut tab = Tab::started();
        tab.prompt("p1").prompt("p1").stop(&[]);
        let doubt = tab.machine.doubt().unwrap();
        (tab, doubt)
    };
    let tool = r#","tool_name":"Bash""#;
    for (event, more) in [
        ("UserPromptSubmit", r#","prompt_id":"p2","prompt":"go""#),
        ("PermissionRequest", tool),
        ("PostToolUse", tool),
        ("PostToolBatch", ""),
        ("Stop", ""),
        ("StopFailure", ""),
        ("Interrupt", ""),
        ("Notification", r#","notification_type":"idle_prompt""#),
        ("SessionStart", r#","source":"clear""#),
        ("SessionEnd", r#","reason":"other""#),
    ] {
        let (mut tab, doubt) = doubted();
        tab.hook(event, more);
        let before = tab.machine.status();
        assert_eq!(tab.machine.doubt(), None, "{event}");
        tab.machine.settle(&doubt);
        assert_eq!(tab.machine.status(), before, "{event}");
    }
    let (mut tab, _) = doubted();
    tab.machine.child_gone(tab.now + 1);
    assert_eq!(tab.machine.doubt(), None);

    // Without a queued message there is nothing to doubt.
    let mut tab = Tab::started();
    tab.prompt("p1").stop(&[]);
    assert_eq!(tab.machine.doubt(), None);
    tab.prompt("p2")
        .prompt("p2")
        .hook("PostToolBatch", "")
        .stop(&[]);
    assert_eq!(tab.machine.doubt(), None);
}

#[test]
fn a_message_queued_during_a_tool_is_taken_into_the_turn() {
    let mut tab = Tab::started();
    tab.prompt("1")
        .prompt("1")
        .hook("PostToolUse", "")
        .hook("PostToolBatch", "");
    tab.stop(&[]).waiting();
}

#[test]
fn esc_with_a_message_queued_runs_it_at_once() {
    let mut tab = Tab::started();
    tab.prompt("1")
        .prompt("1")
        .hook("Interrupt", r#","reason":"stop""#)
        .working();
    tab.stop(&[]).waiting();
}

#[test]
fn a_queued_message_that_never_ran_is_cleared_by_the_idle_notification() {
    let mut tab = Tab::started();
    tab.prompt("1").prompt("1").stop(&[]).working();
    tab.hook("Notification", r#","notification_type":"idle_prompt""#)
        .waiting();
}

#[test]
fn parallel_tools_with_one_dialog() {
    let mut tab = Tab::started();
    tab.prompt("1").hook("PermissionRequest", "").asking();
    // The reads beside it finish while the dialog is open: their ends start
    // before the dialog's hook does.
    tab.at(tab.now - 5, "PostToolUse", "").asking();
    tab.answer().working();

    // One that ends after the dialog opened is told apart by its tool.
    tab.hook("PermissionRequest", r#","tool_name":"Write""#);
    tab.hook("PostToolUse", r#","tool_name":"Read""#).asking();
    tab.hook("PostToolUse", r#","tool_name":"Write""#).working();
}

#[test]
fn a_dialog_raised_by_a_subagent() {
    let mut tab = Tab::started();
    tab.prompt("1")
        .agent("SubagentStart", "a1")
        .hook("PostToolBatch", "");
    tab.stop(&["a1"]).internal().background();
    tab.hook("PermissionRequest", r#","agent_id":"a1""#)
        .is(Waiting, true, true);
    // The main turn's own events leave the subagent's dialog alone.
    tab.prompt("2").stop(&["a1"]).is(Waiting, true, true);
    tab.answer().background();
    // Esc there sends no Interrupt, only the end of the agent's batch.
    tab.hook("PermissionRequest", r#","agent_id":"a1""#);
    tab.hook("PostToolBatch", r#","agent_id":"a1""#)
        .background();
    tab.hook("PermissionRequest", r#","agent_id":"a1""#);
    tab.agent("SubagentStop", "a1").waiting();
}

#[test]
fn subagents_outlive_the_turn_and_the_session_wakes_by_itself() {
    let mut tab = Tab::started();
    tab.prompt("1")
        .hook("PostToolUse", "")
        .agent("SubagentStart", "a1")
        .hook("PostToolBatch", "");
    tab.stop(&["a1"]).background();
    let since = tab.since();
    tab.hook("PostToolUse", r#","agent_id":"a1""#)
        .internal()
        .background();
    assert_eq!(tab.since(), since);
    tab.agent("SubagentStop", "a1").waiting();
    tab.wake("2").working();
    tab.stop(&[]).waiting();
}

#[test]
fn a_quick_subagent_ends_before_the_turn_does() {
    let mut tab = Tab::started();
    tab.prompt("1")
        .agent("SubagentStart", "a1")
        .agent("SubagentStop", "a1");
    tab.stop(&[]).waiting();
    tab.wake("2").stop(&[]).waiting();
}

#[test]
fn stopped_agents_send_no_stop_and_the_next_turn_end_drops_them() {
    let mut tab = Tab::started();
    tab.prompt("1")
        .agent("SubagentStart", "a1")
        .stop(&["a1"])
        .background();
    tab.wake("2").working();
    tab.stop(&[]).waiting();
}

#[test]
fn a_version_without_the_list_of_tasks_goes_by_the_start_and_stop_of_agents() {
    let mut tab = Tab::started();
    tab.prompt("1")
        .agent("SubagentStart", "a1")
        .hook("Stop", "")
        .background();
    tab.agent("SubagentStop", "a1").waiting();
}

#[test]
fn a_subagent_stop_without_a_type_is_ignored() {
    let mut tab = Tab::started();
    tab.prompt("1")
        .hook("PermissionRequest", "")
        .internal()
        .asking();
}

#[test]
fn clear_compact_exit_and_resume() {
    let mut tab = Tab::started();
    tab.prompt("1").stop(&[]);
    let since = tab.since();
    tab.internal()
        .hook("SessionStart", r#","source":"compact""#)
        .waiting();
    assert_eq!(
        tab.since(),
        since,
        "/compact does not restart the idle time"
    );
    // Automatic compaction happens in the middle of a turn.
    tab.prompt("2")
        .hook("SessionStart", r#","source":"compact""#)
        .working();

    tab.hook("SessionEnd", r#","reason":"clear""#).working();
    tab.session = T;
    tab.hook("SessionStart", r#","source":"clear""#).waiting();
    assert_eq!(tab.since(), Some(tab.now));
    tab.hook("SessionEnd", r#","reason":"clear""#);
    tab.hook("SessionStart", r#","source":"clear""#).waiting();
    assert_eq!(
        tab.since(),
        Some(tab.now),
        "a new session has not been idle"
    );
    tab.prompt("3").working();

    tab.hook("SessionEnd", r#","reason":"prompt_input_exit""#)
        .is(Ended, false, false);
    assert_eq!(tab.since(), Some(tab.now));
    tab.prompt("4").is(Ended, false, false);

    let line = events::line(
        format!(r#"{{"session_id":"{S}","hook_event_name":"SessionStart","source":"resume"}}"#)
            .as_bytes(),
        9000,
        true,
    )
    .unwrap();
    tab.machine.event(&line, Some(42));
    tab.session = S;
    tab.waiting();
    assert_eq!(tab.since(), Some(42), "the last activity of the transcript");
    tab.machine.event(&line, None);
    assert_eq!(tab.since(), None);
}

/// A message from another session, taken into the turn after its last tool: the hook
/// tells it with the turn's own prompt id, just after the batch.
#[test]
fn a_message_taken_late_into_a_turn_that_leaves_subagents() {
    let mut tab = Tab::started();
    tab.prompt("1")
        .hook("PostToolUse", r#","tool_name":"Agent""#);
    tab.agent("SubagentStart", "a1");
    tab.hook("PostToolBatch", "").stop(&["a1"]);
    tab.is(Working, false, true);
    tab.prompt("2")
        .hook("PostToolUse", r#","tool_name":"Agent""#);
    tab.agent("SubagentStart", "a2");
    tab.hook("PostToolBatch", "").prompt("2");
    let told = tab.now;
    tab.stop(&["a1", "a2"]).working();

    let doubt = tab.machine.doubt().unwrap();
    assert_eq!((doubt.queued, doubt.end), ((told, told), tab.now));
    tab.agent("PostToolUse", "a1").agent("PostToolBatch", "a2");
    tab.machine.settle(&doubt);
    tab.is(Working, false, true);
    assert_eq!(tab.since(), Some(doubt.end));

    // One ends and wakes the session, the other goes on.
    tab.agent("SubagentStop", "a1").prompt("3").working();
    tab.stop(&["a2"]).is(Working, false, true);
}

#[test]
fn events_of_another_session_are_ignored() {
    let mut tab = Tab::started();
    tab.prompt("1");
    tab.session = T;
    tab.stop(&[]).hook("PermissionRequest", "").working();
    tab.hook("SessionEnd", r#","reason":"prompt_input_exit""#)
        .working();
}

#[test]
fn events_a_few_milliseconds_out_of_order() {
    let mut tab = Tab::started();
    tab.prompt("1").stop(&[]);
    let stopped = tab.now;
    tab.at(stopped - 3, "PostToolUse", "").waiting();
    tab.at(stopped - 2, "PostToolBatch", "").waiting();
    tab.prompt("2").hook("Interrupt", "");
    tab.at(tab.now - 4, "PermissionRequest", "").waiting();
    // A subagent's start that arrives after its end.
    tab.prompt("3").agent("SubagentStop", "a1");
    tab.at(tab.now - 4, "SubagentStart", r#","agent_id":"a1""#)
        .stop(&[])
        .waiting();
    // A clock set back is not an old event.
    tab.now = 200_000;
    tab.prompt("4").at(100, "Stop", "").waiting();
}

#[test]
fn claude_gone_without_saying_so_and_the_shell_ending() {
    let mut tab = Tab::started();
    tab.prompt("1");
    assert!(tab.machine.expects_child());
    tab.machine.child_gone(5000);
    tab.is(Ended, false, false);
    assert!(!tab.machine.expects_child());
    assert_eq!(tab.since(), Some(5000));
    // Anything it says after that shows it was still there.
    tab.now = 6000;
    tab.stop(&[]).waiting();

    let mut left = Tab::started();
    left.hook("SessionEnd", r#","reason":"other""#)
        .is(Ended, false, false);
    left.prompt("1").is(Ended, false, false);

    let mut shell = Tab::silent();
    shell.machine.shell_ended(7);
    shell.is(Ended, false, false);
}

/// A window opened on a background session that waits already: no event of the dialog comes.
#[test]
fn a_background_session_is_taken_up_as_it_waits() {
    let taken = |activity| {
        let mut tab = Tab::silent();
        tab.machine.background(S, Some(activity), Some(500), 1000);
        assert_eq!(tab.since(), Some(500));
        tab
    };
    taken(Activity::Idle).waiting();
    taken(Activity::Waiting(Asks::Other)).waiting();
    taken(Activity::Waiting(Asks::Permission))
        .asking()
        .answer()
        .working();
    // One key does not answer a whole question.
    let mut asked = taken(Activity::Waiting(Asks::Input));
    asked.asking().answer().asking();
    asked.stop(&[]).waiting();
}

#[test]
fn the_hook_in_claudes_settings_alone_tells_nothing_but_the_end() {
    let start = |session: &str, source: &str, plugin| {
        let payload = format!(
            r#"{{"session_id":"{session}","hook_event_name":"SessionStart","source":"{source}"}}"#
        );
        events::line(payload.as_bytes(), 10, plugin).unwrap()
    };
    let mut tab = Tab::silent();
    tab.machine.event(&start(S, "startup", false), None);
    tab.is(Unknown, false, false);
    // With the plugin as well, both run.
    tab.machine.event(&start(S, "startup", true), None);
    tab.machine.event(&start(S, "startup", false), None);
    tab.waiting();
    // A Claude started inside the session does not take the tab over.
    tab.machine.event(&start(T, "startup", false), None);
    tab.waiting();
    // One started by hand after the tab's own has ended is not followed.
    tab.hook("SessionEnd", r#","reason":"prompt_input_exit""#);
    tab.machine.event(&start(T, "startup", false), None);
    tab.is(Unknown, false, false);
}

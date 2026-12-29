//! What a tab's Claude session is doing, worked out from the hook's lines and from what
//! the application sees itself. Pure: no files, no clock.

use std::collections::HashMap;

use serde::Serialize;

use crate::background::{Activity, Asks};
use crate::events::{Event, Line, Source};

/// Hooks run at the same time, so their lines come a little out of order. A difference
/// larger than this means that the clock was set back.
const HELD_UP_MS: u64 = 10_000;

/// How long a command a subagent left running counts as its work. After that it is taken
/// for one left on purpose, such as a dev server.
pub const COMMAND_COUNTS_MS: u64 = 30 * 60 * 1000;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SessionState {
    #[default]
    Unknown,
    Working,
    Waiting,
    Ended,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub struct Status {
    pub state: SessionState,
    /// Waiting for an answer to a permission or a question.
    pub attention: bool,
    /// The main turn is over, subagents still run.
    pub background: bool,
    /// When this state began, Unix milliseconds.
    pub since: Option<u64>,
    /// Set while the session waits and a command is left running in the background: since
    /// when the oldest one runs.
    #[serde(rename = "commandSince", skip_serializing_if = "Option::is_none")]
    pub command_since: Option<u64>,
}

#[derive(Debug)]
struct Dialog {
    /// The subagent that asks; `None` for the main session.
    agent: Option<String>,
    tool: Option<String>,
    at: u64,
}

/// Whether a line of time `at` was only held up, being a little older than `than`.
fn held_up(at: u64, than: u64) -> bool {
    at < than && than - at <= HELD_UP_MS
}

/// A shell or a Monitor in the background.
#[derive(Debug)]
struct Command {
    /// The subagent that started it; `None` for the main session, or when the start was
    /// not seen.
    owner: Option<String>,
    /// When it started, or when it was first listed.
    at: u64,
    /// The newest list of background tasks has it.
    listed: bool,
    /// Past `COMMAND_COUNTS_MS`.
    old: bool,
}

#[derive(Debug, Clone, Copy)]
struct End {
    /// Seen by the application, not said by Claude.
    observed: bool,
    at: u64,
}

/// A session kept busy after its turn only by a message that counted as queued. Claude
/// Code may have taken that message into the turn, which no hook tells; the transcript
/// does (`transcripts::queue_was_empty`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Doubt {
    pub session: String,
    /// When the first and the last such message of the turn were sent.
    pub queued: (u64, u64),
    /// When the turn ended.
    pub end: u64,
    /// Ended by the user, not by itself.
    pub interrupted: bool,
}

/// The session being followed.
#[derive(Debug, Default)]
struct Session {
    id: String,
    /// The plugin's hooks tell what it does.
    followed: bool,
    busy: bool,
    /// When the event that last decided `busy` started.
    turn_at: u64,
    /// Of the turn that runs; `None` for the turn of a queued message, which
    /// starts with an id no event has told.
    prompt: Option<String>,
    /// Messages sent during the turn: when the first and the last were. Their own
    /// turn may start unannounced.
    queued: Option<(u64, u64)>,
    /// Set from the end of a turn with such messages until another event says what
    /// the session does.
    doubt: Option<Doubt>,
    /// Oldest first.
    dialogs: Vec<Dialog>,
    /// Running subagents, and since when.
    agents: HashMap<String, u64>,
    /// Ended subagents: a start that arrives late must not bring one back.
    gone: HashMap<String, u64>,
    /// Commands in the background, by task id.
    commands: HashMap<String, Command>,
    /// When the newest list of them was made.
    listed_at: u64,
}

impl Session {
    fn new(id: &str, followed: bool, at: u64) -> Self {
        Self {
            id: id.to_string(),
            followed,
            turn_at: at,
            ..Self::default()
        }
    }

    fn fresh(&self, at: u64) -> bool {
        at >= self.turn_at || self.turn_at - at > HELD_UP_MS
    }

    /// The main turn goes to `busy`, unless a later event already decided.
    fn turn(&mut self, at: u64, busy: bool) -> bool {
        let fresh = self.fresh(at);
        if fresh {
            self.busy = busy;
            self.turn_at = at;
            self.doubt = None;
        }
        fresh
    }

    /// The turn ended; a queued message keeps the session busy.
    fn end_turn(&mut self, at: u64, interrupted: bool) {
        if self.fresh(at) {
            let queued = self.queued.take();
            self.turn(at, queued.is_some());
            self.close(None, None, at);
            if let Some(queued) = queued {
                self.prompt = None;
                self.doubt = Some(Doubt {
                    session: self.id.clone(),
                    queued,
                    end: at,
                    interrupted,
                });
            }
        }
    }

    /// Whether a command counts as work: a subagent ended a run and still waits for it.
    /// Those of the main session do not.
    fn counts(&self, command: &Command) -> bool {
        command.listed
            && !command.old
            && command.owner.as_ref().is_some_and(|owner| {
                self.gone.contains_key(owner) && !self.agents.contains_key(owner)
            })
    }

    /// Since when the oldest command runs that is left there, not counted as work.
    fn left_since(&self) -> Option<u64> {
        let works = |c: &Command| {
            !c.old
                && c.owner
                    .as_ref()
                    .is_some_and(|o| self.agents.contains_key(o))
        };
        self.commands
            .values()
            .filter(|c| c.listed && !self.counts(c) && !works(c))
            .map(|c| c.at)
            .min()
    }

    fn started(&mut self, task: &str, owner: Option<&str>, at: u64) {
        let command = self.commands.entry(task.to_string()).or_insert(Command {
            owner: None,
            at,
            listed: false,
            old: false,
        });
        command.owner = owner.map(String::from);
        command.at = command.at.min(at);
    }

    /// The commands that run, as a `Stop` or a `SubagentStop` of time `at` lists them.
    fn list(&mut self, running: &[String], at: u64) {
        // A held up list is older than what is known already.
        if held_up(at, self.listed_at) {
            return;
        }
        self.listed_at = at;
        let agents = &self.agents;
        self.commands.retain(|id, command| {
            command.listed = running.contains(id);
            // Kept: one started after the list was made, and one of a subagent that
            // still works, whose own end tells.
            command.listed
                || held_up(at, command.at)
                || command
                    .owner
                    .as_ref()
                    .is_some_and(|o| agents.contains_key(o))
        });
        for id in running {
            self.commands.entry(id.clone()).or_insert(Command {
                owner: None,
                at,
                listed: true,
                old: false,
            });
        }
    }

    /// Marks the commands past the limit.
    fn expire(&mut self, now: u64) {
        for command in self.commands.values_mut() {
            // The clock was set back: counted from here, or it would count for hours.
            if command.at > now + HELD_UP_MS {
                command.at = now;
            }
            command.old |= now >= command.at + COMMAND_COUNTS_MS;
        }
    }

    /// Closes the dialog of `agent` opened before `at`; with a `tool`, only its own.
    fn close(&mut self, agent: Option<&str>, tool: Option<&str>, at: u64) {
        self.dialogs.retain(|dialog| {
            let other = matches!((tool, &dialog.tool), (Some(a), Some(b)) if a != b);
            dialog.agent.as_deref() != agent || dialog.at > at || other
        });
    }

    fn apply(&mut self, line: &Line) {
        let at = line.at;
        let agent = line.agent.as_deref();
        match &line.event {
            Event::Start { .. } | Event::End { .. } => {}
            Event::Prompt { prompt, task } => {
                if !self.fresh(at) {
                    return;
                }
                let same = self.prompt.is_none() || *prompt == self.prompt;
                // Versions without prompt ids can not tell a queued message.
                if self.busy && !task && prompt.is_some() && same {
                    let first = self.queued.map_or(at, |(first, _)| first);
                    self.queued = Some((first, at));
                } else {
                    // A report of a task does not take back what the user queued.
                    self.queued = self.queued.filter(|_| *task);
                    self.close(None, None, at);
                }
                self.prompt = prompt.clone();
                self.turn(at, true);
            }
            Event::Ask { tool } => {
                // Already over: the turn ended, or the agent did.
                let over = match agent {
                    None => !self.fresh(at),
                    Some(agent) => self.gone.get(agent).is_some_and(|gone| *gone >= at),
                };
                if !over {
                    if agent.is_none() {
                        self.doubt = None;
                    }
                    self.dialogs.retain(|d| d.agent.as_deref() != agent);
                    self.dialogs.push(Dialog {
                        agent: line.agent.clone(),
                        tool: tool.clone(),
                        at,
                    });
                }
            }
            Event::Tool { tool, started } => {
                if let Some(task) = started {
                    self.started(task, agent, at);
                }
                self.close(agent, tool.as_deref(), at);
                if agent.is_none() {
                    self.turn(at, true);
                }
            }
            Event::Batch => {
                self.close(agent, None, at);
                if agent.is_none() && self.turn(at, true) {
                    self.queued = None;
                }
            }
            Event::Stop { agents, commands } => {
                self.end_turn(at, false);
                if let Some(running) = agents {
                    self.agents.retain(|_, started| held_up(at, *started));
                    for id in running {
                        if !self.gone.contains_key(id) {
                            self.agents.entry(id.clone()).or_insert(at);
                        }
                    }
                }
                if let Some(commands) = commands {
                    self.list(commands, at);
                }
            }
            Event::Interrupt => self.end_turn(at, true),
            Event::Failure | Event::Idle => {
                if self.turn(at, false) {
                    self.queued = None;
                    self.close(None, None, at);
                }
            }
            Event::AgentStart => {
                let Some(agent) = agent else { return };
                let late = self
                    .gone
                    .get(agent)
                    .is_some_and(|gone| *gone == at || held_up(at, *gone));
                if !late {
                    self.gone.remove(agent);
                    self.agents.insert(agent.to_string(), at);
                }
            }
            Event::AgentStop { typed, commands } => {
                if let Some(agent) = agent.filter(|_| *typed) {
                    self.agents.remove(agent);
                    self.gone.insert(agent.to_string(), at);
                    self.dialogs.retain(|d| d.agent.as_deref() != Some(agent));
                }
                // The internal agents list the same tasks. After the removal: the list
                // judges the commands of the agent that ends.
                if let Some(commands) = commands {
                    self.list(commands, at);
                }
            }
        }
    }
}

#[derive(Debug, Default)]
pub struct Machine {
    session: Option<Session>,
    ended: Option<End>,
    status: Status,
}

impl Machine {
    /// A line of the tab's file. `last_activity` is that of the transcript, for a
    /// resumed session.
    pub fn event(&mut self, line: &Line, last_activity: Option<u64>) {
        self.tick(line.at);
        let same = self
            .session
            .as_ref()
            .is_some_and(|s| s.id.eq_ignore_ascii_case(&line.session));
        match line.event {
            Event::Start { source } => return self.start(line, source, last_activity),
            Event::End { follows } => {
                if follows || !(same || self.session.is_none()) {
                    return;
                }
                self.end(false, line.at);
            }
            _ => {
                if !same {
                    return;
                }
                match self.ended {
                    // It is still there after all.
                    Some(end) if end.observed && line.at > end.at => self.ended = None,
                    Some(_) => return,
                    None => {}
                }
                let session = self.session.as_mut().filter(|s| s.followed);
                let Some(session) = session else { return };
                session.apply(line);
            }
        }
        self.refresh(line.at);
    }

    fn start(&mut self, line: &Line, source: Source, last_activity: Option<u64>) {
        let alive = self.session.is_some() && self.ended.is_none();
        if source == Source::Compact {
            // Automatic compaction happens in the middle of a turn: nothing changes.
            if let Some(session) = self.session.as_mut().filter(|_| line.plugin) {
                session.id = line.session.clone();
            }
            return;
        }
        // Without the plugin: the second hook of the same start, or a Claude run
        // inside the tab's own.
        if !line.plugin && alive {
            return;
        }
        self.session = Some(Session::new(&line.session, line.plugin, line.at));
        self.ended = None;
        // Nothing of the session before carries over, its idle time included.
        self.status = Status::default();
        self.refresh(line.at);
        if line.plugin && source == Source::Resume {
            self.status.since = last_activity;
        }
    }

    /// A session that runs in the background, taken up from what Claude Code says about it,
    /// since no start of it was seen. Its events count from here on. Nothing changes for one
    /// already followed. `since` is when a waiting one was last active.
    pub fn background(
        &mut self,
        id: &str,
        activity: Option<Activity>,
        since: Option<u64>,
        at: u64,
    ) {
        let followed = self
            .session
            .as_ref()
            .is_some_and(|s| s.followed && s.id.eq_ignore_ascii_case(id));
        if followed && self.ended.is_none_or(|end| !end.observed) {
            return;
        }
        let mut session = Session::new(id, true, at);
        // A dialog is in the middle of a turn. Which agent asks is not said, nor the tool: for
        // a question any will do that one key does not answer.
        let tool = match activity {
            Some(Activity::Waiting(Asks::Permission)) => Some(None),
            Some(Activity::Waiting(Asks::Input)) => Some(Some("AskUserQuestion".to_string())),
            _ => None,
        };
        session.dialogs.extend(tool.map(|tool| Dialog {
            agent: None,
            tool,
            at,
        }));
        let idle = matches!(
            activity,
            Some(Activity::Idle | Activity::Waiting(Asks::Other))
        );
        session.busy = !idle;
        self.session = Some(session);
        self.ended = None;
        self.status = Status::default();
        self.refresh(at);
        if self.status.state == SessionState::Waiting && since.is_some() {
            self.status.since = since;
        }
    }

    /// Enter or a digit reached the terminal: it answers the oldest dialog. Nothing
    /// else says that a permission was given until the tool has run. Not so for a
    /// question or a plan: one key may answer only a part, and the end of the tool
    /// follows the whole answer at once.
    pub fn answered(&mut self, at: u64) {
        let Some(session) = &mut self.session else {
            return;
        };
        let asks = |tool: &Option<String>| {
            matches!(tool.as_deref(), Some("AskUserQuestion" | "ExitPlanMode"))
        };
        if session
            .dialogs
            .first()
            .is_none_or(|d| d.at > at || asks(&d.tool))
        {
            return;
        }
        match session.dialogs.remove(0).agent {
            None => {
                session.busy = true;
                session.doubt = None;
            }
            Some(agent) => {
                session.agents.entry(agent).or_insert(at);
            }
        }
        self.refresh(at);
    }

    /// What only the passing of time changes: a command past `COMMAND_COUNTS_MS`.
    pub fn tick(&mut self, now: u64) {
        if self.ended.is_some() {
            return;
        }
        let Some(session) = self.session.as_mut().filter(|s| s.followed) else {
            return;
        };
        session.expire(now);
        // Not the moment the limit passed: after a sleep the wait would be hours old at
        // once, and the session would never be counted as waiting.
        self.refresh(now);
    }

    pub fn doubt(&self) -> Option<Doubt> {
        self.session.as_ref().and_then(|s| s.doubt.clone())
    }

    /// The message was not waiting: the turn of `doubt` was the last one. Nothing
    /// changes when an event has said more since.
    pub fn settle(&mut self, doubt: &Doubt) {
        let Some(session) = &mut self.session else {
            return;
        };
        if session.doubt.as_ref() != Some(doubt) {
            return;
        }
        session.busy = false;
        session.doubt = None;
        self.refresh(doubt.end);
    }

    /// Whether the session needs a process under the tab's shell.
    pub fn expects_child(&self) -> bool {
        self.session.is_some() && self.ended.is_none()
    }

    /// The shell runs nothing, though Claude never said that it left.
    pub fn child_gone(&mut self, at: u64) {
        if self.expects_child() {
            self.end(true, at);
            self.refresh(at);
        }
    }

    pub fn shell_ended(&mut self, at: u64) {
        if self.ended.is_none_or(|end| end.observed) {
            self.end(false, at);
            self.refresh(at);
        }
    }

    pub fn status(&self) -> Status {
        self.status
    }

    fn end(&mut self, observed: bool, at: u64) {
        self.ended = Some(End { observed, at });
        if let Some(session) = &mut self.session {
            session.busy = false;
            session.queued = None;
            session.doubt = None;
            session.dialogs.clear();
            session.agents.clear();
            session.commands.clear();
        }
    }

    fn refresh(&mut self, at: u64) {
        let mut now = Status::default();
        if self.ended.is_some() {
            now.state = SessionState::Ended;
        } else if let Some(session) = self.session.as_ref().filter(|s| s.followed) {
            let waits = session.commands.values().any(|c| session.counts(c));
            now.background = !session.busy && (!session.agents.is_empty() || waits);
            now.attention = !session.dialogs.is_empty();
            now.state = match now.attention || !(session.busy || now.background) {
                true => SessionState::Waiting,
                false => SessionState::Working,
            };
            if now.state == SessionState::Waiting {
                now.command_since = session.left_since();
            }
        }
        let before = self.status;
        let changed = (now.state, now.attention, now.background)
            != (before.state, before.attention, before.background);
        now.since = match (now.state, changed) {
            (SessionState::Unknown, _) => None,
            (_, true) => Some(at),
            (_, false) => before.since,
        };
        self.status = now;
    }
}

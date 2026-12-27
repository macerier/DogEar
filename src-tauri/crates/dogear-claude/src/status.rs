//! What a tab's Claude session is doing, worked out from the hook's lines and from what
//! the application sees itself. Pure: no files, no clock.

use std::collections::HashMap;

use serde::Serialize;

use crate::events::{Event, Line, Source};

/// Hooks run at the same time, so their lines come a little out of order. A difference
/// larger than this means that the clock was set back.
const HELD_UP_MS: u64 = 10_000;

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
}

#[derive(Debug)]
struct Dialog {
    /// The subagent that asks; `None` for the main session.
    agent: Option<String>,
    tool: Option<String>,
    at: u64,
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
            Event::Tool { tool } => {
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
            Event::Stop { agents } => {
                self.end_turn(at, false);
                if let Some(running) = agents {
                    self.agents.retain(|_, started| *started > at);
                    for id in running {
                        if !self.gone.contains_key(id) {
                            self.agents.entry(id.clone()).or_insert(at);
                        }
                    }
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
                if self.gone.get(agent).is_none_or(|gone| *gone < at) {
                    self.gone.remove(agent);
                    self.agents.insert(agent.to_string(), at);
                }
            }
            Event::AgentStop { typed } => {
                let Some(agent) = agent.filter(|_| *typed) else {
                    return;
                };
                self.agents.remove(agent);
                self.gone.insert(agent.to_string(), at);
                self.dialogs.retain(|d| d.agent.as_deref() != Some(agent));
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
        }
    }

    fn refresh(&mut self, at: u64) {
        let mut now = Status::default();
        if self.ended.is_some() {
            now.state = SessionState::Ended;
        } else if let Some(session) = self.session.as_ref().filter(|s| s.followed) {
            now.background = !session.busy && !session.agents.is_empty();
            now.attention = !session.dialogs.is_empty();
            now.state = match now.attention || !(session.busy || now.background) {
                true => SessionState::Waiting,
                false => SessionState::Working,
            };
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

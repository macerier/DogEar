//! Notices a resume that did not work: Claude is gone and no session started.

use std::time::Duration;

const GONE_AFTER_SEEN: Duration = Duration::from_secs(5);
const NEVER_SEEN: Duration = Duration::from_secs(20);
const SETTLED: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WatchEvent {
    /// Show `resume_failed`. The session id is kept.
    Failed,
    /// A session started after all: take the message back.
    Withdrawn,
}

#[derive(Debug, Default, PartialEq, Eq)]
enum Phase {
    #[default]
    Watching,
    Failed,
    Finished,
}

/// One per tab started with a resume.
#[derive(Debug, Default)]
pub struct ResumeWatch {
    phase: Phase,
    seen: bool,
    present_since: Option<Duration>,
    absent_since: Option<Duration>,
}

impl ResumeWatch {
    pub fn new() -> Self {
        Self::default()
    }

    /// `elapsed` is the time since the launch, `has_child` whether the shell has
    /// a process under it, `session_started` whether the hook wrote a session
    /// start since the launch.
    pub fn observe(
        &mut self,
        elapsed: Duration,
        has_child: bool,
        session_started: bool,
    ) -> Option<WatchEvent> {
        if self.phase == Phase::Finished {
            return None;
        }
        if session_started {
            let failed = self.phase == Phase::Failed;
            self.phase = Phase::Finished;
            return failed.then_some(WatchEvent::Withdrawn);
        }
        if self.phase == Phase::Failed {
            return None;
        }
        if has_child {
            self.seen = true;
            self.absent_since = None;
            if elapsed.saturating_sub(*self.present_since.get_or_insert(elapsed)) >= SETTLED {
                self.phase = Phase::Finished;
            }
            return None;
        }
        self.present_since = None;
        let gone = if self.seen {
            elapsed.saturating_sub(*self.absent_since.get_or_insert(elapsed)) >= GONE_AFTER_SEEN
        } else {
            elapsed >= NEVER_SEEN
        };
        gone.then(|| {
            self.phase = Phase::Failed;
            WatchEvent::Failed
        })
    }

    /// Nothing can happen any more, so the watch can be dropped.
    pub fn finished(&self) -> bool {
        self.phase == Phase::Finished
    }
}

/// Longest a Claude tab has a process under its shell before its session has to
/// have been recorded.
const UNRECORDED_AFTER: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RecordEvent {
    /// Show `session_untracked`.
    Untracked,
    /// A record arrived after that: take the message back.
    Recorded,
}

/// One per started Claude tab, until the hook has written a record for it.
#[derive(Debug, Default)]
pub struct RecordWatch {
    present_since: Option<Duration>,
    raised: bool,
}

impl RecordWatch {
    /// `elapsed` and `has_child` as for [`ResumeWatch::observe`], `recorded`
    /// whether the hook wrote anything since the launch. Nothing is left to
    /// watch once it did.
    pub fn observe(
        &mut self,
        elapsed: Duration,
        has_child: bool,
        recorded: bool,
    ) -> Option<RecordEvent> {
        if recorded {
            return std::mem::take(&mut self.raised).then_some(RecordEvent::Recorded);
        }
        if self.raised {
            return None;
        }
        if !has_child {
            self.present_since = None;
            return None;
        }
        let since = *self.present_since.get_or_insert(elapsed);
        self.raised = elapsed.saturating_sub(since) >= UNRECORDED_AFTER;
        self.raised.then_some(RecordEvent::Untracked)
    }

    /// Whether the next call needs to know about the shell's processes.
    pub fn needs_child(&self) -> bool {
        !self.raised
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_process_without_a_record_for_thirty_seconds_is_reported_once() {
        let at = Duration::from_secs;
        let mut watch = RecordWatch::default();
        assert_eq!(watch.observe(at(1), true, false), None);
        assert_eq!(watch.observe(at(20), false, false), None);
        // The time starts over with the next process.
        assert_eq!(watch.observe(at(25), true, false), None);
        assert_eq!(watch.observe(at(54), true, false), None);
        assert_eq!(
            watch.observe(at(55), true, false),
            Some(RecordEvent::Untracked)
        );
        assert!(!watch.needs_child());
        assert_eq!(watch.observe(at(90), true, false), None);
        assert_eq!(
            watch.observe(at(91), false, true),
            Some(RecordEvent::Recorded)
        );

        let mut in_time = RecordWatch::default();
        assert_eq!(in_time.observe(at(1), true, false), None);
        assert_eq!(in_time.observe(at(2), true, true), None);
    }
}

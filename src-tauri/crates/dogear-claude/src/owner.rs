//! Which tab a background session belongs to. Claude Code runs those under one service for
//! each configuration folder, with the environment of whatever started it: `DOGEAR_TAB_ID`
//! names a tab that may have nothing to do with the session. The records of the tabs tell
//! whose conversation it is.

use crate::record::SessionRecord;

/// Longest from a move to the background to the end of the old session and to the start of
/// its copy. What ends earlier was left for good and moved by somebody else; what starts later
/// is a copy that was stopped and woken.
const MOVE_MS: u64 = 60_000;

/// An event of a session that runs in the background.
#[derive(Debug, Clone, Copy)]
pub struct Background<'a> {
    pub session_id: &'a str,
    pub job_id: &'a str,
    /// The source of a `SessionStart`; `None` for the other events.
    pub start: Option<&'a str>,
    pub ends: bool,
    /// When the hook started, in Unix milliseconds.
    pub at: u64,
}

/// A move to the background, as the job of the copy tells it.
#[derive(Debug, Clone)]
pub struct Move {
    pub from: String,
    /// In Unix milliseconds.
    pub at: u64,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Found<'a> {
    None,
    One(&'a str),
    Several,
}

fn pick<'a>(
    records: &'a [(String, SessionRecord)],
    accept: impl Fn(&SessionRecord) -> bool,
) -> Found<'a> {
    let mut tabs = records
        .iter()
        .filter(|(_, r)| accept(r))
        .map(|(tab, _)| tab);
    match (tabs.next(), tabs.next()) {
        (None, _) => Found::None,
        (Some(tab), None) => Found::One(tab),
        _ => Found::Several,
    }
}

/// The one tab the event is for: the one that holds the session or its job or, for a copy
/// that was just made, the one that held the original when it was moved. `None` for a session
/// of no tab, `Several` when more than one could have it and so nobody gets it.
pub fn find<'a>(
    records: &'a [(String, SessionRecord)],
    event: &Background,
    moved: impl FnOnce() -> Option<Move>,
) -> Found<'a> {
    // `/clear`, `/branch` and `/resume` give a job another session. A `startup` does not: it
    // would be another Claude, run from inside the job.
    let same_job = event.start != Some("startup");
    let holders = pick(records, |r| {
        // The late end of a job that was stopped and resumed in the tab.
        let over = event.ends && r.job_id.is_none();
        (r.holds(event.session_id) && !over) || (same_job && r.runs_in(event.job_id))
    });
    if holders != Found::None || event.start != Some("fork") {
        return holders;
    }
    // A copy that had no turn yet says `fork` again each time it is woken, and its job still
    // names the original. By then the tab may have gone on with that one.
    let near = |at: u64, moved: &Move| at.abs_diff(moved.at) <= MOVE_MS;
    let Some(moved) = moved().filter(|moved| near(event.at, moved)) else {
        return Found::None;
    };
    pick(records, |r| {
        let held = r.holds(&moved.from) && r.at <= moved.at;
        let left = r.session_id.is_none()
            && r.held_before(&moved.from)
            && r.previous_at.is_some_and(|at| at <= moved.at)
            && near(r.at, &moved);
        held || left
    })
}

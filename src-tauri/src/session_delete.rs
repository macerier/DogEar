//! The commands that delete past sessions and show their transcripts. The page names sessions
//! by id only; every path is found here, and found again at the moment of deleting.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use dogear_claude::background;
use dogear_claude::launch::is_uuid;
use dogear_claude::record;
use dogear_claude::session_files::{self, SessionFiles, GONE};
use dogear_claude::status::SessionState;
use dogear_claude::transcripts;
use dogear_core::model::State;
use serde::Serialize;
use uuid::Uuid;

use crate::background_tabs;
use crate::commands::{blocking, Answer, Store};
use crate::recycle::RecycleBin;
use crate::sessions::TabSession;
use crate::state::Shared;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeletePlan {
    id: String,
    title: Option<String>,
    last_activity: Option<String>,
    transcript: Option<PathBuf>,
    /// What goes with the transcript.
    others: Vec<PathBuf>,
    size: u64,
    /// Why it is left alone.
    blocked: Option<String>,
    /// The tab to go to: the one that runs it, otherwise one that holds it.
    tab_id: Option<Uuid>,
    /// A tab holds it without running it.
    held_by_tab: bool,
}

#[derive(Serialize)]
pub struct DeleteResult {
    id: String,
    error: Option<String>,
}

/// The tabs that hold the session, by what they saved and what the hook recorded since.
fn holders(app: &Shared, id: &str) -> Vec<Uuid> {
    let state = app.store.read(State::clone);
    state
        .projects
        .iter()
        .flat_map(|p| &p.tabs)
        .filter(|tab| {
            let record = record::read(&app.state_dir, &tab.id.to_string());
            TabSession::of(tab)
                .after(record.as_ref())
                .id
                .is_some_and(|other| other.eq_ignore_ascii_case(id))
        })
        .map(|tab| tab.id)
        .collect()
}

/// Whether the tab's Claude is there, or about to be.
fn runs(app: &Shared, tab: Uuid) -> bool {
    let ended = app
        .tracker
        .statuses()
        .iter()
        .any(|s| s.tab_id == tab.to_string() && s.status.state == SessionState::Ended);
    !ended && (app.is_busy_tab(tab) || app.tracker.starting(tab))
}

struct Blocking {
    reason: Option<String>,
    tab_id: Option<Uuid>,
    held: bool,
}

fn blocking_of(app: &Shared, id: &str, elsewhere: &HashMap<String, u32>) -> Blocking {
    let holders = holders(app, id);
    if let Some(&tab) = holders.iter().find(|&&tab| runs(app, tab)) {
        return Blocking {
            reason: Some(IN_A_TAB.into()),
            tab_id: Some(tab),
            held: false,
        };
    }
    let reason = elsewhere
        .get(&id.to_ascii_lowercase())
        .map(|pid| format!("A running Claude Code has it open (process {pid})."))
        .or_else(|| copy_depends_on(app, id).then(|| COPIED.to_string()));
    Blocking {
        held: reason.is_none() && !holders.is_empty(),
        tab_id: holders.first().copied(),
        reason,
    }
}

const IN_A_TAB: &str = "It is running in a tab.";
const COPIED: &str = "A background session was moved from this one and still depends on it: it \
                      is kept while the copy runs or a tab holds it.";

/// Deleting it would take the conversation from a copy moved to the background.
fn copy_depends_on(app: &Shared, id: &str) -> bool {
    let records = record::read_all(&app.state_dir);
    let background = background::live_here(&app.claude.dir);
    let running = session_files::running_here(&app.claude.dir);
    let tabs: Vec<(Uuid, Option<String>)> = app.store.read(|state| {
        state
            .terminal_tabs()
            .map(|tab| (tab.id, tab.claude_session_id.clone()))
            .collect()
    });
    let in_use = |copy: &str| {
        let same = |held: &Option<String>| {
            held.as_deref()
                .is_some_and(|h| h.eq_ignore_ascii_case(copy))
        };
        // What cannot be read may be the copy.
        background.unread
            || running.contains_key(&copy.to_ascii_lowercase())
            || tabs.iter().any(|(_, session)| same(session))
            || records.iter().any(|(tab_id, record)| {
                same(&record.session_id) && tabs.iter().any(|(id, _)| id.to_string() == *tab_id)
            })
    };
    let records = records.iter().map(|(_, record)| record);
    background_tabs::copy_depends_on(&app.claude.dir, id, in_use, records)
}

fn plan(app: &Shared, id: String, elsewhere: &HashMap<String, u32>) -> DeletePlan {
    let (files, refused) = match session_files::find(&app.claude.dir, &id) {
        Ok(files) if files.transcripts.is_empty() => (files, Some(GONE.to_string())),
        Ok(files) => (files, None),
        Err(reason) => (SessionFiles::default(), Some(reason)),
    };
    let SessionFiles {
        mut transcripts,
        mut others,
        size,
    } = files;
    let transcript = (!transcripts.is_empty()).then(|| transcripts.remove(0));
    others.splice(0..0, transcripts);
    let (title, last_activity) = transcript
        .as_deref()
        .and_then(transcripts::summary)
        .unwrap_or_default();
    let blocking = blocking_of(app, &id, elsewhere);
    DeletePlan {
        title,
        last_activity,
        transcript,
        others,
        size,
        held_by_tab: blocking.held,
        tab_id: blocking.tab_id,
        blocked: blocking.reason.or(refused),
        id,
    }
}

fn delete(app: &Shared, id: &str) -> Result<(), String> {
    // A tab closed a moment ago: its Claude may still be writing.
    if !app.ptys.wait_for_session(id) {
        return Err(IN_A_TAB.into());
    }
    let elsewhere = session_files::running_here(&app.claude.dir);
    let blocking = blocking_of(app, id, &elsewhere);
    if let Some(reason) = blocking.reason {
        return Err(reason);
    }
    session_files::delete(&app.claude.dir, id, &RecycleBin)?;
    // So that a tab which held it says at its next start that it was not found.
    for tab in holders(app, id) {
        if let Some(saved) = app.tab(tab) {
            let mut session = TabSession::of(&saved);
            if session.id.is_some() {
                session.had_conversation = true;
                app.set_session(tab, &session);
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn sessions_delete_plan(app: Store<'_>, ids: Vec<String>) -> Answer<Vec<DeletePlan>> {
    let app = app.inner().clone();
    blocking(move || {
        // A Claude that is still leaving would read as one that runs.
        for id in &ids {
            app.ptys.wait_for_session(id);
        }
        let elsewhere = session_files::running_here(&app.claude.dir);
        ids.into_iter()
            .filter(|id| is_uuid(id))
            .map(|id| plan(&app, id, &elsewhere))
            .collect()
    })
    .await
}

#[tauri::command]
pub async fn sessions_delete(app: Store<'_>, ids: Vec<String>) -> Answer<Vec<DeleteResult>> {
    let app = app.inner().clone();
    blocking(move || {
        ids.into_iter()
            .filter(|id| is_uuid(id))
            .map(|id| DeleteResult {
                error: delete(&app, &id).err(),
                id,
            })
            .collect()
    })
    .await
}

fn transcript_of(claude_dir: &Path, id: &str) -> Result<PathBuf, String> {
    session_files::find(claude_dir, id)?
        .transcripts
        .into_iter()
        .next()
        .ok_or_else(|| GONE.to_string())
}

/// Opens Explorer with the transcript selected. No command line is built from the path.
#[tauri::command]
pub async fn session_reveal(app: Store<'_>, id: String) -> Answer<()> {
    let app = app.inner().clone();
    blocking(move || {
        let path = transcript_of(&app.claude.dir, &id)?;
        tauri_plugin_opener::reveal_item_in_dir(path).map_err(|e| e.to_string())
    })
    .await?
}

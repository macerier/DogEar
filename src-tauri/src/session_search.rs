//! Searching past sessions from the page. The query and what is found live only in memory and in
//! the messages to the page: nothing of them is written, logged or put in an error.

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use dogear_claude::background;
use dogear_claude::search::{self, Found, Options, Project};
use dogear_core::model::State as Saved;
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};
use uuid::Uuid;

use crate::background_tabs;
use crate::commands::{blocking, Answer, Store};
use crate::state::lock;

const FAILED: &str = "the search failed";

/// Which search runs. Ids only grow, and commands may overtake each other: what was ended
/// stays ended.
#[derive(Default)]
pub struct Searches(Mutex<Running>);

#[derive(Default)]
struct Running {
    /// Every search up to this one is over.
    ended: u64,
    current: Option<(u64, Arc<AtomicBool>)>,
}

impl Searches {
    /// Ends an older one and returns the flag of this one, which is set from the start when
    /// it was ended or overtaken already.
    fn start(&self, id: u64) -> Arc<AtomicBool> {
        let mut running = lock(&self.0);
        let newer = running.current.as_ref().is_some_and(|(now, _)| *now >= id);
        if id <= running.ended || newer {
            return Arc::new(AtomicBool::new(true));
        }
        let cancel = Arc::new(AtomicBool::new(false));
        if let Some((_, old)) = running.current.replace((id, cancel.clone())) {
            old.store(true, Ordering::Relaxed);
        }
        cancel
    }

    /// Ends the search `id` and any older one.
    fn end(&self, id: u64) {
        let mut running = lock(&self.0);
        running.ended = running.ended.max(id);
        if running.current.as_ref().is_some_and(|(now, _)| *now <= id) {
            if let Some((_, cancel)) = running.current.take() {
                cancel.store(true, Ordering::Relaxed);
            }
        }
    }
}

/// Ends the search, when the application exits.
pub fn close(handle: &AppHandle) {
    if let Some(searches) = handle.try_state::<Searches>() {
        searches.end(u64::MAX);
    }
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    Project,
    /// The projects of the group the project is in.
    Group,
    All,
}

#[derive(Debug, Serialize)]
pub struct SearchResult {
    #[serde(flatten)]
    found: Found,
    /// `working` or `waiting`, when it runs as a background session now.
    background: Option<&'static str>,
}

#[derive(Debug, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum SearchMessage {
    Found {
        id: u64,
        result: Box<SearchResult>,
    },
    /// Not sent for a search that was ended.
    Done {
        id: u64,
        unreadable: u32,
        unreadable_folders: u32,
        long_lines: u32,
    },
}

/// Missing folders too: their sessions are listed, so they are searched.
fn projects_of(state: &Saved, project_id: Uuid, scope: Scope) -> Option<Vec<Project>> {
    let own = state.projects.iter().find(|p| p.id == project_id)?;
    Some(
        state
            .projects
            .iter()
            .filter(|p| match scope {
                Scope::Project => p.id == own.id,
                Scope::Group => {
                    p.id == own.id
                        || own.project_group_id.is_some()
                            && p.project_group_id == own.project_group_id
                }
                Scope::All => true,
            })
            .map(|p| Project {
                id: p.id.to_string(),
                folder: p.path.clone(),
            })
            .collect(),
    )
}

#[allow(clippy::too_many_arguments)]
fn run(
    claude_dir: &Path,
    projects: &[Project],
    query: &str,
    tool_output: bool,
    id: u64,
    cancel: &AtomicBool,
    mut send: impl FnMut(SearchMessage),
) {
    if cancel.load(Ordering::Relaxed) {
        return;
    }
    let behind = background::live_here(claude_dir).sessions;
    let options = Options {
        tool_output,
        threads: 0,
    };
    let summary = search::search(claude_dir, projects, query, options, cancel, |found| {
        let background = behind
            .iter()
            .find(|live| live.session_id.eq_ignore_ascii_case(&found.session))
            .map(background_tabs::activity);
        send(SearchMessage::Found {
            id,
            result: Box::new(SearchResult { found, background }),
        });
    });
    if !summary.cancelled {
        send(SearchMessage::Done {
            id,
            unreadable: summary.unreadable,
            unreadable_folders: summary.unreadable_folders,
            long_lines: summary.long_lines,
        });
    }
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn sessions_search(
    app: Store<'_>,
    searches: State<'_, Searches>,
    id: u64,
    query: String,
    project_id: Uuid,
    scope: Scope,
    tool_output: bool,
    messages: Channel<SearchMessage>,
) -> Answer<()> {
    let cancel = searches.start(id);
    let app = app.inner().clone();
    blocking(move || {
        let projects = app
            .store
            .read(|state| projects_of(state, project_id, scope))
            .ok_or_else(|| format!("unknown project: {project_id}"))?;
        run(
            &app.claude.dir,
            &projects,
            &query,
            tool_output,
            id,
            &cancel,
            |message| {
                // A page that is gone takes nothing more.
                if messages.send(message).is_err() {
                    cancel.store(true, Ordering::Relaxed);
                }
            },
        );
        Ok(())
    })
    .await
    // A panic may quote the text it was at.
    .map_err(|_| FAILED.to_string())?
}

#[tauri::command]
pub async fn sessions_search_cancel(searches: State<'_, Searches>, id: u64) -> Answer<()> {
    searches.end(id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::PathBuf;
    use std::time::SystemTime;

    use dogear_claude::launch::encode_folder;
    use serde_json::json;

    use super::*;

    const CWD: &str = "C:\\demo\\garden";

    fn tree(dir: &Path, out: &mut Vec<(PathBuf, Vec<u8>, SystemTime)>) {
        for entry in fs::read_dir(dir).unwrap().flatten() {
            let path = entry.path();
            if path.is_dir() {
                // NTFS dates a folder late, so only that it is there is compared.
                out.push((path.clone(), Vec::new(), SystemTime::UNIX_EPOCH));
                tree(&path, out);
            } else {
                let changed = fs::metadata(&path).unwrap().modified().unwrap();
                out.push((path.clone(), fs::read(&path).unwrap(), changed));
            }
        }
        out.sort();
    }

    #[test]
    fn a_search_writes_nothing_and_its_end_says_nothing_of_what_was_read() {
        let temp = tempfile::tempdir().unwrap();
        let folder = temp.path().join("projects").join(encode_folder(CWD));
        fs::create_dir_all(&folder).unwrap();
        let line = json!({"type":"user","message":{"content":"the quillwort pond"},
                          "cwd":CWD,"entrypoint":"cli"});
        fs::write(
            folder.join("00000000-0000-4000-8000-000000000001.jsonl"),
            format!("{line}\n"),
        )
        .unwrap();
        let mut before = Vec::new();
        tree(temp.path(), &mut before);

        let projects = [Project {
            id: "p".into(),
            folder: CWD.into(),
        }];
        let mut sent = Vec::new();
        for tool_output in [false, true] {
            run(
                temp.path(),
                &projects,
                "quillwort",
                tool_output,
                7,
                &AtomicBool::new(false),
                |m| sent.push(serde_json::to_value(m).unwrap()),
            );
        }

        let mut after = Vec::new();
        tree(temp.path(), &mut after);
        assert_eq!(before, after);
        assert_eq!(sent.len(), 4);
        assert_eq!(sent[0]["kind"], "found");
        assert_eq!(sent[0]["result"]["project"], "p");
        assert_eq!(sent[0]["result"]["titleSpans"][0]["start"], 4);
        assert_eq!(
            sent[1],
            json!({"kind":"done","id":7,"unreadable":0,"unreadableFolders":0,"longLines":0})
        );
    }

    #[test]
    fn an_ended_search_reads_and_sends_nothing() {
        let projects = [Project {
            id: "p".into(),
            folder: CWD.into(),
        }];
        let ended = AtomicBool::new(true);
        run(
            Path::new("Z:\\nowhere"),
            &projects,
            "pond",
            false,
            1,
            &ended,
            |m| panic!("sent {m:?}"),
        );
    }

    #[test]
    fn a_newer_search_or_an_end_stops_one_even_when_it_comes_first() {
        let searches = Searches::default();
        let set = |flag: &AtomicBool| flag.load(Ordering::Relaxed);
        let first = searches.start(10);
        let second = searches.start(11);
        assert!(set(&first) && !set(&second));
        assert!(set(&searches.start(9)));
        searches.end(10);
        assert!(!set(&second));
        searches.end(11);
        assert!(set(&second));
        // The end overtook the start.
        searches.end(12);
        assert!(set(&searches.start(12)));
        let last = searches.start(13);
        searches.end(u64::MAX);
        assert!(set(&last) && set(&searches.start(14)));
    }

    #[test]
    fn the_projects_searched_follow_the_scope() {
        let mut state = Saved::default();
        let group = Uuid::new_v4();
        for (name, group) in [("a", Some(group)), ("b", None), ("c", Some(group))] {
            let id = state
                .add_project(&format!("C:\\demo\\{name}"))
                .expect("added");
            let added = state.projects.iter_mut().find(|p| p.id == id).unwrap();
            added.project_group_id = group;
        }
        let ids: Vec<Uuid> = state.projects.iter().map(|p| p.id).collect();
        let folders = |of: usize, scope| {
            projects_of(&state, ids[of], scope)
                .unwrap()
                .iter()
                .map(|p| p.folder.chars().last().unwrap())
                .collect::<String>()
        };
        assert_eq!(folders(0, Scope::Project), "a");
        assert_eq!(folders(2, Scope::Group), "ac");
        assert_eq!(folders(1, Scope::Group), "b");
        assert_eq!(folders(1, Scope::All), "abc");
        assert!(projects_of(&state, Uuid::new_v4(), Scope::All).is_none());
    }
}

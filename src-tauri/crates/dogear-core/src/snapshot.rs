//! What the interface sees; matches `Snapshot` in `src/lib/contract.ts`.

use serde::Serialize;
use uuid::Uuid;

use crate::model::{Group, Panels, State, Tab};

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub version: u32,
    pub active_project_id: Option<Uuid>,
    pub projects: Vec<SnapshotProject>,
    pub panels: Panels,
    /// Grows with every mutation; an older snapshot is to be ignored.
    pub revision: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotProject {
    pub id: Uuid,
    pub name: String,
    pub path: String,
    pub active_tab_id: Option<Uuid>,
    pub tabs: Vec<Tab>,
    pub groups: Vec<Group>,
    pub last_claude_profile_id: Option<String>,
    pub missing: bool,
}

impl Snapshot {
    /// `missing` tells whether a project folder does not exist.
    pub fn new(state: &State, revision: u64, missing: impl Fn(&str) -> bool) -> Self {
        Self {
            version: state.version,
            active_project_id: state.active_project_id,
            projects: state
                .projects
                .iter()
                .map(|p| SnapshotProject {
                    id: p.id,
                    name: p.name.clone(),
                    path: p.path.clone(),
                    active_tab_id: p.active_tab_id,
                    tabs: p.tabs.clone(),
                    groups: p.groups.clone(),
                    last_claude_profile_id: p.last_claude_profile_id.clone(),
                    missing: missing(&p.path),
                })
                .collect(),
            panels: state.panels.clone(),
            revision,
        }
    }
}

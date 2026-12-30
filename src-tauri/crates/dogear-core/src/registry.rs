//! Operations on projects, tabs and groups. A failed operation changes nothing.

use std::collections::HashSet;
use uuid::Uuid;

use crate::model::{FileTab, Group, GroupPatch, Panels, Project, Seen, State, Tab, WindowState};
use crate::panes::PaneError;
use crate::paths::{folder_name, normalize_path, parent_folder, path_key};
use crate::windows::{AreaId, OpenAt};

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum RegistryError {
    #[error("unknown project: {0}")]
    UnknownProject(Uuid),
    #[error("unknown tab: {0}")]
    UnknownTab(Uuid),
    #[error("the tab id is taken: {0}")]
    TabExists(Uuid),
    #[error("not a file tab: {0}")]
    NotAFileTab(Uuid),
    #[error("unknown group: {0}")]
    UnknownGroup(Uuid),
    #[error("the tabs of the group have changed")]
    GroupChanged,
    #[error("the name is empty")]
    EmptyName,
    #[error("not an absolute path: {0}")]
    InvalidPath(String),
    #[error("unknown window: {0}")]
    UnknownWindow(Uuid),
    #[error("the tab is not in that window: {0}")]
    NotInWindow(Uuid),
    #[error("the tab belongs to another project: {0}")]
    OtherProject(Uuid),
    #[error(transparent)]
    Pane(#[from] PaneError),
}

impl State {
    /// Adds a project and activates it. A folder already listed is only activated.
    pub fn add_project(&mut self, path: &str) -> Result<Uuid, RegistryError> {
        let path =
            normalize_path(path).ok_or_else(|| RegistryError::InvalidPath(path.to_string()))?;
        let key = path_key(&path);
        let id = match self.projects.iter().find(|p| path_key(&p.path) == key) {
            Some(existing) => existing.id,
            None => {
                let project = Project {
                    name: folder_name(&path),
                    path,
                    ..Project::default()
                };
                let id = project.id;
                self.projects.push(project);
                id
            }
        };
        self.active_project_id = Some(id);
        Ok(id)
    }

    pub fn rename_project(&mut self, id: Uuid, name: &str) -> Result<(), RegistryError> {
        let index = self.project_index(id)?;
        let name = name.trim();
        if name.is_empty() {
            return Err(RegistryError::EmptyName);
        }
        self.projects[index].name = name.to_string();
        Ok(())
    }

    /// Returns the removed project, so that its terminals can be stopped.
    pub fn remove_project(&mut self, id: Uuid) -> Result<Project, RegistryError> {
        let index = self.project_index(id)?;
        let tabs: HashSet<Uuid> = self.projects[index].tabs.iter().map(|t| t.id).collect();
        let mut removed = self.projects[index].clone();
        self.remove_tabs(&tabs);
        removed.panes = None;
        self.projects.remove(index);
        if self.active_project_id == Some(id) {
            self.active_project_id = neighbour(&self.projects, index).map(|p| p.id);
        }
        Ok(removed)
    }

    pub fn move_project(&mut self, id: Uuid, to_index: usize) -> Result<(), RegistryError> {
        let index = self.project_index(id)?;
        move_item(&mut self.projects, index, to_index);
        Ok(())
    }

    pub fn activate_project(&mut self, id: Uuid) -> Result<(), RegistryError> {
        self.project_index(id)?;
        self.active_project_id = Some(id);
        Ok(())
    }

    /// The new tab becomes the active one of its project. The active project
    /// does not change.
    pub fn create_tab(
        &mut self,
        project_id: Uuid,
        profile_id: Option<&str>,
        default_profile_id: &str,
    ) -> Result<Uuid, RegistryError> {
        self.create_tab_in(project_id, profile_id, default_profile_id, None)
    }

    /// As [`State::create_tab`], at the end of a group of the project.
    pub fn create_tab_in(
        &mut self,
        project_id: Uuid,
        profile_id: Option<&str>,
        default_profile_id: &str,
        group_id: Option<Uuid>,
    ) -> Result<Uuid, RegistryError> {
        let at = OpenAt::Active;
        self.create_tab_at(project_id, profile_id, default_profile_id, group_id, at)
    }

    /// As [`State::create_tab_in`], shown where `at` says.
    pub fn create_tab_at(
        &mut self,
        project_id: Uuid,
        profile_id: Option<&str>,
        default_profile_id: &str,
        group_id: Option<Uuid>,
        at: OpenAt,
    ) -> Result<Uuid, RegistryError> {
        self.atomically(|state| {
            let index = state.project_index(project_id)?;
            let project = &mut state.projects[index];
            if let Some(group) = group_id {
                project.group_index(group)?;
            }
            let tab = Tab {
                profile_id: profile_id.unwrap_or(default_profile_id).to_string(),
                cwd: project.path.clone(),
                group_id,
                ..Tab::default()
            };
            let id = tab.id;
            project.tabs.insert(project.end_of(group_id), tab);
            state.show_new(project_id, id, at)?;
            Ok(id)
        })
    }

    /// Starts the terminal of a new tab somewhere else than the project folder.
    pub fn set_tab_folder(&mut self, id: Uuid, folder: &str) -> Result<(), RegistryError> {
        let tab = self
            .projects
            .iter_mut()
            .flat_map(|p| &mut p.tabs)
            .find(|t| t.id == id)
            .ok_or(RegistryError::UnknownTab(id))?;
        tab.cwd = folder.to_string();
        Ok(())
    }

    /// Shows the tab that already holds the session, wherever it is; otherwise
    /// adds one for it to the project. Either way it ends up on screen. A tab of a
    /// secondary window is shown there and the main window stays as it is.
    pub fn open_session(
        &mut self,
        project_id: Uuid,
        profile_id: &str,
        session_id: &str,
    ) -> Result<Uuid, RegistryError> {
        let index = self.project_index(project_id)?;
        let existing = self.projects.iter().enumerate().find_map(|(p, project)| {
            let tab = project.tabs.iter().find(|tab| {
                tab.claude_session_id
                    .as_deref()
                    .is_some_and(|id| id.eq_ignore_ascii_case(session_id))
            })?;
            Some((p, tab.id))
        });
        if let Some((_, tab)) = existing {
            self.reveal(tab)?;
            return Ok(tab);
        }
        let id = self.create_tab(project_id, Some(profile_id), profile_id)?;
        let project = &mut self.projects[index];
        if let Some(tab) = project.tabs.last_mut() {
            tab.claude_session_id = Some(session_id.to_string());
        }
        project.last_claude_profile_id = Some(profile_id.to_string());
        self.active_project_id = Some(project_id);
        Ok(id)
    }

    pub fn terminal_tabs(&self) -> impl Iterator<Item = &Tab> {
        self.tabs().filter(|tab| tab.file.is_none())
    }

    pub fn file_tabs(&self) -> impl Iterator<Item = &Tab> {
        self.tabs().filter(|tab| tab.file.is_some())
    }

    fn tabs(&self) -> impl Iterator<Item = &Tab> {
        self.projects.iter().flat_map(|project| &project.tabs)
    }

    /// Shows the tab that already has the file, wherever it is; otherwise adds one with the
    /// id `tab_id` to the project, at the end of the group if one is given. Either way it
    /// ends up on screen.
    pub fn open_file(
        &mut self,
        project_id: Uuid,
        path: &str,
        group_id: Option<Uuid>,
        tab_id: Uuid,
    ) -> Result<Uuid, RegistryError> {
        self.open_file_at(project_id, path, group_id, tab_id, OpenAt::Active)
    }

    /// As [`State::open_file`], with a new tab shown where `at` says. A file that has a tab
    /// is shown where that tab is. A tab that goes to a window leaves the active project.
    pub fn open_file_at(
        &mut self,
        project_id: Uuid,
        path: &str,
        group_id: Option<Uuid>,
        tab_id: Uuid,
        at: OpenAt,
    ) -> Result<Uuid, RegistryError> {
        let index = self.project_index(project_id)?;
        let path =
            normalize_path(path).ok_or_else(|| RegistryError::InvalidPath(path.to_string()))?;
        let key = path_key(&path);
        let existing = self.projects.iter().enumerate().find_map(|(p, project)| {
            let has_it = |t: &&Tab| t.file.as_ref().is_some_and(|f| path_key(&f.path) == key);
            Some((p, project.tabs.iter().find(has_it)?.id))
        });
        if let Some((_, tab)) = existing {
            self.reveal(tab)?;
            return Ok(tab);
        }
        if let Some(group) = group_id {
            self.projects[index].group_index(group)?;
        }
        if self.tab_position(tab_id).is_ok() {
            return Err(RegistryError::TabExists(tab_id));
        }
        let tab = Tab {
            id: tab_id,
            cwd: parent_folder(&path),
            group_id,
            file: Some(FileTab {
                path,
                ..FileTab::default()
            }),
            ..Tab::default()
        };
        self.atomically(|state| {
            let project = &mut state.projects[index];
            project.tabs.insert(project.end_of(group_id), tab);
            if let AreaId::Project(_) = state.show_new(project_id, tab_id, at)? {
                state.active_project_id = Some(project_id);
            }
            Ok(tab_id)
        })
    }

    pub fn set_file_view(
        &mut self,
        tab_id: Uuid,
        line: u32,
        column: u32,
        top_line: u32,
    ) -> Result<(), RegistryError> {
        let (project, index) = self.tab_position(tab_id)?;
        let file = self.projects[project].tabs[index]
            .file
            .as_mut()
            .ok_or(RegistryError::NotAFileTab(tab_id))?;
        (file.line, file.column, file.top_line) = (line, column, top_line);
        Ok(())
    }

    /// The file or folder `from` is now `to`: the file tabs at or under it, in every
    /// project, follow.
    pub fn rename_files(&mut self, from: &str, to: &str) -> Result<(), RegistryError> {
        let absolute = |path: &str| {
            normalize_path(path).ok_or_else(|| RegistryError::InvalidPath(path.to_string()))
        };
        let (from, to) = (absolute(from)?, absolute(to)?);
        // Part by part: `src2` is not under `src`.
        let from: Vec<String> = from
            .trim_end_matches('\\')
            .split('\\')
            .map(str::to_lowercase)
            .collect();
        for tab in self.projects.iter_mut().flat_map(|p| &mut p.tabs) {
            let Some(file) = &mut tab.file else { continue };
            let parts: Vec<&str> = file.path.split('\\').collect();
            let under = parts.len() >= from.len()
                && parts.iter().zip(&from).all(|(a, b)| a.to_lowercase() == *b);
            if !under {
                continue;
            }
            let mut path = to.trim_end_matches('\\').to_string();
            for part in &parts[from.len()..] {
                path.push('\\');
                path.push_str(part);
            }
            file.path = absolute(&path)?;
            tab.cwd = parent_folder(&file.path);
        }
        Ok(())
    }

    /// To be called when a tab is created with a Claude profile.
    pub fn record_claude_profile(
        &mut self,
        project_id: Uuid,
        profile_id: &str,
    ) -> Result<(), RegistryError> {
        let index = self.project_index(project_id)?;
        self.projects[index].last_claude_profile_id = Some(profile_id.to_string());
        Ok(())
    }

    /// Replaces what is known about the Claude session of a tab. Without a
    /// session there is no title and no conversation. Returns whether anything
    /// changed.
    pub fn set_tab_session(
        &mut self,
        tab_id: Uuid,
        session_id: Option<String>,
        title: Option<String>,
        had_conversation: bool,
    ) -> Result<bool, RegistryError> {
        let (project, index) = self.tab_position(tab_id)?;
        let tab = &mut self.projects[project].tabs[index];
        let title = title
            .filter(|_| session_id.is_some())
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty());
        let had_conversation = had_conversation && session_id.is_some();
        let changed = tab.claude_session_id != session_id
            || tab.session_title != title
            || tab.had_conversation != had_conversation;
        tab.claude_session_id = session_id;
        tab.session_title = title;
        tab.had_conversation = had_conversation;
        Ok(changed)
    }

    pub fn set_tab_seen(&mut self, id: Uuid, seen: Option<Seen>) -> Result<(), RegistryError> {
        let (project, index) = self.tab_position(id)?;
        self.projects[project].tabs[index].seen = seen;
        Ok(())
    }

    /// Its pane shows another tab of the area. With one pane, if the tab was active, its
    /// right neighbour takes over, else the left one.
    pub fn close_tab(&mut self, id: Uuid) -> Result<(), RegistryError> {
        self.close_tabs(&[id])
    }

    /// Several tabs of any project; the rule for the active one is that of
    /// [`State::close_tab`].
    pub fn close_tabs(&mut self, ids: &[Uuid]) -> Result<(), RegistryError> {
        for &id in ids {
            self.tab_position(id)?;
        }
        self.remove_tabs(&ids.iter().copied().collect());
        Ok(())
    }

    /// Selects the tab within its project, or within its window if it is in one. The
    /// active project does not change.
    pub fn activate_tab(&mut self, id: Uuid) -> Result<(), RegistryError> {
        let area = self.area_of(id)?;
        self.show(area, id)
    }

    /// Shows an open tab: in its window, or else in the main window with its project.
    fn reveal(&mut self, id: Uuid) -> Result<(), RegistryError> {
        let area = self.area_of(id)?;
        self.show(area, id)?;
        if let AreaId::Project(project) = area {
            self.active_project_id = Some(project);
        }
        Ok(())
    }

    /// `None` or a blank title returns the tab to its automatic title.
    pub fn rename_tab(&mut self, id: Uuid, title: Option<&str>) -> Result<(), RegistryError> {
        let (project, index) = self.tab_position(id)?;
        self.projects[project].tabs[index].title = title
            .map(str::trim)
            .filter(|t| !t.is_empty())
            .map(String::from);
        Ok(())
    }

    /// Puts a tab into a group, or out of any, just before another tab of its
    /// project; `None` is the end of the group, or of the project.
    pub fn move_tab(
        &mut self,
        id: Uuid,
        group_id: Option<Uuid>,
        before: Option<Uuid>,
    ) -> Result<(), RegistryError> {
        let (project, index) = self.tab_position(id)?;
        let project = &mut self.projects[project];
        if let Some(group) = group_id {
            project.group_index(group)?;
        }
        if let Some(before) = before {
            project.tab_index(before)?;
        }
        // Before itself means where it is.
        let before = match before {
            Some(before) if before == id => project.tabs.get(index + 1).map(|t| t.id),
            before => before,
        };
        let mut tab = project.tabs.remove(index);
        tab.group_id = group_id;
        let members = group_id.is_some() && project.tabs.iter().any(|t| t.group_id == group_id);
        let at = match before.map(|before| project.tab_index(before)).transpose()? {
            // A tab outside a group says nothing about the place inside it.
            Some(at) if members && project.tabs[at].group_id != group_id => {
                project.end_of(group_id)
            }
            Some(at) if members => at,
            Some(at) => project.start_of_block(at),
            None => project.end_of(group_id),
        };
        project.tabs.insert(at, tab);
        project.regroup();
        Ok(())
    }

    /// The given tabs move together to where the first of them is.
    pub fn create_group(
        &mut self,
        project_id: Uuid,
        name: &str,
        color: Option<&str>,
        tab_ids: &[Uuid],
    ) -> Result<Uuid, RegistryError> {
        let index = self.project_index(project_id)?;
        let project = &mut self.projects[index];
        let name = name.trim();
        if name.is_empty() {
            return Err(RegistryError::EmptyName);
        }
        for &tab in tab_ids {
            project.tab_index(tab)?;
        }
        let group = Group {
            name: name.to_string(),
            color: non_blank(color),
            ..Group::default()
        };
        let id = group.id;
        project.groups.push(group);
        let chosen = |tab: &Tab| tab_ids.contains(&tab.id);
        if let Some(at) = project.tabs.iter().position(chosen) {
            let (mut block, rest): (Vec<Tab>, Vec<Tab>) = std::mem::take(&mut project.tabs)
                .into_iter()
                .partition(chosen);
            for tab in &mut block {
                tab.group_id = Some(id);
            }
            project.tabs = rest;
            project.tabs.splice(at..at, block);
            project.regroup();
        }
        Ok(id)
    }

    pub fn update_group(&mut self, id: Uuid, patch: GroupPatch) -> Result<(), RegistryError> {
        let (project, index) = self.group_position(id)?;
        let group = &mut self.projects[project].groups[index];
        if let Some(name) = patch.name {
            let name = name.trim();
            if name.is_empty() {
                return Err(RegistryError::EmptyName);
            }
            group.name = name.to_string();
        }
        if let Some(color) = patch.color {
            group.color = non_blank(color.as_deref());
        }
        group.collapsed = patch.collapsed.unwrap_or(group.collapsed);
        Ok(())
    }

    /// The tabs stay where they are, in no group.
    pub fn delete_group(&mut self, id: Uuid) -> Result<(), RegistryError> {
        let (project, index) = self.group_position(id)?;
        let project = &mut self.projects[project];
        project.groups.remove(index);
        project.regroup();
        Ok(())
    }

    /// Removes the group with its tabs and returns their ids, so that their
    /// terminals can be stopped. `shown` are the tabs the user was told of:
    /// with others in the group now, nothing is closed.
    pub fn close_group(&mut self, id: Uuid, shown: &[Uuid]) -> Result<Vec<Uuid>, RegistryError> {
        let (project, index) = self.group_position(id)?;
        let project = &mut self.projects[project];
        let members = project.tabs.iter().filter(|tab| tab.group_id == Some(id));
        let members: HashSet<Uuid> = members.map(|tab| tab.id).collect();
        if members != shown.iter().copied().collect() {
            return Err(RegistryError::GroupChanged);
        }
        let closed = self.remove_tabs(&members);
        let owner = self.group_position(id)?.0;
        self.projects[owner].groups.remove(index);
        Ok(closed)
    }

    /// Moves the tabs of a group together before a tab, or before its group if
    /// it has one; `None` is the end. An empty group has no place to change.
    pub fn move_group(&mut self, id: Uuid, before: Option<Uuid>) -> Result<(), RegistryError> {
        let (project, _) = self.group_position(id)?;
        let project = &mut self.projects[project];
        if let Some(before) = before {
            let at = project.tab_index(before)?;
            if project.tabs[at].group_id == Some(id) {
                return Ok(());
            }
        }
        let (block, rest): (Vec<Tab>, Vec<Tab>) = std::mem::take(&mut project.tabs)
            .into_iter()
            .partition(|tab| tab.group_id == Some(id));
        project.tabs = rest;
        let at = match before {
            Some(before) => project.start_of_block(project.tab_index(before)?),
            None => project.tabs.len(),
        };
        project.tabs.splice(at..at, block);
        Ok(())
    }

    pub fn set_panels(&mut self, panels: Panels) {
        self.panels = Panels {
            sidebar_width: panels.sidebar_width.clamp(160, 720),
            bottom_height: panels.bottom_height.clamp(80, 1200),
            files_height: panels.files_height.clamp(80, 1200),
            ..panels
        };
    }

    /// A window without a positive size is not worth restoring.
    pub fn set_window(&mut self, window: Option<WindowState>) {
        self.window = window.filter(|w| w.width > 0 && w.height > 0);
    }

    fn project_index(&self, id: Uuid) -> Result<usize, RegistryError> {
        self.projects
            .iter()
            .position(|p| p.id == id)
            .ok_or(RegistryError::UnknownProject(id))
    }

    fn group_position(&self, id: Uuid) -> Result<(usize, usize), RegistryError> {
        self.projects
            .iter()
            .enumerate()
            .find_map(|(p, project)| Some((p, project.group_index(id).ok()?)))
            .ok_or(RegistryError::UnknownGroup(id))
    }

    fn tab_position(&self, id: Uuid) -> Result<(usize, usize), RegistryError> {
        self.projects
            .iter()
            .enumerate()
            .find_map(|(p, project)| Some((p, project.tabs.iter().position(|t| t.id == id)?)))
            .ok_or(RegistryError::UnknownTab(id))
    }
}

impl Project {
    /// Puts the tabs of each group together, where the first of them is, and
    /// takes out of any group the tabs of one that does not exist.
    pub(crate) fn regroup(&mut self) {
        for tab in &mut self.tabs {
            if tab
                .group_id
                .is_some_and(|id| !self.groups.iter().any(|g| g.id == id))
            {
                tab.group_id = None;
            }
        }
        let mut rest = std::mem::take(&mut self.tabs);
        while !rest.is_empty() {
            let group = rest[0].group_id;
            if group.is_none() {
                self.tabs.push(rest.remove(0));
                continue;
            }
            let (block, others): (Vec<Tab>, Vec<Tab>) =
                rest.into_iter().partition(|tab| tab.group_id == group);
            self.tabs.extend(block);
            rest = others;
        }
    }

    fn group_index(&self, id: Uuid) -> Result<usize, RegistryError> {
        self.groups
            .iter()
            .position(|g| g.id == id)
            .ok_or(RegistryError::UnknownGroup(id))
    }

    fn tab_index(&self, id: Uuid) -> Result<usize, RegistryError> {
        self.tabs
            .iter()
            .position(|t| t.id == id)
            .ok_or(RegistryError::UnknownTab(id))
    }

    /// Where a tab added to the group goes; the end of the tabs without one.
    fn end_of(&self, group_id: Option<Uuid>) -> usize {
        group_id
            .and_then(|id| self.tabs.iter().rposition(|t| t.group_id == Some(id)))
            .map_or(self.tabs.len(), |last| last + 1)
    }

    /// The first tab of the group that the tab at `at` is in, or `at`.
    fn start_of_block(&self, at: usize) -> usize {
        let group = self.tabs[at].group_id;
        if group.is_none() {
            return at;
        }
        self.tabs
            .iter()
            .position(|t| t.group_id == group)
            .unwrap_or(at)
    }
}

fn non_blank(text: Option<&str>) -> Option<String> {
    text.map(str::trim)
        .filter(|t| !t.is_empty())
        .map(String::from)
}

/// The item that takes the place of the one removed at `index`.
fn neighbour<T>(items: &[T], index: usize) -> Option<&T> {
    items.get(index).or_else(|| items.last())
}

fn move_item<T>(items: &mut Vec<T>, from: usize, to: usize) {
    let item = items.remove(from);
    items.insert(to.min(items.len()), item);
}

//! Secondary windows and the panes of the whole state. A tab of a window stays in its
//! project; the window only says where it is shown. The area of a project is its tabs that
//! are in no window.
//!
//! A project with tabs always has an active one, also when all are in windows, because
//! earlier versions repair a file without it: one that lies in a window means that the main
//! area of the project shows nothing.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::model::{Project, State, WindowState};
use crate::panes::{self, panes_or_none, PaneNode, Side};
use crate::registry::RegistryError;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WorkWindow {
    pub id: Uuid,
    pub bounds: WindowState,
    /// In the order of the window; they may be of several projects.
    pub tabs: Vec<Uuid>,
    pub active_tab_id: Option<Uuid>,
    #[serde(deserialize_with = "panes_or_none")]
    pub panes: Option<PaneNode>,
}

impl Default for WorkWindow {
    fn default() -> Self {
        Self {
            id: Uuid::new_v4(),
            bounds: WindowState::default(),
            tabs: Vec::new(),
            active_tab_id: None,
            panes: None,
        }
    }
}

/// One window that cannot be read is left out; its tabs are then in the main window.
pub(crate) fn readable_windows<'de, D: serde::Deserializer<'de>>(
    value: D,
) -> Result<Vec<WorkWindow>, D::Error> {
    let serde_json::Value::Array(items) = serde_json::Value::deserialize(value)? else {
        return Ok(Vec::new());
    };
    Ok(items
        .into_iter()
        .filter_map(|item| serde_json::from_value(item).ok())
        .collect())
}

/// Names an area: that of a project in the main window, or that of a secondary window.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AreaId {
    Project(Uuid),
    Window(Uuid),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum WindowTarget {
    Window(Uuid),
    New(WindowState),
}

/// Where a new tab is shown.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum OpenAt {
    /// As the active tab of its project in the main window.
    #[default]
    Active,
    /// In the pane of this tab, which becomes hidden.
    Pane(Uuid),
    /// In a new pane beside this tab.
    Split { target: Uuid, side: Side },
    /// In this window, as its active tab.
    Window(Uuid),
}

type Area<'a> = (&'a mut Option<PaneNode>, &'a mut Option<Uuid>, &'a [Uuid]);

impl State {
    /// The secondary window that shows the tab.
    pub fn window_of(&self, tab: Uuid) -> Option<Uuid> {
        let has = |w: &&WorkWindow| w.tabs.contains(&tab);
        self.windows.iter().find(has).map(|w| w.id)
    }

    /// The area the tab is in.
    pub fn area_of(&self, tab: Uuid) -> Result<AreaId, RegistryError> {
        let has = |p: &&Project| p.tabs.iter().any(|t| t.id == tab);
        let project = self.projects.iter().find(has);
        let project = project.ok_or(RegistryError::UnknownTab(tab))?.id;
        Ok(self
            .window_of(tab)
            .map_or(AreaId::Project(project), AreaId::Window))
    }

    /// A tab of another area moves to that of `target` first.
    pub fn split_pane(&mut self, target: Uuid, side: Side, tab: Uuid) -> Result<(), RegistryError> {
        self.atomically(|state| {
            let area = state.bring(target, tab)?;
            state.in_area(area, |(panes, active, tabs)| {
                panes::split(panes, active, tabs, target, side, tab)
            })??;
            state.settle();
            Ok(())
        })
    }

    /// Two tabs of one area that are both visible change places. A tab of another area moves
    /// to that of `target` first, and the one it replaces stays there, hidden.
    pub fn place_tab(&mut self, target: Uuid, tab: Uuid) -> Result<(), RegistryError> {
        self.atomically(|state| {
            let area = state.bring(target, tab)?;
            state.in_area(area, |(panes, active, tabs)| {
                panes::place(panes, active, tabs, target, tab)
            })??;
            state.settle();
            Ok(())
        })
    }

    pub fn close_pane(&mut self, tab: Uuid) -> Result<(), RegistryError> {
        let area = self.area_of(tab)?;
        self.in_area(area, |(panes, active, _)| {
            panes::close_pane(panes, active, tab)
        })??;
        Ok(())
    }

    pub fn resize_panes(
        &mut self,
        area: AreaId,
        path: &[usize],
        sizes: &[f64],
    ) -> Result<(), RegistryError> {
        self.in_area(area, |(panes, _, _)| panes::resize(panes, path, sizes))??;
        Ok(())
    }

    /// Moves the tab to a window, where it becomes the active one. Returns the window.
    pub fn move_to_window(
        &mut self,
        tab: Uuid,
        target: WindowTarget,
    ) -> Result<Uuid, RegistryError> {
        let from = self.area_of(tab)?;
        let id = match target {
            WindowTarget::Window(id) => {
                self.window_index(id)?;
                if from != AreaId::Window(id) {
                    self.take_out(from, tab)?;
                    self.join(AreaId::Window(id), tab)?;
                }
                self.show(AreaId::Window(id), tab)?;
                id
            }
            WindowTarget::New(bounds) => {
                self.take_out(from, tab)?;
                let window = WorkWindow {
                    bounds,
                    tabs: vec![tab],
                    active_tab_id: Some(tab),
                    ..WorkWindow::default()
                };
                let id = window.id;
                self.windows.push(window);
                id
            }
        };
        self.settle();
        Ok(id)
    }

    /// The tab goes back to the area of its project and becomes active there. The active
    /// project does not change. A tab of the main window stays as it is.
    pub fn move_to_main(&mut self, tab: Uuid) -> Result<(), RegistryError> {
        let from = self.area_of(tab)?;
        if matches!(from, AreaId::Window(_)) {
            self.take_out(from, tab)?;
            let to = self.area_of(tab)?;
            self.show(to, tab)?;
            self.settle();
        }
        Ok(())
    }

    /// Puts a tab of a window just before another one there, or at the end. Only the order in the
    /// bar of the window: that of the project stays.
    pub fn move_in_window(&mut self, tab: Uuid, before: Option<Uuid>) -> Result<(), RegistryError> {
        let holds = |w: &WorkWindow| w.tabs.contains(&tab);
        let index = self.windows.iter().position(holds);
        let tabs = &mut self.windows[index.ok_or(RegistryError::NotInWindow(tab))?].tabs;
        if let Some(other) = before.filter(|other| !tabs.contains(other)) {
            return Err(RegistryError::NotInWindow(other));
        }
        // Before itself means where it is.
        if before != Some(tab) {
            tabs.retain(|t| *t != tab);
            let at = tabs.iter().position(|t| Some(*t) == before);
            tabs.insert(at.unwrap_or(tabs.len()), tab);
        }
        Ok(())
    }

    /// The tabs go back to the main window; what a project shows there stays.
    pub fn close_window(&mut self, id: Uuid) -> Result<(), RegistryError> {
        let index = self.window_index(id)?;
        self.windows.remove(index);
        self.settle();
        Ok(())
    }

    /// Bounds without a positive size are ignored.
    pub fn set_window_bounds(
        &mut self,
        id: Uuid,
        bounds: WindowState,
    ) -> Result<(), RegistryError> {
        let index = self.window_index(id)?;
        if bounds.width > 0 && bounds.height > 0 {
            self.windows[index].bounds = bounds;
        }
        Ok(())
    }

    /// Shows a tab that was just added to its project and was in no area yet.
    pub(crate) fn show_new(
        &mut self,
        project_id: Uuid,
        tab: Uuid,
        at: OpenAt,
    ) -> Result<AreaId, RegistryError> {
        let area = match at {
            OpenAt::Active => AreaId::Project(project_id),
            OpenAt::Window(id) => AreaId::Window(id),
            OpenAt::Pane(target) | OpenAt::Split { target, .. } => self.area_of(target)?,
        };
        self.join(area, tab)?;
        self.in_area(area, |(panes, active, tabs)| match at {
            OpenAt::Active | OpenAt::Window(_) => panes::activate(panes, active, tabs, tab),
            OpenAt::Pane(target) => panes::place(panes, active, tabs, target, tab),
            OpenAt::Split { target, side } => panes::split(panes, active, tabs, target, side, tab),
        })??;
        self.settle();
        Ok(area)
    }

    /// Runs `change` on a copy, which replaces the state only if all of it worked.
    pub(crate) fn atomically<T>(
        &mut self,
        change: impl FnOnce(&mut Self) -> Result<T, RegistryError>,
    ) -> Result<T, RegistryError> {
        let mut next = self.clone();
        let result = change(&mut next)?;
        *self = next;
        Ok(result)
    }

    /// Moves `tab` into the area of `target`, hidden, unless it is there already.
    fn bring(&mut self, target: Uuid, tab: Uuid) -> Result<AreaId, RegistryError> {
        let area = self.area_of(target)?;
        let from = self.area_of(tab)?;
        if area != from {
            self.take_out(from, tab)?;
            self.join(area, tab)?;
        }
        Ok(area)
    }

    /// Adds a tab that is in no window to an area. The main area of a project takes only
    /// tabs of the project, which are in it by being in no window.
    fn join(&mut self, area: AreaId, tab: Uuid) -> Result<(), RegistryError> {
        match area {
            AreaId::Project(id) => {
                let has = |p: &&Project| p.tabs.iter().any(|t| t.id == tab);
                if self.projects.iter().find(has).is_none_or(|p| p.id != id) {
                    return Err(RegistryError::OtherProject(tab));
                }
            }
            AreaId::Window(id) => {
                let index = self.window_index(id)?;
                self.windows[index].tabs.push(tab);
            }
        }
        Ok(())
    }

    /// Activates a tab in the area it is in.
    pub(crate) fn show(&mut self, area: AreaId, tab: Uuid) -> Result<(), RegistryError> {
        self.in_area(area, |(panes, active, tabs)| {
            panes::activate(panes, active, tabs, tab)
        })??;
        Ok(())
    }

    /// Removes tabs from their windows and projects and returns their ids.
    pub(crate) fn remove_tabs(&mut self, gone: &HashSet<Uuid>) -> Vec<Uuid> {
        let ids: Vec<Uuid> = gone.iter().copied().collect();
        let in_windows = self.in_windows();
        let mut removed = Vec::new();
        for project in &mut self.projects {
            let main = main_tabs(project, &in_windows);
            let stored = project.active_tab_id;
            let mut active = stored.filter(|t| main.contains(t));
            panes::leave(&mut project.panes, &mut active, &main, &ids);
            project.active_tab_id = active.or(stored);
            let here = project.tabs.iter().filter(|t| gone.contains(&t.id));
            removed.extend(here.map(|t| t.id));
            project.tabs.retain(|t| !gone.contains(&t.id));
        }
        for window in &mut self.windows {
            let (panes, active) = (&mut window.panes, &mut window.active_tab_id);
            panes::leave(panes, active, &window.tabs, &ids);
            window.tabs.retain(|t| !gone.contains(t));
        }
        self.settle();
        removed
    }

    /// Drops empty windows and gives every project the active tab it must have.
    pub(crate) fn settle(&mut self) {
        self.windows.retain(|w| !w.tabs.is_empty());
        let in_windows = self.in_windows();
        for project in &mut self.projects {
            let main = main_tabs(project, &in_windows);
            let active = project.active_tab_id;
            if main.is_empty() {
                project.panes = None;
                if !project.tabs.iter().any(|t| Some(t.id) == active) {
                    project.active_tab_id = project.tabs.first().map(|t| t.id);
                }
            } else if !active.is_some_and(|t| main.contains(&t)) {
                let shown = project.panes.as_ref().map(PaneNode::tabs);
                project.active_tab_id = shown.unwrap_or(main).first().copied();
            }
        }
    }

    /// Restores the invariants of windows and panes in a state read from a file, whose tab
    /// ids are unique by now.
    pub(crate) fn repair_areas(&mut self) {
        let all: HashSet<Uuid> = self
            .projects
            .iter()
            .flat_map(|p| p.tabs.iter().map(|t| t.id))
            .collect();
        let mut placed = HashSet::new();
        let mut ids = HashSet::new();
        for window in &mut self.windows {
            while !ids.insert(window.id) {
                window.id = Uuid::new_v4();
            }
            window.tabs.retain(|t| all.contains(t) && placed.insert(*t));
            let (panes, active) = (&mut window.panes, &mut window.active_tab_id);
            panes::repair(panes, active, &window.tabs);
        }
        for project in &mut self.projects {
            let main = main_tabs(project, &placed);
            let stored = project.active_tab_id;
            let mut active = stored.filter(|t| main.contains(t));
            panes::repair(&mut project.panes, &mut active, &main);
            // With nothing to show, what was stored stays if it is a tab of the project.
            project.active_tab_id = active.or(stored);
        }
        self.settle();
    }

    pub(crate) fn in_windows(&self) -> HashSet<Uuid> {
        self.windows.iter().flat_map(|w| w.tabs.clone()).collect()
    }

    /// The tab leaves its area but stays in its project. From the main window, the caller
    /// puts it into a window.
    fn take_out(&mut self, area: AreaId, tab: Uuid) -> Result<(), RegistryError> {
        self.in_area(area, |(panes, active, tabs)| {
            panes::leave(panes, active, tabs, &[tab])
        })?;
        if let AreaId::Window(id) = area {
            let index = self.window_index(id)?;
            self.windows[index].tabs.retain(|t| *t != tab);
        }
        Ok(())
    }

    fn in_area<T>(
        &mut self,
        area: AreaId,
        change: impl FnOnce(Area<'_>) -> T,
    ) -> Result<T, RegistryError> {
        match area {
            AreaId::Project(id) => {
                let in_windows = self.in_windows();
                let index = self.projects.iter().position(|p| p.id == id);
                let project = &mut self.projects[index.ok_or(RegistryError::UnknownProject(id))?];
                let main = main_tabs(project, &in_windows);
                let stored = project.active_tab_id;
                let mut active = stored.filter(|t| main.contains(t));
                let result = change((&mut project.panes, &mut active, &main));
                project.active_tab_id = active.or(stored);
                Ok(result)
            }
            AreaId::Window(id) => {
                let index = self.window_index(id)?;
                let window = &mut self.windows[index];
                let tabs = window.tabs.clone();
                Ok(change((
                    &mut window.panes,
                    &mut window.active_tab_id,
                    &tabs,
                )))
            }
        }
    }

    fn window_index(&self, id: Uuid) -> Result<usize, RegistryError> {
        self.windows
            .iter()
            .position(|w| w.id == id)
            .ok_or(RegistryError::UnknownWindow(id))
    }
}

/// The tabs of a project that are in no window, in order.
fn main_tabs(project: &Project, in_windows: &HashSet<Uuid>) -> Vec<Uuid> {
    let tabs = project.tabs.iter().map(|t| t.id);
    tabs.filter(|t| !in_windows.contains(t)).collect()
}

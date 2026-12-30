// Panes and secondary windows of the fake backend, by the rules of `windows.rs` in dogear-core.
// A project keeps the active tab the state file would have, also when that is in a window; the
// page gets the snapshot from `asSent`.
import type { AreaId, OpenAt, Project, Snapshot, WindowTarget, WorkWindow } from "../contract";
import { apply, leave, type Area, type PaneOp, type PaneResult } from "../panes/tree";

export type Bounds = WorkWindow["bounds"];

const inWindows = (s: Snapshot) => new Set(s.windows.flatMap((w) => w.tabs));

const windowIn = (s: Snapshot, id: string): WorkWindow => {
  const found = s.windows.find((w) => w.id === id);
  if (!found) throw new Error("unknown window");
  return found;
};

function ownerOf(s: Snapshot, tab: string): Project {
  const found = s.projects.find((p) => p.tabs.some((t) => t.id === tab));
  if (!found) throw new Error("unknownTab");
  return found;
}

const mainTabs = (s: Snapshot, project: Project): string[] => {
  const elsewhere = inWindows(s);
  return project.tabs.map((t) => t.id).filter((id) => !elsewhere.has(id));
};

function areaOfTab(s: Snapshot, tab: string): AreaId {
  const project = ownerOf(s, tab).id;
  const window = s.windows.find((w) => w.tabs.includes(tab));
  return window ? { window: window.id } : { project };
}

const same = (a: AreaId, b: AreaId) => JSON.stringify(a) === JSON.stringify(b);

function inArea(s: Snapshot, id: AreaId, change: (area: Area) => PaneResult): void {
  if ("window" in id) {
    const window = windowIn(s, id.window);
    const result = change({ tabs: window.tabs, panes: window.panes, active: window.activeTabId });
    if ("error" in result) throw new Error(result.error);
    window.panes = result.panes;
    window.activeTabId = result.active;
    return;
  }
  const project = s.projects.find((p) => p.id === id.project);
  if (!project) throw new Error("unknown project");
  const tabs = mainTabs(s, project);
  const stored = project.activeTabId;
  const active = stored !== null && tabs.includes(stored) ? stored : null;
  const result = change({ tabs, panes: project.panes, active });
  if ("error" in result) throw new Error(result.error);
  project.panes = result.panes;
  project.activeTabId = result.active ?? stored;
}

/** Drops empty windows and gives every project the active tab it must have. */
function settle(s: Snapshot): void {
  s.windows = s.windows.filter((w) => w.tabs.length);
  for (const project of s.projects) {
    const main = mainTabs(s, project);
    const active = project.activeTabId;
    if (!main.length) {
      project.panes = null;
      if (!project.tabs.some((t) => t.id === active)) project.activeTabId = project.tabs[0]?.id ?? null;
    } else if (active === null || !main.includes(active)) {
      const [first] = project.panes ? leavesOf(project.panes) : main;
      project.activeTabId = first;
    }
  }
}

const leavesOf = (panes: NonNullable<Project["panes"]>): string[] =>
  "tab" in panes ? [panes.tab] : panes.children.flatMap(leavesOf);

function takeOut(s: Snapshot, area: AreaId, tab: string): void {
  inArea(s, area, (a) => leave(a, tab));
  if ("window" in area) {
    const window = windowIn(s, area.window);
    window.tabs = window.tabs.filter((t) => t !== tab);
  }
}

function join(s: Snapshot, area: AreaId, tab: string): void {
  if ("window" in area) windowIn(s, area.window).tabs.push(tab);
  else if (ownerOf(s, tab).id !== area.project) throw new Error("otherProject");
}

/** An operation in the area of `target`; a tab of another one moves there first. */
export function onPanes(s: Snapshot, target: string, op: PaneOp): void {
  const area = areaOfTab(s, target);
  if ("tab" in op) {
    const from = areaOfTab(s, op.tab);
    if (!same(area, from)) {
      takeOut(s, from, op.tab);
      join(s, area, op.tab);
    }
  }
  inArea(s, area, (a) => apply(a, op));
  settle(s);
}

export const resizePanes = (s: Snapshot, area: AreaId, path: number[], sizes: number[]): void =>
  inArea(s, area, (a) => apply(a, { type: "resize", path, sizes }));

/** Shows a tab where it is; the active project follows only one of the main window. */
export function activate(s: Snapshot, tab: string): void {
  inArea(s, areaOfTab(s, tab), (a) => apply(a, { type: "activate", tab }));
}

/** Shows a tab that was just added to the project; returns whether that is in the main window. */
export function showNew(s: Snapshot, projectId: string, tab: string, at: OpenAt = "active"): boolean {
  const area: AreaId =
    at === "active"
      ? { project: projectId }
      : "window" in at
        ? { window: at.window }
        : areaOfTab(s, "pane" in at ? at.pane : at.split.target);
  join(s, area, tab);
  const op: PaneOp =
    at === "active" || "window" in at
      ? { type: "activate", tab }
      : "pane" in at
        ? { type: "place", target: at.pane, tab }
        : { type: "split", ...at.split, tab };
  inArea(s, area, (a) => apply(a, op));
  settle(s);
  return "project" in area;
}

/** All of them leave at once. */
export function removeTabs(s: Snapshot, ids: string[]): void {
  for (const project of s.projects) {
    if (!project.tabs.some((t) => ids.includes(t.id))) continue;
    inArea(s, { project: project.id }, (a) => leave(a, ...ids));
  }
  for (const { id } of s.windows) inArea(s, { window: id }, (a) => leave(a, ...ids));
  for (const project of s.projects) project.tabs = project.tabs.filter((t) => !ids.includes(t.id));
  for (const window of s.windows) window.tabs = window.tabs.filter((t) => !ids.includes(t));
  settle(s);
}

/** `made`: the id of a new window. */
export function moveToWindow(s: Snapshot, tab: string, target: WindowTarget, made: string): void {
  const from = areaOfTab(s, tab);
  if ("window" in target) {
    const area = { window: windowIn(s, target.window).id };
    if (!same(from, area)) {
      takeOut(s, from, tab);
      join(s, area, tab);
    }
    activate(s, tab);
  } else {
    takeOut(s, from, tab);
    s.windows.push({ id: made, bounds: target.new, tabs: [tab], activeTabId: tab, panes: null });
  }
  settle(s);
}

/** The active project does not change; a tab of the main window stays as it is. */
export function moveToMain(s: Snapshot, tab: string): void {
  const from = areaOfTab(s, tab);
  if ("project" in from) return;
  takeOut(s, from, tab);
  activate(s, tab);
  settle(s);
}

/** Only the order in the window; null is the end. */
export function moveInWindow(s: Snapshot, tab: string, before: string | null): void {
  const window = s.windows.find((w) => w.tabs.includes(tab));
  if (!window || (before !== null && !window.tabs.includes(before))) throw new Error("the tab is not in that window");
  if (before === tab) return;
  const rest = window.tabs.filter((t) => t !== tab);
  rest.splice(before === null ? rest.length : rest.indexOf(before), 0, tab);
  window.tabs = rest;
}

/** The tabs go back; what a project shows in the main window stays. */
export function closeWindow(s: Snapshot, id: string): void {
  windowIn(s, id);
  s.windows = s.windows.filter((w) => w.id !== id);
  settle(s);
}

export function setBounds(s: Snapshot, id: string, bounds: Bounds): void {
  const window = windowIn(s, id);
  if (bounds.width > 0 && bounds.height > 0) window.bounds = bounds;
}

/** A project that shows nothing in the main window has no active tab there. */
export function asSent(s: Snapshot): Snapshot {
  const sent = structuredClone(s);
  const elsewhere = inWindows(sent);
  for (const p of sent.projects) if (p.activeTabId && elsewhere.has(p.activeTabId)) p.activeTabId = null;
  return sent;
}

// A surface is what one window shows in its bar and its panes: in the main window the active
// project, in a secondary one the tabs of that window. Everything about panes asks here which
// surface a tab is on and what is on it. Pure.
import type { AreaId, Project, Snapshot, Tab } from "../contract";
import type { Panes } from "../panes/tree";

export type SurfaceId = `project:${string}` | `window:${string}`;

/** The main window among the ids of windows. */
export const MAIN = "main";

export interface Surface {
  id: SurfaceId;
  /** In order; those of a window may be of several projects. */
  tabs: Tab[];
  panes: Panes;
  activeTabId: string | null;
}

export const projectSurface = (projectId: string): SurfaceId => `project:${projectId}`;
export const windowSurface = (windowId: string): SurfaceId => `window:${windowId}`;

/** As the backend names it. */
export function areaIdOf(id: SurfaceId): AreaId {
  const at = id.indexOf(":") + 1;
  return id.startsWith("window:") ? { window: id.slice(at) } : { project: id.slice(at) };
}

/** The window that shows the surface, or would: every project belongs to the main one. */
export function windowOf(id: SurfaceId): string {
  const area = areaIdOf(id);
  return "window" in area ? area.window : MAIN;
}

const ofProject = ({ id, tabs, panes, activeTabId }: Project, elsewhere: Set<string>): Surface => ({
  id: projectSurface(id),
  tabs: elsewhere.size ? tabs.filter((t) => !elsewhere.has(t.id)) : tabs,
  panes,
  activeTabId,
});

/** Every project without its tabs that are in windows, then every window. */
export function surfacesOf(snapshot: Snapshot | null): Surface[] {
  if (!snapshot) return [];
  const { projects, windows } = snapshot;
  const elsewhere = new Set(windows.flatMap((w) => w.tabs));
  const main = projects.map((p) => ofProject(p, elsewhere));
  if (!windows.length) return main;
  const all = new Map(projects.flatMap((p) => p.tabs).map((t) => [t.id, t]));
  const ofWindows = windows.map(
    ({ id, tabs, panes, activeTabId }): Surface => ({
      id: windowSurface(id),
      tabs: tabs.flatMap((tab) => all.get(tab) ?? []),
      panes,
      activeTabId,
    }),
  );
  return [...main, ...ofWindows];
}

export const surfaceOf = (snapshot: Snapshot | null, id: SurfaceId): Surface | undefined =>
  surfacesOf(snapshot).find((s) => s.id === id);

/** The surface the tab is on, whether or not that is on screen. */
export const surfaceWith = (snapshot: Snapshot | null, tabId: string): Surface | undefined =>
  surfacesOf(snapshot).find((s) => s.tabs.some((t) => t.id === tabId));

/** What a window shows now; none in the main one without a project. */
export function surfaceIn(snapshot: Snapshot | null, window: string): Surface | undefined {
  if (window !== MAIN) return surfaceOf(snapshot, windowSurface(window));
  const active = snapshot?.activeProjectId;
  return active ? surfaceOf(snapshot, projectSurface(active)) : undefined;
}

/** The snapshot with other tabs active, by surface; the same one when they are already. */
export function withActive(snapshot: Snapshot, active: ReadonlyMap<SurfaceId, string>): Snapshot {
  const change = <T extends { id: string; activeTabId: string | null }>(items: T[], idOf: (id: string) => SurfaceId) => {
    const next = items.map((item) => {
      const tab = active.get(idOf(item.id));
      return tab === undefined || tab === item.activeTabId ? item : { ...item, activeTabId: tab };
    });
    return next.some((item, i) => item !== items[i]) ? next : items;
  };
  const projects = change(snapshot.projects, projectSurface);
  const windows = change(snapshot.windows, windowSurface);
  return projects === snapshot.projects && windows === snapshot.windows
    ? snapshot
    : { ...snapshot, projects, windows };
}

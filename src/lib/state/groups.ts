// How the tabs and groups of a project are shown, and where a keyboard move takes them.
import type { Group, Project, Tab } from "../contract";

/** What to tell the backend after a drag or a keyboard move. */
export type Move =
  | { type: "tab"; id: string; groupId: string | null; beforeTabId: string | null }
  | { type: "group"; id: string; beforeTabId: string | null }
  | { type: "project"; id: string; groupId: string | null; beforeProjectId: string | null }
  | { type: "projectGroup"; id: string; beforeProjectId: string | null };

export const PALETTE = [
  { name: "Blue", color: "#6c95e0" },
  { name: "Teal", color: "#4fb0a8" },
  { name: "Green", color: "#8cb369" },
  { name: "Yellow", color: "#cbbd6a" },
  { name: "Red", color: "#d9707a" },
  { name: "Pink", color: "#cf7fb4" },
  { name: "Purple", color: "#a48ad8" },
  { name: "Grey", color: "#9ea3b0" },
];

/** A tab outside any group is a block of its own. */
export interface Block {
  group: Group | null;
  tabs: Tab[];
}

/** In the order shown: the tabs as they are, then the empty groups. */
export function blocks(project: Project): Block[] {
  const groups = new Map(project.groups.map((g) => [g.id, g]));
  const list: Block[] = [];
  for (const tab of project.tabs) {
    const group = (tab.groupId && groups.get(tab.groupId)) || null;
    const last = list.at(-1);
    if (group && last?.group === group) last.tabs.push(tab);
    else list.push({ group, tabs: [tab] });
  }
  for (const group of project.groups) {
    if (!list.some((b) => b.group === group)) list.push({ group, tabs: [] });
  }
  return list;
}

export type Item =
  | { type: "group"; key: string; group: Group; tabs: Tab[] }
  | { type: "tab"; key: string; tab: Tab; group: Group | null };

/**
 * The rows of the tree and the items of the tab bar. A collapsed group hides its tabs, except the
 * active one of the window: what is on screen is never out of sight.
 */
export function items(project: Project, activeTabId: string | null): Item[] {
  return blocks(project).flatMap(({ group, tabs }): Item[] => {
    const shown = group?.collapsed ? tabs.filter((t) => t.id === activeTabId) : tabs;
    const rows = shown.map((tab): Item => ({ type: "tab", key: `tab:${tab.id}`, tab, group }));
    return group ? [{ type: "group", key: `group:${group.id}`, group, tabs }, ...rows] : rows;
  });
}

/** The tabs that Ctrl+Tab goes through: the ones shown in the bar. */
export function visibleTabs(project: Project, activeTabId: string | null): Tab[] {
  return items(project, activeTabId).flatMap((i) => (i.type === "tab" ? [i.tab] : []));
}

/** One step among what is shown; into and out of an open group, over a collapsed one. */
export function stepTabMove(project: Project, tabId: string, by: -1 | 1): Move | null {
  const all = blocks(project).filter((b) => b.tabs.length);
  const at = all.findIndex((b) => b.tabs.some((t) => t.id === tabId));
  if (at < 0) return null;
  const { group, tabs } = all[at];
  const move = (groupId: string | null, beforeTabId: string | null): Move => ({
    type: "tab",
    id: tabId,
    groupId,
    beforeTabId,
  });
  const after = (index: number) => all[index + 1]?.tabs[0].id ?? null;
  const next = all[at + by];

  // Inside a closed group a step would swap with a tab nobody sees, so it leaves the group.
  if (group?.collapsed) return move(null, by < 0 ? tabs[0].id : after(at));
  if (group) {
    const within = tabs.findIndex((t) => t.id === tabId);
    if (by < 0 && within > 0) return move(group.id, tabs[within - 1].id);
    if (by > 0 && within < tabs.length - 1) return move(group.id, tabs[within + 2]?.id ?? null);
    // Out of the group, without passing anything: before itself keeps the place.
    return move(null, by < 0 ? tabId : after(at));
  }
  if (!next) return null;
  if (next.group && !next.group.collapsed) {
    return move(next.group.id, by < 0 ? null : next.tabs[0].id);
  }
  return move(null, by < 0 ? next.tabs[0].id : after(at + 1));
}

/** Past the neighbouring tab or group. Empty groups stay at the end, in their own order. */
export function stepGroupMove(project: Project, groupId: string, by: -1 | 1): Move | null {
  const all = blocks(project).filter((b) => b.tabs.length);
  const at = all.findIndex((b) => b.group?.id === groupId);
  if (at < 0 || !all[at + by]) return null;
  const beforeTabId = (by < 0 ? all[at - 1] : all[at + 2])?.tabs[0].id ?? null;
  return { type: "group", id: groupId, beforeTabId };
}

export function nextGroupName(project: Project): string {
  for (let n = project.groups.length + 1; ; n++) {
    if (!project.groups.some((g) => g.name === `Group ${n}`)) return `Group ${n}`;
  }
}

/** The first colour of the palette that is not used yet, so that groups differ. */
export function nextColor(groups: Group[]): string {
  const free = PALETTE.find((c) => !groups.some((g) => g.color === c.color));
  return (free ?? PALETTE[groups.length % PALETTE.length]).color;
}

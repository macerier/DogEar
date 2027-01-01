// The menus of a tab, a group and a project, for the tree and the tab bar alike.
import { get } from "svelte/store";
import type { Group, Profile, Project, Tab } from "../lib/contract";
import type { AppController } from "../lib/state/controller";
import { otherTabs, tabsAfter } from "../lib/state/closing";
import { PALETTE, stepGroupMove } from "../lib/state/groups";
import { stepProjectGroupMove, toProjectGroupMove } from "../lib/state/projectGroups";
import { titlesOf } from "../lib/state/snapshot";
import type { Stage } from "../lib/state/stage";
import { conditions } from "../lib/state/status";
import { openMenu, type MenuItem } from "./menu";

/** What depends on the view the menu was opened in. */
export interface View {
  app: AppController;
  /** Which way "move" goes there. */
  axis: "x" | "y";
  /** The window it is in; the main one unless told. */
  stage?: Stage;
  /** Starts typing a new name in that view. */
  rename(id: string): void;
}

const words = { x: ["Move left", "Move right"], y: ["Move up", "Move down"] };

export function profileItems(profiles: Profile[], run: (id: string) => void): MenuItem[] {
  return profiles.map((p) => ({ label: p.name, color: p.color, run: () => run(p.id) }));
}

/** For the mouse and the menu; the keyboard keeps the focus on the rows. */
const then = (app: AppController, done: Promise<unknown>) => void done.then(() => app.focusTerminal());

export async function newGroup(view: View, projectId: string, tabIds: string[]): Promise<void> {
  // The tree shows no tab groups while it is filtered.
  if (view.axis === "y") view.app.clearProjectFilter?.();
  const id = await view.app.createGroup(projectId, tabIds);
  if (id) view.rename(id);
}

/** The items about panes, for the bar, the tree and the header alike. */
function paneItems(app: AppController, tabId: string): MenuItem[] {
  const options = app.paneOptions(tabId);
  if (!options) return [];
  const split = (side: "right" | "down"): MenuItem => ({
    label: `Split ${side}`,
    disabled: options[side] !== null,
    title: options[side] ?? undefined,
    run: () => void app.splitFrom(tabId, side),
  });
  const items = [split("right"), split("down")];
  if (options.split) {
    items.push(
      {
        label: options.maximised ? "Restore panes" : "Maximise pane",
        run: () => void app.maximiseFrom(tabId),
      },
      { label: "Close pane (the tab stays open)", run: () => void app.closePaneFrom(tabId) },
    );
  }
  return items;
}

/** From one window to another. A tab alone in its window is in a window of its own already. */
function windowItems(app: AppController, tabId: string): MenuItem[] {
  const { snapshot, settings } = get(app.state);
  const window = snapshot?.windows.find((w) => w.tabs.includes(tabId));
  const items: MenuItem[] = [];
  if (!window || window.tabs.length > 1) {
    items.push({ label: "Move to new window", run: () => void app.moveToNewWindow(tabId) });
  }
  if (window) items.push({ label: "Move to main window", run: () => void app.moveToMain(tabId) });
  // The other windows, each by the title of its active tab.
  const tabs = snapshot?.projects.flatMap((p) => p.tabs) ?? [];
  for (const other of snapshot?.windows ?? []) {
    const active = tabs.find((t) => t.id === other.activeTabId);
    if (other === window || !active) continue;
    const title = titlesOf(snapshot, [active], settings?.profiles ?? [])[active.id];
    items.push({ label: `Move to ${title}`, run: () => void app.moveToWindow(tabId, other.id) });
  }
  return items;
}

/** The menu of a pane header: that of its tab, with the pane items first. */
export function headerItems(view: View, project: Project, tab: Tab): MenuItem[] {
  const { app } = view;
  const panes = paneItems(app, tab.id);
  panes.push({ label: "Even out panes", run: () => void app.evenPanes() });
  const [first, ...rest] = tabItems(view, project, tab, false);
  return [...panes, { ...first, separated: true }, ...rest];
}

export function tabItems(view: View, project: Project, tab: Tab, withPanes = true): MenuItem[] {
  const { app, axis, stage } = view;
  const groups = project.groups.filter((g) => g.id !== tab.groupId);
  const step = (by: -1 | 1, label: string): MenuItem => ({
    label,
    disabled: !app.canStepTab(tab.id, by, stage),
    run: () => then(app, app.stepTab(tab.id, by, stage)),
  });
  const into = (groupId: string | null) =>
    then(app, app.move({ type: "tab", id: tab.id, groupId, beforeTabId: null }));
  const { file } = tab;
  // A file tab is named after its file, and renaming that is the file tree's job.
  const own: MenuItem[] = file
    ? [
        { label: "Copy path", run: () => app.copyText(file.path) },
        { label: "Open in default app", run: () => void app.openInDefaultApp(file.path) },
        { label: "Reveal in Explorer", run: () => void app.revealFile(file.path) },
      ]
    : [{ label: "Rename", run: () => view.rename(tab.id) }];
  const panes = withPanes ? paneItems(app, tab.id) : [];
  const items: MenuItem[] = [
    ...own,
    ...panes.map((item, i) => ({ ...item, separated: i === 0 })),
    ...windowItems(app, tab.id).map((item, i) => ({ ...item, separated: i === 0 })),
    {
      label: "New group with this tab",
      color: null,
      separated: true,
      run: () => void newGroup(view, project.id, [tab.id]),
    },
    ...groups.map((g) => ({ label: `Move to ${g.name}`, color: g.color, run: () => into(g.id) })),
  ];
  if (tab.groupId) {
    items.push({
      label: "Remove from group",
      color: null,
      // Behind its group, where it can be seen to have left it.
      run: () => {
        const at = project.tabs.map((t) => t.groupId).lastIndexOf(tab.groupId);
        const beforeTabId = project.tabs[at + 1]?.id ?? null;
        then(app, app.move({ type: "tab", id: tab.id, groupId: null, beforeTabId }));
      },
    });
  }
  const state = get(app.state);
  if (conditions([tab], state.settings?.profiles ?? [], state, Date.now())[tab.id].seen) {
    items.push({ label: "Mark as unread", separated: true, run: () => void app.markUnread(tab.id) });
  }
  const [back, forth] = words[axis];
  items.push({ ...step(-1, back), separated: true }, step(1, forth));
  items.push({ label: "Close", separated: true, run: () => void app.closeTab(tab.id) });
  const bar = app.tabsInBar(tab.id, stage);
  items.push(
    {
      label: "Close other tabs",
      disabled: !otherTabs(bar, tab.id).length,
      run: () => void app.closeOtherTabs(tab.id, stage),
    },
    {
      label: axis === "x" ? "Close tabs to the right" : "Close tabs below",
      disabled: !tabsAfter(bar, tab.id).length,
      run: () => void app.closeTabsAfter(tab.id, stage),
    },
  );
  return items;
}

const colorItems = (current: string | null, pick: (color: string | null) => void): MenuItem => ({
  label: "Colour",
  choices: [{ name: "No colour", color: null }, ...PALETTE].map(({ name, color }) => ({
    label: name,
    color,
    checked: current === color,
    run: () => pick(color),
  })),
});

export async function newProjectGroup(view: View, projectIds: string[]): Promise<void> {
  // A new group may match nothing that was typed.
  view.app.clearProjectFilter?.();
  const id = await view.app.createProjectGroup(projectIds);
  if (id) view.rename(id);
}

/** For the menu of a project: where it can go. */
export function moveToProjectGroupItem(view: View, project: Project): MenuItem {
  const { app } = view;
  const items = (): MenuItem[] => {
    const projects = get(app.state).snapshot?.projects ?? [];
    const groups = get(app.state).snapshot?.projectGroups ?? [];
    const into = (groupId: string | null) => {
      const move = toProjectGroupMove(projects, project.id, groupId);
      if (move) then(app, app.move(move));
    };
    return [
      ...groups
        .filter((g) => g.id !== project.projectGroupId)
        .map((g) => ({ label: g.name, color: g.color, run: () => into(g.id) })),
      { label: "No project group", color: null, disabled: !project.projectGroupId, run: () => into(null) },
      {
        label: "New project group",
        color: null,
        separated: true,
        run: () => void newProjectGroup(view, [project.id]),
      },
    ];
  };
  // The list of groups takes the place of this menu.
  return { label: "Move to project group...", run: () => openAt(items()) };
}

export function projectGroupItems(view: View, group: Group): MenuItem[] {
  const { app } = view;
  const step = (by: -1 | 1, label: string): MenuItem => {
    const { snapshot } = get(app.state);
    return {
      label,
      disabled: !stepProjectGroupMove(snapshot?.projects ?? [], snapshot?.projectGroups ?? [], group.id, by),
      run: () => then(app, app.stepProjectGroup(group.id, by)),
    };
  };
  return [
    { label: "Rename", run: () => view.rename(group.id) },
    colorItems(group.color, (color) => then(app, app.setProjectGroupColor(group.id, color))),
    { label: "Add project", separated: true, run: () => void app.addProject(group.id) },
    {
      label: group.collapsed ? "Expand" : "Collapse",
      run: () => then(app, app.setProjectGroupCollapsed(group.id, !group.collapsed)),
    },
    step(-1, "Move up"),
    step(1, "Move down"),
    { label: "Delete project group", separated: true, run: () => void app.deleteProjectGroup(group.id) },
  ];
}

export function groupItems(
  view: View,
  project: Project,
  group: Group,
  profiles: Profile[],
): MenuItem[] {
  const { app, axis } = view;
  const [back, forth] = words[axis];
  const step = (by: -1 | 1, label: string): MenuItem => ({
    label,
    disabled: !stepGroupMove(project, group.id, by),
    run: () => then(app, app.stepGroup(group.id, by)),
  });
  return [
    { label: "Rename", run: () => view.rename(group.id) },
    colorItems(group.color, (color) => then(app, app.setGroupColor(group.id, color))),
    {
      label: "New tab in group...",
      separated: true,
      disabled: project.missing,
      // The profile menu takes the place of this one.
      run: () => openAt(profileItems(profiles, (id) => void app.newTab(id, group.id))),
    },
    {
      label: group.collapsed ? "Expand" : "Collapse",
      run: () => then(app, app.setGroupCollapsed(group.id, !group.collapsed)),
    },
    step(-1, back),
    step(1, forth),
    { label: "Ungroup", separated: true, run: () => void app.ungroup(group.id) },
    { label: "Close all tabs", run: () => void app.closeGroup(group.id) },
  ];
}

/** A second menu where the pointer last asked for one. */
let lastPoint = { clientX: 0, clientY: 0 };
let lastPage: Document | undefined;
function openAt(items: MenuItem[]): void {
  const { clientX, clientY } = lastPoint;
  const event = new MouseEvent("contextmenu", { clientX, clientY });
  openMenu(event, items, lastPage);
}

/** `openMenu`, remembering the place for a menu that follows it. */
export function openActions(event: Event, items: MenuItem[]): void {
  const target = event.currentTarget as HTMLElement;
  const { clientX = 0, clientY = 0 } = event as MouseEvent;
  const rect = target.getBoundingClientRect();
  lastPage = target.ownerDocument;
  lastPoint = clientX || clientY ? { clientX, clientY } : { clientX: rect.left, clientY: rect.bottom };
  openMenu(event, items);
}

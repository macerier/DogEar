// The menus of a tab, a group and a project, for the tree and the tab bar alike.
import { get } from "svelte/store";
import type { Group, Profile, Project, Tab } from "../lib/contract";
import type { AppController } from "../lib/state/controller";
import { PALETTE, stepGroupMove, stepTabMove } from "../lib/state/groups";
import { conditions } from "../lib/state/status";
import { openMenu, type MenuItem } from "./menu";

/** What depends on the view the menu was opened in. */
export interface View {
  app: AppController;
  /** Which way "move" goes there. */
  axis: "x" | "y";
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
  const id = await view.app.createGroup(projectId, tabIds);
  if (id) view.rename(id);
}

export function tabItems(view: View, project: Project, tab: Tab): MenuItem[] {
  const { app, axis } = view;
  const groups = project.groups.filter((g) => g.id !== tab.groupId);
  const step = (by: -1 | 1, label: string): MenuItem => ({
    label,
    disabled: !stepTabMove(project, tab.id, by),
    run: () => then(app, app.stepTab(tab.id, by)),
  });
  const into = (groupId: string | null) =>
    then(app, app.move({ type: "tab", id: tab.id, groupId, beforeTabId: null }));
  const { file } = tab;
  // A file tab is named after its file, and renaming that is the file tree's job.
  const own: MenuItem[] = file
    ? [
        { label: "Copy path", run: () => app.copyText(file.path) },
        { label: "Reveal in Explorer", run: () => void app.revealFile(file.path) },
      ]
    : [{ label: "Rename", run: () => view.rename(tab.id) }];
  const items: MenuItem[] = [
    ...own,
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
  return items;
}

export function groupItems(
  view: View,
  project: Project,
  group: Group,
  profiles: Profile[],
): MenuItem[] {
  const { app, axis } = view;
  const [back, forth] = words[axis];
  const colors = [{ name: "No colour", color: null }, ...PALETTE];
  const step = (by: -1 | 1, label: string): MenuItem => ({
    label,
    disabled: !stepGroupMove(project, group.id, by),
    run: () => then(app, app.stepGroup(group.id, by)),
  });
  return [
    { label: "Rename", run: () => view.rename(group.id) },
    {
      label: "Colour",
      choices: colors.map(({ name, color }) => ({
        label: name,
        color,
        checked: group.color === color,
        run: () => then(app, app.setGroupColor(group.id, color)),
      })),
    },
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
    { label: "Close group", run: () => void app.closeGroup(group.id) },
  ];
}

/** A second menu where the pointer last asked for one. */
let lastPoint = { clientX: 0, clientY: 0 };
function openAt(items: MenuItem[]): void {
  const { clientX, clientY } = lastPoint;
  const event = new MouseEvent("contextmenu", { clientX, clientY });
  openMenu(event, items);
}

/** `openMenu`, remembering the place for a menu that follows it. */
export function openActions(event: Event, items: MenuItem[]): void {
  const target = event.currentTarget as HTMLElement;
  const { clientX = 0, clientY = 0 } = event as MouseEvent;
  const rect = target.getBoundingClientRect();
  lastPoint = clientX || clientY ? { clientX, clientY } : { clientX: rect.left, clientY: rect.bottom };
  openMenu(event, items);
}

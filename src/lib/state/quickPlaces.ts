// What the Ctrl+P box offers besides files: the other projects, and the tabs and groups of all.
import type { Profile, Snapshot } from "../contract";
import type { AppController } from "./controller";
import { tabTitles } from "./snapshot";

export interface Place {
  kind: "project" | "tab" | "group";
  key: string;
  name: string;
  /** Shown after the name, and found too. */
  details: string[];
  projectId: string;
  /** Where choosing a tab or a group goes. */
  tabId?: string;
  groupId?: string;
  /** Of a file tab. */
  file?: string;
  /** Of a group. */
  color?: string | null;
}

/** In the order shown. `current` is the project the box is in, which is not offered; null in a
 * secondary window, which shows one tab of a project, so that every project is somewhere to go. */
export function placesOf(snapshot: Snapshot | null, profiles: Profile[], current: string | null): Place[] {
  if (!snapshot) return [];
  const projectGroups = new Map(snapshot.projectGroups.map((g) => [g.id, g.name]));
  return snapshot.projects.flatMap((project) => {
    const places: Place[] = [];
    const projectId = project.id;
    if (projectId !== current) {
      const group = project.projectGroupId ? projectGroups.get(project.projectGroupId) : undefined;
      places.push({
        kind: "project",
        key: `project:${projectId}`,
        name: project.name,
        details: group ? [group, project.path] : [project.path],
        projectId,
      });
    }
    for (const group of project.groups) {
      const tabs = project.tabs.filter((t) => t.groupId === group.id);
      // An empty group has nothing to go to.
      const tab = tabs.find((t) => t.id === project.activeTabId) ?? tabs[0];
      if (!tab) continue;
      places.push({
        kind: "group",
        key: `group:${group.id}`,
        name: group.name,
        details: [project.name],
        projectId,
        tabId: tab.id,
        groupId: group.id,
        color: group.color,
      });
    }
    const titles = tabTitles(project, profiles);
    for (const tab of project.tabs) {
      const group = project.groups.find((g) => g.id === tab.groupId);
      places.push({
        kind: "tab",
        key: `tab:${tab.id}`,
        name: titles[tab.id],
        details: group ? [project.name, group.name] : [project.name],
        projectId,
        tabId: tab.id,
        file: tab.file?.path,
      });
    }
    return places;
  });
}

export async function goToPlace(app: AppController, place: Place): Promise<void> {
  if (place.kind === "project") return app.activateProject(place.projectId);
  // A group that is chosen is unfolded, so that its tabs are there to see.
  if (place.groupId) await app.setGroupCollapsed(place.groupId, false);
  await app.activateTab(place.tabId!);
}

// Groups of projects: what the tree shows of them and where a keyboard move takes a project.
import type { Group, Project } from "../contract";
import type { Move } from "./groups";
import { matchName, prepare, termsOf } from "./nameMatch";

/** A project outside any group is a block of its own. */
export interface ProjectBlock {
  group: Group | null;
  projects: Project[];
}

/** In the order shown: the projects as they are, then the empty groups. */
export function projectBlocks(projects: Project[], groups: Group[]): ProjectBlock[] {
  const byId = new Map(groups.map((g) => [g.id, g]));
  const list: ProjectBlock[] = [];
  for (const project of projects) {
    const group = (project.projectGroupId && byId.get(project.projectGroupId)) || null;
    const last = list.at(-1);
    if (group && last?.group === group) last.projects.push(project);
    else list.push({ group, projects: [project] });
  }
  const used = new Set(list.map((b) => b.group));
  for (const group of groups) {
    if (!used.has(group)) list.push({ group, projects: [] });
  }
  return list;
}

/** `at` and `of` are the place among the rows of the same depth, counted from 1. */
export type ProjectRow = { key: string; at: number; of: number } & (
  | { type: "group"; group: Group; projects: Project[] }
  | { type: "project"; project: Project; group: Group | null }
);

/**
 * The rows of groups and projects in the tree, in order. A collapsed group hides its projects,
 * except the active one. A filter narrows what it passes in.
 */
export function projectRows(
  projects: Project[],
  groups: Group[],
  activeProjectId: string | null,
): ProjectRow[] {
  const blocks = projectBlocks(projects, groups);
  return blocks.flatMap(({ group, projects: members }, block): ProjectRow[] => {
    const place = { at: block + 1, of: blocks.length };
    if (!group) {
      const [project] = members;
      return [{ type: "project", key: `project:${project.id}`, project, group, ...place }];
    }
    const shown = group.collapsed ? members.filter((p) => p.id === activeProjectId) : members;
    const rows = shown.map(
      (project, i): ProjectRow => ({
        type: "project",
        key: `project:${project.id}`,
        project,
        group,
        at: i + 1,
        of: shown.length,
      }),
    );
    return [{ type: "group", key: `projectGroup:${group.id}`, group, projects: members, ...place }, ...rows];
  });
}

/** The projects on screen, which Ctrl+1..9 count. */
export function visibleProjects(
  projects: Project[],
  groups: Group[],
  activeProjectId: string | null,
): Project[] {
  return projectRows(projects, groups, activeProjectId).flatMap((r) =>
    r.type === "project" ? [r.project] : [],
  );
}

const move = (id: string, groupId: string | null, beforeProjectId: string | null): Move => ({
  type: "project",
  id,
  groupId,
  beforeProjectId,
});

/** One step among what is shown; into and out of an open group, over a collapsed one. */
export function stepProjectMove(
  projects: Project[],
  groups: Group[],
  id: string,
  by: -1 | 1,
): Move | null {
  const all = projectBlocks(projects, groups).filter((b) => b.projects.length);
  const at = all.findIndex((b) => b.projects.some((p) => p.id === id));
  if (at < 0) return null;
  const { group, projects: members } = all[at];
  const after = (index: number) => all[index + 1]?.projects[0].id ?? null;
  const next = all[at + by];

  // Inside a closed group a step would swap with a project nobody sees, so it leaves the group.
  if (group?.collapsed) return move(id, null, by < 0 ? members[0].id : after(at));
  if (group) {
    const within = members.findIndex((p) => p.id === id);
    if (by < 0 && within > 0) return move(id, group.id, members[within - 1].id);
    if (by > 0 && within < members.length - 1) return move(id, group.id, members[within + 2]?.id ?? null);
    // Out of the group, without passing anything: before itself keeps the place.
    return move(id, null, by < 0 ? id : after(at));
  }
  if (!next) return null;
  if (next.group && !next.group.collapsed) {
    return move(id, next.group.id, by < 0 ? null : next.projects[0].id);
  }
  return move(id, null, by < 0 ? next.projects[0].id : after(at + 1));
}

/** Past the neighbouring project or group. Empty groups stay at the end, in their own order. */
export function stepProjectGroupMove(
  projects: Project[],
  groups: Group[],
  id: string,
  by: -1 | 1,
): Move | null {
  const all = projectBlocks(projects, groups).filter((b) => b.projects.length);
  const at = all.findIndex((b) => b.group?.id === id);
  if (at < 0 || !all[at + by]) return null;
  const beforeProjectId = (by < 0 ? all[at - 1] : all[at + 2])?.projects[0].id ?? null;
  return { type: "projectGroup", id, beforeProjectId };
}

/** Into a group, at its end; out of one, to just behind it. */
export function toProjectGroupMove(projects: Project[], id: string, groupId: string | null): Move | null {
  const project = projects.find((p) => p.id === id);
  if (!project || project.projectGroupId === groupId) return null;
  if (groupId) return move(id, groupId, null);
  const end = projects.map((p) => p.projectGroupId).lastIndexOf(project.projectGroupId);
  return move(id, null, projects[end + 1]?.id ?? null);
}

/** For a list of sessions: the project group of the project each tab is in. */
export function projectGroupsOfTabs(projects: Project[], groups: Group[]): Map<string, Group> {
  const byId = new Map(groups.map((g) => [g.id, g]));
  return new Map(
    projects.flatMap((p) => {
      const group = p.projectGroupId ? byId.get(p.projectGroupId) : undefined;
      return group ? p.tabs.map((t) => [t.id, group] as const) : [];
    }),
  );
}

/**
 * Sessions by project group, the groups as the tree has them and those in none last; the order
 * within one stays.
 */
export function byProjectGroup(
  ids: string[],
  projects: Project[],
  groups: Group[],
): { group: Group | null; ids: string[] }[] {
  const of = projectGroupsOfTabs(projects, groups);
  const shown = projectBlocks(projects, groups).flatMap((b) => (b.group ? [b.group] : []));
  return [...shown, null]
    .map((group) => ({ group, ids: ids.filter((id) => (of.get(id) ?? null) === group) }))
    .filter((section) => section.ids.length);
}

export function nextProjectGroupName(groups: Group[]): string {
  for (let n = groups.length + 1; ; n++) {
    if (!groups.some((g) => g.name === `Project group ${n}`)) return `Project group ${n}`;
  }
}

/** What of a row the typed text was found in. */
export interface FilterMatch {
  /** UTF-16 offsets in the name. */
  name: number[];
  /** The end of the path, when a word was found in it. */
  path: { text: string; places: number[] } | null;
}

export interface FilteredProjects {
  /** Those that match, in their order. */
  projects: Project[];
  /** Those with a match, or matching by their own name, all unfolded. */
  groups: Group[];
  /** By id of a project or a group. */
  matches: Map<string, FilterMatch>;
}

/** From the folder the first match is in, so that it is not cut off. */
function pathFrom(path: string, places: number[]): FilterMatch["path"] {
  if (!places.length) return null;
  const start = path.slice(0, places[0]).search(/[^\\/]*$/);
  if (!start) return { text: path, places };
  return { text: `…\\${path.slice(start)}`, places: places.map((at) => at - start + 2) };
}

/**
 * The projects and groups the typed text finds, by name, group name and path; null when nothing is
 * typed. A group found by its own name has all its projects.
 */
export function filterProjects(projects: Project[], groups: Group[], query: string): FilteredProjects | null {
  const terms = termsOf(query);
  if (!terms.length) return null;
  const matches = new Map<string, FilterMatch>();
  const byId = new Map(groups.map((g) => [g.id, g]));
  const whole = new Set<string>();
  for (const group of groups) {
    const found = matchName(prepare(group.name), terms);
    if (!found) continue;
    whole.add(group.id);
    matches.set(group.id, { name: found.name, path: null });
  }
  const shown = projects.filter((project) => {
    const group = project.projectGroupId ? byId.get(project.projectGroupId) : undefined;
    const found = matchName(prepare(project.name, group ? [group.name, project.path] : [project.path]), terms);
    if (!found) return !!group && whole.has(group.id);
    matches.set(project.id, { name: found.name, path: pathFrom(project.path, found.others.at(-1)!) });
    if (group && !whole.has(group.id)) {
      const before = matches.get(group.id)?.name ?? [];
      matches.set(group.id, { name: [...new Set([...before, ...found.others[0]])], path: null });
    }
    return true;
  });
  const used = new Set(shown.map((p) => p.projectGroupId));
  return {
    projects: shown,
    groups: groups.filter((g) => used.has(g.id) || whole.has(g.id)).map((g) => ({ ...g, collapsed: false })),
    matches,
  };
}

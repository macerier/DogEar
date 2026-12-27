// Where a drag ends: from the rows on screen and the pointer to a command and the mark that shows
// it. The same for the tree (rows from top to bottom) and the tab bar (from left to right).
import type { Project, Tab } from "../contract";
import { blocks, type Block, type Move } from "./groups";
import { dropIndex } from "./reorder";

export interface RowRef {
  kind: "project" | "group" | "tab";
  id: string;
}

/** A row as it lies on screen, along the axis of the view. */
export interface DropRow extends RowRef {
  start: number;
  size: number;
  /** Tree only: where its content begins across the axis. Left of it is outside its group. */
  indent?: number;
}

export interface Mark {
  /** The row the mark is drawn at. */
  row: RowRef;
  edge: "before" | "after" | "into";
  /** How deep what is dropped will lie: in no group, or in one. */
  depth: "project" | "root" | "member";
}

export interface Drop {
  move: Move;
  mark: Mark;
}

/** The share of a group's row or label that means "before the group" and not "into it". */
const BEFORE_GROUP = 0.3;

const rowRef = (row: DropRow): RowRef => ({ kind: row.kind, id: row.id });
const fraction = (row: DropRow, at: number) => (at - row.start) / row.size;

function ownerOf(projects: Project[], row: RowRef): Project | undefined {
  return projects.find((p) =>
    row.kind === "project"
      ? p.id === row.id
      : row.kind === "group"
        ? p.groups.some((g) => g.id === row.id)
        : p.tabs.some((t) => t.id === row.id),
  );
}

/** The row under the pointer; the first one for a pointer before them all, null past the end. */
function rowAt(rows: DropRow[], at: number): DropRow | null {
  return rows.find((r) => at < r.start + r.size) ?? null;
}

export function dropAt(
  projects: Project[],
  source: RowRef,
  rows: DropRow[],
  pointer: { main: number; cross: number },
): Drop | null {
  if (!rows.length) return null;
  if (source.kind === "project") return dropProject(projects, source.id, rows, pointer.main);
  const project = ownerOf(projects, source);
  if (!project) return null;
  const hit = rowAt(rows, pointer.main);
  // Nothing goes to another project; past the end counts for the project that ends the list.
  const last = rows[rows.length - 1];
  if (ownerOf(projects, hit ?? last) !== project) return null;
  return source.kind === "tab"
    ? dropTab(project, source.id, rows, hit, pointer)
    : dropGroup(project, source.id, rows, hit, pointer.main);
}

function dropTab(
  project: Project,
  id: string,
  rows: DropRow[],
  hit: DropRow | null,
  pointer: { main: number; cross: number },
): Drop | null {
  const at = project.tabs.findIndex((t) => t.id === id);
  const source = project.tabs[at];
  if (!source) return null;

  /** The tab after `tab`, of its group only when `within`. */
  const following = (tab: Tab, within: boolean) => {
    const next = project.tabs[project.tabs.indexOf(tab) + 1];
    return next && (!within || next.groupId === tab.groupId) ? next.id : null;
  };
  /** The first tab behind the block of a group. */
  const behind = (groupId: string) => {
    const end = project.tabs.map((t) => t.groupId).lastIndexOf(groupId);
    return project.tabs[end + 1]?.id ?? null;
  };
  const drop = (groupId: string | null, beforeTabId: string | null, mark: Mark): Drop | null => {
    // Where the tab already is.
    const stays =
      groupId === source.groupId &&
      (beforeTabId === id || beforeTabId === following(source, !!groupId));
    return stays ? null : { move: { type: "tab", id, groupId, beforeTabId }, mark };
  };

  if (!hit) {
    const last = rows[rows.length - 1];
    return drop(null, null, { row: rowRef(last), edge: "after", depth: "root" });
  }
  const row = rowRef(hit);
  const part = fraction(hit, pointer.main);

  if (hit.kind === "project") {
    return drop(null, project.tabs[0]?.id ?? null, { row, edge: "after", depth: "root" });
  }
  if (hit.kind === "group") {
    const first = project.tabs.find((t) => t.groupId === hit.id);
    if (!first) return drop(hit.id, null, { row, edge: "into", depth: "member" });
    if (part < BEFORE_GROUP) return drop(null, first.id, { row, edge: "before", depth: "root" });
    const closed = project.groups.find((g) => g.id === hit.id)?.collapsed;
    return closed
      ? drop(hit.id, null, { row, edge: "into", depth: "member" })
      : drop(hit.id, first.id, { row, edge: "after", depth: "member" });
  }

  const target = project.tabs.find((t) => t.id === hit.id);
  if (!target) return null;
  const outdented = hit.indent !== undefined && pointer.cross < hit.indent;
  // A tab at an end of its group leaves it when moved sideways, without changing its row.
  const before =
    target === source && outdented ? following(source, true) !== null : part < 0.5;
  const edge = before ? "before" : "after";
  const groupId = target.groupId;
  if (!groupId) {
    const beforeTabId = before ? target.id : following(target, false);
    return drop(null, beforeTabId, { row, edge, depth: "root" });
  }
  // At an end of a group, the pointer left of the members steps outside it.
  const atEnd = before
    ? project.tabs.find((t) => t.groupId === groupId) === target
    : following(target, true) === null;
  if (atEnd && outdented) {
    const beforeTabId = before ? target.id : behind(groupId);
    return drop(null, beforeTabId, { row, edge, depth: "root" });
  }
  if (target === source) return null;
  const beforeTabId = before ? target.id : following(target, true);
  return drop(groupId, beforeTabId, { row, edge, depth: "member" });
}

/** The rows a block covers on screen, in their order. */
function rowsOf(block: Block, rows: DropRow[]): DropRow[] {
  return rows.filter(
    (r) =>
      (r.kind === "group" && r.id === block.group?.id) ||
      (r.kind === "tab" && block.tabs.some((t) => t.id === r.id)),
  );
}

function dropGroup(
  project: Project,
  id: string,
  rows: DropRow[],
  hit: DropRow | null,
  main: number,
): Drop | null {
  const all = blocks(project);
  const full = all.filter((b) => b.tabs.length);
  const from = full.findIndex((b) => b.group?.id === id);
  // An empty group has no place among the tabs.
  if (from < 0) return null;
  const drop = (beforeTabId: string | null, row: RowRef, edge: "before" | "after"): Drop | null => {
    const stays =
      beforeTabId === (full[from + 1]?.tabs[0].id ?? null) ||
      full[from].tabs.some((t) => t.id === beforeTabId);
    const move: Move = { type: "group", id, beforeTabId };
    return stays ? null : { move, mark: { row, edge, depth: "root" } };
  };

  // Past the end and on an empty group: after the last tabs.
  const atEnd = () => {
    const covered = rowsOf(full[full.length - 1], rows);
    return drop(null, rowRef(covered[covered.length - 1]), "after");
  };
  if (!hit) return atEnd();
  if (hit.kind === "project") {
    return drop(full[0].tabs[0].id, rowRef(hit), "after");
  }
  const index = full.findIndex((b) => rowsOf(b, [hit]).length);
  if (index < 0) return atEnd();
  if (index === from) return null;
  const covered = rowsOf(full[index], rows);
  const first = covered[0];
  const last = covered[covered.length - 1];
  return main < (first.start + last.start + last.size) / 2
    ? drop(full[index].tabs[0].id, rowRef(first), "before")
    : drop(full[index + 1]?.tabs[0].id ?? null, rowRef(last), "after");
}

function dropProject(projects: Project[], id: string, rows: DropRow[], main: number): Drop | null {
  // A project covers its own row and the ones below it.
  const covered: DropRow[][] = [];
  for (const row of rows) {
    if (row.kind === "project") covered.push([row]);
    else covered.at(-1)?.push(row);
  }
  const from = covered.findIndex((c) => c[0].id === id);
  if (from < 0) return null;
  const spans = covered.map((c) => {
    const end = c[c.length - 1];
    return { start: c[0].start, size: end.start + end.size - c[0].start };
  });
  const toIndex = dropIndex(spans, from, main);
  if (toIndex === from) return null;
  const others = covered.filter((_, i) => i !== from);
  const next = others[toIndex];
  const mark: Mark = next
    ? { row: rowRef(next[0]), edge: "before", depth: "project" }
    : { row: rowRef(others[others.length - 1].at(-1)!), edge: "after", depth: "project" };
  return { move: { type: "project", id, toIndex }, mark };
}

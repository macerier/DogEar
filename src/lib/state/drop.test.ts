import { describe, expect, it } from "vitest";
import type { Project } from "../contract";
import { makeGroup, makeProject, makeTab } from "../testing/fakeBackend";
import { dropAt, type DropRow, type RowRef } from "./drop";
import { items } from "./groups";
import { projectRows } from "./projectGroups";

// Every row is 20 high (or wide), in the order shown; a member tab is indented to 36.
const SIZE = 20;

function make(id: string, tabs: string, { collapsed = "", empty = "" } = {}): Project {
  const list = tabs
    .split(" ")
    .filter(Boolean)
    .map((word) => makeTab(word.at(-1)!, { groupId: word.slice(0, -1) || null }));
  const ids = [...new Set([...list.map((t) => t.groupId), ...empty].filter((g) => g !== null))];
  const groups = ids.map((g) => makeGroup(g, { collapsed: collapsed.includes(g) }));
  return makeProject(id, list, { groups });
}

function layout(projects: Project[], view: "tree" | "bar", active: string | null = null): DropRow[] {
  const rows: Omit<DropRow, "start" | "size">[] = projects.flatMap((p) => [
    ...(view === "tree" ? [{ kind: "project" as const, id: p.id }] : []),
    ...items(p, active).map((i) =>
      i.type === "group"
        ? { kind: "group" as const, id: i.group.id }
        : { kind: "tab" as const, id: i.tab.id, indent: view === "tree" ? (i.group ? 36 : 20) : undefined },
    ),
  ]);
  return rows.map((row, i) => ({ ...row, start: i * SIZE, size: SIZE }));
}

const tab = (id: string): RowRef => ({ kind: "tab", id });
const group = (id: string): RowRef => ({ kind: "group", id });

/** Drops `source` at the share `part` of the row `on` (or past the last row). */
function drop(
  projects: Project[],
  view: "tree" | "bar",
  source: RowRef,
  on: RowRef | "end",
  part = 0.5,
  cross = 100,
  active: string | null = null,
) {
  const rows = layout(projects, view, active);
  const row = on === "end" ? rows.at(-1)! : rows.find((r) => r.kind === on.kind && r.id === on.id)!;
  const main = on === "end" ? row.start + row.size + 5 : row.start + part * row.size;
  return dropAt(projects, source, rows, { main, cross });
}
const move = (...args: Parameters<typeof drop>) => drop(...args)?.move ?? null;
const tabMove = (id: string, groupId: string | null, beforeTabId: string | null) => ({
  type: "tab",
  id,
  groupId,
  beforeTabId,
});
const groupMove = (id: string, beforeTabId: string | null) => ({ type: "group", id, beforeTabId });

describe.each(["tree", "bar"] as const)("dragging a tab in the %s", (view) => {
  const projects = [make("p", "a Gb Gc d e", { empty: "E" })];

  it.each([
    ["before a tab", tab("e"), tab("a"), 0.2, tabMove("e", null, "a")],
    ["after a tab", tab("a"), tab("d"), 0.8, tabMove("a", null, "e")],
    ["before a member", tab("a"), tab("c"), 0.2, tabMove("a", "G", "c")],
    ["after the last member, into its group", tab("a"), tab("c"), 0.8, tabMove("a", "G", null)],
    ["between members", tab("e"), tab("b"), 0.8, tabMove("e", "G", "c")],
    ["on the start of a group, before it", tab("e"), group("G"), 0.1, tabMove("e", null, "b")],
    ["on the rest of a group, into it first", tab("e"), group("G"), 0.6, tabMove("e", "G", "b")],
    ["on an empty group, into it", tab("a"), group("E"), 0.1, tabMove("a", "E", null)],
    ["a member on the next tab, out of the group", tab("b"), tab("d"), 0.2, tabMove("b", null, "d")],
    ["a member on the start of its group, out before it", tab("c"), group("G"), 0.1, tabMove("c", null, "b")],
  ])("%s", (_, source, on, part, expected) => {
    expect(move(projects, view, source, on, part)).toEqual(expected);
  });

  it("past the end leaves every group, at the end", () => {
    expect(move(projects, view, tab("b"), "end")).toEqual(tabMove("b", null, null));
  });

  it("does nothing where the tab already is", () => {
    expect(move(projects, view, tab("a"), tab("a"))).toBeNull();
    expect(move(projects, view, tab("a"), group("G"), 0.1)).toBeNull();
    expect(move(projects, view, tab("b"), tab("c"), 0.2)).toBeNull();
    expect(move(projects, view, tab("d"), tab("e"), 0.2)).toBeNull();
    expect(move(projects, view, tab("e"), "end")).toBeNull();
  });

  it("puts a tab into a collapsed group at its end", () => {
    const closed = [make("p", "a Gb Gc d", { collapsed: "G" })];
    expect(move(closed, view, tab("d"), group("G"), 0.6)).toEqual(tabMove("d", "G", null));
    expect(drop(closed, view, tab("d"), group("G"), 0.6)?.mark).toMatchObject({ edge: "into" });
  });
});

describe("leaving a group in the tree", () => {
  const projects = [make("p", "a Gb Gc He")];

  it("goes by the pointer being left of the members, at either end", () => {
    expect(move(projects, "tree", tab("a"), tab("c"), 0.8, 10)).toEqual(tabMove("a", null, "e"));
    expect(move(projects, "tree", tab("e"), tab("b"), 0.2, 10)).toEqual(tabMove("e", null, "b"));
    // The last member itself, moved sideways below the one before it.
    expect(move(projects, "tree", tab("c"), tab("b"), 0.8, 10)).toBeNull();
  });

  it("is possible without leaving the row, for the first and the last member", () => {
    expect(move(projects, "tree", tab("c"), tab("c"), 0.3, 10)).toEqual(tabMove("c", null, "e"));
    expect(move(projects, "tree", tab("b"), tab("b"), 0.7, 10)).toEqual(tabMove("b", null, "b"));
    expect(move(projects, "tree", tab("c"), tab("c"), 0.3, 100)).toBeNull();
    const middle = [make("p", "Ga Gb Gc")];
    expect(move(middle, "tree", tab("b"), tab("b"), 0.3, 10)).toBeNull();
  });

  it("marks how deep the tab will lie", () => {
    const inside = drop(projects, "tree", tab("a"), tab("c"), 0.8, 100);
    const outside = drop(projects, "tree", tab("a"), tab("c"), 0.8, 10);
    expect([inside?.mark.depth, outside?.mark.depth]).toEqual(["member", "root"]);
  });

  it("drops on the project row to the front, out of any group", () => {
    const row: RowRef = { kind: "project", id: "p" };
    expect(move(projects, "tree", tab("c"), row)).toEqual(tabMove("c", null, "a"));
    expect(move(projects, "tree", tab("a"), row)).toBeNull();
  });
});

describe("another project", () => {
  const projects = [make("p", "a Gb"), make("q", "c d")];

  it("takes no tab and no group", () => {
    expect(move(projects, "tree", tab("a"), tab("c"))).toBeNull();
    expect(move(projects, "tree", tab("a"), { kind: "project", id: "q" })).toBeNull();
    expect(move(projects, "tree", group("G"), tab("d"))).toBeNull();
    expect(move(projects, "tree", tab("a"), "end")).toBeNull();
    expect(move(projects, "tree", tab("c"), "end")).toEqual(tabMove("c", null, null));
  });
});

describe.each(["tree", "bar"] as const)("dragging a group in the %s", (view) => {
  const projects = [make("p", "a Gb Gc d He", { empty: "E" })];

  it.each([
    ["before a tab", group("G"), tab("a"), 0.2, groupMove("G", "a")],
    ["after a tab", group("G"), tab("d"), 0.8, groupMove("G", "e")],
    ["on the first half of a group, before it", group("G"), group("H"), 0.5, groupMove("G", "e")],
    ["on the second half of a group, after it", group("G"), tab("e"), 0.5, groupMove("G", null)],
    ["before a group by its header", group("H"), group("G"), 0.5, groupMove("H", "b")],
    ["on an empty group, to the end", group("G"), group("E"), 0.5, groupMove("G", null)],
  ])("%s", (_, source, on, part, expected) => {
    expect(move(projects, view, source, on, part)).toEqual(expected);
  });

  it("goes past the end", () => {
    expect(move(projects, view, group("G"), "end")).toEqual(groupMove("G", null));
    expect(move(projects, view, group("H"), "end")).toBeNull();
  });

  it("does nothing on itself, just beside itself or without tabs", () => {
    expect(move(projects, view, group("G"), tab("c"))).toBeNull();
    expect(move(projects, view, group("G"), tab("a"), 0.8)).toBeNull();
    expect(move(projects, view, group("G"), tab("d"), 0.2)).toBeNull();
    expect(move(projects, view, group("E"), tab("a"), 0.2)).toBeNull();
  });
});

/** `a Gb Gc d` as projects in groups, each with one tab. In the tree a grouped project is indented. */
function grouped(list: string, { collapsed = "", empty = "" } = {}) {
  const projects = list.split(" ").map((word) => {
    const id = word.at(-1)!;
    return makeProject(id, [makeTab(`t${id}`)], { projectGroupId: word.slice(0, -1) || null });
  });
  const ids = [...new Set([...projects.map((p) => p.projectGroupId), ...empty].filter((g) => g !== null))];
  const groups = ids.map((g) => makeGroup(g, { collapsed: collapsed.includes(g) }));
  const rows: DropRow[] = projectRows(projects, groups, null)
    .flatMap((r): Omit<DropRow, "start" | "size">[] =>
      r.type === "group"
        ? [{ kind: "projectGroup", id: r.group.id }]
        : [
            { kind: "project", id: r.project.id, indent: r.group ? 16 : 4 },
            { kind: "tab", id: `t${r.project.id}` },
          ],
    )
    .map((row, i) => ({ ...row, start: i * SIZE, size: SIZE }));
  /** Drops at the share `part` of the row `on`, or past the last one. */
  return (kind: "project" | "projectGroup", id: string, on: string, part = 0.5, cross = 100) => {
    const row = on === "end" ? rows.at(-1)! : rows.find((r) => r.id === on)!;
    const main = row.start + (on === "end" ? row.size + 5 : part * row.size);
    return dropAt(projects, { kind, id }, rows, { main, cross }, groups);
  };
}

describe("dragging a project", () => {
  const at = grouped("a Gb Gc d He", { collapsed: "H", empty: "E" });
  const project = (id: string, groupId: string | null, beforeProjectId: string | null) => ({
    type: "project",
    id,
    groupId,
    beforeProjectId,
  });

  it.each([
    ["before a project", "d", "a", 0.2, project("d", null, "a")],
    ["after a project, counted with its tabs", "a", "d", 0.8, project("a", null, "d")],
    ["on the lower tab of a project, after it", "a", "td", 0.5, project("a", null, "e")],
    ["before a grouped project, into its group", "a", "c", 0.2, project("a", "G", "c")],
    ["after the last of a group, into it", "a", "tc", 0.8, project("a", "G", null)],
    ["on the start of a group, before it", "d", "G", 0.1, project("d", null, "b")],
    ["on the rest of a group, into it first", "d", "G", 0.6, project("d", "G", "b")],
    ["on a collapsed group, to its end", "a", "H", 0.6, project("a", "H", null)],
    ["on an empty group, into it", "a", "E", 0.1, project("a", "E", null)],
    ["a member on a project outside, out of the group", "b", "d", 0.2, project("b", null, "d")],
  ] as const)("%s", (_, id, on, part, expected) => {
    expect(at("project", id, on, part)?.move).toEqual(expected);
  });

  it("leaves its group sideways at an end of it, and past the end of the list", () => {
    expect(at("project", "c", "c", 0.3, 8)?.move).toEqual(project("c", null, "d"));
    expect(at("project", "b", "b", 0.7, 8)?.move).toEqual(project("b", null, "b"));
    expect(at("project", "c", "c", 0.3, 100)).toBeNull();
    expect(at("project", "b", "end")?.move).toEqual(project("b", null, null));
  });

  it("does nothing where the project already is", () => {
    expect(at("project", "a", "a")).toBeNull();
    expect(at("project", "a", "G", 0.1)).toBeNull();
    expect(at("project", "b", "c", 0.2)).toBeNull();
  });
});

describe("dragging a project group", () => {
  const at = grouped("a Gb Gc d He", { empty: "E" });
  const moved = (id: string, beforeProjectId: string | null) => ({ type: "projectGroup", id, beforeProjectId });

  it.each([
    ["before a project", "G", "a", 0.2, moved("G", "a")],
    ["after a project", "G", "td", 0.8, moved("G", "e")],
    ["before another group by its row", "H", "G", 0.5, moved("H", "b")],
    ["on an empty group, to the end", "G", "E", 0.5, moved("G", null)],
    ["past the end", "G", "end", 0.5, moved("G", null)],
  ] as const)("%s", (_, id, on, part, expected) => {
    expect(at("projectGroup", id, on, part)?.move).toEqual(expected);
  });

  it("does nothing on itself or without projects", () => {
    expect(at("projectGroup", "G", "c")).toBeNull();
    expect(at("projectGroup", "E", "a")).toBeNull();
  });
});

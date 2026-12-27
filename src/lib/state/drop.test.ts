import { describe, expect, it } from "vitest";
import type { Project } from "../contract";
import { makeGroup, makeProject, makeTab } from "../testing/fakeBackend";
import { dropAt, type DropRow, type RowRef } from "./drop";
import { items } from "./groups";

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

describe("dragging a project", () => {
  const projects = [make("p", "a"), make("q", "b c"), make("r", "")];
  const row = (id: string): RowRef => ({ kind: "project", id });
  const moved = (id: string, toIndex: number) => ({ type: "project", id, toIndex });

  it("counts the projects whose middle it has passed", () => {
    expect(move(projects, "tree", row("p"), tab("c"), 0.8)).toEqual(moved("p", 1));
    expect(move(projects, "tree", row("p"), "end")).toEqual(moved("p", 2));
    expect(move(projects, "tree", row("r"), row("p"), 0.1)).toEqual(moved("r", 0));
    expect(move(projects, "tree", row("q"), tab("b"))).toBeNull();
  });
});

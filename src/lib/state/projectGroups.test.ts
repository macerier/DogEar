import type { Project } from "../contract";
import { describe, expect, it } from "vitest";
import { makeGroup, makeProject, makeTab } from "../testing/fakeBackend";
import {
  filterProjects,
  byProjectGroup,
  nextProjectGroupName,
  projectRows,
  stepProjectGroupMove,
  stepProjectMove,
  toProjectGroupMove,
  visibleProjects,
} from "./projectGroups";

/** `a Gb Gc d`: the projects in order, each with its group before it. */
function make(list: string, { collapsed = "", empty = "" } = {}) {
  const projects = list
    .split(" ")
    .map((word) => makeProject(word.at(-1)!, [], { projectGroupId: word.slice(0, -1) || null }));
  const ids = [...new Set([...projects.map((p) => p.projectGroupId), ...empty].filter((g) => g !== null))];
  const groups = ids.map((g) => makeGroup(g, { collapsed: collapsed.includes(g) }));
  return [projects, groups] as const;
}

const project = (id: string, groupId: string | null, beforeProjectId: string | null) => ({
  type: "project",
  id,
  groupId,
  beforeProjectId,
});

describe("the rows", () => {
  const outline = (rows: ReturnType<typeof projectRows>) =>
    rows.map((r) => `${r.key.split(":")[1]} ${r.at}/${r.of}`);

  it("are the groups with their projects, and the empty groups last", () => {
    const [projects, groups] = make("a Gb Gc d", { empty: "E" });
    expect(outline(projectRows(projects, groups, "a"))).toEqual([
      "a 1/4",
      "G 2/4",
      "b 1/2",
      "c 2/2",
      "d 3/4",
      "E 4/4",
    ]);
  });

  it("keep the active project of a collapsed group, and Ctrl+digits counts what is shown", () => {
    const [projects, groups] = make("a Gb Gc d", { collapsed: "G" });
    const shown = (active: string) => visibleProjects(projects, groups, active).map((p) => p.id);
    expect(shown("a")).toEqual(["a", "d"]);
    expect(shown("c")).toEqual(["a", "c", "d"]);
  });
});

describe("a keyboard step of a project", () => {
  const [projects, groups] = make("a Gb Gc d He", { collapsed: "H" });
  const step = (id: string, by: -1 | 1) => stepProjectMove(projects, groups, id, by);

  it.each([
    ["into an open group, from above", "a", 1, project("a", "G", "b")],
    ["into an open group, from below", "d", -1, project("d", "G", null)],
    ["within a group", "b", 1, project("b", "G", null)],
    ["out of a group at its start, keeping the place", "b", -1, project("b", null, "b")],
    ["out of a group at its end", "c", 1, project("c", null, "d")],
    ["over a collapsed group", "d", 1, project("d", null, null)],
    ["out of a collapsed group", "e", -1, project("e", null, "e")],
  ] as const)("goes %s", (_, id, by, expected) => {
    expect(step(id, by)).toEqual(expected);
  });

  it("stops at the ends", () => {
    expect(step("a", -1)).toBeNull();
  });
});

describe("other moves", () => {
  const [projects, groups] = make("a Gb Gc d", { empty: "E" });

  it("takes a group past a project or a group", () => {
    const step = (id: string, by: -1 | 1) => stepProjectGroupMove(projects, groups, id, by);
    expect(step("G", -1)).toEqual({ type: "projectGroup", id: "G", beforeProjectId: "a" });
    expect(step("G", 1)).toEqual({ type: "projectGroup", id: "G", beforeProjectId: null });
    expect(step("E", -1)).toBeNull();
  });

  it("moves to the end of a group, or to just behind the one left", () => {
    expect(toProjectGroupMove(projects, "a", "G")).toEqual(project("a", "G", null));
    expect(toProjectGroupMove(projects, "b", null)).toEqual(project("b", null, "d"));
    expect(toProjectGroupMove(projects, "a", null)).toBeNull();
    expect(toProjectGroupMove(projects, "b", "G")).toBeNull();
  });

  it("names a new group after how many there are", () => {
    expect(nextProjectGroupName(groups)).toBe("Project group 3");
  });
});

describe("sessions by project group", () => {
  it("go in the order of the tree, those in no group last, and keep their order within one", () => {
    const groups = [makeGroup("G"), makeGroup("H")];
    const projects = [
      makeProject("a", [makeTab("1")]),
      makeProject("b", [makeTab("2"), makeTab("3")], { projectGroupId: "H" }),
      makeProject("c", [makeTab("4")], { projectGroupId: "G" }),
    ];
    const sections = byProjectGroup(["1", "3", "4", "2"], projects, groups);
    expect(sections.map((s) => `${s.group?.id ?? "-"}:${s.ids.join()}`)).toEqual(["H:3,2", "G:4", "-:1"]);
  });
});

describe("filterProjects", () => {
  const project = (name: string, projectGroupId: string | null = null, path = `C:\\work\\${name}`) =>
    ({ id: name, name, path, projectGroupId, tabs: [] }) as unknown as Project;
  const groups = [{ id: "g", name: "Garden", color: null, collapsed: true }];
  const projects = [project("roses", "g"), project("tools", "g"), project("blog", null, "D:\\client\\site\\blog")];
  const ids = (query: string) => filterProjects(projects, groups, query)?.projects.map((p) => p.id);

  it("is off with nothing typed", () => expect(filterProjects(projects, groups, "  ")).toBeNull());

  it("finds by name, path and group name, and by the group's name all of the group", () => {
    expect(ids("ros")).toEqual(["roses"]);
    expect(ids("client")).toEqual(["blog"]);
    expect(ids("garden")).toEqual(["roses", "tools"]);
    expect(ids("garden too")).toEqual(["tools"]);
    expect(filterProjects(projects, groups, "ros")!.groups).toEqual([{ ...groups[0], collapsed: false }]);
  });

  it("shows the path from the folder that was found", () => {
    const { path } = filterProjects(projects, groups, "site")!.matches.get("blog")!;
    expect(path).toEqual({ text: "…\\site\\blog", places: [2, 3, 4, 5] });
  });
});

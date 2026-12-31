import { describe, expect, it, vi } from "vitest";
import type { Project, Snapshot, Tab } from "../contract";
import type { AppController } from "./controller";
import { goToPlace, placesOf } from "./quickPlaces";

const tab = (id: string, more: Partial<Tab> = {}) =>
  ({ id, profileId: "shell", title: null, sessionTitle: null, groupId: null, file: null, ...more }) as Tab;

const project = (id: string, more: Partial<Project> = {}) =>
  ({ id, name: id, path: `C:\\work\\${id}`, activeTabId: null, tabs: [], groups: [], projectGroupId: null, ...more }) as Project;

const snapshot = {
  projectGroups: [{ id: "g", name: "Acme", color: null, collapsed: false }],
  projects: [
    project("shop", {
      activeTabId: "two",
      tabs: [tab("one", { groupId: "run", title: "server" }), tab("two", { groupId: "run" })],
      groups: [
        { id: "run", name: "running", color: "#6c95e0", collapsed: true },
        { id: "none", name: "empty", color: null, collapsed: false },
      ],
    }),
    project("blog", { projectGroupId: "g", tabs: [tab("f", { file: { path: "C:\\work\\blog\\a.md" } as Tab["file"] })] }),
  ],
} as unknown as Snapshot;

describe("placesOf", () => {
  const places = placesOf(snapshot, [], "shop");

  it("offers the other projects, and the tabs and groups of all", () => {
    expect(places.map((p) => [p.key, p.name, p.details])).toEqual([
      ["group:run", "running", ["shop"]],
      ["tab:one", "server", ["shop", "running"]],
      ["tab:two", "Shell", ["shop", "running"]],
      ["project:blog", "blog", ["Acme", "C:\\work\\blog"]],
      ["tab:f", "a.md", ["blog"]],
    ]);
    expect(places[0].tabId).toBe("two");
    expect(places[4].file).toBe("C:\\work\\blog\\a.md");
  });

  it("goes to a place by what the application already does, unfolding a group", async () => {
    const calls: unknown[][] = [];
    const record = (name: string) => vi.fn(async (...args: unknown[]) => void calls.push([name, ...args]));
    const app = {
      activateProject: record("project"),
      activateTab: record("tab"),
      setGroupCollapsed: record("collapsed"),
    } as unknown as AppController;
    for (const key of ["project:blog", "tab:one", "group:run"]) await goToPlace(app, places.find((p) => p.key === key)!);
    expect(calls).toEqual([
      ["project", "blog"],
      ["tab", "one"],
      ["collapsed", "run", false],
      ["tab", "two"],
    ]);
  });
});

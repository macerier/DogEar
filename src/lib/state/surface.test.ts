import { describe, expect, it } from "vitest";
import type { Snapshot } from "../contract";
import { FakeBackend, makeProject, makeTab } from "../testing/fakeBackend";
import { areaIdOf, MAIN, surfaceIn, surfaceOf, surfacesOf, surfaceWith, windowOf, withActive } from "./surface";

const bounds = { x: 0, y: 0, width: 800, height: 600, maximized: false };
function snapshot(): Snapshot {
  const { snapshot } = new FakeBackend([
    makeProject("p", ["a", "b", "c"].map((id) => makeTab(id))),
    makeProject("q", [makeTab("x")], { activeTabId: null }),
  ]);
  snapshot.windows = [{ id: "w", bounds, tabs: ["x", "b"], activeTabId: "b", panes: null }];
  return snapshot;
}
const tabs = (surface?: { tabs: { id: string }[] }) => surface?.tabs.map((t) => t.id);

describe("surfaces", () => {
  it("are the projects without what is in windows, then the windows in their own order", () => {
    expect(surfacesOf(snapshot()).map((s) => [s.id, tabs(s), s.activeTabId])).toEqual([
      ["project:p", ["a", "c"], "a"],
      ["project:q", [], null],
      ["window:w", ["x", "b"], "b"],
    ]);
    expect(surfacesOf(null)).toEqual([]);
  });

  it("are found by a tab, by their id and by the window that shows them", () => {
    const s = snapshot();
    expect([surfaceWith(s, "b")?.id, surfaceWith(s, "c")?.id, surfaceWith(s, "none")]).toEqual(["window:w", "project:p", undefined]);
    expect(tabs(surfaceIn(s, MAIN))).toEqual(["a", "c"]);
    expect(tabs(surfaceIn(s, "w"))).toEqual(["x", "b"]);
    expect(surfaceIn({ ...s, activeProjectId: null }, MAIN)).toBeUndefined();
    expect([windowOf("project:p"), windowOf("window:w")]).toEqual([MAIN, "w"]);
    expect([areaIdOf("project:p"), areaIdOf("window:w")]).toEqual([{ project: "p" }, { window: "w" }]);
  });

  it("without windows have the very tabs of the project", () => {
    const s = { ...snapshot(), windows: [] };
    expect(surfaceOf(s, "project:p")!.tabs).toBe(s.projects[0].tabs);
  });

  it("take another active tab, each its own, and stay the same object when nothing differs", () => {
    const s = snapshot();
    const next = withActive(s, new Map([["project:p", "c"], ["window:w", "x"]] as const));
    expect([next.projects[0].activeTabId, next.windows[0].activeTabId]).toEqual(["c", "x"]);
    expect(next.projects[1]).toBe(s.projects[1]);
    expect(s.projects[0].activeTabId).toBe("a");
    expect(withActive(s, new Map([["window:w", "b"]] as const))).toBe(s);
  });
});

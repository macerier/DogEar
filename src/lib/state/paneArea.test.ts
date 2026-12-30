import { describe, expect, it } from "vitest";
import type { Panes, PaneNode } from "../panes/tree";
import { FakeBackend, makeFileTab, makeProject, makeTab } from "../testing/fakeBackend";
import { areaOf, expectedRects, followPane, staysMaximised, tabsInPanes, tabsOnScreen } from "./paneArea";
import { surfaceOf } from "./surface";

const split = (direction: "row" | "column", ...tabs: string[]): PaneNode => ({
  split: direction,
  children: tabs.map((tab) => ({ tab })),
  sizes: tabs.map(() => 1 / tabs.length),
});
const project = (panes: Panes, activeTabId: string | null, ids = ["a", "b", "c", "h"]) =>
  makeProject("p", ids.map((id) => makeTab(id)), { panes, activeTabId });

describe("the tabs on screen", () => {
  it("are those in panes, the active one, or none when it is in a window", () => {
    expect(tabsInPanes(project(split("row", "a", "b"), "a"))).toEqual(["a", "b"]);
    expect(tabsInPanes(project(null, "b"))).toEqual(["b"]);
    expect(tabsInPanes(project(null, null))).toEqual([]);
    expect(tabsOnScreen(project(split("row", "a", "b"), "b"), { p: true })).toEqual(["b"]);
    expect(tabsOnScreen(undefined, {})).toEqual([]);
  });

  it("leaves the tabs of other windows out of the area", () => {
    const { snapshot } = new FakeBackend([project(null, "a")]);
    const bounds = { x: 0, y: 0, width: 800, height: 600, maximized: false };
    snapshot.windows = [{ id: "w", bounds, tabs: ["b", "h"], activeTabId: "b", panes: null }];
    expect(areaOf(surfaceOf(snapshot, "project:p")!).tabs).toEqual(["a", "c"]);
  });
});

describe("expectedRects", () => {
  const size = { width: 1001, height: 626 };
  it("is empty while nothing is split", () => {
    expect(expectedRects([project(null, "a")], ["a"], (p) => p.panes, size)).toEqual({});
  });

  it("gives a hidden tab the pane of the active one, and files nothing", () => {
    const one = project(split("row", "a", "b"), "b");
    const two = makeProject("q", [makeTab("x"), makeFileTab("f", "C:\\f.txt")]);
    const rects = expectedRects([one, two], ["a", "b"], (p) => p.panes, size);
    expect(Object.keys(rects).sort()).toEqual(["c", "h", "x"]);
    expect(rects.c).toMatchObject({ x: 501, y: 26 });
    expect(rects.x).toMatchObject({ x: 0, y: 0, width: 1001 });
  });
});

it.each<[string, Panes, string, boolean]>([
  ["nothing changed", split("row", "a", "b", "c"), "a", true],
  ["a hidden tab took the pane", split("row", "h", "b", "c"), "h", true],
  ["another pane is gone", split("row", "a", "c"), "a", true],
  ["the focus moved to another pane", split("row", "a", "b", "c"), "b", false],
  ["a pane was added", split("row", "a", "b", "c", "h"), "a", false],
  ["the same tabs lie otherwise", split("column", "a", "b", "c"), "a", false],
  ["two panes changed places", split("row", "b", "a", "c"), "a", false],
  ["nothing is split any more", null, "a", false],
])("staysMaximised: %s", (_, panes, active, stays) => {
  expect(staysMaximised(project(split("row", "a", "b", "c"), "a"), project(panes, active))).toBe(stays);
});

it("followPane names the tab that took a pane", () => {
  const before = split("row", "a", "b");
  expect(followPane(before, split("row", "a", "h"), "b")).toBe("h");
  expect(followPane(before, split("row", "b", "a"), "b")).toBe("b");
  expect(followPane(before, split("column", "a", "h"), "b")).toBeNull();
  expect(followPane(before, null, "b")).toBeNull();
});

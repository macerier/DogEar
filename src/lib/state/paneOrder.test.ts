import { describe, expect, it } from "vitest";
import { layout } from "../panes/geometry";
import type { PaneNode } from "../panes/tree";
import type { Snapshot } from "../contract";
import { makeProject, makeTab } from "../testing/fakeBackend";
import { paneBeside, PaneOrder } from "./paneOrder";

const leaf = (tab: string): PaneNode => ({ tab });
const split = (direction: "row" | "column", ...children: PaneNode[]): PaneNode => ({
  split: direction,
  children,
  sizes: children.map(() => 1 / children.length),
});
/** a on the left; b above c on the right. */
const panes = split("row", leaf("a"), split("column", leaf("b"), leaf("c")));
const rects = layout(panes, "a", { x: 0, y: 0, width: 1000, height: 600 }).panes;
const beside = (clicked: string, files: string[] = [], order: string[] = []) =>
  paneBeside(rects, clicked, (id) => files.includes(id), order);

describe("paneBeside", () => {
  it("takes a pane with a file first", () => {
    expect(beside("a", ["c"], ["a", "b", "c"])).toBe("c");
    expect(beside("a", ["b", "c"], ["a", "c", "b"])).toBe("c");
  });

  it("then the pane focused before this one", () => {
    expect(beside("a", [], ["a", "c", "b"])).toBe("c");
    expect(beside("c", [], ["c", "a"])).toBe("a");
  });

  it("then the nearest", () => {
    expect(beside("b")).toBe("c");
    expect(beside("c")).toBe("b");
    expect(beside("a", ["a"])).toBe("b");
  });

  it("has none with one pane", () => {
    expect(paneBeside(rects.slice(0, 1), rects[0].tab, () => false, [])).toBeNull();
  });
});

describe("PaneOrder", () => {
  const tabs = ["a", "b", "c", "d"].map((id) => makeTab(id));
  const snapshot = (tree: PaneNode | null, activeTabId: string) =>
    ({ projects: [makeProject("p", tabs, { panes: tree, activeTabId })], windows: [] }) as unknown as Snapshot;

  it("keeps the last focused first, and follows a pane that shows another tab", () => {
    const order = new PaneOrder();
    const first = snapshot(panes, "a");
    order.follow(null, first);
    const second = snapshot(panes, "c");
    order.follow(first, second);
    expect(order.of("project:p")).toEqual(["c", "a"]);
    const third = snapshot(split("row", leaf("d"), split("column", leaf("b"), leaf("c"))), "b");
    order.follow(second, third);
    expect(order.of("project:p")).toEqual(["b", "c", "d"]);
    order.follow(third, snapshot(null, "b"));
    expect(order.of("project:p")).toEqual([]);
  });
});

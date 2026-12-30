import { describe, expect, it } from "vitest";
import shared from "../../../src-tauri/crates/dogear-core/tests/fixtures/panes.json";
import { apply, leave, leaves, nodeAt, withSizes, type Area, type PaneNode, type PaneOp, type Panes } from "./tree";

interface Case {
  name: string;
  tabs: string[];
  panes: Panes;
  active: string | null;
  op: PaneOp;
  result: { panes: Panes; active: string | null } | { error: string };
}

/** Sizes are compared to 1e-9, the rest exactly. */
function expectTree(got: Panes, want: Panes) {
  const round = (node: Panes): unknown =>
    node && "split" in node
      ? { ...node, children: node.children.map(round), sizes: node.sizes.map((s) => Math.round(s * 1e9) / 1e9) }
      : node;
  expect(round(got)).toEqual(round(want));
}

function check({ tabs, panes, active, op, result }: Case) {
  const before = JSON.stringify(panes);
  const got = apply({ tabs, panes, active }, op);
  // Nothing is changed in place.
  expect(JSON.stringify(panes)).toBe(before);
  if ("error" in result) expect(got).toEqual(result);
  else {
    if ("error" in got) throw new Error(got.error);
    expect(got.active).toBe(result.active);
    expectTree(got.panes, result.panes);
  }
}

describe("the cases shared with dogear-core", () => {
  it.each(shared as unknown as Case[])("$name", check);
});

const leaf = (tab: string): PaneNode => ({ tab });
const row = (sizes: number[], ...children: PaneNode[]): PaneNode => ({ split: "row", children, sizes });
const column = (sizes: number[], ...children: PaneNode[]): PaneNode => ({ split: "column", children, sizes });

describe("more cases", () => {
  it("flattens what a removed leaf leaves of one direction inside itself", () => {
    const panes = column([0.5, 0.5], leaf("a"), row([0.5, 0.5], leaf("b"), column([0.5, 0.5], leaf("c"), leaf("d"))));
    check({
      name: "",
      tabs: ["a", "b", "c", "d"],
      panes,
      active: "b",
      op: { type: "closePane", tab: "b" },
      result: { panes: column([0.5, 0.25, 0.25], leaf("a"), leaf("c"), leaf("d")), active: "c" },
    });
  });

  it("lets several tabs leave at once, none of which takes a pane over", () => {
    const panes = row([0.5, 0.5], leaf("a"), leaf("b"));
    const area = { tabs: ["a", "b", "c", "d"], panes, active: "a" };
    expect(leave(area, "c", "a")).toEqual({ panes: row([0.5, 0.5], leaf("d"), leaf("b")), active: "d" });
    expect(leave(area, "a", "c", "d")).toEqual({ panes: null, active: "b" });
    expect(leave(area, "a", "b", "c", "d")).toEqual({ panes: null, active: null });
    expect(leave({ ...area, panes: null, active: "c" }, "c", "d")).toEqual({ panes: null, active: "b" });
  });

  it("takes a tab added to the area as a hidden one", () => {
    const panes = row([0.5, 0.5], leaf("a"), leaf("b"));
    check({
      name: "",
      tabs: ["a", "b", "new"],
      panes,
      active: "b",
      op: { type: "activate", tab: "new" },
      result: { panes: row([0.5, 0.5], leaf("a"), leaf("new")), active: "new" },
    });
  });

  it("reads and replaces the sizes of a nested split", () => {
    const panes = row([0.5, 0.5], leaf("a"), column([0.5, 0.5], leaf("b"), leaf("c")));
    expect(nodeAt(panes, [1])).toEqual(column([0.5, 0.5], leaf("b"), leaf("c")));
    expect(nodeAt(panes, [0, 1])).toBeNull();
    expect(nodeAt(withSizes(panes, [1], [0.2, 0.8]), [1])).toMatchObject({ sizes: [0.2, 0.8] });
    expect(leaves(panes)).toEqual(["a", "b", "c"]);
  });

  it("stays canonical through many operations", () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const tabs = ["a", "b", "c", "d", "e", "f"];
    let area: Area = { tabs, panes: null, active: "a" };
    const sides = ["left", "right", "up", "down"] as const;
    const canonical = (node: PaneNode, parent?: string): boolean =>
      !("split" in node) ||
      (node.children.length > 1 &&
        node.split !== parent &&
        Math.abs(node.sizes.reduce((a, b) => a + b, 0) - 1) < 1e-9 &&
        node.sizes.every((s) => s > 0) &&
        node.children.every((c) => canonical(c, node.split)));
    for (let i = 0; i < 3000; i++) {
      const pick = () => tabs[random(tabs.length)];
      const ops: PaneOp[] = [
        { type: "split", target: pick(), side: sides[random(4)], tab: pick() },
        { type: "place", target: pick(), tab: pick() },
        { type: "closePane", tab: pick() },
        { type: "activate", tab: pick() },
      ];
      const result = apply(area, ops[random(ops.length)]);
      if ("error" in result) continue;
      area = { tabs, ...result };
      if (!area.panes) continue;
      const shown = leaves(area.panes);
      expect(canonical(area.panes)).toBe(true);
      expect(new Set(shown).size).toBe(shown.length);
      expect(shown).toContain(area.active);
    }
  });
});

import { describe, expect, it } from "vitest";
import {
  canSplit,
  dragSizes,
  equalSizes,
  GAP,
  HEADER,
  layout,
  MIN_PANE,
  neighbour,
  travel,
  type Box,
} from "./geometry";
import { apply, leaves, nodeAt, withSizes, type Area, type PaneNode, type PaneOp } from "./tree";

const leaf = (tab: string): PaneNode => ({ tab });
const row = (sizes: number[], ...children: PaneNode[]): PaneNode => ({ split: "row", children, sizes });
const column = (sizes: number[], ...children: PaneNode[]): PaneNode => ({ split: "column", children, sizes });
const box = (width: number, height: number, x = 0, y = 0): Box => ({ x, y, width, height });
const boxes = (tree: PaneNode, area: Box) =>
  Object.fromEntries(layout(tree, null, area).panes.map((p) => [p.tab, p.box]));

/** Every pixel of the area in exactly one pane or line. */
function expectTiled(area: Box, pieces: Box[]) {
  let total = 0;
  pieces.forEach((a, i) => {
    expect([a.x, a.y, a.width, a.height].every(Number.isInteger)).toBe(true);
    expect(a.width >= 0 && a.height >= 0).toBe(true);
    expect(a.x >= area.x && a.y >= area.y).toBe(true);
    expect(a.x + a.width <= area.x + area.width && a.y + a.height <= area.y + area.height).toBe(true);
    total += a.width * a.height;
    for (const b of pieces.slice(i + 1)) {
      const overlap =
        Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
        Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
      expect(overlap).toBe(0);
    }
  });
  expect(total).toBe(area.width * area.height);
}

describe("layout", () => {
  it("gives one pane the whole area, with no header", () => {
    const area = box(800, 600);
    expect(layout(null, "a", area)).toEqual({
      panes: [{ tab: "a", box: area, header: null, content: area }],
      separators: [],
    });
    expect(layout(null, null, area).panes).toEqual([]);
  });

  it("puts a line of one pixel between panes and a header over each", () => {
    const { panes, separators } = layout(row([0.5, 0.5], leaf("a"), leaf("b")), "a", box(801, 600));
    expect(panes.map((p) => p.box)).toEqual([box(400, 600), box(400, 600, 401)]);
    expect(panes[0].header).toEqual(box(400, HEADER));
    expect(panes[0].content).toEqual(box(400, 600 - HEADER, 0, HEADER));
    expect(separators).toEqual([
      { path: [], index: 0, direction: "row", line: box(GAP, 600, 400), within: box(801, 600) },
    ]);
  });

  it("tiles the area exactly, for random trees and sizes", () => {
    let seed = 12345;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const tabs = Array.from({ length: 9 }, (_, i) => `t${i}`);
    const sides = ["left", "right", "up", "down"] as const;
    for (let run = 0; run < 250; run++) {
      let state: Area = { tabs, panes: null, active: "t0" };
      for (let step = random(14); step >= 0; step--) {
        const shown = state.panes ? leaves(state.panes) : [state.active!];
        const op: PaneOp = random(4)
          ? { type: "split", target: shown[random(shown.length)], side: sides[random(4)], tab: tabs[random(9)] }
          : { type: "closePane", tab: shown[random(shown.length)] };
        const result = apply(state, op);
        if (!("error" in result)) state = { tabs, ...result };
        if (state.panes && random(2)) {
          const { panes } = state;
          const path: number[] = [];
          const node = nodeAt(panes!, path) as { children: unknown[] };
          const weights = node.children.map(() => 1 + random(97));
          const sum = weights.reduce((a, b) => a + b, 0);
          state = { ...state, panes: withSizes(panes!, path, weights.map((w) => w / sum)) };
        }
      }
      const area = box(30 + random(1900), 30 + random(1100), random(50), random(50));
      const { panes, separators } = layout(state.panes, state.active, area);
      expectTiled(area, [...panes.map((p) => p.box), ...separators.map((s) => s.line)]);
      for (const pane of panes) {
        if (pane.header) expectTiled(pane.box, [pane.header, pane.content]);
      }
    }
  });

  it("only shrinks everything in proportion when the area is small", () => {
    const tree = row([0.25, 0.75], leaf("a"), leaf("b"));
    expect(boxes(tree, box(101, 50))).toEqual({ a: box(25, 50), b: box(75, 50, 26) });
  });
});

describe("minimum sizes", () => {
  /** How much room the second of two halves may give up: what it has less what it needs. */
  const spare = (split: typeof row, second: PaneNode) => {
    const outer = split([0.5, 0.5], leaf("x"), second);
    return travel(outer, layout(outer, "x", box(2001, 1001)).separators[0]).max;
  };

  it("adds along a split and takes the largest across it", () => {
    const tree = row([0.5, 0.5], leaf("a"), column([0.5, 0.5], leaf("b"), leaf("c")));
    expect(spare(row, leaf("a"))).toBe(1000 - MIN_PANE.width);
    expect(spare(column, leaf("a"))).toBe(500 - MIN_PANE.height);
    expect(spare(row, tree)).toBe(1000 - 441);
    expect(spare(column, tree)).toBe(500 - 241);
  });

  it("counts the shares the panes inside have", () => {
    const tree = row([0.25, 0.75], leaf("a"), leaf("b"));
    expect(spare(row, tree)).toBe(1000 - 881);
    expect(boxes(tree, box(881, 200)).a.width).toBe(MIN_PANE.width);
  });
});

describe("canSplit", () => {
  const one = (tabs = ["a", "b", "c"]): Area => ({ tabs, panes: null, active: "a" });

  it("needs room for both halves, header included", () => {
    expect(canSplit(one(), box(441, 500), "a", "right", "b")).toBe(true);
    expect(canSplit(one(), box(440, 500), "a", "right", "b")).toBe(false);
    expect(canSplit(one(), box(500, 241), "a", "down", "b")).toBe(true);
    expect(canSplit(one(), box(500, 240), "a", "down", "b")).toBe(false);
  });

  it("does not mind a small pane the split leaves alone", () => {
    const panes = row([0.2, 0.8], leaf("a"), leaf("b"));
    const area: Area = { tabs: ["a", "b", "c"], panes, active: "b" };
    expect(canSplit(area, box(700, 500), "b", "right", "c")).toBe(true);
    expect(canSplit(area, box(700, 500), "a", "right", "c")).toBe(false);
  });

  it("is false for a split that can not be made", () => {
    expect(canSplit(one(["a"]), box(900, 900), "a", "right", "a")).toBe(false);
  });
});

describe("dragging a separator", () => {
  const area = box(1002, 600);
  const tree = row([0.4, 0.3, 0.3], leaf("a"), leaf("b"), leaf("c"));
  const widths = (sizes: number[]) =>
    layout(withSizes(tree, [], sizes), null, area).panes.map((p) => p.box.width);
  const [first, second] = layout(tree, null, area).separators;

  it("moves only the two neighbours, by whole pixels", () => {
    expect(widths(tree && [0.4, 0.3, 0.3])).toEqual([400, 300, 300]);
    expect(widths(dragSizes(tree, first, 37))).toEqual([437, 263, 300]);
    expect(widths(dragSizes(tree, second, -41))).toEqual([400, 259, 341]);
    for (let delta = -180; delta <= 80; delta++) {
      expect(widths(dragSizes(tree, first, delta))).toEqual([400 + delta, 300 - delta, 300]);
    }
  });

  it("stops at the minimum of each neighbour", () => {
    expect(travel(tree, first)).toEqual({ before: 400, both: 700, min: -180, max: 80 });
    expect(widths(dragSizes(tree, first, -999))).toEqual([220, 480, 300]);
    expect(widths(dragSizes(tree, first, 999))).toEqual([480, 220, 300]);
  });

  it("stops at the minimum of what is inside a neighbour", () => {
    const nested = row([0.5, 0.5], leaf("a"), column([0.5, 0.5], leaf("b"), row([0.3, 0.7], leaf("c"), leaf("d"))));
    const wide = box(2000, 800);
    const separator = layout(nested, null, wide).separators.find((s) => s.path.length === 0)!;
    const after = withSizes(nested, [], dragSizes(nested, separator, 9999));
    expect(boxes(after, wide).c.width).toBe(MIN_PANE.width);
  });

  it("lets a neighbour already under the minimum only grow", () => {
    const two = row([0.1, 0.9], leaf("a"), leaf("b"));
    const [line] = layout(two, null, area).separators;
    expect(travel(two, line).min).toBe(0);
    expect(dragSizes(two, line, -50)).toBe((two as { sizes: number[] }).sizes);
    expect(boxes(withSizes(two, [], dragSizes(two, line, 30)), area).a.width).toBe(130);
  });

  it("works down a column", () => {
    const two = column([0.5, 0.5], leaf("a"), leaf("b"));
    const [line] = layout(two, null, box(600, 601)).separators;
    expect(boxes(withSizes(two, [], dragSizes(two, line, 50)), box(600, 601)).a.height).toBe(350);
  });

  it("equalises a split", () => {
    expect(equalSizes(tree, [])).toEqual([1 / 3, 1 / 3, 1 / 3]);
  });
});

describe("neighbour", () => {
  // a | b over c | d over e
  const tree = row(
    [0.3, 0.4, 0.3],
    leaf("a"),
    column([0.5, 0.5], leaf("b"), leaf("c")),
    column([0.7, 0.3], leaf("d"), leaf("e")),
  );
  const { panes } = layout(tree, null, box(1002, 601));

  it("is the pane that touches that side", () => {
    expect(neighbour(panes, "b", "left")).toBe("a");
    expect(neighbour(panes, "b", "down")).toBe("c");
    expect(neighbour(panes, "c", "up")).toBe("b");
    expect(neighbour(panes, "c", "right")).toBe("e");
    expect(neighbour(panes, "e", "left")).toBe("c");
  });

  it("is the one nearest the centre of several", () => {
    expect(neighbour(panes, "d", "left")).toBe("b");
    expect(neighbour(panes, "a", "right")).toBe("b");
  });

  it("is null at the edge", () => {
    expect(neighbour(panes, "a", "left")).toBeNull();
    expect(neighbour(panes, "b", "up")).toBeNull();
    expect(neighbour(panes, "nothing", "up")).toBeNull();
  });
});

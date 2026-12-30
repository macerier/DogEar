import { describe, expect, it } from "vitest";
import { layout, type Box } from "./geometry";
import type { Area } from "./tree";
import { dropAt, type Dragged } from "./zones";

const box: Box = { x: 0, y: 0, width: 1001, height: 600 };
const one: Area = { tabs: ["a", "b", "c"], panes: null, active: "a" };
const two: Area = {
  tabs: ["a", "b", "c"],
  panes: { split: "row", children: [{ tab: "a" }, { tab: "b" }], sizes: [0.5, 0.5] },
  active: "a",
};

const at = (area: Area, x: number, y: number, dragged: Dragged, within = box) =>
  dropAt({ x, y }, layout(area.panes, area.active, within).panes, dragged, area, within);
const tab = (id: string): Dragged => ({ kind: "tab", tab: id });
const pane = (id: string): Dragged => ({ kind: "pane", tab: id });

describe("dropAt", () => {
  it("takes the side within a quarter of an edge, the nearest one, else the centre", () => {
    const zone = (x: number, y: number) => at(one, x, y, tab("b"))?.zone;
    expect(zone(10, 300)).toBe("left");
    expect(zone(990, 300)).toBe("right");
    expect(zone(500, 10)).toBe("up");
    expect(zone(500, 590)).toBe("down");
    expect(zone(500, 300)).toBe("center");
    expect(zone(249, 300)).toBe("left");
    expect(zone(252, 300)).toBe("center");
    // In a corner: the edge that is nearer, as a share of the pane.
    expect(zone(20, 40)).toBe("left");
    expect(zone(90, 10)).toBe("up");
  });

  it("highlights the half the tab will land in, or the whole pane", () => {
    expect(at(one, 990, 300, tab("b"))).toEqual({
      target: "a",
      zone: "right",
      rect: { x: 501, y: 0, width: 500, height: 600 },
      op: { type: "split", target: "a", side: "right", tab: "b" },
    });
    expect(at(one, 500, 590, tab("b"))?.rect).toEqual({ x: 0, y: 300, width: 1001, height: 300 });
    expect(at(one, 500, 300, tab("b"))).toMatchObject({ rect: box, op: { type: "place" } });
  });

  it("has no zone where nothing would change", () => {
    expect(at(one, 500, 300, tab("a"))).toBeNull();
    expect(at(two, 200, 300, tab("a"))).toBeNull();
    // b already is the right half beside a.
    expect(at(two, 490, 300, pane("b"))).toBeNull();
  });

  it("has no zone where the split is refused, or outside every pane", () => {
    const small = { ...box, width: 400 };
    expect(at(one, 390, 300, tab("b"), small)).toBeNull();
    expect(at(one, 200, 300, tab("b"), small)?.zone).toBe("center");
    expect(at(one, 2000, 300, tab("b"))).toBeNull();
    expect(at(two, 500, 300, tab("c"))).toBeNull();
    expect(at(one, 500, 300, tab("elsewhere"))).toBeNull();
  });

  it("swaps two panes when a header is dropped on the centre of the other", () => {
    expect(at(two, 750, 300, pane("a"))).toMatchObject({
      target: "b",
      zone: "center",
      rect: { x: 501, y: 0, width: 500, height: 600 },
      op: { type: "place", target: "b", tab: "a" },
    });
  });

  it("moves a pane to a side of another", () => {
    expect(at(two, 750, 590, pane("a"))?.op).toEqual({ type: "split", target: "b", side: "down", tab: "a" });
  });

  it("splits a pane with its own tab when another is hidden", () => {
    expect(at(one, 990, 300, tab("a"))?.op).toMatchObject({ target: "a", tab: "a" });
    expect(at({ ...one, tabs: ["a"] }, 990, 300, tab("a"))).toBeNull();
  });

  it("does not split a pane with its own header", () => {
    expect(at(two, 10, 300, tab("a"))?.op).toMatchObject({ type: "split", target: "a", side: "left" });
    expect(at(two, 10, 300, pane("a"))).toBeNull();
  });
});

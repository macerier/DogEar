// Where a drag over the panes ends: from the pointer to the command and the rectangle that shows
// it. Pure; the pointer and the rectangles are in the coordinates of the area.
import { canSplit, GAP, type Box, type PaneRect } from "./geometry";
import { apply, isSplit, type Area, type PaneNode, type PaneOp, type Panes, type Side } from "./tree";

export type Zone = Side | "center";

export interface Dragged {
  /** A tab of the bar or the tree, or the header of a pane. */
  kind: "tab" | "pane";
  tab: string;
}

export interface PaneDrop {
  target: string;
  zone: Zone;
  rect: Box;
  /** What a release does: a split at a side, else a place. */
  op: PaneOp;
}

/** The share of a pane, from each edge, that means that side. */
const EDGE = 0.25;

function zoneAt(box: Box, x: number, y: number): Zone {
  const distances: [Side, number][] = [
    ["left", (x - box.x) / box.width],
    ["right", (box.x + box.width - x) / box.width],
    ["up", (y - box.y) / box.height],
    ["down", (box.y + box.height - y) / box.height],
  ];
  const [side, distance] = distances.reduce((best, next) => (next[1] < best[1] ? next : best));
  return distance <= EDGE ? side : "center";
}

/** The half of a pane, as the layout would cut it, or all of it. */
export function zoneRect(box: Box, zone: Zone): Box {
  const width = Math.round(Math.max(0, box.width - GAP) / 2);
  const height = Math.round(Math.max(0, box.height - GAP) / 2);
  if (zone === "left") return { ...box, width };
  if (zone === "right") return { ...box, x: box.x + box.width - width, width };
  if (zone === "up") return { ...box, height };
  if (zone === "down") return { ...box, y: box.y + box.height - height, height };
  return box;
}

const same = (a: Panes, b: Panes): boolean => {
  if (!a || !b) return a === b;
  if (!isSplit(a) || !isSplit(b)) return !isSplit(a) && !isSplit(b) && a.tab === b.tab;
  return (
    a.split === b.split &&
    a.children.length === b.children.length &&
    a.children.every((c: PaneNode, i) => same(c, b.children[i])) &&
    a.sizes.every((s, i) => Math.abs(s - b.sizes[i]) < 1e-9)
  );
};

/**
 * `rects` is what `layout` gave for this area, `box` what it was given. A tab not of the area, a
 * drop that changes nothing and a split that is refused have no zone.
 */
export function dropAt(
  pointer: { x: number; y: number },
  rects: PaneRect[],
  dragged: Dragged,
  area: Area,
  box: Box,
): PaneDrop | null {
  const { x, y } = pointer;
  const hit = rects.find(
    ({ box: b }) => x >= b.x && y >= b.y && x < b.x + b.width && y < b.y + b.height,
  );
  if (!hit) return null;
  const target = hit.tab;
  const zone = zoneAt(hit.box, x, y);
  const { tab } = dragged;
  // A header let go over its own pane was not meant to split it; a tab from the bar was.
  if (dragged.kind === "pane" && tab === target) return null;
  const op: PaneOp =
    zone === "center" ? { type: "place", target, tab } : { type: "split", target, side: zone, tab };
  if (op.type === "split" && !canSplit(area, box, target, op.side, tab)) return null;
  const result = apply(area, op);
  if ("error" in result) return null;
  // A tab placed where it already is only takes the focus.
  if (zone === "center" ? tab === target : same(result.panes, area.panes)) return null;
  return { target, zone, rect: zoneRect(hit.box, zone), op };
}

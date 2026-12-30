// Where the panes lie: a tree and a box to flat rectangles, in whole pixels. Pure.
import {
  isSplit,
  nodeAt,
  split,
  type Area,
  type Direction,
  type PaneNode,
  type Panes,
  type PaneSplit,
  type Side,
} from "./tree";

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const HEADER = 26;
/** The room between two panes, which is the line drawn there. */
export const GAP = 1;
/** How wide a separator is to the pointer. */
export const GRAB = 9;
export const MIN_PANE = { width: 220, height: 120 };

export interface PaneRect {
  tab: string;
  box: Box;
  /** Null when the area has one pane. */
  header: Box | null;
  content: Box;
}

export interface SeparatorRect {
  /** Of the split it belongs to, from the root. */
  path: number[];
  /** It lies between the children `index` and `index + 1`. */
  index: number;
  direction: Direction;
  line: Box;
  /** Of the whole split. */
  within: Box;
}

export interface Layout {
  panes: PaneRect[];
  separators: SeparatorRect[];
}

const along = (direction: Direction) => (direction === "row" ? "width" : "height");

/** Where each child begins, from the start of the split, and its length. */
function spans(length: number, sizes: number[]): { start: number; length: number }[] {
  const gap = length >= (sizes.length - 1) * GAP ? GAP : 0;
  const room = length - (sizes.length - 1) * gap;
  let share = 0;
  let edge = 0;
  return sizes.map((size, i) => {
    share += size;
    // Rounding the edges, not the lengths, leaves no pixel over and none twice.
    const next = i === sizes.length - 1 ? room : Math.min(room, Math.round(room * share));
    const span = { start: edge + i * gap, length: next - edge };
    edge = next;
    return span;
  });
}

const cut = (box: Box, direction: Direction, start: number, length: number): Box =>
  direction === "row"
    ? { x: box.x + start, y: box.y, width: length, height: box.height }
    : { x: box.x, y: box.y + start, width: box.width, height: length };

export function paneRect(tab: string, box: Box, headed: boolean): PaneRect {
  if (!headed) return { tab, box, header: null, content: box };
  const height = Math.min(HEADER, box.height);
  return {
    tab,
    box,
    header: { ...box, height },
    content: { ...box, y: box.y + height, height: box.height - height },
  };
}

export function layout(panes: Panes, active: string | null, box: Box): Layout {
  const out: Layout = { panes: [], separators: [] };
  if (!panes || !isSplit(panes)) {
    const tab = panes ? panes.tab : active;
    if (tab !== null) out.panes.push(paneRect(tab, box, false));
    return out;
  }
  function walk(node: PaneNode, within: Box, path: number[]) {
    if (!isSplit(node)) {
      out.panes.push(paneRect(node.tab, within, true));
      return;
    }
    const parts = spans(within[along(node.split)], node.sizes);
    parts.forEach((part, i) => {
      walk(node.children[i], cut(within, node.split, part.start, part.length), [...path, i]);
      if (i === parts.length - 1) return;
      const end = part.start + part.length;
      out.separators.push({
        path,
        index: i,
        direction: node.split,
        line: cut(within, node.split, end, parts[i + 1].start - end),
        within,
      });
    });
  }
  walk(panes, box, []);
  return out;
}

/** The least length along `direction` at which no pane inside is under the minimum. */
function minLength(node: PaneNode, direction: Direction): number {
  if (!isSplit(node)) return MIN_PANE[along(direction)];
  const mins = node.children.map((c) => minLength(c, direction));
  if (node.split !== direction) return Math.max(...mins);
  // The children keep their shares when the split shrinks, so the tightest one decides.
  const room = Math.max(...mins.map((min, i) => Math.ceil(min / node.sizes[i] - 1e-6)));
  return room + (mins.length - 1) * GAP;
}

/** A split is refused when a pane it makes, moves or shrinks would be under the minimum. */
export function canSplit(area: Area, box: Box, target: string, side: Side, tab: string): boolean {
  const result = split(area, target, side, tab);
  if ("error" in result) return false;
  const before = new Map(layout(area.panes, area.active, box).panes.map((p) => [p.tab, p.box]));
  return layout(result.panes, result.active, box).panes.every((pane) => {
    const was = before.get(pane.tab);
    const { width, height } = pane.box;
    const spared = pane.tab !== tab && was && width >= was.width && height >= was.height;
    return spared || (width >= MIN_PANE.width && height >= MIN_PANE.height);
  });
}

export interface Travel {
  /** The length of the child before the separator, and of the two neighbours together. */
  before: number;
  both: number;
  /** How far the separator may move, in pixels; `min <= 0 <= max`. */
  min: number;
  max: number;
}

function neighbours(tree: PaneNode, separator: Pick<SeparatorRect, "path" | "index" | "within">) {
  const node = nodeAt(tree, separator.path) as PaneSplit;
  const parts = spans(separator.within[along(node.split)], node.sizes);
  return { node, parts, a: parts[separator.index], b: parts[separator.index + 1] };
}

export function travel(tree: PaneNode, separator: SeparatorRect): Travel {
  const { node, a, b } = neighbours(tree, separator);
  const i = separator.index;
  return {
    before: a.length,
    both: a.length + b.length,
    min: Math.min(0, minLength(node.children[i], node.split) - a.length),
    max: Math.max(0, b.length - minLength(node.children[i + 1], node.split)),
  };
}

/** The sizes of the split after its separator is dragged by `delta` pixels. */
export function dragSizes(tree: PaneNode, separator: SeparatorRect, delta: number): number[] {
  const { node, parts, a } = neighbours(tree, separator);
  const i = separator.index;
  const { min, max } = travel(tree, separator);
  const moved = Math.round(Math.max(min, Math.min(max, delta)));
  if (!moved) return node.sizes;
  const room = parts.reduce((sum, p) => sum + p.length, 0);
  // Where the line between the two goes, as a share of the whole split.
  const edge = parts.slice(0, i).reduce((sum, p) => sum + p.length, 0) + a.length + moved;
  const start = node.sizes.slice(0, i).reduce((sum, s) => sum + s, 0);
  const pair = node.sizes[i] + node.sizes[i + 1];
  const first = edge / room - start;
  const sizes = [...node.sizes];
  sizes[i] = first;
  sizes[i + 1] = pair - first;
  // A neighbour of no width has no size to be stored.
  return sizes[i] > 0 && sizes[i + 1] > 0 ? sizes : node.sizes;
}

/** Equal shares for the children of the split at `path`. */
export function equalSizes(tree: PaneNode, path: number[]): number[] {
  const { children } = nodeAt(tree, path) as PaneSplit;
  return children.map(() => 1 / children.length);
}

/**
 * The pane next to `tab` on that side: of the closest ones whose side overlaps its own, the one
 * nearest its centre.
 */
export function neighbour(panes: PaneRect[], tab: string, side: Side): string | null {
  const from = panes.find((p) => p.tab === tab)?.box;
  if (!from) return null;
  const horizontal = side === "left" || side === "right";
  const [main, size, cross, breadth] = horizontal
    ? (["x", "width", "y", "height"] as const)
    : (["y", "height", "x", "width"] as const);
  const centre = from[cross] + from[breadth] / 2;
  const found = panes.flatMap(({ tab: other, box }) => {
    const distance =
      side === "left" || side === "up"
        ? from[main] - (box[main] + box[size])
        : box[main] - (from[main] + from[size]);
    const overlaps =
      box[cross] < from[cross] + from[breadth] && from[cross] < box[cross] + box[breadth];
    if (other === tab || distance < 0 || !overlaps) return [];
    const off = Math.max(box[cross] - centre, 0, centre - (box[cross] + box[breadth]));
    const middle = Math.abs(box[cross] + box[breadth] / 2 - centre);
    return [{ tab: other, distance, off, middle }];
  });
  found.sort((a, b) => a.distance - b.distance || a.off - b.off || a.middle - b.middle);
  return found[0]?.tab ?? null;
}

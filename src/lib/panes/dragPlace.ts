// Which of the places it may end a drag is over: its own list, the panes, or out of the window.

export interface Edges {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** What is dragged: rows that only move in their list, a tab that may be a file, or one that is not. */
export type Carried = "rows" | "file" | "tab";

export interface Ground {
  /** The list the drag began in, and how far off it a release still moves in it; none for a header. */
  list?: { box: Edges; slack: number };
  /** Undefined in a window without panes, where a file leaves as soon as it leaves its list. */
  panes?: Edges | null;
  /** Of the pane under the pointer, its size away from the list: the height under a bar. */
  pane?: number;
  window: { width: number; height: number };
}

export type Place = "list" | "panes" | "file" | "outside" | "nowhere";

/** The least slack a list keeps where the pointer is over the panes. */
export const NEAR = 8;
/** Half of the quarter of a pane that means one of its sides (`zones.ts`), so that it can be reached. */
const SHARE = 1 / 8;

const within = ({ left, top, right, bottom }: Edges, x: number, y: number, slack = 0): boolean =>
  x >= left - slack && x <= right + slack && y >= top - slack && y <= bottom + slack;

/** `shift` makes a file travel as the tab it is, out of the window too. */
export function dragPlace(
  { x, y }: { x: number; y: number },
  { list, panes, pane, window }: Ground,
  carried: Carried,
  ctrl: boolean,
  shift = false,
): Place {
  const onPanes = !!panes && within(panes, x, y);
  if (list && within(list.box, x, y, list.slack)) {
    const near = pane === undefined ? list.slack : Math.max(NEAR, Math.min(list.slack, pane * SHARE));
    if (carried === "rows" || !onPanes || within(list.box, x, y, near)) return "list";
  }
  if (carried === "rows") return "nowhere";
  const outside = x < 0 || y < 0 || x >= window.width || y >= window.height;
  if (carried === "file" && !shift && (outside || ctrl || panes === undefined)) return "file";
  if (outside) return "outside";
  return onPanes ? "panes" : "nowhere";
}

/** What lies under a pointer that has left its window: nothing of ours, or one of our windows. */
export type Under = {
  /** The one the drag began in. */
  source: boolean;
  /** The pointer, as that window has it. */
  point: { x: number; y: number };
  window: { width: number; height: number };
  bar: Edges | null;
  panes: Edges | null;
} | null;

/** `new`: a release there makes a window of what is dragged. */
export type Away = "new" | "bar" | "panes" | "nothing";

export function awayPlace(under: Under): Away {
  if (!under) return "new";
  const { x, y } = under.point;
  const inside = x >= 0 && y >= 0 && x < under.window.width && y < under.window.height;
  // Its own title bar and frame hold no place for a tab, as before there were other windows.
  if (under.source) return inside ? "nothing" : "new";
  if (!inside) return "nothing";
  if (under.bar && within(under.bar, x, y)) return "bar";
  return under.panes && within(under.panes, x, y) ? "panes" : "nothing";
}

/** The tab of a bar that `tab`, let go at `x`, goes before; null is the end. */
export function beforeInBar(
  tabs: readonly { id: string; start: number; size: number }[],
  tab: string,
  x: number,
): string | null {
  return tabs.find((t) => t.id !== tab && x < t.start + t.size / 2)?.id ?? null;
}

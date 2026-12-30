// The panes of a surface: which tabs are on screen, and where each has its content. Pure.
import type { Tab } from "../contract";
import { layout, paneRect, type Box } from "../panes/geometry";
import { dropAt, type Dragged as Carried, type PaneDrop } from "../panes/zones";
import { isSplit, leaves, nodeAt, visibleTabs, withSizes, type Area, type PaneNode, type Panes } from "../panes/tree";
import { activeTab } from "./snapshot";
import type { SurfaceId } from "./surface";

export type Rects = Record<string, Box>;

/** What has panes: a surface. */
export interface Paned {
  id: string;
  tabs: Tab[];
  panes: Panes;
  activeTabId: string | null;
}

export interface AreaSize {
  width: number;
  height: number;
}

/** Sizes on screen that are not stored (yet), for the tree they were made for. */
export interface Dragged {
  surface: SurfaceId;
  /** The stored tree, as text. */
  key: string;
  path: number[];
  sizes: number[];
}

export const keyOfPanes = (panes: Panes): string => JSON.stringify(panes);

const activeId = (surface: Paned) => activeTab(surface)?.id ?? null;

/** The tabs in panes, also those out of sight while one pane is maximised. */
export const tabsInPanes = (surface: Paned | undefined): string[] =>
  surface ? visibleTabs({ panes: surface.panes, active: activeId(surface) }) : [];

/** The tabs on screen when the surface is. `maximised`: by its id. */
export function tabsOnScreen(surface: Paned | undefined, maximised: Record<string, boolean>): string[] {
  if (!surface?.panes || !maximised[surface.id]) return tabsInPanes(surface);
  const active = activeId(surface);
  return active === null ? [] : [active];
}

/** For the operations on panes. */
export const areaOf = (surface: Paned): Area => ({
  tabs: surface.tabs.map((t) => t.id),
  panes: surface.panes,
  active: activeId(surface),
});

/** The tree as it is on screen, a drag that is not stored included. */
export function panesOnScreen(surface: Paned, dragged: Dragged | null): Panes {
  const { panes } = surface;
  if (!panes || dragged?.surface !== surface.id || dragged.key !== keyOfPanes(panes)) return panes;
  return withSizes(panes, dragged.path, dragged.sizes);
}

/** Whether `sizes` can be those of the split at `path`. */
export function fitsSplit(panes: Panes, path: number[], sizes: number[]): boolean {
  const node = panes && nodeAt(panes, path);
  return !!node && isSplit(node) && node.children.length === sizes.length;
}

/**
 * Where what is dragged would land, `at` being a point of the area. A maximised pane takes only
 * another tab in its place.
 */
export function paneDropAt(
  area: Area,
  maximised: boolean,
  size: AreaSize,
  at: { x: number; y: number },
  dragged: Carried,
): PaneDrop | null {
  const { panes, active, tabs } = area;
  if (active === null) return null;
  const box = { x: 0, y: 0, ...size };
  if (!maximised || !panes) return dropAt(at, layout(panes, active, box).panes, dragged, area, box);
  const rect = paneRect(active, box, true).box;
  const inside = at.x >= rect.x && at.y >= rect.y && at.x < rect.x + rect.width && at.y < rect.y + rect.height;
  if (!inside || dragged.tab === active || !tabs.includes(dragged.tab)) return null;
  return { target: active, zone: "center", rect, op: { type: "place", target: active, tab: dragged.tab } };
}

/** By tab, the content of every pane on screen. */
export function contentRects(surface: Paned, panes: Panes, maximised: boolean, size: AreaSize): Rects {
  const box = { x: 0, y: 0, ...size };
  const active = activeId(surface);
  if (maximised && panes && active !== null) return { [active]: paneRect(active, box, true).content };
  return Object.fromEntries(layout(panes, active, box).panes.map((p) => [p.tab, p.content]));
}

/** What those rectangles depend on: the rest of a snapshot must not move a pane. */
export function rectsKey(surface: Paned, panes: Panes, maximised: boolean, size: AreaSize): string {
  const active = !panes || maximised ? activeId(surface) : null;
  return JSON.stringify([surface.id, panes, size.width, size.height, maximised && !!panes, active]);
}

/**
 * Where the tabs that are not on screen will appear: in their own pane, else in that of the active
 * tab of their surface. Empty while nothing is split, when all of them get the whole area.
 */
export function expectedRects(
  surfaces: Paned[],
  onScreen: readonly string[],
  panesOf: (surface: Paned) => Panes,
  size: AreaSize,
): Rects {
  if (!surfaces.some((s) => s.panes)) return {};
  const expected: Rects = {};
  for (const surface of surfaces) {
    const rects = contentRects(surface, panesOf(surface), false, size);
    const active = activeId(surface);
    for (const { id, file } of surface.tabs) {
      const rect = rects[id] ?? (active === null ? undefined : rects[active]);
      if (rect && !file && !onScreen.includes(id)) expected[id] = rect;
    }
  }
  return expected;
}

/** The arrangement without the tabs and the sizes. */
const shape = (node: PaneNode): string =>
  isSplit(node) ? `${node.split}(${node.children.map(shape).join()})` : "";

/**
 * Whether a pane stays maximised over a change. A hidden tab may take its place; a pane more, the
 * same tabs arranged otherwise, or the focus in another pane bring all of them back.
 */
export function staysMaximised(before: Paned, after: Paned): boolean {
  if (!before.panes || !after.panes) return false;
  const was = leaves(before.panes);
  const now = leaves(after.panes);
  if (now.length > was.length) return false;
  const active = activeId(after);
  if (active !== activeId(before) && active !== null && was.includes(active)) return false;
  if (now.length < was.length) return true;
  const sameTabs = now.every((id) => was.includes(id));
  return shape(before.panes) === shape(after.panes) && (!sameTabs || was.join() === now.join());
}

/**
 * The tab in the pane that showed `tab` before the change: `tab` itself while it is on screen, else
 * the one that took its pane; null when there is no telling.
 */
export function followPane(before: Panes, after: Panes, tab: string): string | null {
  if (!before || !after) return null;
  const now = leaves(after);
  if (now.includes(tab)) return tab;
  const at = leaves(before).indexOf(tab);
  return at < 0 || shape(before) !== shape(after) ? null : now[at];
}

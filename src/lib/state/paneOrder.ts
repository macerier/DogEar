// The order in which the panes of each surface had the focus, and from it the pane that takes a
// file opened from a terminal. Kept only while the page is open.
import type { Snapshot } from "../contract";
import { neighbour, type PaneRect } from "../panes/geometry";
import { leaves } from "../panes/tree";
import { followPane } from "./paneArea";
import { surfacesOf, type SurfaceId } from "./surface";

export class PaneOrder {
  /** By surface, the tabs that name the panes, the last focused first. */
  private order = new Map<SurfaceId, string[]>();

  follow(before: Snapshot | null, after: Snapshot): void {
    const old = surfacesOf(before);
    for (const { id, panes, activeTabId } of surfacesOf(after)) {
      if (!panes) {
        this.order.delete(id);
        continue;
      }
      const was = old.find((s) => s.id === id)?.panes ?? null;
      const shown = leaves(panes);
      const kept = this.of(id).flatMap((tab) => followPane(was, panes, tab) ?? []);
      const first = activeTabId !== null && shown.includes(activeTabId) ? [activeTabId] : [];
      this.order.set(id, [...new Set([...first, ...kept])]);
    }
  }

  of(surface: SurfaceId): string[] {
    return this.order.get(surface) ?? [];
  }
}

/** How far the middle of one pane is from that of another. */
function distance(a: PaneRect, b: PaneRect): number {
  const x = a.box.x + a.box.width / 2 - (b.box.x + b.box.width / 2);
  const y = a.box.y + a.box.height / 2 - (b.box.y + b.box.height / 2);
  return Math.hypot(x, y);
}

/**
 * The pane, other than `clicked`, for a file opened from it: of those that show a file, if any,
 * else of all, the one focused last; else the nearest, a neighbour to the right or below winning
 * a tie.
 */
export function paneBeside(
  panes: PaneRect[],
  clicked: string,
  isFile: (tab: string) => boolean,
  order: readonly string[],
): string | null {
  const from = panes.find((p) => p.tab === clicked);
  const others = panes.filter((p) => p.tab !== clicked);
  if (!from || !others.length) return null;
  const files = others.filter((p) => isFile(p.tab));
  const pool = files.length ? files : others;
  const focused = order.find((tab) => pool.some((p) => p.tab === tab));
  if (focused !== undefined) return focused;
  const sides = (["right", "down", "left", "up"] as const).map((side) => neighbour(panes, clicked, side));
  const rank = (p: PaneRect) => (sides.includes(p.tab) ? sides.indexOf(p.tab) : sides.length);
  return [...pool].sort((a, b) => distance(from, a) - distance(from, b) || rank(a) - rank(b))[0].tab;
}

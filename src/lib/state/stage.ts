// A window of the application as the page holds it: the place where one surface at a time is on
// screen, with what depends on the size and the document of that window. The main one is always
// there; its surface changes with the active project.
import { get, writable } from "svelte/store";
import type { Snapshot } from "../contract";
import type { Box } from "../panes/geometry";
import type { AreaSize, Dragged, Rects } from "./paneArea";
import { surfaceIn, type Surface } from "./surface";

export class Stage {
  /**
   * By tab, the content of the panes on screen, in the area of the panes. Apart from the state,
   * which is too much to work out again at every step of a drag.
   */
  readonly rects = writable<Rects>({});
  /** By tab in a pane, the height of the question about its background session, over its terminal. */
  readonly asking = new Map<string, number>();
  /** Where the tab or header dragged over the panes would land, in the area. */
  readonly paneDrop = writable<Box | null>(null);
  /** The element the terminals are in; set by the component that shows the panes. */
  host: HTMLElement | null = null;
  /** Set by whoever shows the editors. */
  editorFocus: (() => void) | null = null;
  /** Null until it has been measured. */
  size: AreaSize | null = null;
  dragged: Dragged | null = null;
  /** The tree whose separator is being dragged. */
  dragging: string | null = null;
  /** What `rects` were made from. */
  placed = "";
  /** The file tab on screen, as the tree and the recent files last heard of it. */
  shownFile = "";

  /** `window`: the id of a secondary window, or `MAIN`. */
  constructor(readonly window: string) {}

  /** The rectangles, without the room that questions take at the top of their panes. */
  besideQuestions(): Rects {
    const rects = get(this.rects);
    if (!this.asking.size) return rects;
    return Object.fromEntries(
      Object.entries(rects).map(([tab, rect]) => {
        const taken = Math.min(this.asking.get(tab) ?? 0, rect.height);
        return [tab, taken ? { ...rect, y: rect.y + taken, height: rect.height - taken } : rect];
      }),
    );
  }

  /** What it shows in that snapshot. */
  surface(snapshot: Snapshot | null): Surface | undefined {
    return surfaceIn(snapshot, this.window);
  }

  /** The document it is in; none in a test without one. */
  get page(): Document | null {
    return this.host?.ownerDocument ?? (typeof document === "undefined" ? null : document);
  }

  /** Whether the node, a document or a window are those of this window. */
  holds(target: EventTarget | null): boolean {
    const page = (target as Node | null)?.ownerDocument ?? (target as Window | null)?.document ?? target;
    return !!page && page === this.page;
  }
}

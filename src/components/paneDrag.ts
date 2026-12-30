// Drags that end on the panes of an area: where the panes are, and the drag of a pane header.
import type { Attachment } from "svelte/attachments";
import { dragPlace } from "../lib/panes/dragPlace";
import type { Dragged } from "../lib/panes/zones";
import type { Across } from "./acrossDrag";
import { draggable } from "./reorderable";

export interface PaneTarget {
  /** Shows where a release at `at`, a point of the area, would put what is dragged. */
  hoverPane(at: { x: number; y: number } | null, dragged?: Dragged): void;
  /** The size of the pane at `at`, a point of the area; null between panes. */
  paneSizeAt(at: { x: number; y: number }): { width: number; height: number } | null;
  dropOnPane(at: { x: number; y: number }, dragged: Dragged): void;
  /** For the drag of one tab once it is out of its window; without, nothing happens there. */
  across?(dragged: Dragged): Across;
  /** A tab left as a file, at that point of its window. */
  fileLeft?(page: Document, at: { x: number; y: number }): void;
}

/** The area with the panes; null where the window has none. */
export const paneAreaBox = (page: Document): DOMRect | null =>
  page.querySelector("[data-pane-area]")?.getBoundingClientRect() ?? null;

export const windowSize = (page: Document) => ({
  width: page.defaultView!.innerWidth,
  height: page.defaultView!.innerHeight,
});

/** Put on the area; the headers in it carry `data-pane-header="<tab>"`. */
export const headerDrag = (
  panes: PaneTarget & { focusTerminal(): void },
): Attachment<HTMLElement> =>
  draggable((target, area) => {
    const tab = target.closest<HTMLElement>("[data-pane-header]")?.dataset.paneHeader;
    if (!tab) return null;
    const dragged: Dragged = { kind: "pane", tab };
    return () => {
      const across = panes.across?.(dragged);
      function place(x: number, y: number) {
        const box = area.getBoundingClientRect();
        const ground = { panes: box, window: windowSize(area.ownerDocument) };
        const at = dragPlace({ x, y }, ground, "tab", false);
        return { at, point: at === "panes" ? { x: x - box.left, y: y - box.top } : null };
      }
      let dropped = false;
      return {
        over(x, y) {
          const { at, point } = place(x, y);
          panes.hoverPane(point, dragged);
          across?.over(at === "outside" ? { x, y } : null);
        },
        drop(x, y) {
          const { at, point } = place(x, y);
          if (at === "outside" && across) {
            dropped = true;
            across.drop({ x, y });
          }
          if (!point) return;
          dropped = true;
          panes.dropOnPane(point, dragged);
        },
        end() {
          across?.end();
          panes.hoverPane(null);
          // The press gave the keyboard to the header.
          if (!dropped) panes.focusTerminal();
        },
      };
    };
  });

// Drag with pointer events: HTML5 drag and drop is taken by the Tauri window on Windows.
import type { Attachment } from "svelte/attachments";
import { dropIndex } from "../lib/state/reorder";

/** One drag of one item, from the first movement to the release. */
export interface DragSession {
  /** The pointer is at (x, y): shows where a release would put the item. */
  over(x: number, y: number): void;
  drop(x: number, y: number): void;
  /** Called once, dropped or not. */
  end(): void;
}

const THRESHOLD = 5;
/** Near an edge of what scrolls, a drag scrolls it. */
const EDGE = 24;
const STEP = 8;

const running = new Set<() => void>();

/** Ends what is being dragged, without a drop: something else now holds the mouse. */
export const cancelDrags = () => [...running].forEach((cancel) => cancel());

/**
 * Put on the container. `begin` says what a press on `target` would drag; presses on inputs and on
 * `data-nodrag` drag nothing.
 */
export const draggable =
  (
    begin: (target: Element, container: HTMLElement) => (() => DragSession) | null,
    scroller: (container: HTMLElement) => HTMLElement | null = () => null,
  ): Attachment<HTMLElement> =>
  (container) => {
    let abort: (() => void) | undefined;

    function down(event: PointerEvent) {
      const target = event.target as Element;
      if (event.button !== 0 || target.closest("input, [data-nodrag]")) return;
      const start = begin(target, container);
      if (!start) return;
      const origin = { x: event.clientX, y: event.clientY };
      let session: DragSession | null = null;
      let at = origin;
      let scrolling: ReturnType<typeof setInterval> | undefined;

      function autoscroll() {
        const box = scroller(container);
        if (!box) return;
        const r = box.getBoundingClientRect();
        const step = (value: number, low: number, high: number) =>
          value < low + EDGE ? -STEP : value > high - EDGE ? STEP : 0;
        const [left, top] = [box.scrollLeft, box.scrollTop];
        if (box.scrollWidth > box.clientWidth) box.scrollLeft += step(at.x, r.left, r.right);
        if (box.scrollHeight > box.clientHeight) box.scrollTop += step(at.y, r.top, r.bottom);
        if (box.scrollLeft !== left || box.scrollTop !== top) session?.over(at.x, at.y);
      }

      function move(e: PointerEvent) {
        at = { x: e.clientX, y: e.clientY };
        if (!session) {
          if (Math.hypot(at.x - origin.x, at.y - origin.y) < THRESHOLD) return;
          session = start!();
          document.body.classList.add("dragging-item");
          scrolling = setInterval(autoscroll, 30);
        }
        session.over(at.x, at.y);
      }
      function finish(dropped: boolean) {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", cancel);
        window.removeEventListener("keydown", key, true);
        clearInterval(scrolling);
        abort = undefined;
        running.delete(cancel);
        if (!session) return;
        document.body.classList.remove("dragging-item");
        // The release must not also count as a click on the item.
        const swallow = (click: Event) => click.stopPropagation();
        window.addEventListener("click", swallow, { capture: true, once: true });
        setTimeout(() => window.removeEventListener("click", swallow, true));
        if (dropped) session.drop(at.x, at.y);
        session.end();
      }
      function up(e: PointerEvent) {
        at = { x: e.clientX, y: e.clientY };
        finish(true);
      }
      const cancel = () => finish(false);
      function key(e: KeyboardEvent) {
        if (!session || e.key !== "Escape") return;
        // Not also to the terminal, where Escape interrupts.
        e.preventDefault();
        e.stopPropagation();
        finish(false);
      }
      abort = cancel;
      running.add(cancel);
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", cancel);
      window.addEventListener("keydown", key, true);
    }

    container.addEventListener("pointerdown", down);
    return () => {
      abort?.();
      container.removeEventListener("pointerdown", down);
    };
  };

export interface Reorder {
  axis: "x" | "y";
  move(id: string, toIndex: number): void;
}

/** A flat list; its items carry `data-reorder="<id>"`. */
export const reorderable = (options: Reorder): Attachment<HTMLElement> =>
  draggable((target, container) => {
    const item = target.closest<HTMLElement>("[data-reorder]");
    if (!item) return null;
    const horizontal = options.axis === "x";
    return () => {
      item.classList.add("dragging");
      return {
        over: () => {},
        drop(x, y) {
          const items = [...container.querySelectorAll<HTMLElement>("[data-reorder]")];
          const spans = items.map((element) => {
            const r = element.getBoundingClientRect();
            return horizontal ? { start: r.left, size: r.width } : { start: r.top, size: r.height };
          });
          const from = items.indexOf(item);
          const to = dropIndex(spans, from, horizontal ? x : y);
          if (to !== from) options.move(item.dataset.reorder!, to);
        },
        end: () => item.classList.remove("dragging"),
      };
    };
  });

// Drag of a section of the sidebar by its heading.
import type { Attachment } from "svelte/attachments";
import { dropIndex } from "../lib/state/reorder";
import type { SectionId } from "../lib/state/sections";
import { draggable } from "./reorderable";

/** How far outside the sidebar the pointer may stray and still drop. */
const SLACK = 40;

/**
 * Put on the sidebar; its sections carry `data-section="<id>"`, their headings
 * `data-section-head`.
 */
export const sectionDrag = (
  move: (id: SectionId, target: SectionId, side: "before" | "after") => void,
): Attachment<HTMLElement> =>
  draggable((target, container) => {
    const item = target.closest("[data-section-head]")?.closest<HTMLElement>("[data-section]");
    if (!item) return null;
    const idOf = (element: HTMLElement) => element.dataset.section as SectionId;

    return () => {
      const page = container.ownerDocument;
      const line = page.body.appendChild(page.createElement("div"));
      line.className = "drop-line y";
      line.hidden = true;
      item.classList.add("dragging");

      function find(x: number, y: number) {
        const box = container.getBoundingClientRect();
        if (x < box.left - SLACK || x > box.right + SLACK) return null;
        if (y < box.top - SLACK || y > box.bottom + SLACK) return null;
        const all = [...container.querySelectorAll<HTMLElement>("[data-section]")];
        const spans = all.map((element) => {
          const r = element.getBoundingClientRect();
          return { start: r.top, size: r.height };
        });
        const from = all.indexOf(item!);
        const to = dropIndex(spans, from, y);
        if (to === from) return null;
        const others = all.filter((element) => element !== item);
        const side = to < others.length ? ("before" as const) : ("after" as const);
        const other = others[side === "before" ? to : others.length - 1];
        return { other, side };
      }

      return {
        over(x, y) {
          const found = find(x, y);
          line.hidden = !found;
          if (!found) return;
          const r = found.other.getBoundingClientRect();
          line.style.left = `${r.left + 2}px`;
          line.style.width = `${r.width - 4}px`;
          line.style.top = `${(found.side === "before" ? r.top : r.bottom) - 1}px`;
        },
        drop(x, y) {
          const found = find(x, y);
          if (found) move(idOf(item), idOf(found.other), found.side);
        },
        end() {
          item.classList.remove("dragging");
          line.remove();
        },
      };
    };
  });

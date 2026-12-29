// Drag of projects, groups and tabs, in the tree and in the tab bar. Where a release would go is
// worked out in `lib/state/drop`; here the rows are measured and the place is shown.
import type { Attachment } from "svelte/attachments";
import type { Project } from "../lib/contract";
import { dropAt, type Drop, type DropRow, type Mark, type RowRef } from "../lib/state/drop";
import type { Move } from "../lib/state/groups";
import { cancelDrags, draggable } from "./reorderable";

export interface RowDrag {
  /** `y` for the tree, `x` for the tab bar. */
  axis: "x" | "y";
  projects(): Project[];
  move(move: Move): void;
  /**
   * A tab dragged out of the container: true when it left as a file, which ends this drag; false
   * when it may not; null for what only moves inside.
   */
  outward?(tabId: string): boolean | null;
}

/** Where the line of the tree begins, by how deep the item will lie. As indented in `Tree`. */
const INDENT: Record<Mark["depth"], number> = { project: 2, root: 22, member: 38 };
/**
 * How far outside the container the pointer may stray and still drop. More for the tab bar, which
 * is low and has the terminal right under it.
 */
const SLACK = { x: 40, y: 24 };

const refOf = (element: HTMLElement): RowRef => {
  const [kind, id] = element.dataset.row!.split(":");
  return { kind: kind as RowRef["kind"], id };
};

/** The rows that move with what is dragged: a group takes its tabs, a project all below it. */
function carried(elements: HTMLElement[], item: HTMLElement, projects: Project[]): HTMLElement[] {
  const { kind, id } = refOf(item);
  if (kind === "tab") return [item];
  if (kind === "group") {
    const members = new Set(
      projects.flatMap((p) => p.tabs).filter((t) => t.groupId === id).map((t) => t.id),
    );
    return elements.filter((e) => e === item || members.has(refOf(e).id));
  }
  const from = elements.indexOf(item);
  const to = elements.findIndex((e, i) => i > from && refOf(e).kind === "project");
  return elements.slice(from, to < 0 ? elements.length : to);
}

/** Put on the container; its rows carry `data-row="<kind>:<id>"`. */
export const rowDrag = (options: RowDrag): Attachment<HTMLElement> => {
  const vertical = options.axis === "y";
  const scroller = (container: HTMLElement) => container.querySelector<HTMLElement>("[data-scroll]");

  return draggable((target, container) => {
    const item = target.closest<HTMLElement>("[data-row]");
    if (!item) return null;

    return () => {
      const elements = () => [...container.querySelectorAll<HTMLElement>("[data-row]")];
      const source = refOf(item);
      const moving = carried(elements(), item, options.projects());
      for (const element of moving) element.classList.add("dragging");
      const line = document.body.appendChild(document.createElement("div"));
      line.className = `drop-line ${options.axis}`;
      line.hidden = true;
      let into: HTMLElement | null = null;

      function outside(x: number, y: number): boolean {
        const bounds = container.getBoundingClientRect();
        const slack = SLACK[options.axis];
        return (
          x < bounds.left - slack || x > bounds.right + slack ||
          y < bounds.top - slack || y > bounds.bottom + slack
        );
      }

      function find(x: number, y: number): Drop | null {
        if (outside(x, y)) return null;
        const rows = elements().map((element): DropRow => {
          const r = element.getBoundingClientRect();
          const indent = element.querySelector("[data-indent]")?.getBoundingClientRect().left;
          return {
            ...refOf(element),
            ...(vertical ? { start: r.top, size: r.height, indent } : { start: r.left, size: r.width }),
          };
        });
        let main = vertical ? y : x;
        // Rows scrolled out of sight are not dropped on.
        const box = scroller(container);
        if (box) {
          const r = box.getBoundingClientRect();
          const [start, end, hidden, shown, all] = vertical
            ? [r.top, r.bottom, box.scrollTop, box.clientHeight, box.scrollHeight]
            : [r.left, r.right, box.scrollLeft, box.clientWidth, box.scrollWidth];
          if (hidden > 0) main = Math.max(main, start);
          if (hidden + shown < all - 1) main = Math.min(main, end - 1);
        }
        return dropAt(options.projects(), source, rows, { main, cross: vertical ? x : y });
      }

      function show(mark: Mark | undefined) {
        into?.classList.remove("drop-into");
        into = null;
        const row =
          mark && elements().find((e) => e.dataset.row === `${mark.row.kind}:${mark.row.id}`);
        line.hidden = !row || mark.edge === "into";
        if (!row) return;
        if (mark.edge === "into") {
          into = row;
          return row.classList.add("drop-into");
        }
        const r = row.getBoundingClientRect();
        const edge = mark.edge === "before";
        if (vertical) {
          const left = r.left + INDENT[mark.depth];
          line.style.left = `${left}px`;
          line.style.top = `${(edge ? r.top : r.bottom) - 1}px`;
          line.style.width = `${r.right - left - 4}px`;
        } else {
          line.style.left = `${(edge ? r.left : r.right) - 1}px`;
          line.style.top = `${r.top + 3}px`;
          line.style.height = `${r.height - 6}px`;
        }
      }

      let stays = source.kind !== "tab";
      /** Whether the pointer at (x, y) took the tab out, as a file: only where no drop is left. */
      function left(x: number, y: number): boolean {
        if (stays || !options.outward || !outside(x, y)) return false;
        const gone = options.outward(source.id);
        // Once refused, it is said once.
        stays = gone !== true;
        return !!gone;
      }

      return {
        over(x, y) {
          if (left(x, y)) return cancelDrags();
          show(find(x, y)?.mark);
        },
        drop(x, y) {
          const found = find(x, y);
          if (found) options.move(found.move);
        },
        end() {
          for (const element of moving) element.classList.remove("dragging");
          show(undefined);
          line.remove();
        },
      };
    };
  }, scroller);
};

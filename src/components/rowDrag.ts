// Drag of projects, groups and tabs, in the tree and in the tab bar. Where a release would go is
// worked out in `lib/state/drop`; here the rows are measured and the place is shown.
import type { Attachment } from "svelte/attachments";
import type { Group, Project } from "../lib/contract";
import { dragPlace, type Place } from "../lib/panes/dragPlace";
import type { Dragged } from "../lib/panes/zones";
import { dropAt, type Drop, type DropRow, type Mark, type RowRef } from "../lib/state/drop";
import type { Move } from "../lib/state/groups";
import { paneAreaBox, windowSize, type PaneTarget } from "./paneDrag";
import { cancelDrags, draggable } from "./reorderable";

export interface RowDrag {
  /** `y` for the tree, `x` for the tab bar. */
  axis: "x" | "y";
  projects(): Project[];
  /** Of the tree. */
  projectGroups?(): Group[];
  move(move: Move): void;
  /**
   * A tab that leaves as a file: true when it did, which ends this drag; false when it may not;
   * null for a tab that is no file.
   */
  outward?(tabId: string): boolean | null;
  /** A tab may also be dropped on the panes; it then leaves as a file only out of the window. */
  panes?: PaneTarget;
}

/** Where the line of the tree begins, by how deep the item will lie. As indented in `Tree`. */
const INDENT: Record<Mark["depth"], number> = { project: 2, grouped: 14, root: 22, member: 38 };
/** What a project group indents all that is under its projects by. */
const NEST = 12;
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
  if (kind === "projectGroup") return elements.filter((e) => e.dataset.projectGroup === id);
  if (kind === "group") {
    const members = new Set(
      projects.flatMap((p) => p.tabs).filter((t) => t.groupId === id).map((t) => t.id),
    );
    return elements.filter((e) => e === item || members.has(refOf(e).id));
  }
  const from = elements.indexOf(item);
  const to = elements.findIndex((e, i) => i > from && ["project", "projectGroup"].includes(refOf(e).kind));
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
      const page = container.ownerDocument;
      const line = page.body.appendChild(page.createElement("div"));
      line.className = `drop-line ${options.axis}`;
      line.hidden = true;
      let into: HTMLElement | null = null;

      const tab: Dragged | null = source.kind === "tab" ? { kind: "tab", tab: source.id } : null;
      let mayLeave = !!tab && !!options.outward;
      /** A file that may not leave as one goes nowhere out of the window, but with Shift. */
      let refused = false;
      const across = tab ? options.panes?.across?.(tab) : undefined;

      function place(x: number, y: number, ctrl: boolean, shift: boolean): Place {
        const panes = tab && options.panes ? paneAreaBox(page) : undefined;
        const size = panes && options.panes!.paneSizeAt({ x: x - panes.left, y: y - panes.top });
        const ground = {
          list: { box: container.getBoundingClientRect(), slack: SLACK[options.axis] },
          panes,
          pane: size ? size[vertical ? "width" : "height"] : undefined,
          window: windowSize(page),
        };
        const at = dragPlace({ x, y }, ground, !tab ? "rows" : mayLeave ? "file" : "tab", ctrl, shift);
        return at === "outside" && refused && !shift ? "nowhere" : at;
      }

      /** The point of the area at (x, y), when the panes are what is under it. */
      function onPanes(x: number, y: number, at: Place) {
        const box = at === "panes" ? paneAreaBox(page) : null;
        return box && { x: x - box.left, y: y - box.top };
      }

      function find(x: number, y: number): Drop | null {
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
        const pointer = { main, cross: vertical ? x : y };
        return dropAt(options.projects(), source, rows, pointer, options.projectGroups?.());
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
          const under = mark.depth === "root" || mark.depth === "member";
          const left = r.left + INDENT[mark.depth] + (under && row.dataset.projectGroup ? NEST : 0);
          line.style.left = `${left}px`;
          line.style.top = `${(edge ? r.top : r.bottom) - 1}px`;
          line.style.width = `${r.right - left - 4}px`;
        } else {
          line.style.left = `${(edge ? r.left : r.right) - 1}px`;
          line.style.top = `${r.top + 3}px`;
          line.style.height = `${r.height - 6}px`;
        }
      }

      return {
        over(x, y, ctrl, shift) {
          let at = place(x, y, ctrl, shift);
          if (at === "file") {
            const gone = options.outward!(source.id);
            if (gone) {
              options.panes?.fileLeft?.(page, { x, y });
              return cancelDrags();
            }
            // Once refused, it is said once.
            mayLeave = false;
            refused = gone === false;
            at = place(x, y, ctrl, shift);
          }
          show(at === "list" ? find(x, y)?.mark : undefined);
          if (tab) options.panes?.hoverPane(onPanes(x, y, at), tab);
          across?.over(at === "outside" ? { x, y } : null);
        },
        drop(x, y, shift) {
          const at = place(x, y, false, shift);
          if (at === "outside") across?.drop({ x, y });
          const found = at === "list" ? find(x, y) : null;
          if (found) options.move(found.move);
          const point = onPanes(x, y, at);
          if (point) options.panes!.dropOnPane(point, tab!);
        },
        end() {
          for (const element of moving) element.classList.remove("dragging");
          show(undefined);
          line.remove();
          across?.end();
          options.panes?.hoverPane(null);
        },
      };
    };
  }, scroller);
};

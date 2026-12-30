// A tab or a pane header dragged out of its window: what lies under the pointer, what a release
// there would do, and saying so while the button is held. The page of the window the drag began in
// goes on hearing the pointer.
import { get } from "svelte/store";
import { awayPlace, beforeInBar, type Away } from "../lib/panes/dragPlace";
import type { AppController } from "../lib/state/controller";
import { dropAt, type DropRow, type RowRef } from "../lib/state/drop";
import type { Move } from "../lib/state/groups";
import type { Dragged as PaneDragged } from "../lib/panes/zones";
import type { Stage } from "../lib/state/stage";
import { paneAreaBox, windowSize, type PaneTarget } from "./paneDrag";
import { cancelDrags } from "./reorderable";

type Point = { x: number; y: number };

export interface Across {
  /** The pointer is at `at`, a point of the window, outside of it; null once it is back. */
  over(at: Point | null): void;
  drop(at: Point): void;
  /** Called once, dropped or not. */
  end(): void;
}

/** What is said of a drag, at the edge of its window nearest the pointer. */
export function dragNote(page: Document, text: string, at: Point): () => void {
  const note = page.body.appendChild(page.createElement("div"));
  note.className = "drag-note";
  note.setAttribute("role", "status");
  note.textContent = text;
  const { width, height } = windowSize(page);
  const within = (value: number, size: number, length: number) =>
    `${Math.max(8, Math.min(value, length - size - 8))}px`;
  note.style.left = within(at.x + 14, note.offsetWidth, width);
  note.style.top = within(at.y + 16, note.offsetHeight, height);
  return () => note.remove();
}

/** The tabs of the bar of a window, and the groups of the main one. */
const rowsOf = (bar: Element) =>
  [...bar.querySelectorAll<HTMLElement>("[data-row]")].map((element): DropRow => {
    const [kind, id] = element.dataset.row!.split(":");
    const box = element.getBoundingClientRect();
    return { kind: kind as RowRef["kind"], id, start: box.left, size: box.width };
  });

interface Release {
  /** Shows where it would land; returns what takes that away. */
  show(): () => void;
  run(): void;
}

/** A line in the bar, before the row `before` or behind the last. */
function barLine(bar: Element, row: string | null, after: boolean): () => void {
  const rows = [...bar.querySelectorAll<HTMLElement>("[data-row]")];
  const element = row ? rows.find((e) => e.dataset.row === row) : rows.at(-1);
  if (!element) return () => {};
  const page = bar.ownerDocument;
  const line = page.body.appendChild(page.createElement("div"));
  line.className = "drop-line x";
  const box = element.getBoundingClientRect();
  line.style.left = `${(after || !row ? box.right : box.left) - 1}px`;
  line.style.top = `${box.top + 3}px`;
  line.style.height = `${box.height - 6}px`;
  return () => line.remove();
}

/** A release on the bar of a window the tab is not dragged from. */
function onBar(app: AppController, stage: Stage, tab: string, bar: Element, at: Point): Release | null {
  const nothing = () => () => {};
  if (stage !== app.main) {
    const tabs = rowsOf(bar).filter((r) => r.kind === "tab");
    const before = beforeInBar(tabs, tab, at.x);
    return {
      show: () => barLine(bar, before && `tab:${before}`, false),
      run: () => void app.dropOnBar(tab, stage, before),
    };
  }
  const { snapshot, sessionsOpen, settingsOpen, dialog } = get(app.state);
  if (!snapshot || sessionsOpen || settingsOpen || dialog) return null;
  const shown = snapshot.projects.find((p) => p.id === snapshot.activeProjectId);
  // Of another project it only goes home, to no place of this bar.
  if (!shown?.tabs.some((t) => t.id === tab)) {
    if (app.windowOfTab(tab) === app.main.window) return null;
    return { show: nothing, run: () => void app.dropOnBar(tab, stage, null) };
  }
  const found = dropAt(snapshot.projects, { kind: "tab", id: tab }, rowsOf(bar), { main: at.x, cross: at.y });
  const move: Move | undefined = found?.move;
  return {
    show: () =>
      found ? barLine(bar, `${found.mark.row.kind}:${found.mark.row.id}`, found.mark.edge === "after") : () => {},
    run: () => void app.dropOnBar(tab, stage, null, move),
  };
}

export function acrossDrag(app: AppController, from: Stage, dragged: PaneDragged): Across {
  const page = from.page!;
  const own = page.defaultView!;
  const { tab } = dragged;
  const started = app.windowOfTab(tab);
  const there = () =>
    app.windowOfTab(tab) === started &&
    !!get(app.state).snapshot?.projects.some((p) => p.tabs.some((t) => t.id === tab));

  /** Where the pointer is while it is outside. */
  let wanted: Point | null = null;
  let asking = false;
  let frame = 0;
  /** Grows when what was asked is no longer wanted. */
  let epoch = 0;
  let undo: (() => void)[] = [];
  let watching = true;

  // A snapshot that takes the tab away ends the drag.
  const stop = app.state.subscribe(() => {
    if (watching && !there()) cancelDrags();
  });
  // Escape also where another window has come to the front.
  const escape = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    cancelDrags();
  };
  const others = app.pages().filter((p) => p !== page);
  for (const other of others) other.defaultView?.addEventListener("keydown", escape, true);

  function clear() {
    for (const each of undo) each();
    undo = [];
    delete page.body.dataset.drag;
  }

  async function look(at: Point): Promise<{ away: Away; release: Release | null }> {
    const found = await app.windowAt(from, at.x, at.y);
    // Nothing is known of what lies there, or a question is about the tabs as they are.
    if (found === "unknown" || get(app.state).dialog) return { away: "nothing", release: null };
    const target = found?.stage.page;
    const bar = target?.querySelector(".bar") ?? null;
    const panes = target ? paneAreaBox(target) : null;
    const away = awayPlace(
      found && {
        source: found.stage === from,
        point: found,
        window: windowSize(target!),
        bar: bar?.getBoundingClientRect() ?? null,
        panes,
      },
    );
    let release: Release | null = null;
    if (away === "new") {
      release = { show: () => () => {}, run: () => void app.dropOutside(tab, from, at.x, at.y) };
    } else if (away === "bar") {
      release = onBar(app, found!.stage, tab, bar!, found!);
    } else if (away === "panes") {
      const { stage } = found!;
      const drop = app.awayDrop({ x: found!.x - panes!.left, y: found!.y - panes!.top }, dragged, stage);
      if (drop) {
        const show = () => {
          stage.paneDrop.set(drop.rect);
          return () => stage.paneDrop.set(null);
        };
        release = { show, run: drop.run };
      }
    }
    return { away, release };
  }

  function show(at: Point, { away, release }: Awaited<ReturnType<typeof look>>) {
    clear();
    if (!release) return void (page.body.dataset.drag = "none");
    undo.push(release.show());
    if (away !== "new") return;
    undo.push(dragNote(page, app.aloneInWindow(tab) ? "Move window" : "New window", at));
  }

  /** At most once a frame, and one question at a time, so that no old answer comes last. */
  function schedule() {
    if (asking || frame || !wanted) return;
    frame = own.requestAnimationFrame(async () => {
      frame = 0;
      const at = wanted;
      if (!at) return;
      const mine = epoch;
      asking = true;
      const seen = await look(at);
      asking = false;
      if (mine === epoch) show(at, seen);
      if (wanted && wanted !== at) schedule();
    });
  }

  function forget() {
    wanted = null;
    epoch++;
    if (frame) own.cancelAnimationFrame(frame);
    frame = 0;
    clear();
  }

  return {
    over(at) {
      if (!at) {
        if (wanted) forget();
        return;
      }
      wanted = at;
      schedule();
    },
    drop(at) {
      // The release is where the pointer is now, not where it was last asked about.
      void look(at).then(({ release }) => {
        if (there()) release?.run();
      });
    },
    end() {
      watching = false;
      forget();
      // Not yet there when the first call of the watch cancels.
      stop();
      for (const other of others) other.defaultView?.removeEventListener("keydown", escape, true);
    },
  };
}

/** What a drag from that window may end on, its own panes and everything outside it. */
export const paneTarget = (app: AppController, stage: Stage): PaneTarget & { focusTerminal(): void } => ({
  ...app.panesOf(stage),
  across: (dragged) => acrossDrag(app, stage, dragged),
  fileLeft(page, at) {
    // Until the drag of the file is over, which the shell draws.
    const gone = dragNote(page, "File", at);
    void app.fileDragged().then(gone, gone);
  },
});

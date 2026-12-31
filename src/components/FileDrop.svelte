<script lang="ts">
  import { onMount } from "svelte";
  import { get } from "svelte/store";
  import type { FileDrag, PathKind } from "../lib/contract";
  import { ROW_HEIGHT } from "../lib/files/tree";
  import type { AppController } from "../lib/state/controller";
  import {
    treeSpot,
    zoneAt,
    type Box,
    type DragSource,
    type DropOffer,
    type Zone,
    type ZoneKind,
  } from "../lib/state/fileDrop";
  import type { Stage } from "../lib/state/stage";
  import { cancelDrags } from "./reorderable";

  let { app, stage = app.main }: { app: AppController; /** The window it is in. */ stage?: Stage } = $props();
  const ui = $derived(app.state);

  /** How long a refusal stays after the drop. */
  const REFUSED_MS = 1800;
  /** A closed folder of the tree opens after the pointer has rested on it this long. */
  const OPEN_AFTER_MS = 700;
  /** Near the top or the bottom of the tree, a drag scrolls it. */
  const EDGE = 24;
  const STEP = 8;

  let hint = $state<{ label: string; accepts: boolean; box: Box; corner: boolean } | null>(null);
  /** Of the drag that is over the window; `over` does not repeat them. */
  let paths: string[] = [];
  let own: DragSource = null;
  let kinds: PathKind[] | null = null;
  /** Grows with every drag, so that a late answer about an earlier one is dropped. */
  let drags = 0;
  let pointer = { x: 0, y: 0 };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let resting: { path: string; timer: ReturnType<typeof setTimeout> } | null = null;
  let scrolling: ReturnType<typeof setInterval> | undefined;
  let step = 0;

  const page = () => stage.page!;
  const zones = (): Zone[] =>
    [...page().querySelectorAll<HTMLElement>("[data-drop-zone]")].map((element) => ({
      kind: element.dataset.dropZone as ZoneKind,
      box: element.getBoundingClientRect(),
      tab: element.dataset.dropTab,
      head: Number(element.dataset.dropHead ?? 0),
    }));

  const treeScroller = () =>
    page().querySelector<HTMLElement>("[data-drop-zone='tree'] [role='tree']");

  /** The folder of the tree at (x, y), what to outline, and the closed folder rested on. */
  function folderAt(y: number, whole: Box): { dir: string; box: Box; closed: string | null } | null {
    const { root, rows } = get(app.tree);
    if (!root) return null;
    const scroller = treeScroller();
    const view = scroller?.getBoundingClientRect();
    if (!scroller || !view || y < view.top || y >= view.bottom) {
      return { dir: root, box: whole, closed: null };
    }
    const index = Math.floor((y - view.top + scroller.scrollTop) / ROW_HEIGHT);
    const spot = treeSpot(rows, index, root);
    if (spot.from < 0) return { dir: spot.dir, box: whole, closed: null };
    const at = (row: number) => view.top + row * ROW_HEIGHT - scroller.scrollTop;
    const box = {
      left: view.left,
      right: view.right,
      top: Math.max(view.top, at(spot.from)),
      bottom: Math.min(view.bottom, at(spot.to)),
    };
    const row = rows[index];
    return { dir: spot.dir, box, closed: row?.kind === "dir" && !row.expanded ? row.path : null };
  }

  function rest(path: string | null) {
    if (resting?.path === path) return;
    clearTimeout(resting?.timer);
    resting = path ? { path, timer: setTimeout(() => void app.tree.expand(path), OPEN_AFTER_MS) } : null;
  }

  function scroll(next: number) {
    if (next === step) return;
    step = next;
    clearInterval(scrolling);
    if (!step) return;
    scrolling = setInterval(() => {
      const scroller = treeScroller();
      if (!scroller) return;
      scroller.scrollTop += step;
      update();
    }, 30);
  }

  /** The project group whose rows are under the pointer, and the box around those on screen. */
  function projectGroupAt(y: number, list: Box): { id: string; box: Box } | null {
    const rows = [...page().querySelectorAll<HTMLElement>("[data-drop-zone='projects'] [data-project-group]")];
    const hit = rows.find((row) => {
      const r = row.getBoundingClientRect();
      return y >= r.top && y < r.bottom;
    });
    if (!hit) return null;
    const id = hit.dataset.projectGroup!;
    const own = rows.filter((row) => row.dataset.projectGroup === id).map((row) => row.getBoundingClientRect());
    const top = Math.max(list.top, own[0].top);
    const bottom = Math.min(list.bottom, own.at(-1)!.bottom);
    return { id, box: { left: list.left, right: list.right, top, bottom } };
  }

  interface Found {
    offer: DropOffer;
    box: Box;
    closed: string | null;
    edge: number;
  }

  function at(): Found | null {
    const { x, y } = pointer;
    const zone = zoneAt(zones(), x, y);
    if (!zone) return null;
    const folder = zone.kind === "tree" ? folderAt(y, zone.box) : null;
    const menu = !!page().querySelector("[role='menu']");
    const pane = zone.tab ? { tab: zone.tab, header: y < zone.box.top + zone.head! } : undefined;
    const group = zone.kind === "projects" ? projectGroupAt(y, zone.box) : null;
    const extra = { own, kinds, folder: folder?.dir, pane, stage, projectGroup: group?.id };
    const offer = app.dropOffer(zone.kind, paths.length, menu, extra);
    if (!offer) return null;
    let edge = 0;
    const view = folder && treeScroller()?.getBoundingClientRect();
    if (view && y >= view.top && y < view.bottom) {
      edge = y < view.top + EDGE ? -STEP : y > view.bottom - EDGE ? STEP : 0;
    }
    return { offer, box: folder?.box ?? group?.box ?? zone.box, closed: folder?.closed ?? null, edge };
  }

  function show(label: string, accepts: boolean, box: Box, corner: boolean) {
    clearTimeout(timer);
    hint = { label, accepts, box, corner };
  }

  function clear() {
    clearTimeout(timer);
    rest(null);
    scroll(0);
    hint = null;
  }

  function update() {
    if (!paths.length) return;
    const found = at();
    if (!found) return clear();
    const copy = found.offer.action === "copy";
    show(found.offer.label, !!found.offer.action, found.box, found.offer.zone === "tree");
    rest(copy ? found.closed : null);
    scroll(copy ? found.edge : 0);
  }

  async function handle(drag: FileDrag) {
    if (drag.type === "leave") {
      paths = [];
      drags++;
      return clear();
    }
    // Physical pixels of the web view.
    const { devicePixelRatio } = page().defaultView!;
    pointer = { x: drag.x / devicePixelRatio, y: drag.y / devicePixelRatio };
    if (drag.type === "enter") {
      paths = drag.paths;
      own = app.ownDragOf(paths);
      kinds = null;
      const mine = ++drags;
      // A drag of a tab whose release never came.
      cancelDrags();
      void app.localKinds(paths).then((found) => {
        if (mine !== drags || !found) return;
        kinds = found;
        // Not to bring back an outline that something took away meanwhile.
        if (hint) update();
      });
    }
    // Some refused drags go on to report `over` and an empty `drop`.
    if (!paths.length) return;
    if (drag.type !== "drop") return update();
    const found = at();
    const dropped = drag.paths;
    const from = own;
    paths = [];
    const mine = ++drags;
    clear();
    if (!found || !dropped.length) return;
    const refusal = found.offer.action
      ? await app.dropFiles(found.offer, dropped, from, stage)
      : found.offer.label;
    // Another drag may be over the window by now; its hint stays.
    if (!refusal || mine !== drags) return;
    show(refusal, false, found.box, found.offer.zone === "tree");
    timer = setTimeout(clear, REFUSED_MS);
  }

  onMount(() => {
    const listening = app.onFileDrag((drag) => void handle(drag), stage);
    const own = page().defaultView!;
    own.addEventListener("blur", clear);
    return () => {
      own.removeEventListener("blur", clear);
      clear();
      // A window that has gone takes its listeners with it.
      void listening.then((stop) => stop()).catch(() => {});
    };
  });
</script>

{#if hint}
  <div
    class={["drop-target", { refused: !hint.accepts, corner: hint.corner }]}
    style:left="{hint.box.left}px"
    style:top="{hint.box.top}px"
    style:width="{hint.box.right - hint.box.left}px"
    style:height="{hint.box.bottom - hint.box.top}px"
  >
    <span role="status">{hint.label}</span>
  </div>
{/if}

{#if $ui.copying && stage === app.main}
  <div class="copying" role="status">
    <span class="what">
      Copying to {$ui.copying.name}…{#if $ui.copying.files}
        {$ui.copying.files} {$ui.copying.files === 1 ? "file" : "files"}{/if}
    </span>
    <button onclick={() => app.cancelCopy()}>Cancel</button>
  </div>
{/if}

<style>
  .drop-target {
    position: fixed;
    z-index: 40;
    display: flex;
    box-sizing: border-box;
    align-items: center;
    justify-content: center;
    border: 2px solid var(--accent);
    /* Visible over a light colour scheme of the terminal as over a dark one. */
    background: color-mix(in srgb, var(--accent) 16%, transparent);
    pointer-events: none;
  }
  /* Out of the way of the names of a tree. */
  .corner {
    align-items: flex-start;
    justify-content: flex-end;
  }
  .copying {
    position: fixed;
    right: 12px;
    bottom: 12px;
    z-index: 40;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 6px 12px;
    background: var(--raised);
    border: 1px solid var(--line);
    border-radius: 6px;
  }
  .copying button {
    padding: 2px 8px;
    border: 1px solid var(--line);
    border-radius: 4px;
  }
  .refused {
    border: 2px dashed var(--dim);
    background: color-mix(in srgb, var(--dim) 14%, transparent);
  }
  span {
    padding: 2px 10px;
    border: 1px solid var(--line);
    border-radius: 5px;
    background: var(--raised);
    color: var(--bright);
    max-width: calc(100% - 8px);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .refused span {
    color: var(--calm);
  }
</style>

<!-- Its styles come with it into whichever window it is first drawn in: it is loaded late. -->
<svelte:options css="injected" />

<script module lang="ts">
  export type ImageProblem =
    | { kind: "broken" }
    | { kind: "pixels"; width: number; height: number }
    | { kind: "read"; message: string };

  /** Decoded, a pixel takes four bytes, however small the file: 400 MB at this. */
  export const PIXEL_LIMIT = 100_000_000;
</script>

<script lang="ts">
  // One picture, fitted into its place or at a size of the user's choice. It holds the bytes only
  // while it is on screen. Everything of the DOM is taken from the window it is in.
  import { flushSync, onDestroy, untrack, type Snippet } from "svelte";
  import { IMAGE_SETTLE_MS, type PictureLook } from "../lib/files/document";
  import { WheelZoom, type Zoom } from "../lib/terminal/zoom";

  let {
    look,
    version,
    shown,
    name,
    mime,
    load,
    size = null,
    bare = false,
    controls,
    failure,
    onkey,
  }: {
    /** Of the tab; another one means another picture. */
    look: PictureLook;
    /** Changes when what `load` gives has changed. */
    version: string;
    /** Off screen it lets go of the picture. */
    shown: boolean;
    name: string;
    mime: string;
    load: () => Promise<ArrayBuffer | string>;
    /** Of the file, in bytes. */
    size?: number | null;
    /** No line at the bottom under a failure. */
    bare?: boolean;
    controls: Snippet;
    failure: Snippet<[ImageProblem]>;
    onkey?: (event: KeyboardEvent) => void;
  } = $props();

  const STEP = 1.25;
  const MOST = 32;
  const LEAST = 0.05;

  let surface = $state<HTMLDivElement>();
  let frame = $state<HTMLDivElement>();
  let natural = $state.raw<{ width: number; height: number } | null>(null);
  let percent = $state(0);
  let problem = $state.raw<ImageProblem | null>(null);

  let picture: HTMLImageElement | null = null;
  let held: (() => void) | null = null;
  let loading: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let turn = 0;
  let of: PictureLook | null = null;
  const wheel = new WheelZoom();

  export function focus() {
    surface?.focus({ preventScroll: true });
  }

  function drop() {
    picture?.remove();
    picture = null;
    held?.();
    held = null;
    natural = null;
  }

  function release() {
    turn++;
    clearTimeout(timer);
    loading?.();
    loading = null;
    drop();
  }

  async function reload() {
    const mine = ++turn;
    clearTimeout(timer);
    const page = surface!.ownerDocument;
    const view = page.defaultView as Window & typeof globalThis;
    let revoke: (() => void) | null = null;
    try {
      const data = await load();
      if (mine !== turn) return;
      const blob = new view.Blob([data], { type: mime });
      const url = view.URL.createObjectURL(blob);
      revoke = loading = () => view.URL.revokeObjectURL(url);
      // Not in the page yet, so that its pixels are counted before any is painted.
      const next = page.createElement("img");
      next.alt = "";
      next.draggable = false;
      try {
        await new Promise((done, failed) => {
          next.onload = done;
          next.onerror = failed;
          next.src = url;
        });
        // An SVG may give no size of its own.
        const vector = mime === "image/svg+xml";
        const width = next.naturalWidth || (vector ? 300 : 0);
        const height = next.naturalHeight || (vector ? 150 : 0);
        if (mine !== turn) return;
        if (width * height > PIXEL_LIMIT) return fail({ kind: "pixels", width, height }, 0);
        if (!width || !height) return fail({ kind: "broken" }, IMAGE_SETTLE_MS);
        // The element draws what there is of a half file; a bitmap is made of a whole one only. No
        // `decode()` beside it: the engine would go on holding the memory of the picture.
        if (vector) await next.decode?.();
        else (await view.createImageBitmap?.(blob, { resizeWidth: 1, resizeHeight: 1 }))?.close();
        if (mine !== turn) return;
        drop();
        picture = next;
        held = revoke;
        revoke = loading = null;
        natural = { width, height };
        problem = null;
        flushSync();
        frame!.replaceChildren(next);
        layout();
        surface!.scrollLeft = look.x;
        surface!.scrollTop = look.y;
      } catch {
        if (mine === turn) fail({ kind: "broken" }, IMAGE_SETTLE_MS);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (mine === turn) fail({ kind: "read", message }, IMAGE_SETTLE_MS);
    } finally {
      // What did not come to be shown.
      revoke?.();
    }
  }

  /** A file that is half written may be whole in a moment: the picture there is stays until then. */
  function fail(found: ImageProblem, after: number) {
    const say = () => {
      drop();
      problem = found;
    };
    if (after) timer = setTimeout(say, after);
    else say();
  }

  $effect(() => {
    const next = look;
    void version;
    const on = shown;
    untrack(() => {
      if (!on || next !== of) {
        release();
        problem = null;
      }
      of = next;
      if (on) void reload();
    });
  });
  onDestroy(release);

  function fitted(): number {
    const { clientWidth, clientHeight } = surface!;
    if (!natural || !clientWidth || !clientHeight) return 1;
    return Math.min(1, clientWidth / natural.width, clientHeight / natural.height);
  }

  function layout() {
    if (!picture || !natural) return;
    // Measured without the scrollbars that the picture itself brought.
    picture.style.width = picture.style.height = "0px";
    const scale = look.zoom ?? fitted();
    const px = (side: number) => `${look.zoom === null ? Math.max(1, Math.floor(side * scale)) : side * scale}px`;
    picture.style.width = px(natural.width);
    picture.style.height = px(natural.height);
    percent = Math.round(scale * 100);
  }

  /** What is at `at` of the window stays there; without one, the middle. */
  function zoomTo(zoom: number | null, at?: { x: number; y: number }) {
    if (!picture) return;
    const box = surface!.getBoundingClientRect();
    const point = at ?? { x: box.left + surface!.clientWidth / 2, y: box.top + surface!.clientHeight / 2 };
    const before = picture.getBoundingClientRect();
    const share = (from: number, start: number, length: number) =>
      length ? Math.min(1, Math.max(0, (from - start) / length)) : 0.5;
    const u = share(point.x, before.left, before.width);
    const v = share(point.y, before.top, before.height);
    look.zoom = zoom;
    layout();
    const after = picture.getBoundingClientRect();
    surface!.scrollLeft += after.left + u * after.width - point.x;
    surface!.scrollTop += after.top + v * after.height - point.y;
    look.x = surface!.scrollLeft;
    look.y = surface!.scrollTop;
  }

  function step(way: Zoom, at?: { x: number; y: number }) {
    const now = look.zoom ?? fitted();
    const next = way === "in" ? now * STEP : now / STEP;
    zoomTo(Math.min(MOST, Math.max(Math.min(LEAST, now), next)), at);
  }

  const toggle = (at?: { x: number; y: number }) => zoomTo(look.zoom === null ? 1 : null, at);

  function click(event: MouseEvent) {
    const box = surface!.getBoundingClientRect();
    // Not on a scrollbar.
    const bar =
      !!surface!.clientWidth &&
      (event.clientX - box.left >= surface!.clientWidth || event.clientY - box.top >= surface!.clientHeight);
    if (event.button === 0 && !bar) toggle({ x: event.clientX, y: event.clientY });
  }

  function keydown(event: KeyboardEvent) {
    if (event.ctrlKey || event.altKey || event.metaKey) return onkey?.(event);
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      // A key still held from where the picture was opened.
      if (!event.repeat) toggle();
    } else if (event.key === "+" || event.key === "=" || event.key === "-") {
      event.preventDefault();
      step(event.key === "-" ? "out" : "in");
    }
  }

  /** Before the pane, which zooms the text of the terminals with it. */
  function onwheel(event: WheelEvent) {
    if (!event.ctrlKey) return;
    event.preventDefault();
    event.stopPropagation();
    const way = wheel.turn(event.deltaY);
    if (way && way !== "reset") step(way, { x: event.clientX, y: event.clientY });
  }

  function zoomWithWheel(element: HTMLElement) {
    element.addEventListener("wheel", onwheel, { passive: false });
    return () => element.removeEventListener("wheel", onwheel);
  }

  function listen(element: HTMLDivElement) {
    const view = element.ownerDocument.defaultView as Window & typeof globalThis;
    const resized = view.ResizeObserver && new view.ResizeObserver(() => look.zoom === null && layout());
    resized?.observe(element);
    const scrolled = () => {
      if (!picture) return;
      look.x = element.scrollLeft;
      look.y = element.scrollTop;
    };
    // The menu of the webview would offer to save the picture, among other things.
    const menu = (event: Event) => event.preventDefault();
    element.addEventListener("click", click);
    element.addEventListener("keydown", keydown);
    element.addEventListener("scroll", scrolled);
    element.addEventListener("contextmenu", menu);
    return () => {
      resized?.disconnect();
      element.removeEventListener("click", click);
      element.removeEventListener("keydown", keydown);
      element.removeEventListener("scroll", scrolled);
      element.removeEventListener("contextmenu", menu);
    };
  }

  const bytes = (n: number) =>
    n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
</script>

<div class="picture" {@attach zoomWithWheel}>
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div
    class="surface"
    data-image
    role="application"
    aria-label="Image {name}"
    tabindex="0"
    hidden={!!problem}
    bind:this={surface}
    {@attach listen}
  >
    <div class="frame" bind:this={frame}></div>
  </div>
  {#if problem}
    {@render failure(problem)}
  {/if}
  {#if !problem || !bare}
    <div class="line">
      {#if natural}
        <span>{natural.width} × {natural.height} px</span>
        {#if size !== null}<span>{bytes(size)}</span>{/if}
        <span>{percent}%</span>
      {/if}
      <span class="space"></span>
      {@render controls()}
    </div>
  {/if}
</div>

<style>
  .picture {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    background: var(--bg);
  }
  .surface {
    display: flex;
    flex: 1;
    min-height: 0;
    overflow: auto;
  }
  .surface[hidden] {
    display: none;
  }
  .surface:focus-visible {
    outline: 1px solid var(--accent);
    outline-offset: -1px;
  }
  /* A margin of its own centres it and still lets all of a large one be scrolled to. */
  .frame {
    flex: none;
    margin: auto;
    line-height: 0;
    background: repeating-conic-gradient(var(--line) 0 25%, var(--raised) 0 50%) 0 0 / 16px 16px;
  }
  .frame :global(img) {
    display: block;
    max-width: none;
  }
  .line {
    display: flex;
    flex: none;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px 14px;
    padding: 1px 10px;
    color: var(--dim);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    overflow: hidden;
    background: var(--panel);
    border-top: 1px solid var(--line);
  }
  .space {
    flex: 1;
  }
  /* The buttons stay whole in a pane narrower than one of them. */
  .line :global(div) {
    justify-content: flex-end;
    gap: 2px 4px;
    min-width: 0;
  }
  .line :global(button) {
    min-width: 0;
    white-space: normal;
  }
</style>

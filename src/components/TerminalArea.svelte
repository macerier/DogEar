<script lang="ts">
  // The panes of one window: its terminals, its editors, the headers, separators and drop zones.
  import type { Snippet } from "svelte";
  import { HEADER, type Box } from "../lib/panes/geometry";
  import type { PaneInfo } from "../lib/panes/header";
  import { nameOf } from "../lib/files/paths";
  import { clock } from "../lib/state/clock";
  import type { AppController } from "../lib/state/controller";
  import { tabsInPanes } from "../lib/state/paneArea";
  import { activeTab, profileOf, sharedSessions, titlesOf, twinText } from "../lib/state/snapshot";
  import type { Stage } from "../lib/state/stage";
  import { surfaceWith, windowOf } from "../lib/state/surface";
  import { conditions } from "../lib/state/status";
  import { schemeOf } from "../lib/terminal/appearance";
  import { WheelZoom } from "../lib/terminal/zoom";
  import BackgroundQuestion from "./BackgroundQuestion.svelte";
  import EditorPane from "./EditorPane.svelte";
  import { nextSlots, type Slot } from "./editorSlots";
  import { fileTooltip } from "./fileTab";
  import { headerItems, openActions } from "./actions";
  import { paneTarget } from "./acrossDrag";
  import { headerDrag } from "./paneDrag";
  import PaneDropZone from "./PaneDropZone.svelte";
  import PaneFrames from "./PaneFrames.svelte";

  let {
    app,
    stage = app.main,
    covered = false,
    empty,
    over,
  }: {
    app: AppController;
    /** The window it is in. */
    stage?: Stage;
    /** Something lies over the panes, which then take no input. */
    covered?: boolean;
    /** Shown in the place of what is not there, behind the editors. */
    empty?: Snippet;
    /** Over everything. */
    over?: Snippet;
  } = $props();
  const ui = $derived(app.state);
  const snapshot = $derived($ui.snapshot);
  const surface = $derived(stage.surface(snapshot));
  const tab = $derived(activeTab(surface));
  const ownerOf = (id: string) => snapshot?.projects.find((p) => p.tabs.some((t) => t.id === id));
  const scheme = $derived($ui.settings ? schemeOf($ui.settings, $ui.schemes) : undefined);
  /** The margins around the terminal belong to it. */
  const background = $derived(scheme?.background);

  const fontFamily = $derived($ui.settings?.fontFamily ?? "");
  const fontWeight = $derived($ui.settings?.fontWeight ?? "normal");
  const look = $derived(scheme && { scheme, fontFamily, fontSize: $ui.fontSize, fontWeight });

  const files = $derived(app.workspace.state);
  const rects = $derived(stage.rects);
  const paneDrop = $derived(stage.paneDrop);
  /** Null: one pane, without a header, that shows the active tab. */
  const panes = $derived(surface?.panes ?? null);
  const maximised = $derived(!!surface && !!$ui.maximised[surface.id]);

  const shownIds = $derived(tabsInPanes(surface));
  const fileIds = $derived(shownIds.filter((id) => surface!.tabs.find((t) => t.id === id)?.file));
  let slots: Slot[] = [];
  /** The spare one goes when its file is in another window: a text is in one editor at a time. */
  function here(id: string): boolean {
    const on = surfaceWith(snapshot, id);
    return !!$files.files[id] && (!on || windowOf(on.id) === stage.window);
  }
  const editors = $derived((slots = nextSlots(slots, fileIds, here)));
  const hidden = (id: string) => !fileIds.includes(id) || (maximised && !!panes && id !== tab?.id);
  // An editor out of sight behind a maximised pane keeps its box, so that its text does not move.
  const boxes = new Map<number, Box>();
  function boxOf({ key, tab: id }: Slot): Box | undefined {
    const own = $rects[id] ?? (fileIds.includes(id) ? boxes.get(key) : undefined);
    const box = own ?? (tab && $rects[tab.id]);
    if (box) boxes.set(key, box);
    return box;
  }

  let editorPanes = $state<Record<number, ReturnType<typeof EditorPane> | null>>({});
  // svelte-ignore state_referenced_locally
  stage.editorFocus = () => {
    const slot = editors.find((s) => s.tab === tab?.id);
    if (slot) editorPanes[slot.key]?.focus();
  };

  // What the headers say; read only when there are any.
  const profiles = $derived($ui.settings?.profiles ?? []);
  const titles = $derived(titlesOf(snapshot, surface?.tabs ?? [], profiles));
  const all = $derived(conditions(surface?.tabs ?? [], profiles, $ui, $clock));
  const shared = $derived(sharedSessions(snapshot, profiles));
  function infoOf(id: string): PaneInfo {
    const of = surface?.tabs.find((t) => t.id === id);
    if (!of) return { title: "" };
    const title = titles[id];
    if (of.file) {
      const info = $files.files[id];
      return { title, tooltip: fileTooltip(of.file, info), file: { name: nameOf(of.file.path), info } };
    }
    const { indicator, text, command, behind } = all[id];
    const twin = twinText(snapshot!, profiles, shared[id]);
    const runtime = $ui.runtime[id];
    const code =
      runtime?.status === "failed" ? "failed" : runtime?.status === "exited" ? `exit ${runtime.code}` : null;
    const profile = profileOf(profiles, of.profileId)?.name ?? "Shell";
    const tooltip = `${title} (${text}). Profile: ${profile}${twin ? `. ${twin}` : ""}`;
    return { title, tooltip, status: { indicator, text, command }, behind, twin, code };
  }

  function focusPane(id: string) {
    app.focusPane(id);
    app.focusTerminal(stage);
  }

  function headerMenu(id: string, event: MouseEvent) {
    const project = ownerOf(id);
    const of = project?.tabs.find((t) => t.id === id);
    if (!of) return;
    const view = { app, axis: "x" as const, stage, rename: (name: string) => void app.askRename(name) };
    openActions(event, headerItems(view, project!, of));
  }

  const wheel = new WheelZoom();
  function onwheel(event: WheelEvent) {
    const zoom = event.ctrlKey ? wheel.turn(event.deltaY) : null;
    if (zoom) app.zoom(zoom);
  }

  let size = $state.raw({ width: 0, height: 0 });
  function measure(element: HTMLElement) {
    // With its fractions: the window may be scaled.
    const read = () => {
      const { width, height } = element.getBoundingClientRect();
      const measured = { width, height };
      size = measured;
      app.setArea(measured, stage);
    };
    read();
    // Of the window it is in: that of another one tells of a change only when that one is drawn.
    const observer = new (element.ownerDocument.defaultView as typeof globalThis & Window).ResizeObserver(read);
    observer.observe(element);
    return () => observer.disconnect();
  }

  /** What a question leaves of a pane to its terminal, at least. */
  const TERMINAL_MIN = 60;
  /** The terminal of the pane begins where the question ends. */
  function roomFor(id: string) {
    return (element: HTMLElement) => {
      const read = () => app.setAsking(id, Math.ceil(element.getBoundingClientRect().height), stage);
      read();
      const observer = new (element.ownerDocument.defaultView as typeof globalThis & Window).ResizeObserver(read);
      observer.observe(element);
      return () => {
        observer.disconnect();
        app.setAsking(id, 0, stage);
      };
    };
  }

  /**
   * A press or the focus in a pane makes its tab the active one; both go on to what is there. So
   * does the focus in a header, where the shortcuts of the panes are taken too.
   */
  function followFocus(element: HTMLElement) {
    const elsewhere = (target: EventTarget | null) =>
      covered || !!(target as Element | null)?.closest(".frames");
    // Before the terminal or the editor hears of it.
    const onPress = (event: PointerEvent) => {
      if (!panes || elsewhere(event.target)) return;
      const { left, top } = element.getBoundingClientRect();
      const [x, y] = [event.clientX - left, event.clientY - top];
      const pressed = Object.entries($rects).find(
        ([, r]) => x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height,
      );
      if (pressed) app.focusPane(pressed[0]);
    };
    // By the element: the text field of a terminal lies where nobody sees it.
    const onFocus = (event: FocusEvent) => {
      const target = event.target as Element;
      if (!panes || covered) return;
      const header = target.closest<HTMLElement>("[data-pane-header]")?.dataset.paneHeader;
      const id = header ?? (elsewhere(target) ? undefined : target.closest<HTMLElement>("[data-tab]")?.dataset.tab);
      if (id) app.focusPane(id);
    };
    element.addEventListener("pointerdown", onPress, true);
    element.addEventListener("focusin", onFocus);
    return () => {
      element.removeEventListener("pointerdown", onPress, true);
      element.removeEventListener("focusin", onFocus);
    };
  }
</script>

<div
  class="area"
  data-drop-zone={panes ? undefined : "content"}
  data-pane-area
  style:--terminal-bg={background}
  {@attach measure}
  {@attach followFocus}
  {@attach headerDrag(paneTarget(app, stage))}
>
  <!-- The terminals are created inside it by the manager, not by this component. -->
  <div class="host" inert={covered} bind:this={stage.host}></div>
  {@render empty?.()}
  <!-- Over the terminals, which stay as they are behind it. -->
  {#if look}
    {#each editors as slot (slot.key)}
      {const off = $derived(hidden(slot.tab))}
      {const project = $derived(ownerOf(slot.tab))}
      {const box = $derived(boxOf(slot))}
      <div
        class={["editing", { off, split: panes }]}
        data-tab={slot.tab}
        inert={off || covered}
        style:left={box && `${box.x}px`}
        style:top={box && `${box.y}px`}
        style:width={box && `${box.width}px`}
        style:height={box && `${box.height}px`}
        {onwheel}
      >
        <EditorPane
          bind:this={editorPanes[slot.key]}
          workspace={app.workspace}
          tabId={slot.tab}
          {look}
          active={slot.tab === tab?.id}
          shown={!off}
          root={project && !project.missing ? project.path : null}
          copy={(text) => app.copyText(text)}
          openDefault={(path) => void app.openInDefaultApp(path)}
        />
      </div>
    {/each}
  {/if}
  {#if panes}
    {#each Object.entries($rects) as [id, r] (id)}
      {#if $ui.asked[id]}
        <div
          class="asking"
          inert={covered}
          style:left="{r.x}px"
          style:top="{r.y}px"
          style:width="{r.width}px"
          style:max-height="{Math.max(0, r.height - TERMINAL_MIN)}px"
          {@attach roomFor(id)}
        >
          <BackgroundQuestion {app} {stage} pane={id} />
        </div>
      {/if}
    {/each}
    <div inert={covered}>
      <PaneFrames
        {panes}
        {size}
        active={tab?.id ?? null}
        maximised={maximised ? (tab?.id ?? null) : null}
        info={infoOf}
        onfocus={focusPane}
        onmaximise={(id) => app.toggleMaximised(id)}
        onclose={(id) => void app.closePane(id)}
        onmenu={headerMenu}
        ondblclick={(id) => app.toggleMaximised(id)}
        onresize={(path, sizes) => app.dragPanes(path, sizes, stage)}
        onresizeend={(path, sizes) => app.resizePanes(path, sizes, stage)}
        onresizing={(on) => app.setResizing(on, stage)}
      />
    </div>
  {/if}
  {#if panes}
    <!-- What files dropped from outside are over: one pane each, header included. -->
    {#each Object.entries($rects) as [id, r] (id)}
      <div
        class="drop-pane"
        data-drop-zone="content"
        data-drop-tab={id}
        data-drop-head={HEADER}
        style:left="{r.x}px"
        style:top="{r.y - HEADER}px"
        style:width="{r.width}px"
        style:height="{r.height + HEADER}px"
      ></div>
    {/each}
  {/if}
  <PaneDropZone rect={$paneDrop} />
  {@render over?.()}
</div>

<style>
  .area {
    position: relative;
    flex: 1;
    min-width: 0;
    min-height: 0;
    background: var(--terminal-bg, var(--bg));
  }
  .host {
    position: absolute;
    /* Each terminal has its margin inside the rectangle of its pane. */
    inset: 0;
  }
  .host :global(.terminal) {
    width: 100%;
    height: 100%;
  }
  /* xterm.css paints the viewport black, which shows below the last row. */
  .host :global(.xterm .xterm-viewport) {
    /* xterm.js 6 scrolls with a bar of its own; the native one here is empty, and its arrow showed
       below the last row. */
    overflow: hidden;
    background-color: var(--terminal-bg, var(--bg));
  }
  .asking {
    position: absolute;
    overflow: auto;
    /* Its choices go below each other in a narrow pane. */
    container-type: inline-size;
  }
  .drop-pane {
    position: absolute;
    pointer-events: none;
  }
  .editing {
    position: absolute;
    inset: 0;
  }
  .editing.split {
    overflow: hidden;
  }
  .editing.off {
    visibility: hidden;
  }
</style>

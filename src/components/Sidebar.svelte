<script lang="ts">
  import { APP_VERSION } from "../lib/about";
  import { clock } from "../lib/state/clock";
  import {
    FILES_MAX,
    FILES_MIN,
    SIDEBAR_MAX,
    SIDEBAR_MIN,
    type AppController,
  } from "../lib/state/controller";
  import { sessionRows } from "../lib/state/sessions";
  import { countsOf, isDue } from "../lib/state/status";
  import FileTree from "./FileTree.svelte";
  import Marks from "./Marks.svelte";
  import { activeProject, activeTab } from "../lib/state/snapshot";
  import PastSessions from "./PastSessions.svelte";
  import Tree from "./Tree.svelte";

  let { app }: { app: AppController } = $props();
  const ui = $derived(app.state);
  const sessions = $derived(sessionRows($ui.snapshot, $ui.settings?.profiles ?? [], $ui, $clock));
  const counts = $derived(countsOf(sessions));
  /** What a click does: see `goToWaiting`. */
  const hint = $derived.by(() => {
    const due = sessions.filter(isDue);
    if ($ui.sessionsOpen || !due.length) return "All Claude sessions (Ctrl+Shift+A)";
    const one = due.length === 1 && due[0].id !== activeTab(activeProject($ui.snapshot))?.id;
    const first = one ? `Go to ${due[0].name} in ${due[0].project}` : "Show the sessions that wait for you";
    return `${first}\nAll Claude sessions: Ctrl+Shift+A`;
  });

  const project = $derived(activeProject($ui.snapshot));

  function drag(event: PointerEvent, move: (e: PointerEvent) => void) {
    event.preventDefault();
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      app.focusTerminal();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
  }

  const resize = (event: PointerEvent) => drag(event, (e) => app.resizeSidebar(e.clientX));

  let panel = $state<HTMLElement>();
  /** From the height on screen, which a small window makes less than the one asked for. */
  function resizeFiles(event: PointerEvent) {
    const from = panel!.offsetHeight + event.clientY;
    drag(event, (e) => app.resizeFiles(from - e.clientY));
  }
</script>

<nav class="sidebar" style:width="{$ui.sidebarWidth}px" aria-label="Projects">
  <button
    class="sessions"
    aria-pressed={$ui.sessionsOpen}
    aria-keyshortcuts="Control+Shift+A"
    title={hint}
    onclick={() => void app.goToWaiting()}
  >
    <span class="word">Sessions</span>
    <Marks {counts} numbered />
  </button>
  <div class="head">
    <h2>Projects</h2>
    <button
      class="gear"
      aria-label="Settings"
      aria-haspopup="dialog"
      title="Settings"
      onclick={() => app.openSettings()}>⚙</button
    >
  </div>
  <Tree {app} />
  <button class="add" onclick={() => void app.addProject()}>+ Add project</button>
  {#if project && !project.missing}
    <div
      class={["files-panel", { open: $ui.filesOpen }]}
      style:flex-basis={$ui.filesOpen ? `${$ui.filesHeight}px` : undefined}
      bind:this={panel}
    >
      {#if $ui.filesOpen}
        <div
          class="grip"
          role="slider"
          tabindex="0"
          aria-label="Height of the file tree"
          aria-orientation="vertical"
          aria-valuemin={FILES_MIN}
          aria-valuemax={FILES_MAX}
          aria-valuenow={$ui.filesHeight}
          onpointerdown={resizeFiles}
          onkeydown={(e) => {
            const step = e.key === "ArrowUp" ? 16 : e.key === "ArrowDown" ? -16 : 0;
            if (step) {
              e.preventDefault();
              app.resizeFiles($ui.filesHeight + step);
            }
          }}
        ></div>
      {/if}
      <FileTree
        tree={app.tree}
        collapsed={!$ui.filesOpen}
        ontogglecollapsed={() => app.toggleFiles()}
        onopen={(path) => void app.openFile(path)}
        confirmDelete={(path, kind) => app.confirmDelete(path, kind)}
        copy={(text) => app.copyText(text)}
        onterminal={(dir) => void app.openTerminalAt(dir)}
        onrenamed={(from, to) => void app.renamed(from, to)}
        ondeleted={(path) => app.removed(path)}
        onfind={() => app.openQuickOpen()}
        ondragout={(path) => app.dragOut([path], "tree")}
        findKey={$ui.settings?.ctrlPOpensFiles === false ? "Ctrl+Shift+P" : "Ctrl+P"}
      />
    </div>
  {/if}
  <PastSessions {app} />
  <!-- Reserved for the git status and Pull / Push. -->
  <section class="git" aria-label="Git" hidden></section>
  <button
    class="version"
    aria-label="v{APP_VERSION}, about DogEar"
    aria-haspopup="dialog"
    title="About DogEar"
    onclick={() => app.openSettings("about")}>v{APP_VERSION}</button
  >
  <div
    class="resize"
    role="slider"
    tabindex="0"
    aria-label="Sidebar width"
    aria-orientation="horizontal"
    aria-valuemin={SIDEBAR_MIN}
    aria-valuemax={SIDEBAR_MAX}
    aria-valuenow={$ui.sidebarWidth}
    onpointerdown={resize}
    onkeydown={(e) => {
      const step = e.key === "ArrowLeft" ? -16 : e.key === "ArrowRight" ? 16 : 0;
      if (step) {
        e.preventDefault();
        app.resizeSidebar($ui.sidebarWidth + step);
      }
    }}
  ></div>
</nav>

<style>
  .sidebar {
    position: relative;
    display: flex;
    flex: none;
    flex-direction: column;
    /* However wide it was left, a terminal stays beside it. */
    max-width: calc(100vw - 260px);
    background: var(--panel);
    border-right: 1px solid var(--line);
  }
  .sessions {
    display: flex;
    flex: none;
    align-items: center;
    gap: 8px;
    /* Level with the tab bar and its line. */
    height: 33px;
    padding: 0 8px 0 12px;
    border-bottom: 1px solid var(--line);
    font-weight: 600;
    text-align: left;
  }
  .sessions:hover {
    background: var(--hover);
  }
  .sessions[aria-pressed="true"] {
    background: var(--selected);
  }
  .word {
    flex: 1;
  }
  .head {
    display: flex;
    flex: none;
    align-items: center;
    justify-content: space-between;
    padding-right: 4px;
  }
  .gear {
    width: 22px;
    color: var(--dim);
    font-size: 14px;
  }
  .gear:hover {
    color: var(--text);
  }
  h2 {
    margin: 0;
    padding: 10px 12px 6px;
    color: var(--dim);
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }
  .add {
    flex: none;
    margin: 4px 8px 8px;
    padding: 4px 12px;
    color: var(--dim);
    text-align: left;
  }
  .add:hover {
    color: var(--text);
  }
  .version {
    flex: none;
    align-self: flex-start;
    margin: auto 8px 4px;
    padding: 0 4px;
    color: var(--dim);
    font-size: 11px;
  }
  .version:hover {
    color: var(--text);
  }
  /* A long list of tabs keeps a few rows however much is open below it. */
  .sidebar > :global(.tree) {
    min-height: 90px;
  }
  .files-panel {
    position: relative;
    flex: none;
    /* At the bottom, so that dragging its top edge moves that edge. */
    margin-top: auto;
  }
  .files-panel.open {
    flex: 0 1 auto;
    /* All that fits beside the rest in the smallest window. */
    min-height: 90px;
  }
  /* With the files at the bottom, what is below them stays with them. */
  .files-panel ~ .version {
    margin-top: 0;
  }
  .sidebar > :global(.past.open) {
    min-height: 96px;
  }
  .sidebar:has(> .files-panel.open) > :global(.past.open) {
    flex: 0 1 35%;
  }
  .grip {
    position: absolute;
    top: -3px;
    left: 0;
    z-index: 4;
    width: 100%;
    height: 6px;
    cursor: row-resize;
  }
  .grip:hover,
  .grip:focus-visible {
    background: var(--accent);
    opacity: 0.6;
  }
  .resize {
    position: absolute;
    top: 0;
    right: -3px;
    z-index: 5;
    width: 6px;
    height: 100%;
    cursor: col-resize;
  }
  .resize:hover,
  .resize:focus-visible {
    background: var(--accent);
    opacity: 0.6;
  }
</style>

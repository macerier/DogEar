<script lang="ts">
  import { onMount } from "svelte";
  import Dialogs from "./components/Dialogs.svelte";
  import FileDrop from "./components/FileDrop.svelte";
  import Legend from "./components/Legend.svelte";
  import MainArea from "./components/MainArea.svelte";
  import Menu from "./components/Menu.svelte";
  import BackgroundQuestion from "./components/BackgroundQuestion.svelte";
  import Notices from "./components/Notices.svelte";
  import QuickOpen from "./components/QuickOpen.svelte";
  import SettingsView from "./components/SettingsView.svelte";
  import Sidebar from "./components/Sidebar.svelte";
  import TabBar from "./components/TabBar.svelte";
  import type { Backend } from "./lib/contract";
  import type { FilesBackend } from "./lib/files/contract";
  import { AppController } from "./lib/state/controller";
  import { MAIN } from "./lib/state/surface";
  import { listenOn } from "./lib/state/windowInput";
  import { createXtermView } from "./lib/terminal/xtermView";
  import { goToPlace } from "./lib/state/quickPlaces";

  let { backend, files }: { backend: Backend; files: FilesBackend } = $props();

  // svelte-ignore state_referenced_locally
  const app = new AppController(
    backend,
    (_, events, size, env) => createXtermView(events, size, env),
    // svelte-ignore state_referenced_locally
    files,
  );
  // Loaded with the first window.
  app.openWindow = async (...asked) =>
    (await import("./components/workWindow")).openWorkWindow({ app, backend, files }, ...asked);
  const ui = app.state;
  $effect(() => {
    document.body.inert = !!$ui.dialog && $ui.dialogIn !== MAIN;
  });

  onMount(() => {
    const stop = listenOn(window, app, app.main);
    void app.boot();
    if (import.meta.env.MODE === "e2e") Object.assign(window, { __dogear: app });

    return stop;
  });
</script>

<div class="layout">
  <Sidebar {app} />
  <main>
    <TabBar {app} />
    <Notices {app} />
    <BackgroundQuestion {app} />
    <MainArea {app} />
  </main>
</div>
<Menu {app} />
{#if $ui.quickOpen?.window === MAIN}
  <QuickOpen
    {files}
    root={$ui.quickOpen.root}
    recent={$ui.quickOpen.recent}
    snapshot={$ui.snapshot}
    profiles={$ui.settings?.profiles}
    projectId={$ui.quickOpen.projectId}
    ongo={(place) => void goToPlace(app, place)}
    onopen={({ path, line, column }) =>
      void app.openFile(path, { line: line ?? undefined, column: column ?? undefined })}
    onclose={() => app.closeQuickOpen()}
  />
{/if}
{#if $ui.settingsOpen}<SettingsView {app} />{/if}
{#if $ui.legendOpen}<Legend {app} />{/if}
{#if $ui.dialogIn === MAIN}<Dialogs {app} />{/if}
<FileDrop {app} />

<style>
  :global(:root) {
    --bg: #101114;
    --panel: #17181d;
    --raised: #202229;
    --hover: #262933;
    --line: #2a2c35;
    --text: #d6d7db;
    --dim: #8b8e99;
    --accent: #4d7cd6;
    --ok: #5fae7a;
    --warn: #d3a04b;
    --error: #d96a6a;
    /* The tab on screen, the names of what waits for the user, and the names of the rest. */
    --selected: #2b3346;
    --bright: #f4f5f7;
    --calm: #b4b6bd;
    /* Session states; each has a shape of its own too. */
    --working: #6c95e0;
    --waiting: #e8b04a;
    --attention: #ff7d4d;
  }
  :global(html, body, #app) {
    height: 100%;
    margin: 0;
    overflow: hidden;
    background: var(--bg);
    color: var(--text);
    font: 13px/1.4 "Segoe UI", system-ui, sans-serif;
  }
  :global(button) {
    padding: 0;
    color: inherit;
    background: none;
    border: 0;
    font: inherit;
    cursor: pointer;
    user-select: none;
  }
  :global(button:disabled) {
    opacity: 0.4;
    cursor: default;
  }
  :global(:focus-visible) {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  :global(body.dragging-item, body.dragging-item *) {
    cursor: grabbing;
  }
  :global(body.dragging-item[data-drag="none"], body.dragging-item[data-drag="none"] *) {
    cursor: no-drop;
  }
  :global(.drag-note) {
    position: fixed;
    z-index: 60;
    padding: 2px 10px;
    border: 1px solid var(--line);
    border-radius: 5px;
    background: var(--raised);
    color: var(--bright);
    white-space: nowrap;
    pointer-events: none;
  }
  :global(.drop-line) {
    position: fixed;
    z-index: 40;
    /* Stands out over every group colour. */
    background: var(--bright);
    border-radius: 1px;
    box-shadow: 0 0 0 1px var(--accent);
    pointer-events: none;
  }
  :global(.drop-line.y) {
    height: 2px;
  }
  :global(.drop-line.x) {
    width: 2px;
  }
  .layout {
    display: flex;
    height: 100%;
  }
  main {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-width: 0;
  }
</style>

<script lang="ts">
  import { onMount } from "svelte";
  import Dialogs from "./components/Dialogs.svelte";
  import FileDrop from "./components/FileDrop.svelte";
  import Menu from "./components/Menu.svelte";
  import BackgroundQuestion from "./components/BackgroundQuestion.svelte";
  import Notices from "./components/Notices.svelte";
  import QuickOpen from "./components/QuickOpen.svelte";
  import SettingsView from "./components/SettingsView.svelte";
  import Sidebar from "./components/Sidebar.svelte";
  import TabBar from "./components/TabBar.svelte";
  import TerminalArea from "./components/TerminalArea.svelte";
  import type { Backend } from "./lib/contract";
  import type { FilesBackend } from "./lib/files/contract";
  import { AppController } from "./lib/state/controller";
  import { focusOf, handleKey, handleKeyAfter, handleMouseUp } from "./lib/state/keyboard";
  import { createXtermView } from "./lib/terminal/xtermView";

  let { backend, files }: { backend: Backend; files: FilesBackend } = $props();
  let host = $state<HTMLElement>();

  // svelte-ignore state_referenced_locally
  const app = new AppController(
    backend,
    (_, events, size, env) =>
      // Not a spread, which would read the settings once and keep them.
      createXtermView(events, size, Object.assign(env, { host: host! })),
    // svelte-ignore state_referenced_locally
    files,
  );
  const ui = app.state;

  onMount(() => {
    const onKey = (event: KeyboardEvent) =>
      handleKey(event, app, (text) => {
        navigator.clipboard.writeText(text).catch((e) => app.notify(`Could not copy: ${e}`));
      });
    const onWheel = (event: WheelEvent) => event.ctrlKey && event.preventDefault(); // zoom
    // The webview's own menu offers reload and print; terminals and inputs keep it for paste.
    const onMenu = (event: MouseEvent) => {
      if (focusOf(event.target) === "other") event.preventDefault();
    };
    // Only the mouse: keyboard users keep the focus where Tab took them.
    const onMouseUp = (event: MouseEvent) => handleMouseUp(event.target, app);
    // Of the window itself: what was seen depends on it.
    const onFocus = () => app.setFocused(true);
    const onBlur = () => app.setFocused(false);
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    app.setFocused(document.hasFocus());
    window.addEventListener("mouseup", onMouseUp, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keydown", handleKeyAfter);
    window.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("contextmenu", onMenu);

    void app.boot();
    if (import.meta.env.MODE === "e2e") Object.assign(window, { __dogear: app });

    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keydown", handleKeyAfter);
      window.removeEventListener("mouseup", onMouseUp, true);
      window.removeEventListener("wheel", onWheel);
      window.removeEventListener("contextmenu", onMenu);
    };
  });
</script>

<div class="layout">
  <Sidebar {app} />
  <main>
    <TabBar {app} />
    <Notices {app} />
    <BackgroundQuestion {app} />
    <TerminalArea {app} bind:host />
  </main>
</div>
<Menu {app} />
{#if $ui.quickOpen}
  <QuickOpen
    {files}
    root={$ui.quickOpen.root}
    recent={$ui.quickOpen.recent}
    onopen={({ path, line, column }) =>
      void app.openFile(path, { line: line ?? undefined, column: column ?? undefined })}
    onclose={() => app.closeQuickOpen()}
  />
{/if}
{#if $ui.settingsOpen}<SettingsView {app} />{/if}
<Dialogs {app} />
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

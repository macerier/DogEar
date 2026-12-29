<script lang="ts">
  import type { AppController } from "../lib/state/controller";
  import { activeProject, activeTab } from "../lib/state/snapshot";
  import { schemeOf } from "../lib/terminal/appearance";
  import { WheelZoom } from "../lib/terminal/zoom";
  import EditorPane from "./EditorPane.svelte";
  import SessionsView from "./SessionsView.svelte";

  // The terminals are created inside `host` by the manager, not by this component.
  let { app, host = $bindable() }: { app: AppController; host?: HTMLElement } = $props();
  const ui = $derived(app.state);
  const snapshot = $derived($ui.snapshot);
  const project = $derived(activeProject(snapshot));
  const tab = $derived(activeTab(project));
  const scheme = $derived($ui.settings ? schemeOf($ui.settings, $ui.schemes) : undefined);
  /** The margins around the terminal belong to it. */
  const background = $derived(scheme?.background);

  const fontFamily = $derived($ui.settings?.fontFamily ?? "");
  const fontWeight = $derived($ui.settings?.fontWeight ?? "normal");
  const look = $derived(scheme && { scheme, fontFamily, fontSize: $ui.fontSize, fontWeight });

  const files = $derived(app.workspace.state);
  const fileTab = $derived(tab?.file ? tab.id : null);
  // The editor stays, out of sight, while a terminal is shown: it keeps its scroll.
  let last = $state<string | null>(null);
  $effect(() => {
    if (fileTab) last = fileTab;
  });
  const editing = $derived(fileTab ?? (last && $files.files[last] ? last : null));

  let pane = $state<ReturnType<typeof EditorPane>>();
  // svelte-ignore state_referenced_locally
  app.editorFocus = () => pane?.focus();

  const wheel = new WheelZoom();
  function onwheel(event: WheelEvent) {
    const zoom = event.ctrlKey ? wheel.turn(event.deltaY) : null;
    if (zoom) app.zoom(zoom);
  }

  function fitOnResize(element: HTMLElement) {
    const observer = new ResizeObserver(() => app.resized());
    observer.observe(element);
    return () => observer.disconnect();
  }
</script>

<div class="area" data-drop-zone="content" style:--terminal-bg={background}>
  <div class="host" inert={$ui.sessionsOpen} bind:this={host} {@attach fitOnResize}></div>
  {#if snapshot && !project}
    <div class="empty">
      <p>No projects yet.</p>
      <button class="primary" onclick={() => void app.addProject()}>Add a project folder</button>
    </div>
  {:else if project?.missing && !(tab && $ui.runtime[tab.id])}
    <div class="empty">
      <p>The folder of this project was not found.</p>
      <code>{project.path}</code>
      <div>
        <button class="primary" onclick={() => void app.activateProject(project.id)}>Check again</button>
        <button onclick={() => void app.removeProject(project.id)}>Remove project</button>
      </div>
    </div>
  {:else if project && !tab}
    <div class="empty">
      <p>No terminals in {project.name}.</p>
      <button class="primary" onclick={() => void app.newTab()}>New terminal</button>
    </div>
  {/if}
  <!-- Over the terminals, which stay as they are behind it. -->
  {#if editing && look}
    <div class={["editing", { off: !fileTab }]} inert={!fileTab || $ui.sessionsOpen} {onwheel}>
      <EditorPane
        bind:this={pane}
        workspace={app.workspace}
        tabId={editing}
        {look}
        root={project && !project.missing ? project.path : null}
        copy={(text) => app.copyText(text)}
      />
    </div>
  {/if}
  <!-- Over the terminals, which keep their size and go on. -->
  {#if $ui.sessionsOpen}<SessionsView {app} />{/if}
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
    inset: 6px 0 0 8px;
  }
  .host :global(.terminal) {
    width: 100%;
    height: 100%;
  }
  /* xterm.css paints the viewport black, which shows below the last row. */
  .host :global(.xterm .xterm-viewport) {
    background-color: var(--terminal-bg, var(--bg));
  }
  .editing {
    position: absolute;
    inset: 0;
  }
  .editing.off {
    visibility: hidden;
  }
  .empty {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 10px;
    background: var(--bg);
    color: var(--dim);
  }
  .empty button {
    padding: 5px 12px;
    border: 1px solid var(--line);
    border-radius: 5px;
    color: var(--text);
  }
  .empty .primary {
    background: var(--raised);
  }
</style>

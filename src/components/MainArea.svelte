<script lang="ts">
  // The panes of the main window, with what only that one has: what it says with nothing to show,
  // and the Sessions view over them.
  import type { AppController } from "../lib/state/controller";
  import { activeProject, activeTab } from "../lib/state/snapshot";
  import SessionsView from "./SessionsView.svelte";
  import TerminalArea from "./TerminalArea.svelte";

  let { app }: { app: AppController } = $props();
  const ui = $derived(app.state);
  const snapshot = $derived($ui.snapshot);
  const project = $derived(activeProject(snapshot));
  const tab = $derived(activeTab(project));
  const rects = $derived(app.main.rects);
  const panes = $derived(project?.panes ?? null);

  /** Terminal tabs in panes of a project whose folder is gone, with nothing to show. */
  const stranded = $derived(
    project?.missing && panes
      ? project.tabs.filter((t) => $rects[t.id] && !t.file && !$ui.runtime[t.id]).map((t) => t.id)
      : [],
  );
</script>

{#snippet folderGone(path: string, id: string)}
  <p>The folder of this project was not found.</p>
  <code>{path}</code>
  <div>
    <button class="primary" onclick={() => void app.activateProject(id)}>Check again</button>
    <button onclick={() => void app.removeProject(id)}>Remove project</button>
  </div>
{/snippet}

{#snippet empty()}
  {#if snapshot && !project}
    <div class="empty">
      <p>No projects yet.</p>
      <button class="primary" onclick={() => void app.addProject()}>Add a project folder</button>
    </div>
  {:else if project?.missing && !panes && !(tab && $ui.runtime[tab.id])}
    <div class="empty">{@render folderGone(project.path, project.id)}</div>
  {:else if project?.tabs.length && !tab}
    <div class="empty">
      <p>The tabs of this project are in other windows.</p>
      <button class="primary" onclick={() => void app.bringTabsBack(project.id)}>Bring them back</button>
    </div>
  {:else if project && !tab}
    <div class="empty">
      <p>No terminals in {project.name}.</p>
      <button class="primary" onclick={() => void app.newTab()}>New terminal</button>
    </div>
  {/if}
  {#each stranded as id (id)}
    {const box = $derived($rects[id])}
    <div
      class="empty"
      style:left="{box.x}px"
      style:top="{box.y}px"
      style:width="{box.width}px"
      style:height="{box.height}px"
    >
      {@render folderGone(project!.path, project!.id)}
    </div>
  {/each}
{/snippet}

{#snippet over()}
  <!-- Over the terminals, which keep their size and go on. -->
  {#if $ui.sessionsOpen}<SessionsView {app} />{/if}
{/snippet}

<TerminalArea {app} covered={$ui.sessionsOpen} {empty} {over} />

<style>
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

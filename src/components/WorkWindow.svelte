<script lang="ts">
  // What a secondary window shows: the bar with its tabs, and the panes. No sidebar, no settings.
  import type { FilesBackend } from "../lib/files/contract";
  import type { AppController } from "../lib/state/controller";
  import { activeTab, titlesOf } from "../lib/state/snapshot";
  import type { Stage } from "../lib/state/stage";
  import BackgroundQuestion from "./BackgroundQuestion.svelte";
  import Dialogs from "./Dialogs.svelte";
  import FileDrop from "./FileDrop.svelte";
  import Menu from "./Menu.svelte";
  import QuickOpen from "./QuickOpen.svelte";
  import TabBar from "./TabBar.svelte";
  import TerminalArea from "./TerminalArea.svelte";
  import { goToPlace } from "../lib/state/quickPlaces";

  let { app, stage, files, page }: { app: AppController; stage: Stage; files: FilesBackend; page: Document } =
    $props();
  const ui = $derived(app.state);
  const surface = $derived(stage.surface($ui.snapshot));
  const tab = $derived(activeTab(surface));
  const rects = $derived(stage.rects);

  const title = $derived(tab && titlesOf($ui.snapshot, [tab], $ui.settings?.profiles ?? [])[tab.id]);
  $effect(() => {
    if (title) app.nameWindow(stage, title);
  });
  $effect(() => {
    page.body.inert = !!$ui.dialog && $ui.dialogIn !== stage.window;
  });

  /** Terminals in panes that were not started, their project's folder being gone. */
  const stranded = $derived(
    (surface?.tabs ?? []).flatMap((t) => {
      const project = $ui.snapshot!.projects.find((p) => p.tabs.some((own) => own.id === t.id));
      const box = $rects[t.id];
      return box && !t.file && project?.missing && !$ui.runtime[t.id] ? [{ id: t.id, box, path: project.path }] : [];
    }),
  );
</script>

{#snippet empty()}
  {#each stranded as { id, box, path } (id)}
    <div
      class="stranded"
      style:left="{box.x}px"
      style:top="{box.y}px"
      style:width="{box.width}px"
      style:height="{box.height}px"
    >
      <p>The folder of this project was not found.</p>
      <code>{path}</code>
    </div>
  {/each}
{/snippet}

<main class="window">
  <TabBar {app} {stage} />
  <BackgroundQuestion {app} {stage} />
  <TerminalArea {app} {stage} {empty} />
</main>
<FileDrop {app} {stage} />
<Menu {app} {page} />
{#if $ui.quickOpen?.window === stage.window}
  <QuickOpen
    {files}
    {page}
    root={$ui.quickOpen.root}
    recent={$ui.quickOpen.recent}
    snapshot={$ui.snapshot}
    profiles={$ui.settings?.profiles}
    ongo={(place) => void goToPlace(app, place)}
    onopen={({ path, line, column }) =>
      void app.openFile(path, { line: line ?? undefined, column: column ?? undefined }, undefined, stage)}
    onclose={() => app.closeQuickOpen()}
  />
{/if}
{#if $ui.dialogIn === stage.window}<Dialogs {app} />{/if}

<style>
  .window {
    display: flex;
    flex-direction: column;
    height: 100%;
  }
  .stranded {
    position: absolute;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    background: var(--bg);
    color: var(--dim);
  }
</style>

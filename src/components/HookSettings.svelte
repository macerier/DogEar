<script lang="ts">
  import { tick } from "svelte";
  import type { AppController } from "../lib/state/controller";
  import { describeHook, withContext } from "../lib/state/hookPanel";
  import { freshKeysOnly } from "./dialogKeys";

  let { app }: { app: AppController } = $props();
  // svelte-ignore state_referenced_locally
  const panel = app.hookPanel();
  const hook = panel.state;
  void panel.refresh();

  const about = $derived($hook.status && describeHook($hook.status));
  const changes = $derived($hook.preview ? withContext($hook.preview.lines, 3) : []);
  let section = $state<HTMLElement>();

  const signs = { same: " ", add: "+", remove: "-" };
  const spoken = { same: "", add: "Added:", remove: "Removed:" };

  /** The button that was pressed is gone once the work is done; keep the keyboard in this part. */
  async function then(work: Promise<void>) {
    await work;
    await tick();
    // Not away from where the user has gone meanwhile.
    if (document.activeElement && document.activeElement !== document.body) return;
    (section?.querySelector<HTMLElement>("[data-next]") ?? section)?.focus();
  }
</script>

<section aria-labelledby="hook-title" tabindex="-1" bind:this={section}>
  <h2 id="hook-title">Track sessions started by hand</h2>
  <p>
    Claude tabs are followed without any setup. This is for Claude started by hand in a Claude tab, for
    example after /exit, and for a launcher that does not pass its arguments on. It adds a hook to Claude
    Code's settings.
  </p>
  <p class="dim">
    A Shell tab comes back as a shell after a restart; its Claude session is listed under Past sessions.
  </p>

  <div role="status">
    {#if $hook.status && about}
      <p><strong>{about.text}</strong></p>
      {#if about.warning}<p class="warning">{about.warning}</p>{/if}
      {#if !$hook.preview}<p class="dim">{$hook.status.settingsPath}</p>{/if}
      {#if $hook.status.detail}<p class="dim">{$hook.status.detail}</p>{/if}
    {:else if $hook.busy}
      <p class="dim">Checking the hook...</p>
    {/if}
    {#if $hook.applied}
      <p>
        {$hook.applied.action === "install"
          ? "Done. Sessions typed by hand from now on are recorded."
          : "The hook was removed."}
        {#if $hook.applied.backupPath}
          <span class="dim">Backup of the previous file: {$hook.applied.backupPath}</span>
        {/if}
      </p>
    {/if}
  </div>
  {#if $hook.error}<p class="error" role="alert">{$hook.error}</p>{/if}

  {#if $hook.preview}
    {const preview = $derived($hook.preview)}
    <p>
      {#if preview.creates}
        This file does not exist yet and will be created:
      {:else if changes.length}
        A backup of the file is made, then it is changed as shown:
      {:else}
        The lines of this file stay as they are; only the hook program is brought up to date:
      {/if}
      <span class="dim">{preview.settingsPath}</span>
    </p>
    {#if changes.length}
      <!-- svelte-ignore a11y_no_noninteractive_tabindex: it scrolls, so it must be reachable. -->
      <div class="diff" role="group" aria-label="Changes to the file" tabindex="0">
        {#each changes as line}
          {#if line}
            <div class={line.kind}>
              <span aria-hidden="true">{signs[line.kind]} </span><span class="spoken">{spoken[line.kind]} </span
              >{line.text}
            </div>
          {:else}
            <div class="gap">...</div>
          {/if}
        {/each}
      </div>
    {/if}
    <!-- Enter confirms what was just asked for, but not a press that asked for the preview. -->
    <div class="actions confirm" {@attach freshKeysOnly}>
      <button data-next class="primary" disabled={$hook.busy} onclick={() => void then(panel.confirm())}>
        Confirm {preview.action === "install" ? "installation" : "removal"}
      </button>
      <button disabled={$hook.busy} onclick={() => void then(Promise.resolve(panel.cancel()))}>
        Cancel
      </button>
    </div>
  {:else if $hook.stale}
    {const stale = $derived($hook.stale)}
    <p class="warning">The file changed since the preview. Nothing was written.</p>
    <div class="actions">
      <button data-next disabled={$hook.busy} onclick={() => void then(panel.preview(stale))}>
        Show a new preview
      </button>
    </div>
  {:else if about}
    <div class="actions">
      {#each about.actions as [action, label] (action)}
        <button data-next disabled={$hook.busy} onclick={() => void then(panel.preview(action))}>
          {label}
        </button>
      {/each}
      <button disabled={$hook.busy} onclick={() => void then(panel.load())}>Check again</button>
    </div>
  {:else if !$hook.busy}
    <div class="actions">
      <button data-next onclick={() => void then(panel.load())}>Check again</button>
    </div>
  {/if}
</section>

<style>
  section:focus {
    outline: none;
  }
  /* The focus is put there after a click, where `:focus-visible` does not show. */
  .confirm button:focus {
    outline: 2px solid var(--bright);
    outline-offset: 2px;
  }
  .diff {
    max-height: 260px;
    padding: 6px 0;
    overflow: auto;
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: 5px;
    font: 12px/1.5 "Cascadia Mono", Consolas, monospace;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .diff div {
    padding: 0 8px 0 24px;
    text-indent: -16px;
  }
  .add {
    color: var(--ok);
    background: #5fae7a1f;
  }
  .remove {
    color: var(--error);
    background: #d96a6a1f;
  }
  .gap {
    color: var(--dim);
  }
  .spoken {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
</style>

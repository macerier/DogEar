<script lang="ts">
  import type { AppController } from "../lib/state/controller";

  let { app }: { app: AppController } = $props();
  const ui = $derived(app.state);
</script>

<!-- A strip above the terminal, so that nothing ever covers the prompt. -->
<div class="notices" role="status">
  {#each $ui.notices as notice (notice.id)}
    <div class="notice" data-code={notice.code}>
      <span>
        {notice.message}
        {#if notice.detail}<small>{notice.detail}</small>{/if}
      </span>
      {#if notice.offersSettings}
        <button class="action" onclick={() => app.openSettings()}>Open Settings</button>
      {/if}
      {#if notice.link}
        <button class="action" onclick={() => notice.link && void app.openUrl(notice.link.url)}>{notice.link.label}</button>
      {/if}
      {#if !notice.persistent}
        <button
          aria-label="Dismiss"
          onclick={() => {
            app.dismissNotice(notice.id);
            app.focusTerminal();
          }}>×</button
        >
      {/if}
    </div>
  {/each}
</div>

<style>
  .notices {
    display: flex;
    flex: none;
    flex-direction: column;
    max-height: 30%;
    overflow: auto;
  }
  .notice {
    display: flex;
    flex: none;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
    padding: 4px 8px 4px 12px;
    background: var(--raised);
    border-bottom: 1px solid var(--line);
    border-left: 3px solid var(--warn);
    overflow-wrap: anywhere;
  }
  /* News, not a problem. */
  .notice[data-code="whats_new"] {
    border-left-color: var(--accent);
  }
  span {
    flex: 1;
  }
  .action {
    width: auto;
    padding: 0 8px;
    border: 1px solid var(--line);
    border-radius: 4px;
  }
  small {
    margin-left: 6px;
    color: var(--dim);
  }
  button {
    width: 20px;
    flex: none;
  }
</style>

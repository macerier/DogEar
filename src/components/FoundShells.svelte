<script lang="ts">
  import type { FoundShell, Profile } from "../lib/contract";

  // The shells of this machine; the ticked ones become profiles.
  let {
    found,
    busy,
    add,
    close,
  }: {
    found: FoundShell[];
    busy: boolean;
    add: (profiles: Profile[]) => void;
    close: () => void;
  } = $props();

  let ticked = $state<string[]>([]);
  const chosen = $derived(found.filter((one) => ticked.includes(one.profile.id)).map((one) => one.profile));

  /** Escape closes this list and leaves Settings open. */
  function keys(event: KeyboardEvent) {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    close();
  }

  const start = (box: HTMLElement) => (box.querySelector<HTMLElement>("input:enabled") ?? box.querySelector("button"))?.focus();
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div class="found" role="group" aria-label="Shells on this machine" onkeydown={keys} {@attach start}>
  {#if !found.length}
    <p class="dim">No shells were found.</p>
  {/if}
  {#each found as one (one.profile.id)}
    <label>
      <input type="checkbox" value={one.profile.id} bind:group={ticked} disabled={one.present} />
      <span class="name">{one.profile.name}</span>
      <code title={one.profile.command}>{one.profile.command}</code>
      {#if one.present}<span class="dim">Already a profile</span>{/if}
    </label>
  {/each}
  <div class="actions">
    <button class="primary" disabled={busy || !chosen.length} onclick={() => add(chosen)}>Add profiles</button>
    <button onclick={close}>Cancel</button>
  </div>
</div>

<style>
  .found {
    margin: 6px 0;
    padding: 8px 12px;
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: 5px;
  }
  label {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 26px;
  }
  input {
    margin: 0;
    accent-color: var(--accent);
  }
  .name {
    flex: none;
    width: 150px;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  code {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    color: var(--dim);
  }
  .actions {
    margin-top: 6px;
  }
</style>

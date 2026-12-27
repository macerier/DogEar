<script lang="ts">
  import { countText, type Counts } from "../lib/state/status";

  // Work is a ring, what waits for the user is filled, with "!" when an answer is needed: told
  // apart by shape as well as colour. Only the ring of work moves, fainter than on a tab.
  let {
    counts,
    column = false,
    numbered = false,
  }: {
    counts: Counts;
    /** Fixed places, so that the marks of several rows line up. */
    column?: boolean;
    /** The number also when it is one. */
    numbered?: boolean;
  } = $props();
  const text = $derived(countText(counts));
  const waits = $derived(numbered || counts.waiting > 1);
</script>

{#if text}
  <span class={["marks", { column }]} role="img" aria-label={text}>
    {#if counts.working}
      <span class="working" aria-hidden="true">
        <span class="ring"></span>{#if numbered || counts.working > 1}{counts.working}{/if}
      </span>
    {/if}
    {#if counts.waiting || column}
      <span class="waits" aria-hidden="true">
        {#if counts.waiting}
          <span class={["due", { asking: counts.asking, dot: !waits && !counts.asking }]}>
            {#if counts.asking}<b>!</b>{/if}{#if waits}{counts.waiting}{/if}
          </span>
        {/if}
      </span>
    {/if}
  </span>
{/if}

<style>
  .marks {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: 5px;
    font-size: 11px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    line-height: 14px;
  }
  .column {
    gap: 2px;
  }
  .working {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    color: var(--working);
    font-weight: 400;
  }
  .column .working {
    width: 24px;
  }
  .ring {
    box-sizing: border-box;
    width: 9px;
    height: 9px;
    border: 1.6px solid currentColor;
    border-radius: 50%;
  }
  @media (prefers-reduced-motion: no-preference) {
    :global(:root:not([data-minimised])) .ring {
      background: url("../assets/ring-count.png") center / 9px 9px no-repeat border-box;
      border-color: transparent;
    }
  }
  .waits {
    display: inline-flex;
    justify-content: center;
  }
  .column .waits {
    width: 24px;
  }
  .due {
    display: inline-flex;
    box-sizing: border-box;
    align-items: center;
    justify-content: center;
    gap: 2px;
    min-width: 14px;
    height: 14px;
    padding: 0 4px;
    color: var(--bg);
    background: var(--waiting);
    border-radius: 7px;
  }
  .dot {
    min-width: 8px;
    height: 8px;
    padding: 0;
  }
  .asking {
    background: var(--attention);
  }
  b {
    font-weight: 800;
  }
</style>

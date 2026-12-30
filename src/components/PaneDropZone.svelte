<script lang="ts">
  import type { Box } from "../lib/panes/geometry";

  // Where what is dragged will land; in the coordinates of the area.
  let { rect }: { rect: Box | null } = $props();
</script>

{#if rect}
  <div
    class="zone"
    aria-hidden="true"
    style:left="{rect.x}px"
    style:top="{rect.y}px"
    style:width="{rect.width}px"
    style:height="{rect.height}px"
  ></div>
{/if}

<style>
  .zone {
    position: absolute;
    box-sizing: border-box;
    background: color-mix(in srgb, var(--accent) 22%, transparent);
    border: 2px solid var(--accent);
    /* Over the layers of a terminal. */
    z-index: 10;
    pointer-events: none;
  }
</style>

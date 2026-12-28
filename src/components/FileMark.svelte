<script lang="ts">
  import type { FileInfo } from "../lib/files/workspace";
  import { fileState } from "./fileTab";

  // The one thing to know of an open file, on its tab: the worst of what holds.
  let { info }: { info: FileInfo | undefined } = $props();
  const state = $derived(fileState(info));
</script>

{#if state}
  <span class="mark {state.kind}" role="img" aria-label={state.text}>
    {state.kind === "conflict" ? "!" : state.kind === "deleted" ? "✕" : ""}
  </span>
{/if}

<style>
  .mark {
    display: inline-flex;
    flex: none;
    align-items: center;
    justify-content: center;
    width: 12px;
    height: 12px;
    font-size: 11px;
    font-weight: 700;
    line-height: 1;
  }
  .dirty::before {
    width: 7px;
    height: 7px;
    background: var(--bright);
    border-radius: 50%;
    content: "";
  }
  .conflict {
    color: var(--panel);
    background: var(--warn);
    border-radius: 50%;
  }
  .deleted {
    color: var(--error);
  }
</style>

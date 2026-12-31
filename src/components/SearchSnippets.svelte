<!-- What a result of the search says under its title; inside the row's button. -->
<script lang="ts">
  import type { SearchResult } from "../lib/contract";
  import { leadIn, marked, unshown } from "../lib/state/sessionSearch";
  import { pieces } from "./pieces";

  let { result, project }: { result: SearchResult; project: string | null } = $props();
</script>

{#if project}<span class="project">{project}</span>{/if}
{#each result.snippets as snippet, i (i)}
  {const cut = $derived(leadIn(snippet))}
  <span class="snippet">
    {#if snippet.source === "tool"}<span class="source">Tool:</span>{/if}
    {#each pieces(cut.text, marked(cut.spans)) as piece, j (j)}{#if piece.hit}<mark>{piece.text}</mark
        >{:else}{piece.text}{/if}{/each}
  </span>
{/each}
{#if unshown(result)}<span class="more">{unshown(result)} matches</span>{/if}

<style>
  .project,
  .snippet,
  .more {
    display: block;
    padding-left: 22px;
    color: var(--dim);
    font-size: 11px;
    line-height: 15px;
  }
  .project {
    overflow: hidden;
    color: var(--accent);
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .snippet {
    display: -webkit-box;
    overflow: hidden;
    overflow-wrap: anywhere;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
  }
  .source {
    font-style: italic;
  }
  mark {
    color: var(--text);
    background: none;
    font-weight: 600;
  }
</style>

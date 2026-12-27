<script lang="ts">
  import type { ColorScheme, CursorShape } from "../lib/contract";
  import { fontStack, selectionColor } from "../lib/terminal/appearance";

  // A few lines as the terminal would draw them. It says nothing a screen reader needs.
  let { scheme, family, size, weight, cursor }: {
    scheme: ColorScheme;
    family: string;
    size: number;
    weight: string;
    cursor: CursorShape;
  } = $props();

  const NAMES = ["black", "red", "green", "yellow", "blue", "purple", "cyan", "white"] as const;
  const bright = (name: (typeof NAMES)[number]) =>
    `bright${name[0].toUpperCase()}${name.slice(1)}` as "brightRed";
  /** Large sizes would push the rest of the form away. */
  const shown = $derived(Math.min(Math.max(size, 6), 24));
</script>

<div
  class="preview"
  aria-hidden="true"
  style:background={scheme.background}
  style:color={scheme.foreground}
  style:font-family={fontStack(family)}
  style:font-size="{shown}px"
  style:font-weight={weight}
>
  <div><span style:color={scheme.green}>PS</span> <span style:color={scheme.blue}>C:\work</span>&gt; git status</div>
  <div><span style:color={scheme.red}>modified:</span> <span style:background={selectionColor(scheme)}>src/selected text.ts</span></div>
  <div><span style:color={scheme.yellow}>&gt;</span> 0O 1lI <span class="cursor {cursor}" style:--cursor={scheme.cursor}>&nbsp;</span></div>
  <div class="swatches">
    {#each NAMES as name (name)}<span style:background={scheme[name]}></span>{/each}
  </div>
  <div class="swatches">
    {#each NAMES as name (name)}<span style:background={scheme[bright(name)]}></span>{/each}
  </div>
</div>

<style>
  .preview {
    max-width: 420px;
    padding: 8px 10px;
    overflow: hidden;
    border: 1px solid var(--line);
    border-radius: 6px;
    line-height: 1.25;
    white-space: nowrap;
  }
  .cursor {
    display: inline-block;
    width: 0.6em;
  }
  .block {
    background: var(--cursor);
  }
  .bar {
    box-shadow: inset 1px 0 0 var(--cursor);
  }
  .underline {
    box-shadow: inset 0 -2px 0 var(--cursor);
  }
  .swatches {
    display: flex;
    gap: 3px;
    margin-top: 4px;
  }
  .swatches span {
    width: 16px;
    height: 10px;
    border-radius: 2px;
  }
</style>

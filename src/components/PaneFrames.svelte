<script lang="ts">
  // The headers and separators over an area split in panes. The terminals and editors are not
  // here: their owner measures the area and puts each one in its rectangle.
  import {
    dragSizes,
    equalSizes,
    layout,
    paneRect,
    travel,
    type SeparatorRect,
  } from "../lib/panes/geometry";
  import type { PaneInfo } from "../lib/panes/header";
  import { isSplit, leaves, nodeAt, withSizes, type PaneNode, type Panes } from "../lib/panes/tree";
  import PaneHeader from "./PaneHeader.svelte";
  import PaneSeparator from "./PaneSeparator.svelte";

  let {
    panes,
    active,
    maximised = null,
    size,
    info,
    onfocus,
    onmaximise,
    onclose,
    onmenu,
    ondblclick,
    onresize,
    onresizeend,
    onresizing,
  }: {
    panes: Panes;
    active: string | null;
    /** The tab whose pane takes the whole area for a while. */
    maximised?: string | null;
    /** Of the area. */
    size: { width: number; height: number };
    info: (tab: string) => PaneInfo;
    onfocus?: (tab: string) => void;
    onmaximise?: (tab: string) => void;
    onclose?: (tab: string) => void;
    onmenu?: (tab: string, event: MouseEvent) => void;
    ondblclick?: (tab: string) => void;
    /** While a separator is dragged, at most once a frame; with the old sizes after Escape. */
    onresize?: (path: number[], sizes: number[]) => void;
    /** The sizes to store. When that resolves with false, the old ones are shown again. */
    onresizeend?: (path: number[], sizes: number[]) => void | Promise<boolean>;
    /** A separator starts to move; false however that ends, also with nothing to store. */
    onresizing?: (on: boolean) => void;
  } = $props();

  // Sizes being dragged, or not yet back from the store. They hold for the tree they were made
  // for, compared by content: a new snapshot brings a new object for the same tree.
  interface Override {
    key: string;
    path: number[];
    sizes: number[];
  }
  const key = $derived(JSON.stringify(panes));
  let override = $state.raw<Override | null>(null);
  $effect.pre(() => {
    if (override && override.key !== key) override = null;
  });
  const tree = $derived(
    panes && override?.key === key ? withSizes(panes, override.path, override.sizes) : panes,
  );

  const area = $derived({ x: 0, y: 0, width: size.width, height: size.height });
  const laid = $derived(layout(tree, active, area));
  const split = $derived(!!tree && isSplit(tree));
  const full = $derived(
    split && maximised !== null && leaves(tree!).includes(maximised) ? maximised : null,
  );
  const frames = $derived(
    laid.panes.map((pane) => ({
      ...(pane.tab === full ? paneRect(pane.tab, area, true) : pane),
      hidden: full !== null && pane.tab !== full,
    })),
  );

  let drag: { key: string; tree: PaneNode; separator: SeparatorRect; before: Override | null } | null =
    null;

  function start(separator: SeparatorRect) {
    drag = { key, tree: tree!, separator, before: override };
    onresizing?.(true);
  }

  /** Null when the tree changed under the drag. */
  function moved(delta: number) {
    if (!drag || drag.key !== key) return null;
    const { path } = drag.separator;
    const sizes = dragSizes(drag.tree, drag.separator, delta);
    override = { key, path, sizes };
    return { path, sizes };
  }

  function move(delta: number) {
    const now = moved(delta);
    if (now) onresize?.(now.path, now.sizes);
  }

  async function store(path: number[], sizes: number[]) {
    const mine = override;
    if ((await onresizeend?.(path, sizes)) === false && override === mine) override = null;
  }

  function end(delta: number) {
    const now = moved(delta);
    const node = drag && nodeAt(drag.tree, drag.separator.path);
    drag = null;
    if (now && node && isSplit(node) && node.sizes !== now.sizes) void store(now.path, now.sizes);
    // Back where it began: the last step may have been elsewhere.
    else if (now) onresize?.(now.path, now.sizes);
    onresizing?.(false);
  }

  function cancel() {
    if (drag && drag.key === key) {
      override = drag.before;
      const { path } = drag.separator;
      const node = nodeAt(drag.tree, path);
      if (node && isSplit(node)) onresize?.(path, node.sizes);
    }
    drag = null;
    onresizing?.(false);
  }

  function equalise(path: number[]) {
    const sizes = equalSizes(tree!, path);
    override = { key, path, sizes };
    void store(path, sizes);
  }
</script>

<div class="frames">
  {#if split}
    {#each frames as frame (frame.tab)}
      <div
        class="frame"
        data-pane={frame.tab}
        hidden={frame.hidden}
        style:left="{frame.header!.x}px"
        style:top="{frame.header!.y}px"
        style:width="{frame.header!.width}px"
        style:height="{frame.header!.height}px"
      >
        <PaneHeader
          tab={frame.tab}
          info={info(frame.tab)}
          focused={frame.tab === active}
          maximised={frame.tab === full}
          onfocus={() => onfocus?.(frame.tab)}
          onmaximise={() => onmaximise?.(frame.tab)}
          onclose={() => onclose?.(frame.tab)}
          onmenu={(e) => onmenu?.(frame.tab, e)}
          ondblclick={() => ondblclick?.(frame.tab)}
        />
      </div>
    {/each}
    {#if full === null}
      {#each laid.separators as separator (`${separator.path.join(".")}:${separator.index}`)}
        <PaneSeparator
          direction={separator.direction}
          line={separator.line}
          travel={travel(tree!, separator)}
          onstart={() => start(separator)}
          onmove={move}
          onend={end}
          oncancel={cancel}
          onequalise={() => equalise(separator.path)}
        />
      {/each}
    {/if}
  {/if}
</div>

<style>
  .frames {
    position: absolute;
    inset: 0;
    overflow: hidden;
    pointer-events: none;
  }
  .frame {
    position: absolute;
    pointer-events: auto;
  }
</style>

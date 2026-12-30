<script lang="ts">
  import type { PaneInfo } from "../lib/panes/header";
  import BackgroundMark from "./BackgroundMark.svelte";
  import FileIcon from "./FileIcon.svelte";
  import FileMark from "./FileMark.svelte";
  import StatusDot from "./StatusDot.svelte";

  let {
    tab,
    info,
    focused = false,
    maximised = false,
    onfocus,
    onmaximise,
    onclose,
    onmenu,
    ondblclick,
  }: {
    tab: string;
    info: PaneInfo;
    focused?: boolean;
    maximised?: boolean;
    onfocus?: () => void;
    onmaximise?: () => void;
    onclose?: () => void;
    onmenu?: (event: MouseEvent) => void;
    ondblclick?: () => void;
  } = $props();

  const onButton = (event: MouseEvent) => !!(event.target as Element).closest("[data-nodrag]");
  // Pressed with the mouse they take no focus, which would move to this pane: closing it is not that.
  const stay = (event: MouseEvent) => event.preventDefault();
</script>

<div
  class={["header", { focused }]}
  role="presentation"
  data-pane-header={tab}
  onclick={(e) => !onButton(e) && onfocus?.()}
  ondblclick={(e) => !onButton(e) && ondblclick?.()}
  oncontextmenu={(e) => onmenu?.(e)}
>
  <button class="title" aria-current={focused ? "true" : undefined} title={info.tooltip ?? info.title}>
    {#if info.file}
      <FileIcon name={info.file.name} />
    {:else if info.status}
      <StatusDot {...info.status} />
    {/if}
    <span class="text">{info.title}</span>
    {#if info.behind}<BackgroundMark activity={info.behind} />{/if}
    {#if info.file}<FileMark info={info.file.info} />{/if}
    {#if info.twin}<span class="twin" role="img" aria-label={info.twin}>⧉</span>{/if}
    {#if info.code}<span class="code">{info.code}</span>{/if}
  </button>
  <button
    class="action maximise"
    data-nodrag
    aria-label={maximised ? "Restore panes" : "Maximise pane"}
    onmousedown={stay}
    title={maximised ? "Restore panes" : "Maximise pane"}
    onclick={() => onmaximise?.()}
  >
    <svg viewBox="0 0 12 12" aria-hidden="true">
      {#if maximised}
        <path d="M4 4V2h6v6H8M2 4h6v6H2z" />
      {:else}
        <path d="M2 2h8v8H2z" />
      {/if}
    </svg>
  </button>
  <button
    class="action close"
    data-nodrag
    aria-label="Close pane"
    onmousedown={stay}
    title="Close pane (the tab stays open)"
    onclick={() => onclose?.()}>×</button
  >
</div>

<style>
  .header {
    box-sizing: border-box;
    display: flex;
    align-items: center;
    gap: 2px;
    width: 100%;
    height: 100%;
    overflow: hidden;
    padding: 0 3px 0 0;
    color: var(--dim);
    background: var(--panel);
    border-bottom: 1px solid var(--line);
    user-select: none;
  }
  /* Told apart by the line and the weight, not only by colour. */
  .focused {
    color: var(--bright);
    background: var(--selected);
    box-shadow: inset 0 2px var(--accent);
  }
  .focused .text {
    font-weight: 600;
  }
  .title {
    display: flex;
    flex: 1;
    align-items: center;
    gap: 6px;
    min-width: 0;
    height: 100%;
    padding: 0 4px 0 8px;
    text-align: left;
  }
  .text {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .twin {
    flex: none;
    color: var(--warn);
  }
  .code {
    flex: none;
    color: var(--error);
    font-size: 11px;
  }
  .action {
    display: inline-flex;
    flex: none;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    border-radius: 4px;
    color: var(--dim);
  }
  .action:hover {
    background: var(--hover);
    color: var(--text);
  }
  svg {
    width: 11px;
    height: 11px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.2;
  }
</style>

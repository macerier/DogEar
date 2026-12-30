<script lang="ts">
  // The Ctrl+P box. Mounted while it is open: mounting starts the list, leaving ends it.
  import { onDestroy, tick } from "svelte";
  import type { FilesBackend } from "../lib/files/contract";
  import { createQuickOpen, type QuickChoice } from "../lib/files/quickOpen";
  import FileIcon from "./FileIcon.svelte";

  let {
    files,
    root,
    recent = [],
    page = document,
    onopen,
    onclose,
  }: {
    files: FilesBackend;
    root: string;
    /** Absolute, the latest first. */
    recent?: string[];
    /** Of the window it is in. */
    page?: Document;
    onopen: (choice: QuickChoice) => void;
    onclose: () => void;
  } = $props();

  // Taken once: the box belongs to the project it was opened in.
  // svelte-ignore state_referenced_locally
  const quick = createQuickOpen(files, root, recent);
  // svelte-ignore state_referenced_locally
  const origin = page.activeElement as HTMLElement | null;
  let box = $state<HTMLElement>();
  let list = $state<HTMLElement>();
  let done = false;

  function leave() {
    if (done) return;
    done = true;
    if (origin?.isConnected) origin.focus();
  }

  function close() {
    leave();
    onclose();
  }

  async function accept() {
    const choice = await quick.accept();
    if (!choice || done) return;
    close();
    // After the focus is back, so that whoever opens the file can take it.
    onopen(choice);
  }

  onDestroy(() => {
    if (box?.contains(page.activeElement) || page.activeElement === page.body) leave();
    done = true;
    void quick.close();
  });

  $effect(() => {
    void $quick.active;
    void $quick.items;
    void tick().then(() => list?.querySelector("[aria-selected='true']")?.scrollIntoView?.({ block: "nearest" }));
  });

  const PAGE = 10;

  function onKeydown(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (event.key === "ArrowDown") quick.move(1);
    else if (event.key === "ArrowUp") quick.move(-1);
    else if (event.key === "PageDown") quick.move(PAGE, false);
    else if (event.key === "PageUp") quick.move(-PAGE, false);
    else if (event.key === "Enter") void accept();
    else if (event.key === "Escape") close();
    // The box is all there is to tab to.
    else if (event.key !== "Tab") return void event.stopPropagation();
    event.preventDefault();
    event.stopPropagation();
  }

  /** The text in pieces, the matched ones apart. */
  function pieces(text: string, matches: number[]): { text: string; hit: boolean }[] {
    const hits = new Set(matches);
    const out: { text: string; hit: boolean }[] = [];
    for (let i = 0; i < text.length; i++) {
      const hit = hits.has(i);
      if (out.at(-1)?.hit === hit) out.at(-1)!.text += text[i];
      else out.push({ text: text[i], hit });
    }
    return out;
  }

  const focusOnMount = (input: HTMLInputElement) => void tick().then(() => input.focus());
</script>

{#snippet marked(text: string, matches: number[])}
  {#each pieces(text, matches) as piece}{#if piece.hit}<mark>{piece.text}</mark>{:else}{piece.text}{/if}{/each}
{/snippet}

<div
  class="backdrop"
  role="presentation"
  onpointerdown={(e) => {
    if (e.target !== e.currentTarget) return;
    e.preventDefault();
    close();
  }}
>
  <div class="box" role="dialog" aria-label="Open a file" bind:this={box}>
    <input
      type="text"
      role="combobox"
      aria-label="File name"
      aria-expanded="true"
      aria-controls="quick-open-list"
      aria-autocomplete="list"
      aria-activedescendant={$quick.items.length ? `quick-open-${$quick.active}` : undefined}
      placeholder="File name, then :line"
      spellcheck="false"
      autocomplete="off"
      value={$quick.query}
      oninput={(e) => void quick.setQuery(e.currentTarget.value)}
      onkeydown={onKeydown}
      {@attach focusOnMount}
    />
    <div id="quick-open-list" class="list" role="listbox" aria-label="Files" bind:this={list}>
      {#each $quick.items as item, i (item.path)}
        <!-- The keys are handled by the input, which holds the focus. -->
        <!-- svelte-ignore a11y_click_events_have_key_events, a11y_interactive_supports_focus -->
        <div
          id="quick-open-{i}"
          class={["item", { active: i === $quick.active }]}
          role="option"
          aria-selected={i === $quick.active}
          title={item.path}
          onpointerdown={(e) => e.preventDefault()}
          onpointermove={() => quick.setActive(i)}
          onclick={() => {
            quick.setActive(i);
            void accept();
          }}
        >
          <FileIcon name={item.name} />
          <span class="name">{@render marked(item.name, item.nameMatches)}</span>
          <span class="folder">{@render marked(item.folder, item.folderMatches)}</span>
          {#if item.recent}<span class="recent">recent</span>{/if}
        </div>
      {/each}
    </div>
    {#if $quick.error}
      <p class="note error" role="alert">{$quick.error}</p>
    {:else if $quick.loading}
      <p class="note">Listing files…</p>
    {:else if !$quick.items.length}
      <p class="note">No file matches.</p>
    {/if}
    {#if $quick.truncated}
      <p class="note">Too many files: only the first {$quick.count.toLocaleString("en")} are searched.</p>
    {/if}
  </div>
</div>

<style>
  .backdrop {
    position: fixed;
    z-index: 20;
    inset: 0;
  }
  .box {
    display: flex;
    flex-direction: column;
    width: min(620px, calc(100vw - 32px));
    max-height: min(440px, calc(100vh - 80px));
    margin: 44px auto 0;
    overflow: hidden;
    background: var(--raised);
    border: 1px solid var(--line);
    border-radius: 8px;
    box-shadow: 0 12px 36px #000a;
  }
  input {
    flex: none;
    margin: 6px;
    padding: 5px 8px;
    color: var(--text);
    background: var(--bg);
    border: 1px solid var(--accent);
    border-radius: 4px;
    outline: none;
    font: inherit;
  }
  .list {
    min-height: 0;
    overflow-y: auto;
    scrollbar-width: thin;
    scrollbar-color: color-mix(in srgb, var(--dim) 45%, transparent) transparent;
  }
  .item {
    display: flex;
    align-items: center;
    gap: 7px;
    height: 26px;
    padding: 0 10px;
    white-space: nowrap;
    border-left: 2px solid transparent;
    cursor: pointer;
    user-select: none;
  }
  .item.active {
    background: var(--selected);
    border-left-color: var(--accent);
  }
  .name {
    flex: none;
    max-width: 70%;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .folder {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    color: var(--dim);
    font-size: 12px;
    text-overflow: ellipsis;
  }
  .recent {
    color: var(--dim);
    font-size: 11px;
  }
  mark {
    color: #8fb4ff;
    font-weight: 600;
    background: none;
  }
  .note {
    flex: none;
    margin: 0;
    padding: 4px 12px 6px;
    color: var(--dim);
    font-size: 12px;
  }
  .error {
    color: var(--error);
  }
</style>

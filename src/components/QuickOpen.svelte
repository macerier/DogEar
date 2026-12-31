<script lang="ts">
  // The Ctrl+P box. Mounted while it is open: mounting starts the list, leaving ends it.
  import { onDestroy, tick, type Snippet } from "svelte";
  import type { Profile, Snapshot } from "../lib/contract";
  import type { FilesBackend } from "../lib/files/contract";
  import { createQuickOpen, type QuickChoice } from "../lib/files/quickOpen";
  import { placesOf, type Place } from "../lib/state/quickPlaces";
  import FileIcon from "./FileIcon.svelte";
  import { pieces } from "./pieces";

  let {
    files,
    root,
    recent = [],
    page = document,
    snapshot = null,
    profiles = [],
    projectId = null,
    onopen,
    ongo = () => {},
    onclose,
  }: {
    files: FilesBackend;
    /** Null: there are no files to offer. */
    root: string | null;
    /** Absolute, the latest first. */
    recent?: string[];
    /** Of the window it is in. */
    page?: Document;
    /** Where the other projects and the tabs come from. */
    snapshot?: Snapshot | null;
    profiles?: Profile[];
    /** The project the box is in. */
    projectId?: string | null;
    onopen: (choice: QuickChoice) => void;
    ongo?: (place: Place) => void;
    onclose: () => void;
  } = $props();

  // Each on its own, so that the places are made again only when one of these changes.
  const shown = $derived(snapshot);
  const known = $derived(profiles);
  const places = $derived(placesOf(shown, known, projectId));

  // Taken once: the box belongs to the project it was opened in.
  // svelte-ignore state_referenced_locally
  const quick = createQuickOpen(files, root, recent, places);
  $effect(() => quick.setPlaces(places));

  const sections = $derived(
    [
      { title: "Projects", rows: $quick.places.filter((p) => p.kind === "project") },
      { title: "Tabs", rows: $quick.places.filter((p) => p.kind !== "project") },
    ].filter((section) => section.rows.length),
  );
  // svelte-ignore state_referenced_locally
  const what = root === null ? "Project or tab" : "File, project or tab";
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
    if ("kind" in choice) ongo(choice);
    else onopen(choice);
  }

  onDestroy(() => {
    if (box?.contains(page.activeElement) || page.activeElement === page.body) leave();
    done = true;
    void quick.close();
  });

  $effect(() => {
    void $quick.active;
    void $quick.items;
    void $quick.places;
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
    else if (event.key === "Tab") quick.jump();
    // The box is all there is to tab to.
    else if (event.key !== "Tab") return void event.stopPropagation();
    event.preventDefault();
    event.stopPropagation();
  }

  const focusOnMount = (input: HTMLInputElement) => void tick().then(() => input.focus());
</script>

{#snippet option(index: number, title: string, content: Snippet)}
  <!-- The keys are handled by the input, which holds the focus. -->
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_interactive_supports_focus -->
  <div
    id="quick-open-{index}"
    class={["item", { active: index === $quick.active }]}
    role="option"
    aria-selected={index === $quick.active}
    {title}
    onpointerdown={(e) => e.preventDefault()}
    onpointermove={() => quick.setActive(index)}
    onclick={() => {
      quick.setActive(index);
      void accept();
    }}
  >
    {@render content()}
  </div>
{/snippet}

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
  <div class="box" role="dialog" aria-label="Go to a {what.toLowerCase()}" bind:this={box}>
    <input
      type="text"
      role="combobox"
      aria-label="{what} name"
      aria-expanded="true"
      aria-controls="quick-open-list"
      aria-autocomplete="list"
      aria-activedescendant={$quick.items.length + $quick.places.length ? `quick-open-${$quick.active}` : undefined}
      placeholder={root === null ? "Project or tab name" : "File, file:line, project or tab"}
      spellcheck="false"
      autocomplete="off"
      value={$quick.query}
      oninput={(e) => void quick.setQuery(e.currentTarget.value)}
      onkeydown={onKeydown}
      {@attach focusOnMount}
    />
    <div
      id="quick-open-list"
      class="list"
      role="listbox"
      aria-label={root === null ? "Projects and tabs" : "Files, projects and tabs"}
      bind:this={list}
    >
      {#if root !== null}
        <!-- Two rows of files stay, however small the window is. -->
        <div class="files" role="group" aria-label="Files" style:min-height="{Math.min(2, $quick.items.length) * 26}px">
          {#each $quick.items as item, i (item.path)}
            {#snippet file()}
              <FileIcon name={item.name} />
              <span class="name">{@render marked(item.name, item.nameMatches)}</span>
              <span class="folder">{@render marked(item.folder, item.folderMatches)}</span>
              {#if item.recent}<span class="tag">recent</span>{/if}
            {/snippet}
            {@render option(i, item.path, file)}
          {/each}
        </div>
      {/if}
      {#each sections as section, at (section.title)}
        <div class="places" role="group" aria-label={section.title}>
          <div class="head" aria-hidden="true">
            <span>{section.title}</span>
            {#if at === 0 && $quick.items.length}<span>Tab key jumps here</span>{/if}
          </div>
          {#each section.rows as place (place.key)}
            {#snippet row()}
              {#if place.kind === "project"}
                <FileIcon name={place.name} dir />
              {:else if place.file}
                <FileIcon name={place.name} />
              {:else if place.kind === "group"}
                <span class="dot" style:background={place.color} aria-hidden="true"></span>
              {:else}
                <span class="terminal" aria-hidden="true">&gt;_</span>
              {/if}
              <span class="name">{@render marked(place.name, place.nameMatches)}</span>
              <span class="folder">
                {#each place.details as detail, d}
                  <span class="detail">{@render marked(detail, place.detailMatches[d])}</span>
                {/each}
              </span>
              {#if place.kind === "group"}<span class="tag">group</span>{/if}
            {/snippet}
            {@render option($quick.items.length + $quick.places.indexOf(place), place.kind === "project" ? place.details.at(-1)! : place.name, row)}
          {/each}
        </div>
      {/each}
    </div>
    {#if $quick.error}
      <p class="note error" role="alert">{$quick.error}</p>
    {:else if $quick.loading}
      <p class="note">Listing files…</p>
    {:else if !$quick.items.length && !$quick.places.length}
      <p class="note">No {root === null ? "project or tab" : "file, project or tab"} matches.</p>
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
    display: flex;
    flex-direction: column;
    min-height: 0;
    overflow-y: auto;
    scrollbar-width: thin;
    scrollbar-color: color-mix(in srgb, var(--dim) 45%, transparent) transparent;
  }
  /* The files take what the short lists under them leave. */
  .files {
    flex: 0 1 auto;
    overflow-y: auto;
    scrollbar-width: inherit;
    scrollbar-color: inherit;
  }
  .places {
    flex: none;
  }
  .files + .places {
    border-top: 1px solid var(--line);
  }
  .head {
    display: flex;
    justify-content: space-between;
    padding: 4px 12px 1px;
    color: var(--dim);
    font-size: 11px;
  }
  .item {
    flex: none;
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
  .detail + .detail {
    margin-left: 10px;
  }
  .dot {
    flex: none;
    width: 8px;
    height: 8px;
    margin: 0 4px;
    border-radius: 50%;
    background: var(--dim);
  }
  .terminal {
    flex: none;
    width: 16px;
    color: var(--dim);
    font-size: 10px;
    text-align: center;
  }
  .tag {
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

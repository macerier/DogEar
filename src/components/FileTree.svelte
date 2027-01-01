<script lang="ts">
  // The files of the active project. Fills its container, which the caller sizes.
  import { tick, untrack } from "svelte";
  import { nameOf, parentOf, relativeTo } from "../lib/files/paths";
  import { ROW_HEIGHT as HEIGHT, type FileTreeStore, type TreeRow } from "../lib/files/tree";
  import FileIcon from "./FileIcon.svelte";
  import { menu, openMenu, type MenuItem } from "./menu";
  import { cancelDrags, draggable } from "./reorderable";
  import RenameInput from "./RenameInput.svelte";

  let {
    tree,
    title = "Files",
    collapsed = false,
    ontogglecollapsed,
    onopen,
    confirmDelete,
    copy,
    onterminal,
    onopendefault,
    onrenamed,
    ondeleted,
    onfind,
    ondragout,
    findKey = "Ctrl+P",
  }: {
    tree: FileTreeStore;
    title?: string;
    collapsed?: boolean;
    /** Without it the section cannot be collapsed. */
    ontogglecollapsed?: () => void;
    onopen: (path: string) => void;
    /** False keeps the entry; what is deleted goes to the Recycle Bin. */
    confirmDelete: (path: string, kind: "dir" | "file") => boolean | Promise<boolean>;
    copy: (text: string) => void;
    onterminal: (dir: string) => void;
    /** With the program Windows has for the file. */
    onopendefault: (path: string) => void;
    onrenamed?: (from: string, to: string) => void;
    ondeleted?: (path: string) => void;
    /** Adds the button of the Ctrl+P box. */
    onfind?: () => void;
    /** A row is dragged; resolves when that drag is over. Without it rows are not dragged. */
    ondragout?: (path: string) => Promise<void>;
    /** The shortcut the button's tooltip names. */
    findKey?: string;
  } = $props();

  const SPARE = 10;

  let scroller = $state<HTMLElement>();
  let top = $state(0);
  let height = $state(600);

  const rows = $derived($tree.rows);
  const at = $derived(rows.findIndex((row) => row.path === $tree.selected));
  const editing = $derived.by(() => {
    const edit = $tree.edit;
    if (!edit) return -1;
    return rows.findIndex((row) => (edit.kind === "new" ? row.kind === "new" : row.path === edit.path));
  });
  /** What is in view, plus the selected row and the one being named. */
  const drawn = $derived.by(() => {
    const first = Math.max(0, Math.floor(top / HEIGHT) - SPARE);
    const last = Math.min(rows.length, Math.ceil((top + height) / HEIGHT) + SPARE);
    const wanted = new Set<number>();
    for (let i = first; i < last; i++) wanted.add(i);
    for (const i of [at, editing]) if (i >= 0) wanted.add(i);
    return [...wanted].sort((a, b) => a - b).map((i) => ({ row: rows[i], i }));
  });

  /** A row dragged past the threshold leaves as a file, for this window or for another. */
  const dragRows = draggable((target) => {
    const id = target.closest<HTMLElement>("[data-index]")?.dataset.index;
    const row = id === undefined ? undefined : rows[Number(id)];
    if (!row || !isEntry(row) || !ondragout) return null;
    const { path } = row;
    return () => {
      let sent = false;
      return {
        over() {
          if (sent) return;
          sent = true;
          // The release never reaches the page.
          void ondragout(path).finally(cancelDrags);
        },
        drop: () => {},
        end: () => {},
      };
    };
  });

  function measure(element: HTMLElement) {
    scroller = element;
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => (height = element.clientHeight || height));
    observer?.observe(element);
    return () => {
      observer?.disconnect();
      // A row revealed while the section is collapsed waits for the next one.
      scroller = undefined;
    };
  }

  // Another project, or the section opened again: back to where it was scrolled.
  $effect(() => {
    void $tree.root;
    const element = scroller;
    if (element) untrack(() => void tick().then(() => (top = element.scrollTop = tree.scrollTop)));
  });

  // Rows that come or go above the view must not move what is looked at.
  let before: { root: string | null; rows: TreeRow[] } = { root: null, rows: [] };
  $effect.pre(() => {
    const now = { root: $tree.root, rows: $tree.rows };
    const element = untrack(() => scroller);
    if (element && element.scrollTop > 0 && now.root === before.root) {
      const index = Math.floor(element.scrollTop / HEIGHT);
      const moved = now.rows.findIndex((row) => row.path === before.rows[index]?.path);
      if (moved >= 0 && moved !== index) {
        const next = element.scrollTop + (moved - index) * HEIGHT;
        void tick().then(() => (element.scrollTop = next));
      }
    }
    before = now;
  });

  let revealed = 0;
  $effect(() => {
    if ($tree.revealed === revealed || !scroller) return;
    revealed = $tree.revealed;
    void tick().then(() => untrack(() => scrollTo(at)));
  });

  function scrollTo(index: number) {
    if (!scroller || index < 0) return;
    const from = index * HEIGHT;
    const room = scroller.clientHeight || height;
    if (from < scroller.scrollTop) scroller.scrollTop = from;
    else if (from + HEIGHT > scroller.scrollTop + room) scroller.scrollTop = from + HEIGHT - room;
    top = scroller.scrollTop;
  }

  const isEntry = (row: TreeRow | undefined) => row?.kind === "dir" || row?.kind === "file";

  function move(to: number, step: 1 | -1) {
    let i = Math.max(0, Math.min(rows.length - 1, to));
    while (rows[i] && !isEntry(rows[i])) i += step;
    if (!rows[i]) return;
    tree.select(rows[i].path);
    scrollTo(i);
  }

  function activate(row: TreeRow) {
    if (row.kind === "dir") void tree.toggle(row.path);
    else if (row.kind === "file") onopen(row.path);
  }

  async function remove(row: TreeRow) {
    if (!(await confirmDelete(row.path, row.kind as "dir" | "file"))) return;
    if (await tree.recycle(row.path)) ondeleted?.(row.path);
    scroller?.focus();
  }

  async function commit(name: string | null) {
    // Still in the input after Enter or Escape; elsewhere when it was left for something else.
    const byKey = document.activeElement instanceof HTMLInputElement;
    const done = await tree.commit(name);
    if (done?.kind === "rename") onrenamed?.(done.from, done.path);
    if (done?.kind === "new") onopen(done.path);
    else if (byKey && !$tree.edit) scroller?.focus();
  }

  function items(row: TreeRow | null): MenuItem[] {
    const root = $tree.root!;
    if (!row) {
      return [
        { label: "New file…", run: () => void tree.startNew(root) },
        { label: "Reveal in Explorer", run: () => void tree.showInExplorer(root) },
        { label: "Open terminal here", run: () => onterminal(root) },
        { label: "Refresh", separated: true, run: () => void tree.refresh() },
      ];
    }
    const folder = row.kind === "dir" ? row.path : parentOf(row.path);
    return [
      ...(row.kind === "file" ? [{ label: "Open", run: () => onopen(row.path) }] : []),
      { label: "New file…", run: () => void tree.startNew(folder) },
      { label: "Rename…", run: () => tree.startRename(row.path) },
      { label: "Delete", run: () => void remove(row) },
      ...(row.kind === "file"
        ? [{ label: "Open in default app", separated: true, run: () => onopendefault(row.path) }]
        : []),
      { label: "Reveal in Explorer", separated: row.kind !== "file", run: () => void tree.showInExplorer(row.path) },
      { label: "Copy path", run: () => copy(row.path) },
      { label: "Copy relative path", run: () => copy(relativeTo(root, row.path)) },
      { label: "Open terminal here", separated: true, run: () => onterminal(folder) },
    ];
  }

  function onContextMenu(event: MouseEvent) {
    if ((event.target as HTMLElement).closest("input") || !$tree.root) return;
    const id = (event.target as HTMLElement).closest<HTMLElement>("[data-index]")?.dataset.index;
    const row = id === undefined ? null : rows[Number(id)];
    if (row && !isEntry(row)) return;
    if (row) tree.select(row.path);
    openMenu(event, items(row));
  }

  /** The menu from the keyboard opens under the selected row. */
  function keyboardMenu() {
    if (!scroller) return;
    scrollTo(at);
    const rect = scroller.getBoundingClientRect();
    const y = rect.top + Math.max(0, at + 1) * HEIGHT - scroller.scrollTop;
    menu.set({ items: items(rows[at] ?? null), x: rect.left + 24, y, origin: scroller });
  }

  function onKeydown(event: KeyboardEvent) {
    if (event.target !== event.currentTarget || event.ctrlKey || event.altKey || event.metaKey) return;
    const row = rows[at];
    const page = Math.max(1, Math.floor(height / HEIGHT) - 1);
    const key = event.key;
    if (key === "ContextMenu" || (event.shiftKey && key === "F10")) keyboardMenu();
    else if (key === "ArrowDown") move(at + 1, 1);
    else if (key === "ArrowUp") move(at < 0 ? rows.length - 1 : at - 1, -1);
    else if (key === "Home") move(0, 1);
    else if (key === "End") move(rows.length - 1, -1);
    else if (key === "PageDown") move(at + page, 1);
    else if (key === "PageUp") move(at - page, -1);
    else if (!row) return;
    else if (key === "Enter" || key === " ") activate(row);
    else if (key === "F2") tree.startRename(row.path);
    else if (key === "Delete") void remove(row);
    else if (key === "ArrowRight") {
      if (row.kind === "dir" && !row.expanded) void tree.expand(row.path);
      else if (row.expanded && rows[at + 1]?.level > row.level) move(at + 1, 1);
    } else if (key === "ArrowLeft") {
      if (row.expanded) tree.collapse(row.path);
      else if (row.level > 1) {
        let up = at - 1;
        while (up > 0 && rows[up].level >= row.level) up--;
        move(up, -1);
      }
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }
</script>

<section data-drop-zone="tree" class="files" aria-label="Files">
  <header>
    <button
      class="heading"
      data-section-head
      aria-expanded={!collapsed}
      disabled={!ontogglecollapsed}
      onclick={ontogglecollapsed}
    >
      <svg class={["chevron", { open: !collapsed }]} viewBox="0 0 16 16" aria-hidden="true">
        <path d="M6 4l4 4-4 4" />
      </svg>
      <span>{title}</span>
    </button>
    {#if !collapsed}
      {#if onfind}
        <button
          class="tool"
          aria-label="Go to a file, project or tab"
          aria-keyshortcuts="Control+P Control+Shift+P"
          title="Go to a file, project or tab ({findKey})"
          onclick={onfind}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="7" cy="7" r="4" />
            <path d="M10 10l3.500 3.500" />
          </svg>
        </button>
      {/if}
      <button
        class="tool"
        aria-pressed={$tree.showIgnored}
        aria-label="Show ignored files"
        title={$tree.showIgnored ? "Hide ignored files" : "Show ignored files"}
        onclick={() => tree.setShowIgnored(!$tree.showIgnored)}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="M1.5 8S4 3.800 8 3.800 14.500 8 14.500 8 12 12.200 8 12.200 1.500 8 1.500 8z" />
          <circle cx="8" cy="8" r="1.800" />
          {#if !$tree.showIgnored}<path d="M2.500 13.500l11-11" />{/if}
        </svg>
      </button>
      <button class="tool" aria-label="Refresh" title="Refresh" onclick={() => void tree.refresh()}>
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="M13 8a5 5 0 1 1-1.500-3.600M13 2v3h-3" />
        </svg>
      </button>
    {/if}
  </header>

  {#if !collapsed}
    {#if $tree.error}
      <div class="error" role="alert">
        <span>{$tree.error}</span>
        <button aria-label="Dismiss" onclick={() => tree.dismissError()}>×</button>
      </div>
    {/if}
    <div
      class="scroller"
      role="tree"
      tabindex="0"
      aria-label="Files of the project"
      aria-activedescendant={at >= 0 ? `file-row-${at}` : undefined}
      {@attach measure}
      {@attach dragRows}
      onscroll={(e) => {
        top = tree.scrollTop = e.currentTarget.scrollTop;
      }}
      onfocus={() => at < 0 && move(Math.floor(top / HEIGHT), 1)}
      onkeydown={onKeydown}
      oncontextmenu={onContextMenu}
    >
      <div class="space" role="presentation" style:height="{rows.length * HEIGHT}px">
        {#each drawn as { row, i } (row.path)}
          {const edit = $derived(i === editing ? $tree.edit : null)}
          {const note = $derived(row.kind === "note" || row.kind === "new")}
          <!-- The keys are handled by the tree, which holds the focus. -->
          <!-- svelte-ignore a11y_click_events_have_key_events, a11y_interactive_supports_focus -->
          <div
            id="file-row-{i}"
            class={["row", row.kind, { ignored: row.ignored, selected: i === at, naming: !!edit }]}
            role={note ? "none" : "treeitem"}
            aria-level={note ? undefined : row.level}
            aria-setsize={note ? undefined : row.of}
            aria-posinset={note ? undefined : row.at}
            aria-selected={note ? undefined : i === at}
            aria-expanded={row.kind === "dir" ? row.expanded : undefined}
            aria-busy={row.loading || undefined}
            data-index={i}
            title={row.kind === "note" ? row.name : undefined}
            style:top="{i * HEIGHT}px"
            style:--depth={row.level - 1}
            onclick={(e) => {
              if (edit || !isEntry(row)) return;
              tree.select(row.path);
              scroller?.focus();
              if (e.detail < 2) activate(row);
            }}
          >
            <span class="twisty" aria-hidden="true">
              {#if row.kind === "dir"}
                <svg class={["chevron", { open: row.expanded }]} viewBox="0 0 16 16">
                  <path d="M6 4l4 4-4 4" />
                </svg>
              {/if}
            </span>
            {#if row.kind !== "note"}
              <FileIcon name={row.name} dir={row.kind === "dir"} open={row.expanded} />
            {/if}
            {#if edit}
              <span class="input">
                {#key edit.attempt}
                  <RenameInput
                    value={edit.value}
                    label={edit.kind === "new" ? "Name of the new file" : `New name of ${nameOf(row.path)}`}
                    done={(next) => void commit(next)}
                  />
                {/key}
              </span>
              {#if edit.error}<span class="bubble" role="alert">{edit.error}</span>{/if}
            {:else}
              <span class="name">{row.name}</span>
              {#if row.loading}<span class="busy" aria-hidden="true">…</span>{/if}
            {/if}
          </div>
        {/each}
      </div>
      {#if !rows.length && !$tree.error}
        <p class="empty">{$tree.loading ? "Reading…" : $tree.root ? "Nothing to show." : "No project."}</p>
      {/if}
    </div>
  {/if}
</section>

<style>
  .files {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    user-select: none;
  }
  header {
    display: flex;
    flex: none;
    align-items: center;
    gap: 2px;
    height: 26px;
    padding-right: 4px;
  }
  .heading {
    display: flex;
    flex: 1;
    align-items: center;
    gap: 2px;
    min-width: 0;
    height: 100%;
    padding: 0 4px;
    color: var(--dim);
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-align: left;
    text-transform: uppercase;
  }
  .heading:disabled {
    opacity: 1;
  }
  .heading span {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .tool {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    color: var(--dim);
    border-radius: 4px;
  }
  .tool:hover {
    color: var(--text);
    background: var(--hover);
  }
  svg {
    width: 14px;
    height: 14px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.3;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .chevron {
    flex: none;
    transition: transform 80ms;
  }
  .chevron.open {
    transform: rotate(90deg);
  }
  .error {
    display: flex;
    flex: none;
    gap: 6px;
    padding: 3px 8px;
    color: var(--error);
    font-size: 12px;
  }
  .error span {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .scroller {
    position: relative;
    flex: 1;
    min-height: 0;
    overflow: hidden auto;
    scrollbar-width: thin;
    scrollbar-color: color-mix(in srgb, var(--dim) 45%, transparent) transparent;
  }
  .scroller:focus-visible {
    outline-offset: -1px;
    outline-width: 1px;
  }
  .space {
    position: relative;
  }
  .row {
    position: absolute;
    right: 0;
    left: 0;
    display: flex;
    align-items: center;
    gap: 4px;
    height: 22px;
    padding-right: 6px;
    padding-left: calc(4px + var(--depth) * 12px);
    cursor: pointer;
  }
  /* Indent guides. */
  .row::before {
    position: absolute;
    top: 0;
    bottom: 0;
    left: 11px;
    width: calc(var(--depth) * 12px);
    background: repeating-linear-gradient(90deg, var(--line) 0 1px, transparent 1px 12px);
    content: "";
    pointer-events: none;
  }
  .row:hover {
    background: var(--hover);
  }
  .row.selected {
    background: color-mix(in srgb, var(--selected) 65%, transparent);
  }
  .scroller:focus .row.selected {
    background: var(--selected);
    box-shadow: inset 2px 0 var(--accent);
  }
  .twisty {
    display: inline-flex;
    flex: none;
    width: 14px;
    color: var(--dim);
  }
  .name {
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .dir .name {
    color: var(--calm);
  }
  .ignored .name,
  .ignored :global(.icon) {
    opacity: 0.45;
  }
  .note {
    color: var(--error);
    font-size: 12px;
    cursor: default;
  }
  .busy {
    color: var(--dim);
  }
  .input {
    flex: 1;
    min-width: 0;
  }
  .row.naming {
    z-index: 2;
  }
  .bubble {
    position: absolute;
    top: 100%;
    right: 6px;
    left: calc(34px + var(--depth) * 12px);
    z-index: 3;
    padding: 3px 6px;
    color: var(--text);
    font-size: 12px;
    background: var(--raised);
    border: 1px solid var(--error);
    border-radius: 3px;
  }
  .empty {
    margin: 4px 12px;
    color: var(--dim);
  }
</style>

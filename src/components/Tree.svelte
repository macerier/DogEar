<script lang="ts">
  import { tick } from "svelte";
  import type { Group, Project, Tab } from "../lib/contract";
  import { nameOf } from "../lib/files/paths";
  import { clock } from "../lib/state/clock";
  import type { AppController } from "../lib/state/controller";
  import { blocks, items } from "../lib/state/groups";
  import { activeProject, activeTab, sharedSessions, tabTitles, twinText } from "../lib/state/snapshot";
  import { conditions, countsOf, countText, idleText, type Condition, type Counts } from "../lib/state/status";
  import { groupItems, newGroup, openActions, profileItems, tabItems, type View } from "./actions";
  import BackgroundMark from "./BackgroundMark.svelte";
  import CloseAllIcon from "./CloseAllIcon.svelte";
  import FileIcon from "./FileIcon.svelte";
  import FileMark from "./FileMark.svelte";
  import { fileTooltip } from "./fileTab";
  import Marks from "./Marks.svelte";
  import type { MenuItem } from "./menu";
  import RenameInput from "./RenameInput.svelte";
  import { paneTarget } from "./acrossDrag";
  import { rowDrag } from "./rowDrag";
  import StatusDot from "./StatusDot.svelte";
  import WindowMark, { ELSEWHERE } from "./WindowMark.svelte";

  let { app }: { app: AppController } = $props();
  const ui = $derived(app.state);
  const files = $derived(app.workspace.state);
  const projects = $derived($ui.snapshot?.projects ?? []);
  const current = $derived(activeTab(activeProject($ui.snapshot)));
  const profiles = $derived($ui.settings?.profiles ?? []);
  const shared = $derived(sharedSessions($ui.snapshot, profiles));

  /** By id, of a project, a group or a tab. */
  let renaming = $state<string | null>(null);
  // svelte-ignore state_referenced_locally
  const view: View = { app, axis: "y", rename: (id) => (renaming = id) };

  interface Place {
    key: string;
    id: string;
    level: number;
    at: number;
    of: number;
    project: Project;
    title: string;
  }
  type Row = Place &
    (
      | { kind: "project"; open: boolean; counts: Counts }
      | { kind: "group"; group: Group; count: number; openFiles: number; counts: Counts }
      | { kind: "tab"; tab: Tab; group: Group | null; condition: Condition; twin: string | null }
    );

  const elsewhere = $derived(new Set($ui.snapshot?.windows.flatMap((w) => w.tabs)));
  const sharedWith = (id: string) =>
    $ui.snapshot ? twinText($ui.snapshot, profiles, shared[id]) : null;

  function rowsOf(project: Project, index: number): Row[] {
    const open = $ui.openProjects[project.id] ?? false;
    const all = conditions(project.tabs, profiles, $ui, $clock);
    const titles = tabTitles(project, profiles);
    const countsFor = (tabs: Tab[]) => countsOf(tabs.map((t) => all[t.id]));
    const mine: Row = {
      kind: "project",
      key: `project:${project.id}`,
      id: project.id,
      level: 1,
      at: index + 1,
      of: projects.length,
      project,
      title: project.name,
      open,
      counts: countsFor(project.tabs),
    };
    if (!open) return [mine];

    const selected = project.id === $ui.snapshot?.activeProjectId ? (current?.id ?? null) : null;
    const top = blocks(project).map((b) => (b.group ? `group:${b.group.id}` : `tab:${b.tabs[0].id}`));
    const shown = items(project, selected);
    const rows = shown.map((item): Row => {
      if (item.type === "group") {
        return {
          kind: "group",
          key: item.key,
          id: item.group.id,
          level: 2,
          at: top.indexOf(item.key) + 1,
          of: top.length,
          project,
          title: item.group.name,
          group: item.group,
          count: item.tabs.length,
          openFiles: item.tabs.filter((t) => t.file).length,
          counts: countsFor(item.tabs),
        };
      }
      const { tab, group } = item;
      const siblings = group ? shown.filter((i) => i.type === "tab" && i.group === group) : [];
      return {
        kind: "tab",
        key: item.key,
        id: tab.id,
        level: group ? 3 : 2,
        at: (group ? siblings.indexOf(item) : top.indexOf(item.key)) + 1,
        of: group ? siblings.length : top.length,
        project,
        title: titles[tab.id],
        tab,
        group,
        condition: all[tab.id],
        twin: sharedWith(tab.id),
      };
    });
    return [mine, ...rows];
  }

  const rows = $derived(projects.flatMap(rowsOf));

  let tree = $state<HTMLElement>();
  /** The one row the Tab key stops at: the last focused, else the one on screen. */
  let focused = $state<string | null>(null);
  const stop = $derived(
    [focused, `tab:${current?.id}`, `project:${$ui.snapshot?.activeProjectId}`].find((key) =>
      rows.some((r) => r.key === key),
    ) ?? rows[0]?.key,
  );

  // A tab chosen in the bar or by keyboard may be scrolled out of sight.
  // As a string: every snapshot brings a new object for the same tab.
  const currentId = $derived(current?.id);
  $effect(() => {
    if (!currentId) return;
    void tick().then(() => tree?.querySelector("li.active")?.scrollIntoView({ block: "nearest" }));
  });

  const treeitems = () => [...tree!.querySelectorAll<HTMLElement>("[role='treeitem']")];

  function isOpen(row: Row): boolean | undefined {
    if (row.kind === "project") return row.open;
    if (row.kind === "group") return !row.group.collapsed;
  }

  function setOpen(row: Row, open: boolean) {
    if (row.kind === "project") app.setProjectOpen(row.id, open);
    else if (row.kind === "group") void app.setGroupCollapsed(row.id, !open);
  }

  function projectItems(project: Project): MenuItem[] {
    const index = projects.indexOf(project);
    const move = (to: number) => void app.moveProject(project.id, to).then(() => app.focusTerminal());
    return [
      { label: "Rename", run: () => (renaming = project.id) },
      { label: "New group", run: () => void newGroup(view, project.id, []) },
      { label: "Move up", separated: true, disabled: index === 0, run: () => move(index - 1) },
      { label: "Move down", disabled: index === projects.length - 1, run: () => move(index + 1) },
      {
        label: "Close all tabs",
        separated: true,
        disabled: !project.tabs.length,
        run: () => void app.closeProjectTabs(project.id),
      },
      { label: "Remove", separated: true, run: () => void app.removeProject(project.id) },
    ];
  }

  function itemsOf(row: Row): MenuItem[] {
    if (row.kind === "project") return projectItems(row.project);
    if (row.kind === "group") return groupItems(view, row.project, row.group, profiles);
    return tabItems(view, row.project, row.project.tabs.find((t) => t.id === row.id)!);
  }

  async function moveRow(row: Row, by: -1 | 1) {
    if (row.kind === "project") await app.moveProject(row.id, row.at - 1 + by);
    else if (row.kind === "group") await app.stepGroup(row.id, by);
    else await app.stepTab(row.id, by);
    // A row that changed place has lost the focus on the way.
    await tick();
    tree?.querySelector<HTMLElement>(`[data-key="${row.key}"]`)?.focus();
  }

  function onKeydown(event: KeyboardEvent, row: Row) {
    const all = treeitems();
    const at = all.indexOf(event.currentTarget as HTMLElement);
    const up = event.key === "ArrowUp";
    if (up || event.key === "ArrowDown") {
      event.preventDefault();
      if (event.ctrlKey && event.shiftKey) void moveRow(row, up ? -1 : 1);
      else all[at + (up ? -1 : 1)]?.focus();
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      all.at(event.key === "Home" ? 0 : -1)?.focus();
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      if (isOpen(row) === false) setOpen(row, true);
      else if (rows[at + 1]?.level > row.level) all[at + 1].focus();
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      if (isOpen(row)) setOpen(row, false);
      else all[rows.slice(0, at).map((r) => r.level < row.level).lastIndexOf(true)]?.focus();
    } else if (event.key === "F2" && !isFile(row)) renaming = row.id;
    else if (event.key === "Delete") {
      if (row.kind === "project") void app.removeProject(row.id);
      else if (row.kind === "group") void app.closeGroup(row.id);
      else void app.closeTab(row.id);
    }
  }

  const isFile = (row: Row) => row.kind === "tab" && !!row.tab.file;

  const onChevron = (event: Event) => !!(event.target as Element).closest(".chevron");

  function onClick(event: MouseEvent, row: Row) {
    if (row.kind === "tab") void app.activateTab(row.id);
    else if (row.kind === "group" || onChevron(event)) {
      setOpen(row, !isOpen(row));
      app.focusTerminal();
    } else {
      app.setProjectOpen(row.id, true);
      void app.activateProject(row.id);
    }
  }

  function finishRename(row: Row, name: string | null) {
    renaming = null;
    // Leaving the automatic title of a tab as it was must not freeze it.
    if (name !== null && name !== row.title) {
      if (row.kind === "project") void app.renameProject(row.id, name);
      else if (row.kind === "group") void app.renameGroup(row.id, name);
      else void app.renameTab(row.id, name);
    }
    app.focusTerminal();
  }

  const labels = { project: "Project name", group: "Group name", tab: "Tab title" };

  function tooltip(row: Row): string {
    if (row.kind === "project") {
      const where = row.project.missing ? `Folder not found: ${row.project.path}` : row.project.path;
      return [row.title, where, countText(row.counts)].filter(Boolean).join("\n");
    }
    if (row.kind === "group") {
      const many = (n: number, what: string) => n && `${n} ${what}${n === 1 ? "" : "s"}`;
      const terminals = row.count - row.openFiles;
      const count = [many(terminals, "terminal"), many(row.openFiles, "file")].filter(Boolean).join(", ") || "Empty";
      return [row.title, count, countText(row.counts)].filter(Boolean).join("\n");
    }
    const away = elsewhere.has(row.id) && ELSEWHERE;
    if (row.tab.file) return [fileTooltip(row.tab.file, $files.files[row.id]), away].filter(Boolean).join("\n");
    return [row.title, row.condition.text, row.twin, away].filter(Boolean).join("\n");
  }

  const selected = (row: Row) =>
    row.kind === "tab" && row.id === current?.id && row.project.id === $ui.snapshot?.activeProjectId;
  const here = (row: Row) => row.kind === "project" && row.id === $ui.snapshot?.activeProjectId;
  /** How many tabs "Close all tabs" on a row would close; none for the row of a tab. */
  const closable = (row: Row) =>
    row.kind === "project" ? row.project.tabs.length : row.kind === "group" ? row.count : 0;
  /** The selected rows, which have that button without the pointer. */
  const pinned = (row: Row) =>
    !!closable(row) &&
    (here(row) ||
      (row.kind === "group" &&
        row.project.id === $ui.snapshot?.activeProjectId &&
        row.id === current?.groupId));
  const closeAll = (row: Row) =>
    void (row.kind === "project" ? app.closeProjectTabs(row.id) : app.closeGroup(row.id));
  /** How far the buttons of a row lie over its name, which ends before them while they show. */
  function measure(row: HTMLElement) {
    const name = row.querySelector<HTMLElement>(".name");
    const actions = row.querySelector<HTMLElement>(".actions");
    if (!name || !actions) return;
    // As it lies by itself: what was set for another text or width no longer counts.
    name.style.removeProperty("--width");
    name.style.removeProperty("--covered");
    // None of them shows, as during a drag.
    const from = actions.getBoundingClientRect();
    if (!from.width) return;
    const box = name.getBoundingClientRect();
    const covered = Math.ceil(box.right - from.left);
    if (covered <= 0) return;
    name.style.setProperty("--width", `${box.width}px`);
    name.style.setProperty("--covered", `${covered}px`);
  }
  // A row that keeps the keyboard or the pointer while the sidebar changes its width hears nothing.
  $effect(() => {
    void $ui.sidebarWidth;
    for (const row of tree?.querySelectorAll("li") ?? []) {
      const set = row.querySelector<HTMLElement>(".name")?.style.length;
      if (set || row.matches(":hover") || row.contains(document.activeElement)) measure(row);
    }
  });
  const color = (row: Row) => (row.kind === "project" ? null : (row.group?.color ?? null));
  /** The room the marks take at the end of a row, which the buttons leave to them. */
  const marked = (row: Row) =>
    row.kind === "tab" || !(row.counts.waiting || row.counts.working) ? null : row.counts.working ? "60px" : "32px";
</script>

<div
  class="tree"
  data-drop-zone="projects"
  {@attach rowDrag({
    axis: "y",
    projects: () => projects,
    move: (move) => void app.move(move).then(() => app.focusTerminal()),
    outward: (id) => app.dragTabOut(id),
    panes: paneTarget(app, app.main),
  })}
>
  <ul role="tree" aria-label="Projects and terminals" data-scroll bind:this={tree}>
    {#each rows as row (row.key)}
      <li
        role="none"
        data-row={row.key}
        class={[
          "row",
          `${row.kind}-row`,
          `level-${row.level}`,
          row.kind === "tab" && (row.tab.file ? "file" : row.condition.indicator),
          {
            active: selected(row),
            here: here(row),
            // The closed group that has the tab on screen.
            holds: row.kind === "group" && row.group.collapsed && row.id === current?.groupId,
            missing: row.project.missing,
            deleted: row.kind === "tab" && $files.files[row.id]?.deleted,
            pinned: pinned(row),
          },
        ]}
        style:--group={color(row)}
        style:--marks={marked(row)}
        onmousedown={(e) => e.button === 1 && e.preventDefault()}
        onauxclick={(e) => e.button === 1 && row.kind === "tab" && void app.closeTab(row.id)}
        onpointerover={(e) => measure(e.currentTarget)}
        onfocusin={(e) => measure(e.currentTarget)}
      >
        {#if renaming === row.id}
          <RenameInput value={row.title} label={labels[row.kind]} done={(n) => finishRename(row, n)} />
        {:else}
          <button
            class={["item", row.kind]}
            role="treeitem"
            data-key={row.key}
            aria-level={row.level}
            aria-posinset={row.at}
            aria-setsize={row.of}
            aria-expanded={isOpen(row)}
            aria-selected={selected(row)}
            aria-current={here(row) ? "true" : undefined}
            tabindex={row.key === stop ? 0 : -1}
            title={tooltip(row)}
            onfocus={() => (focused = row.key)}
            onclick={(e) => onClick(e, row)}
            ondblclick={(e) => !onChevron(e) && !isFile(row) && (renaming = row.id)}
            onkeydown={(e) => onKeydown(e, row)}
            oncontextmenu={(e) => openActions(e, itemsOf(row))}
          >
            {#if row.kind === "tab"}
              <span class="lead" data-indent>
                {#if row.tab.file}
                  <FileIcon name={nameOf(row.tab.file.path)} />
                {:else}
                  <StatusDot
                    indicator={row.condition.indicator}
                    text={row.condition.text}
                    command={row.condition.command}
                  />
                {/if}
              </span>
              <span class="name">{row.title}</span>
              {#if row.condition.behind}<BackgroundMark activity={row.condition.behind} />{/if}
              {#if row.tab.file}<FileMark info={$files.files[row.id]} />{/if}
              {#if elsewhere.has(row.id)}<WindowMark />{/if}
              {#if row.twin}<span class="twin" role="img" aria-label={row.twin}>⧉</span>{/if}
              {#if row.condition.since !== null}
                <span class="time" aria-hidden="true">
                  {idleText(Math.max(0, $clock - row.condition.since))}
                </span>
              {/if}
            {:else}
              <span class={["chevron", { open: isOpen(row) }]} aria-hidden="true">
                <svg viewBox="0 0 10 10"><path d="M3.5 2 7 5 3.5 8" /></svg>
              </span>
              {#if row.kind === "group"}
                <span class={["chip", { none: !row.group.color }]} aria-hidden="true"></span>
              {/if}
              <span class="name">{row.title}</span>
              {#if row.kind === "group"}
                <span class="count">{row.count}</span>
              {:else if !row.open && row.project.tabs.length}
                <span class="count">{row.project.tabs.length}</span>
              {/if}
              {#if row.kind === "project" && row.project.missing}<span class="badge">missing</span>{/if}
              {#if pinned(row)}<span class="pin-room" aria-hidden="true"></span>{/if}
              {#if marked(row)}<span class="end"><Marks counts={row.counts} column /></span>{/if}
            {/if}
          </button>
          <span class="actions" data-nodrag>
            {#if row.kind === "group" && !row.project.missing}
              <button
                tabindex="-1"
                aria-label="New terminal in {row.title}"
                aria-haspopup="menu"
                title="New terminal in this group"
                onclick={(e) =>
                  openActions(e, profileItems(profiles, (id) => void app.newTab(id, row.id)))}>+</button
              >
            {/if}
            {#if row.kind === "tab"}
              <button
                tabindex="-1"
                aria-label="Close {row.title}"
                title="Close"
                onclick={() => void app.closeTab(row.id)}>×</button
              >
            {:else}
              <button
                tabindex="-1"
                aria-label="Actions for {row.title}"
                aria-haspopup="menu"
                title="Actions"
                onclick={(e) => openActions(e, itemsOf(row))}>⋯</button
              >
              {#if closable(row)}
                <button
                  class="close-all"
                  tabindex="-1"
                  aria-label="Close all tabs of {row.title}"
                  title="Close all tabs"
                  onclick={() => closeAll(row)}><CloseAllIcon /></button
                >
              {/if}
            {/if}
          </span>
        {/if}
      </li>
    {/each}
  </ul>
</div>

<style>
  .tree {
    display: flex;
    flex: 0 1 auto;
    flex-direction: column;
    min-height: 0;
  }
  ul {
    min-height: 0;
    margin: 0;
    padding: 0 0 2px;
    overflow-y: auto;
    list-style: none;
    scrollbar-width: thin;
    scrollbar-color: color-mix(in srgb, var(--dim) 45%, transparent) transparent;
  }
  .row {
    position: relative;
    display: flex;
    align-items: center;
    height: 26px;
    border-left: 2px solid transparent;
    scroll-margin: 2px;
  }
  .project-row:not(:first-child) {
    margin-top: 6px;
  }
  .level-2 {
    padding-left: 18px;
  }
  .level-3 {
    padding-left: 34px;
  }
  /* A group is one block, from its row to its last tab: an unbroken edge, a faint tint, rounded
     ends and a gap. The tint is mostly grey, so that a red group does not read as a question. */
  .group-row,
  .level-3 {
    isolation: isolate;
  }
  .group-row::before,
  .level-3::before {
    position: absolute;
    z-index: -1;
    top: 0;
    right: 4px;
    bottom: 0;
    left: 11px;
    background: color-mix(in srgb, color-mix(in srgb, var(--group, var(--dim)) 45%, var(--text)) 10%, transparent);
    border-left: 3px solid var(--group, var(--dim));
    content: "";
  }
  .group-row::before {
    border-radius: 7px 7px 0 0;
  }
  .level-3:not(:has(+ .level-3))::before {
    border-radius: 0 0 7px 7px;
  }
  .group-row:not(:has(+ .level-3))::before {
    border-radius: 7px;
  }
  .level-3.active::before {
    background: none;
  }
  /* The gaps are margins: a drop there counts for the row that follows. */
  .group-row:not(:has(+ .level-3)),
  .level-3:not(:has(+ .level-3)) {
    margin-bottom: 6px;
  }
  .tab-row:not(.level-3) + .group-row {
    margin-top: 6px;
  }
  .row:hover {
    background: var(--hover);
  }
  .row.attention {
    background: color-mix(in srgb, var(--attention) 14%, transparent);
  }
  .row.active {
    background: var(--selected);
    border-left-color: var(--accent);
  }
  .row.here,
  .row.holds {
    border-left-color: var(--accent);
  }
  .row:global(.dragging) {
    opacity: 0.45;
  }
  .row:global(.drop-into) {
    background: color-mix(in srgb, var(--accent) 22%, transparent);
    box-shadow: inset 0 0 0 1px var(--accent);
  }
  .item {
    display: flex;
    flex: 1;
    align-items: center;
    gap: 6px;
    min-width: 0;
    height: 100%;
    padding-right: 8px;
    text-align: left;
  }
  .chevron {
    display: inline-flex;
    flex: none;
    align-items: center;
    justify-content: center;
    width: 14px;
    height: 100%;
    color: var(--dim);
  }
  .chevron svg {
    width: 10px;
    height: 10px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.5;
  }
  .chevron.open svg {
    transform: rotate(90deg);
  }
  .lead {
    display: inline-flex;
    flex: none;
    justify-content: center;
    width: 14px;
  }
  .chip {
    flex: none;
    width: 10px;
    height: 10px;
    background: var(--group);
    border-radius: 3px;
  }
  .chip.none {
    border: 1px solid var(--dim);
  }
  .name {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  /* Padding, inside a box that keeps its width, so that nothing moves. */
  .row:hover .name,
  .project-row:focus-within .name,
  .group-row:focus-within .name {
    box-sizing: border-box;
    width: var(--width, auto);
    padding-right: var(--covered, 0px);
  }
  .project .name {
    font-weight: 600;
  }
  .group .name {
    color: color-mix(in srgb, var(--group, var(--text)) 45%, var(--text));
    font-weight: 600;
  }
  .tab .name {
    flex: 1;
    color: var(--calm);
  }
  /* What waits for the user stands out from what does not. */
  .waiting .tab .name,
  .attention .tab .name {
    color: var(--bright);
  }
  .idle .tab .name,
  .off .tab .name,
  .ended .tab .name {
    color: var(--dim);
  }
  .deleted .tab .name {
    text-decoration: line-through;
  }
  .active .tab .name {
    color: var(--bright);
    font-weight: 600;
  }
  .missing .project .name {
    color: var(--dim);
    text-decoration: line-through;
  }
  .badge {
    color: var(--warn);
    font-size: 11px;
  }
  .twin {
    flex: none;
    color: var(--warn);
  }
  .count {
    flex: none;
    color: var(--dim);
    font-size: 11px;
  }
  /* Apart from the count of terminals, which is a number too. */
  .end {
    display: inline-flex;
    margin-left: auto;
    padding-left: 6px;
  }
  .time {
    flex: none;
    min-width: 24px;
    color: var(--dim);
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    text-align: right;
  }
  .waiting .time {
    color: var(--waiting);
  }
  .attention .time {
    color: var(--attention);
  }
  /* Over the end of the row, so that nothing moves when they appear. */
  .actions {
    position: absolute;
    top: 0;
    right: var(--marks, 0px);
    display: none;
    height: 100%;
    padding: 0 4px;
    background: var(--hover);
  }
  .actions button {
    width: 22px;
    color: var(--dim);
  }
  .actions button:hover {
    color: var(--bright);
  }
  .row:hover .actions,
  .project-row:focus-within .actions,
  .group-row:focus-within .actions {
    display: flex;
  }
  .pin-room {
    flex: none;
    width: 18px;
  }
  .row.pinned:not(:hover, :focus-within) .actions {
    display: flex;
    background: none;
  }
  .row.pinned:not(:hover, :focus-within) .actions button:not(.close-all) {
    visibility: hidden;
  }
  :global(body.dragging-item) .row .actions {
    display: none;
  }
  .row > :global(input) {
    margin: 0 6px 0 4px;
  }
</style>

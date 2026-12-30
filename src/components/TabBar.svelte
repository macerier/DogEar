<script lang="ts">
  import { tick } from "svelte";
  import type { Group, Project, Tab } from "../lib/contract";
  import { nameOf } from "../lib/files/paths";
  import { clock } from "../lib/state/clock";
  import type { AppController } from "../lib/state/controller";
  import { items, type Item } from "../lib/state/groups";
  import { activeProject, activeTab, profileOf, sharedSessions, titlesOf, twinText } from "../lib/state/snapshot";
  import type { Stage } from "../lib/state/stage";
  import { conditions, countsOf, countText } from "../lib/state/status";
  import { groupItems, newGroup, openActions, profileItems, tabItems, type View } from "./actions";
  import BackgroundMark from "./BackgroundMark.svelte";
  import CloseAllIcon from "./CloseAllIcon.svelte";
  import FileIcon from "./FileIcon.svelte";
  import FileMark from "./FileMark.svelte";
  import { fileTooltip } from "./fileTab";
  import Marks from "./Marks.svelte";
  import RenameInput from "./RenameInput.svelte";
  import { paneTarget } from "./acrossDrag";
  import { rowDrag } from "./rowDrag";
  import StatusDot from "./StatusDot.svelte";
  import WindowMark, { ELSEWHERE } from "./WindowMark.svelte";

  let { app, stage = app.main }: { app: AppController; /** The window it is in. */ stage?: Stage } = $props();
  const ui = $derived(app.state);
  const files = $derived(app.workspace.state);
  const surface = $derived(stage.surface($ui.snapshot));
  /** The main window lists all the tabs of its project, also those that are in other windows. */
  const project = $derived(stage === app.main ? activeProject($ui.snapshot) : undefined);
  const tabs = $derived(project?.tabs ?? surface?.tabs ?? []);
  const current = $derived(activeTab(surface));
  const ownerOf = (tab: Tab) => $ui.snapshot!.projects.find((p) => p.tabs.some((t) => t.id === tab.id))!;
  const profiles = $derived($ui.settings?.profiles ?? []);
  const titles = $derived(titlesOf($ui.snapshot, tabs, profiles));
  const shared = $derived(sharedSessions($ui.snapshot, profiles));
  const all = $derived(conditions(tabs, profiles, $ui, $clock));
  /** The groups are of the projects: a secondary window has none. */
  const alone = (tab: Tab): Item => ({ type: "tab", key: `tab:${tab.id}`, tab, group: null });
  const list = $derived(project ? items(project, current?.id ?? null) : tabs.map(alone));
  /** Those of the main bar that are shown in other windows. */
  const elsewhere = $derived(new Set(project && $ui.snapshot!.windows.flatMap((w) => w.tabs)));
  /** All that is left of a group in the bar of a secondary window. */
  const groupOf = (tab: Tab) => (project ? undefined : ownerOf(tab).groups.find((g) => g.id === tab.groupId));
  /** The tabs of a secondary window, for a drag: one list, without groups. */
  const asProject = (): Project[] => [
    {
      ...{ id: stage.window, name: "", path: "", activeTabId: null, groups: [], lastClaudeProfileId: null },
      ...{ panes: null, missing: false, tabs: tabs.map((t) => ({ ...t, groupId: null })) },
    },
  ];
  /** By id, of a tab or a group. */
  let renaming = $state<string | null>(null);
  // svelte-ignore state_referenced_locally
  const view: View = { app, axis: "x", stage, rename: (id) => (renaming = id) };
  const asked = $derived(app.renameAsked);
  $effect(() => {
    if (!$asked || app.windowOfTab($asked) !== stage.window) return;
    renaming = $asked;
    app.renameAsked.set(null);
  });

  const sharedWith = (id: string) =>
    $ui.snapshot ? twinText($ui.snapshot, profiles, shared[id]) : null;

  // A tab activated by keyboard may be scrolled out of sight.
  let strip = $state<HTMLElement>();
  // As a string: every snapshot brings a new object for the same tab.
  const currentId = $derived(current?.id);
  $effect(() => {
    if (!currentId) return;
    void tick().then(() =>
      strip?.querySelector(".tab.active")?.scrollIntoView({ block: "nearest", inline: "nearest" }),
    );
  });

  function scroll(event: WheelEvent) {
    if (!event.ctrlKey) strip!.scrollLeft += event.deltaY || event.deltaX;
  }

  /** The arrows go along the tabs and the group labels; with Ctrl+Shift they move them. */
  function onKeydown(event: KeyboardEvent, key: string, id: string, group: boolean, file = false) {
    const step = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    if (step) {
      event.preventDefault();
      if (event.ctrlKey && event.shiftKey) void move(key, id, group, step);
      else {
        const stops = [...strip!.querySelectorAll<HTMLElement>("[data-nav]")];
        const at = stops.indexOf(event.currentTarget as HTMLElement);
        stops[(at + step + stops.length) % stops.length]?.focus();
      }
    } else if (event.key === "F2" && !file) renaming = id;
    else if (event.key === "Delete") void (group ? app.closeGroup(id) : app.closeTab(id));
  }

  async function move(key: string, id: string, group: boolean, by: -1 | 1) {
    await (group ? app.stepGroup(id, by) : app.stepTab(id, by, stage));
    // What changed place has lost the focus on the way.
    await tick();
    strip?.querySelector<HTMLElement>(`[data-key="${key}"]`)?.focus();
  }

  function finishRename(tab: Tab, title: string | null) {
    renaming = null;
    // Leaving the automatic title as it was must not freeze it.
    if (title !== null && title !== titles[tab.id]) void app.renameTab(tab.id, title);
    app.focusTerminal();
  }

  function finishGroupRename(group: Group, name: string | null) {
    renaming = null;
    if (name !== null && name !== group.name) void app.renameGroup(group.id, name);
    app.focusTerminal();
  }

  function toggle(group: Group) {
    void app.setGroupCollapsed(group.id, !group.collapsed).then(() => app.focusTerminal());
  }

  function add(event: MouseEvent) {
    openActions(event, [
      ...profileItems(profiles, (id) => void app.newTabIn(stage, id)),
      { label: "Settings...", color: null, separated: true, run: () => app.openSettings() },
    ]);
  }

  /** On the empty part of the bar; the tabs and labels have menus of their own. */
  function onBarMenu(event: MouseEvent) {
    if (!project) return;
    openActions(event, [{ label: "New group", run: () => void newGroup(view, project.id, []) }]);
  }
</script>

<!-- Always present, so that the terminals do not change height when it fills. -->
<div
  class="bar"
  data-drop-zone="tabs"
  role="presentation"
  oncontextmenu={onBarMenu}
  {@attach rowDrag({
    axis: "x",
    projects: () => (stage === app.main ? ($ui.snapshot?.projects ?? []) : asProject()),
    move: (m) =>
      void (stage !== app.main && m.type === "tab" ? app.moveInWindow(m.id, m.beforeTabId) : app.move(m)).then(() =>
        app.focusTerminal(),
      ),
    outward: (id) => app.dragTabOut(id, stage),
    panes: paneTarget(app, stage),
  })}
>
  {#if project ? !(project.missing && !current) : current}
    <div
      class="tabs"
      role="tablist"
      aria-label="Tabs"
      data-scroll
      bind:this={strip}
      onwheel={scroll}
    >
      {#each list as item (item.key)}
        {#if item.type === "group"}
          {let group = $derived(item.group)}
          {let counts = $derived(countsOf(item.tabs.map((t) => all[t.id])))}
          <div
            class={["label", { collapsed: group.collapsed, plain: !group.color }]}
            data-row={item.key}
            role="presentation"
            style:--group={group.color}
          >
            {#if renaming === group.id}
              <RenameInput value={group.name} label="Group name" done={(n) => finishGroupRename(group, n)} />
            {:else}
              <button
                data-nav
                data-key={item.key}
                aria-expanded={!group.collapsed}
                title={[group.name, countText(counts), group.collapsed ? "Click to expand" : "Click to collapse"]
                  .filter(Boolean)
                  .join("\n")}
                onclick={() => toggle(group)}
                ondblclick={() => (renaming = group.id)}
                onkeydown={(e) => onKeydown(e, item.key, group.id, true)}
                oncontextmenu={(e) => openActions(e, groupItems(view, project!, group, profiles))}
              >
                <span class="name">{group.name}</span>
                {#if group.collapsed}<span class="count">{item.tabs.length}</span>{/if}
                <Marks {counts} />
              </button>
              {#if item.tabs.length}
                <button
                  class="close-all"
                  data-nodrag
                  tabindex="-1"
                  aria-label="Close all tabs of {group.name}"
                  title="Close all tabs"
                  onclick={() => void app.closeGroup(group.id)}><CloseAllIcon /></button
                >
              {/if}
            {/if}
          </div>
        {:else}
          {let tab = $derived(item.tab)}
          {let runtime = $derived($ui.runtime[tab.id])}
          {let condition = $derived(all[tab.id])}
          {let profile = $derived(profileOf(profiles, tab.profileId))}
          {let twin = $derived(sharedWith(tab.id))}
          {let info = $derived($files.files[tab.id])}
          {let away = $derived(elsewhere.has(tab.id))}
          {let home = $derived(groupOf(tab))}
          <div
            class={[
              "tab",
              tab.file ? "file" : condition.indicator,
              { active: tab.id === current?.id, grouped: item.group, deleted: info?.deleted },
            ]}
            data-row={item.key}
            role="presentation"
            style:--profile={profile?.color ?? "transparent"}
            style:--group={item.group?.color}
            onmousedown={(e) => e.button === 1 && e.preventDefault()}
            onauxclick={(e) => e.button === 1 && void app.closeTab(tab.id)}
          >
            {#if tab.file}
              <FileIcon name={nameOf(tab.file.path)} />
            {:else}
              <StatusDot indicator={condition.indicator} text={condition.text} command={condition.command} />
            {/if}
            {#if renaming === tab.id}
              <RenameInput value={titles[tab.id]} label="Tab title" done={(t) => finishRename(tab, t)} />
            {:else}
              <button
                class="title"
                role="tab"
                data-nav
                data-key={item.key}
                aria-selected={tab.id === current?.id}
                tabindex={tab.id === current?.id ? 0 : -1}
                title={(tab.file
                  ? fileTooltip(tab.file, info)
                  : `${titles[tab.id]} (${condition.text}). Profile: ${profile?.name ?? "Shell"}${twin ? `. ${twin}` : ""}`) +
                  (away ? `\n${ELSEWHERE}` : "")}
                onclick={() => void app.activateTab(tab.id)}
                ondblclick={() => !tab.file && (renaming = tab.id)}
                onkeydown={(e) => onKeydown(e, item.key, tab.id, false, !!tab.file)}
                oncontextmenu={(e) => openActions(e, tabItems(view, ownerOf(tab), tab))}
              >
                <span class="text">{titles[tab.id]}</span>
                {#if condition.behind}<BackgroundMark activity={condition.behind} />{/if}
                {#if tab.file}<FileMark {info} />{/if}
                {#if away}<WindowMark />{/if}
                {#if home?.color}
                  <span class="home" style:background={home.color} role="img" aria-label="Group {home.name}"></span>
                {/if}
                {#if twin}<span class="twin" role="img" aria-label={twin}>⧉</span>{/if}
                {#if runtime?.status === "exited" || runtime?.status === "failed"}
                  <span class="code">{runtime.status === "failed" ? "failed" : `exit ${runtime.code}`}</span>
                {/if}
              </button>
            {/if}
            <button
              class="close"
              data-nodrag
              tabindex="-1"
              aria-label="Close {titles[tab.id]}"
              title="Close (Ctrl+Shift+W)"
              onclick={() => void app.closeTab(tab.id)}>×</button
            >
          </div>
        {/if}
      {/each}
    </div>
    {#if !project?.missing}
      <button
        class="add"
        aria-label="New terminal"
        aria-haspopup="menu"
        title="New terminal (Ctrl+Shift+T)"
        onclick={add}>+ ▾</button
      >
    {/if}
  {/if}
</div>

<style>
  .bar {
    display: flex;
    flex: none;
    align-items: stretch;
    height: 32px;
    background: var(--panel);
    border-bottom: 1px solid var(--line);
  }
  .tabs {
    display: flex;
    min-width: 0;
    overflow: auto hidden;
  }
  .tabs::-webkit-scrollbar {
    height: 3px;
  }
  .tabs::-webkit-scrollbar-thumb {
    background: color-mix(in srgb, var(--dim) 45%, transparent);
  }
  .tab {
    position: relative;
    display: flex;
    flex: 0 1 auto;
    width: 180px;
    align-items: center;
    gap: 6px;
    /* Names stay readable; past that the strip scrolls. */
    min-width: 120px;
    padding: 0 4px 0 10px;
    border-top: 2px solid var(--profile);
    border-right: 1px solid var(--line);
    color: var(--calm);
  }
  .tab.waiting,
  .tab.attention {
    color: var(--bright);
  }
  .tab.attention {
    background: color-mix(in srgb, var(--attention) 14%, transparent);
  }
  .tab.idle,
  .tab.off,
  .tab.away,
  .tab.ended {
    color: var(--dim);
  }
  /* The icon and the mark take room from the name. */
  .tab.file {
    min-width: 156px;
  }
  .tab.deleted .text {
    text-decoration: line-through;
  }
  .tab.active {
    background: var(--selected);
    color: var(--bright);
    box-shadow: inset 0 -2px var(--accent);
  }
  .tab.active .text {
    font-weight: 600;
  }
  /* A group is one block, under its label and its tabs: faintly tinted, closed by rounded ends and
     a gap. The tint is mostly grey, so that a red group does not read as a question. */
  .label,
  .tab.grouped {
    isolation: isolate;
  }
  .label::after,
  .tab.grouped::after {
    position: absolute;
    z-index: -1;
    top: 1px;
    right: -1px;
    bottom: 0;
    left: 0;
    background: color-mix(in srgb, color-mix(in srgb, var(--group, var(--dim)) 45%, var(--text)) 10%, transparent);
    border-bottom: 3px solid var(--group, var(--dim));
    content: "";
  }
  .label::after {
    top: 3px;
    border-top-left-radius: 7px;
  }
  .label:not(:has(+ .tab.grouped))::after,
  .tab.grouped:not(:has(+ .tab.grouped))::after {
    right: 0;
    border-top-right-radius: 7px;
  }
  /* The gaps are margins: a drop there counts for what follows, outside the group. */
  .label:not(:has(+ .tab.grouped)),
  .tab.grouped:not(:has(+ .tab.grouped)) {
    margin-right: 6px;
  }
  .tab:not(.grouped) + .label {
    margin-left: 6px;
  }
  .tab.grouped:not(:has(+ .tab.grouped)) {
    border-right-color: transparent;
  }
  /* Over the line of the group, a pixel apart from it, and without its tint. */
  .tab.active.grouped {
    box-shadow:
      inset 0 -4px var(--selected),
      inset 0 -6px var(--accent);
  }
  .tab.active.grouped::after {
    background: none;
  }
  .label {
    position: relative;
    display: flex;
    flex: none;
    align-items: center;
    padding: 0 4px 0 6px;
  }
  .label button {
    display: flex;
    align-items: center;
    gap: 5px;
    max-width: 180px;
    height: 20px;
    padding: 0 7px;
    color: var(--bright);
    background: color-mix(in srgb, var(--group, var(--dim)) 34%, transparent);
    border-radius: 4px;
    font-size: 12px;
    font-weight: 600;
  }
  .label button:hover {
    background: color-mix(in srgb, var(--group, var(--dim)) 50%, transparent);
  }
  /* Its room is always there, so that no tab moves when the pointer passes. */
  .label button.close-all {
    visibility: hidden;
    justify-content: center;
    width: 16px;
    padding: 0;
    color: var(--dim);
    background: none;
  }
  .label:hover button.close-all {
    visibility: visible;
  }
  .label button.close-all:hover {
    color: var(--text);
    background: var(--hover);
  }
  :global(body.dragging-item) .label button.close-all {
    visibility: hidden;
  }
  .label :global(input) {
    width: 120px;
  }
  .label .name,
  .text {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .count {
    flex: none;
    font-weight: 400;
    opacity: 0.75;
  }
  .home {
    flex: none;
    width: 7px;
    height: 7px;
    border-radius: 2px;
  }
  .twin {
    margin-left: 4px;
    color: var(--warn);
  }
  .tab:global(.dragging),
  .label:global(.dragging) {
    opacity: 0.45;
  }
  .label:global(.drop-into) button {
    box-shadow: 0 0 0 2px var(--accent);
  }
  .title {
    display: flex;
    flex: 1;
    gap: 6px;
    min-width: 0;
    height: 100%;
    align-items: center;
    text-align: left;
  }
  .code {
    flex: none;
    color: var(--error);
    font-size: 11px;
  }
  /* Out of the flow, so that it changes nothing in the width of a tab when it appears: its room
     comes out of the name. */
  .close {
    position: absolute;
    top: 0;
    right: 4px;
    bottom: 0;
    width: 20px;
    height: 20px;
    margin: auto 0;
    border-radius: 4px;
    color: var(--dim);
  }
  .tab.active .title,
  .tab.active :global(input) {
    margin-right: 26px;
  }
  .tab:not(.active):hover .title,
  .tab:not(.active):hover :global(input) {
    margin-right: 22px;
  }
  /* The other names get its room until the pointer is there. */
  .tab:not(.active, :hover) .close {
    display: none;
  }
  .tab:not(.active) {
    padding-right: 8px;
  }
  .close:hover,
  .add:hover {
    background: var(--hover);
    color: var(--text);
  }
  .add {
    flex: none;
    padding: 0 12px;
    color: var(--dim);
  }
</style>

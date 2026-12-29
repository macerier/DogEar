<script lang="ts">
  import { tick } from "svelte";
  import type { Group, Tab } from "../lib/contract";
  import { nameOf } from "../lib/files/paths";
  import { clock } from "../lib/state/clock";
  import type { AppController } from "../lib/state/controller";
  import { items } from "../lib/state/groups";
  import { activeProject, activeTab, profileOf, sharedSessions, tabTitles, twinText } from "../lib/state/snapshot";
  import { conditions, countsOf, countText } from "../lib/state/status";
  import { groupItems, newGroup, openActions, profileItems, tabItems, type View } from "./actions";
  import BackgroundMark from "./BackgroundMark.svelte";
  import FileIcon from "./FileIcon.svelte";
  import FileMark from "./FileMark.svelte";
  import { fileTooltip } from "./fileTab";
  import Marks from "./Marks.svelte";
  import RenameInput from "./RenameInput.svelte";
  import { rowDrag } from "./rowDrag";
  import StatusDot from "./StatusDot.svelte";

  let { app }: { app: AppController } = $props();
  const ui = $derived(app.state);
  const files = $derived(app.workspace.state);
  const project = $derived(activeProject($ui.snapshot));
  const current = $derived(activeTab(project));
  const profiles = $derived($ui.settings?.profiles ?? []);
  const titles = $derived(project ? tabTitles(project, profiles) : {});
  const shared = $derived(sharedSessions($ui.snapshot, profiles));
  const all = $derived(project ? conditions(project.tabs, profiles, $ui, $clock) : {});
  const list = $derived(project ? items(project, current?.id ?? null) : []);
  /** By id, of a tab or a group. */
  let renaming = $state<string | null>(null);
  // svelte-ignore state_referenced_locally
  const view: View = { app, axis: "x", rename: (id) => (renaming = id) };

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
    await (group ? app.stepGroup(id, by) : app.stepTab(id, by));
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
      ...profileItems(profiles, (id) => void app.newTab(id)),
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
    projects: () => $ui.snapshot?.projects ?? [],
    move: (m) => void app.move(m).then(() => app.focusTerminal()),
    outward: (id) => app.dragTabOut(id),
  })}
>
  {#if project && !(project.missing && !current)}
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
                oncontextmenu={(e) => openActions(e, groupItems(view, project, group, profiles))}
              >
                <span class="name">{group.name}</span>
                {#if group.collapsed}<span class="count">{item.tabs.length}</span>{/if}
                <Marks {counts} />
              </button>
            {/if}
          </div>
        {:else}
          {let tab = $derived(item.tab)}
          {let runtime = $derived($ui.runtime[tab.id])}
          {let condition = $derived(all[tab.id])}
          {let profile = $derived(profileOf(profiles, tab.profileId))}
          {let twin = $derived(sharedWith(tab.id))}
          {let info = $derived($files.files[tab.id])}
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
                title={tab.file
                  ? fileTooltip(tab.file, info)
                  : `${titles[tab.id]} (${condition.text}). Profile: ${profile?.name ?? "Shell"}${twin ? `. ${twin}` : ""}`}
                onclick={() => void app.activateTab(tab.id)}
                ondblclick={() => !tab.file && (renaming = tab.id)}
                onkeydown={(e) => onKeydown(e, item.key, tab.id, false, !!tab.file)}
                oncontextmenu={(e) => openActions(e, tabItems(view, project, tab))}
              >
                <span class="text">{titles[tab.id]}</span>
                {#if condition.behind}<BackgroundMark activity={condition.behind} />{/if}
                {#if tab.file}<FileMark {info} />{/if}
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
    {#if !project.missing}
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
  /* The line along a group, under its label and its tabs. */
  .label::after,
  .tab.grouped::after {
    position: absolute;
    right: -1px;
    bottom: 0;
    left: 0;
    height: 2px;
    background: var(--group, var(--dim));
    content: "";
  }
  .tab.active.grouped {
    box-shadow: inset 0 -4px var(--accent);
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
  .close {
    flex: none;
    width: 20px;
    height: 20px;
    border-radius: 4px;
    color: var(--dim);
  }
  /* The other names get its room until the pointer is there. */
  .tab:not(.active, :hover) .close {
    display: none;
  }
  .tab:not(.active, :hover) {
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

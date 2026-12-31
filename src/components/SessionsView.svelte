<script lang="ts">
  import { onMount, tick } from "svelte";
  import { clock } from "../lib/state/clock";
  import type { AppController } from "../lib/state/controller";
  import {
    holdOrder,
    idleLonger,
    isWaiting,
    matches,
    sessionRows,
    sortRows,
    type SessionRow,
    type SessionsFilter,
    type Sort,
  } from "../lib/state/sessions";
  import { byProjectGroup, projectGroupsOfTabs } from "../lib/state/projectGroups";
  import { activeProject, activeTab } from "../lib/state/snapshot";
  import { countsOf, idleText } from "../lib/state/status";
  import { LEGEND_TITLE } from "./legend";
  import StatusDot from "./StatusDot.svelte";
  import TwinMark from "./TwinMark.svelte";

  /** How long after a key in the list its rows stay where they are. */
  const KEY_HOLD_MS = 5000;

  let { app }: { app: AppController } = $props();
  const ui = $derived(app.state);
  const profiles = $derived($ui.settings?.profiles ?? []);
  const all = $derived(sessionRows($ui.snapshot, profiles, $ui, $clock));

  // By project group, offered once there is one; neither choice is saved.
  const projects = $derived($ui.snapshot?.projects ?? []);
  const projectGroups = $derived($ui.snapshot?.projectGroups ?? []);
  const groupOf = $derived(projectGroupsOfTabs(projects, projectGroups));
  /** "" for every session, "none" for those in no project group, else its id. */
  let chosen = $state("");
  let grouping = $state(false);
  const scope = $derived(chosen === "none" || projectGroups.some((g) => g.id === chosen) ? chosen : "");
  const grouped = $derived(grouping && projectGroups.length > 0);
  const rows = $derived(
    scope && projectGroups.length
      ? all.filter((r) => (groupOf.get(r.id)?.id ?? "none") === scope)
      : all,
  );
  const byId = $derived(new Map(rows.map((r) => [r.id, r])));
  const onScreen = $derived(activeTab(activeProject($ui.snapshot))?.id);
  const counts = $derived(countsOf(rows));
  /** Listed under "waiting" but not counted as such. */
  const seen = $derived(rows.filter((r) => r.seen && matches("waiting", r.indicator)).length);
  const filter = $derived($ui.sessionsFilter);
  const filters = $derived<{ by: SessionsFilter; label: string; count: number }[]>([
    { by: "all", label: "All", count: rows.length },
    { by: "waiting", label: "Waiting", count: counts.waiting },
    { by: "working", label: "Working", count: counts.working },
  ]);
  const NONE = { all: "", waiting: "No session is waiting for you.", working: "No session is working." };

  // The order. It does not change under the pointer, nor between two keys.
  let sort = $state<Sort>({ by: "state", reverse: false });
  let pointed = $state(false);
  let keyed = $state(false);
  let keyTimer: ReturnType<typeof setTimeout> | undefined;
  let held: string[] = [];
  const order = $derived.by(() => {
    const hold = pointed || keyed;
    // A row the filter no longer takes stays too while the order is held.
    const shown = rows.filter((r) => matches(filter, r.indicator) || (hold && held.includes(r.id)));
    const sorted = sortRows(shown, sort).map((r) => r.id);
    held = hold ? holdOrder(held, sorted) : sorted;
    return grouped ? byProjectGroup(held, projects, projectGroups).flatMap((s) => s.ids) : held;
  });
  type Line =
    | { key: string; row: SessionRow; heading?: undefined }
    | { key: string; row?: undefined; heading: string; color: string | null };
  /** The rows of the table: sessions, and before those of each project group its name. */
  const listed = $derived.by((): Line[] => {
    const line = (id: string): Line => ({ key: id, row: byId.get(id)! });
    if (!grouped) return order.map(line);
    return byProjectGroup(order, projects, projectGroups).flatMap(({ group, ids }) => [
      { key: `group:${group?.id}`, heading: group?.name ?? "No project group", color: group?.color ?? null },
      ...ids.map(line),
    ]);
  });

  function release() {
    clearTimeout(keyTimer);
    keyed = false;
  }

  function filterBy(by: SessionsFilter) {
    release();
    held = [];
    app.setSessionsFilter(by);
  }

  function sortBy(by: Sort["by"]) {
    release();
    held = [];
    sort = { by, reverse: sort.by === by && !sort.reverse };
  }

  /** The longest idle time comes first, which is downwards. */
  function ariaSort(by: Sort["by"]) {
    if (sort.by !== by) return undefined;
    return (by === "idle") !== sort.reverse ? "descending" : "ascending";
  }

  // Selection.
  let picked = $state.raw(new Set<string>());
  /** Where a range starts: the last row picked on its own. */
  let anchor: string | null = null;
  const selected = $derived(order.filter((id) => picked.has(id)));

  function toggle(id: string) {
    const next = new Set(picked);
    if (!next.delete(id)) next.add(id);
    picked = next;
    anchor = id;
  }

  function range(to: string, on: boolean) {
    const from = anchor && order.includes(anchor) ? order.indexOf(anchor) : order.indexOf(to);
    const [a, b] = [from, order.indexOf(to)].sort((x, y) => x - y);
    const next = new Set(picked);
    for (const id of order.slice(a, b + 1)) on ? next.add(id) : next.delete(id);
    picked = next;
    anchor ??= to;
  }

  const selectAll = (on: boolean) => (picked = new Set(on ? order : []));

  // Closing by idle time.
  let hours = $state<number | null>(4);
  const valid = $derived(typeof hours === "number" && hours > 0);
  const idle = $derived(valid ? idleLonger(all, hours!, $clock).length : 0);

  // Focus: one row is the stop of the Tab key, and it does not get lost when rows move or go.
  let view = $state<HTMLElement>();
  let focused = $state<string | null>(null);
  let focusedAt = 0;
  let last: HTMLElement | null = null;
  let inside = true;
  const current = $derived(
    focused && order.includes(focused) ? focused : order[Math.min(focusedAt, order.length - 1)],
  );

  const rowElement = (id: string) =>
    view?.querySelector<HTMLElement>(`tr[data-id="${CSS.escape(id)}"]`);

  function refocus() {
    if (!view || !inside || $ui.dialog || document.activeElement !== document.body) return;
    if (last?.isConnected) last.focus();
    if (document.activeElement === document.body) ((current && rowElement(current)) || view).focus();
  }

  $effect(() => {
    void order;
    void $ui.dialog;
    void tick().then(refocus);
  });

  onMount(() => {
    ((current && rowElement(current)) || view!).focus();
    return release;
  });

  function onFocusIn(event: FocusEvent) {
    inside = true;
    last = event.target as HTMLElement;
    const id = last.closest("tr")?.dataset.id;
    if (!id) return;
    focused = id;
    focusedAt = order.indexOf(id);
  }

  /** Gone elsewhere on purpose, as opposed to a row or a dialog taking it away. */
  function onFocusOut(event: FocusEvent) {
    const to = event.relatedTarget as Element | null;
    if (to && !view!.contains(to) && !to.closest("dialog")) inside = false;
  }

  /** Tabbing or clicking out of the rows ends the hold of the keys; a row that moved does not. */
  function onListBlur(event: FocusEvent & { currentTarget: HTMLElement }) {
    const to = event.relatedTarget as Node | null;
    if (to && !event.currentTarget.contains(to)) release();
  }

  function onKeydown(event: KeyboardEvent, id: string) {
    keyed = true;
    clearTimeout(keyTimer);
    keyTimer = setTimeout(release, KEY_HOLD_MS);
    const at = order.indexOf(id);
    const to = { ArrowUp: at - 1, ArrowDown: at + 1, Home: 0, End: order.length - 1 }[event.key];
    if (to !== undefined) {
      event.preventDefault();
      rowElement(order[Math.max(0, Math.min(order.length - 1, to))])?.focus();
    } else if (event.ctrlKey && event.code === "KeyA") {
      event.preventDefault();
      selectAll(true);
    } else if (event.target !== event.currentTarget) {
      return; // Enter and Space on the checkbox and the button are their own.
    } else if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void app.activateTab(id);
    } else if (event.key === " ") {
      event.preventDefault();
      if (event.shiftKey) range(id, !picked.has(id));
      else toggle(id);
    } else if (event.key === "Delete" && !event.repeat) void app.closeSession(id);
  }

  function onRowClick(event: MouseEvent, id: string) {
    if (event.shiftKey) range(id, !picked.has(id));
    else if (event.ctrlKey) toggle(id);
    else void app.activateTab(id);
  }

  /** The whole cell is the checkbox's, so that a near miss does not jump to the tab. */
  function onPick(event: MouseEvent, id: string) {
    event.stopPropagation();
    if (event.shiftKey) range(id, !picked.has(id));
    else toggle(id);
  }

  function close(event: MouseEvent, id: string) {
    event.stopPropagation();
    // The second click of a double click would land on the row that took this one's place.
    if (event.detail <= 1) void app.closeSession(id);
  }

  const time = (row: SessionRow, now: number) =>
    row.since === null ? "—" : idleText(Math.max(0, now - row.since));
</script>

<section
  class="sessions"
  aria-labelledby="sessions-title"
  tabindex="-1"
  bind:this={view}
  onfocusin={onFocusIn}
  onfocusout={onFocusOut}
>
  <header>
    <h2 id="sessions-title">Sessions</h2>
    <div class="filter" role="group" aria-label="Show">
      {#each filters as each (each.by)}
        <button aria-pressed={filter === each.by} onclick={() => filterBy(each.by)}>
          {each.label} <span>{each.count}</span>
          {#if each.by === "waiting" && seen}<span>+{seen} seen</span>{/if}
        </button>
      {/each}
    </div>
    <button
      class="help"
      aria-label={LEGEND_TITLE}
      aria-haspopup="dialog"
      title={LEGEND_TITLE}
      onclick={() => app.openLegend()}>?</button
    >
    <button
      class="dismiss"
      aria-label="Close the Sessions view"
      title="Back to the terminal (Esc)"
      onclick={() => app.hideSessions()}>×</button
    >
  </header>
  {#if !all.length}
    <div class="empty">
      <p>No Claude sessions.</p>
      <p>Every tab opened with a Claude profile is listed here, from all projects.</p>
    </div>
  {:else}
    <div class="tools">
      <button
        class="action"
        disabled={!selected.length}
        onclick={() => void app.closeSelected(selected)}
        >Close selected{selected.length ? ` (${selected.length})` : ""}</button
      >
      <span class="by-time">
        <button class="action" disabled={!idle} onclick={() => void app.closeIdle(hours!)}
          >Close idle{idle ? ` (${idle})` : ""}</button
        >
        <label>
          for more than
          <input type="number" min="0.5" step="any" aria-label="Hours idle" bind:value={hours} />
          {hours === 1 ? "hour" : "hours"}
        </label>
      </span>
      {#if projectGroups.length}
        <span class="by-group">
          <label>
            Project group
            <select
              value={scope}
              onchange={(e) => {
                release();
                held = [];
                chosen = e.currentTarget.value;
              }}
            >
              <option value="">All</option>
              {#each projectGroups as group (group.id)}
                <option value={group.id}>{group.name}</option>
              {/each}
              <option value="none">No project group</option>
            </select>
          </label>
          <label><input type="checkbox" bind:checked={grouping} /> Group by project group</label>
        </span>
      {/if}
    </div>
    <div class="scroll">
      <table role="grid" aria-multiselectable="true" aria-labelledby="sessions-title">
        <thead>
          <tr>
            <th class="pick">
              <input
                type="checkbox"
                aria-label="Select all"
                checked={order.length > 0 && selected.length === order.length}
                indeterminate={selected.length > 0 && selected.length < order.length}
                onclick={(e) => selectAll(e.currentTarget.checked)}
              />
            </th>
            <th class="state" aria-sort={ariaSort("state")}>
              <button title="Sort by state" onclick={() => sortBy("state")}>
                <span class="heading">Status</span>
              </button>
            </th>
            <th>Name</th>
            <th class="project">Project</th>
            <th class="group">Group</th>
            <th class="time" aria-sort={ariaSort("idle")}>
              <button title="Sort by idle time" onclick={() => sortBy("idle")}>For</button>
            </th>
            <th class="end"><span class="spoken">Close</span></th>
          </tr>
        </thead>
        <tbody
          onpointerenter={() => (pointed = true)}
          onpointerleave={() => (pointed = false)}
          onfocusout={onListBlur}
        >
          {#each listed as line (line.key)}
            {#if !line.row}
              <tr class="heading">
                <th colspan="7" scope="colgroup">
                  <!-- Not `none`, which is the box of an empty list. -->
                  <span
                    class={["chip", { plain: !line.color }]}
                    style:--group={line.color}
                    aria-hidden="true"
                  ></span>
                  {line.heading}
                </th>
              </tr>
            {:else}
              {const row = $derived(line.row)}
              <tr
                data-id={row.id}
                class={[row.indicator, { picked: picked.has(row.id), current: row.id === onScreen }]}
                tabindex={row.id === current ? 0 : -1}
                aria-selected={picked.has(row.id)}
                onclick={(e) => onRowClick(e, row.id)}
                onkeydown={(e) => onKeydown(e, row.id)}
              >
                <!-- svelte-ignore a11y_click_events_have_key_events (Space on the row does it) -->
                <td class="pick" onclick={(e) => onPick(e, row.id)}>
                  <input
                    type="checkbox"
                    tabindex={row.id === current ? 0 : -1}
                    aria-label="Select {row.name}"
                    checked={picked.has(row.id)}
                    onclick={(e) => onPick(e, row.id)}
                  />
                </td>
                <td class="state" title={row.text}>
                  <span class="dot" aria-hidden="true">
                    <StatusDot indicator={row.indicator} text={row.text} command={row.command} />
                  </span>
                  <span class="label">{row.label}</span>
                </td>
                <td class="name" title={[row.name, row.twin].filter(Boolean).join("\n")}>
                  <div>
                    {#if row.group}
                      <span
                        class={["chip", "inline", { plain: !row.group.color }]}
                        style:--group={row.group.color}
                        title={row.group.name}
                        aria-hidden="true"
                      ></span>
                    {/if}
                    <span class="text">{row.name}</span>
                    {#if row.twin}<TwinMark text={row.twin} />{/if}
                  </div>
                </td>
                <td class="project" title={row.project}>{row.project}</td>
                <td class="group" title={row.group?.name}>
                  {#if row.group}
                    <span
                      class={["chip", { plain: !row.group.color }]}
                      style:--group={row.group.color}
                      aria-hidden="true"
                    ></span>
                    {row.group.name}
                  {/if}
                </td>
                <td class={["time", { waits: isWaiting(row.indicator) || row.indicator === "attention" }]}>
                  {time(row, $clock)}
                </td>
                <td class="end">
                  <button
                    tabindex={row.id === current ? 0 : -1}
                    aria-label="Close {row.name}"
                    title="Close (Delete)"
                    onclick={(e) => close(e, row.id)}>×</button
                  >
                </td>
              </tr>
            {/if}
          {/each}
        </tbody>
      </table>
      {#if !order.length}
        <div class="none">
          <p>{scope && !rows.length ? "No session in this project group." : NONE[filter]}</p>
          <button
            class="action"
            onclick={() => {
              chosen = "";
              filterBy("all");
            }}>Show all</button
          >
        </div>
      {/if}
    </div>
  {/if}
  <p class="note" role="status">{$ui.sessionsNote}</p>
</section>

<style>
  .sessions {
    position: absolute;
    inset: 0;
    z-index: 10;
    display: flex;
    flex-direction: column;
    container-type: inline-size;
    color-scheme: dark;
    background: var(--bg);
  }
  header {
    display: flex;
    flex: none;
    align-items: center;
    gap: 12px;
    padding: 4px 8px 4px 16px;
    background: var(--panel);
    border-bottom: 1px solid var(--line);
  }
  h2 {
    margin: 0;
    font-size: 15px;
  }
  .filter {
    display: flex;
    padding: 2px;
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: 6px;
  }
  .filter button {
    padding: 1px 10px;
    color: var(--dim);
    border-radius: 4px;
  }
  .filter button:hover {
    color: var(--text);
  }
  .filter button[aria-pressed="true"] {
    color: var(--bright);
    background: var(--selected);
  }
  .filter span {
    margin-left: 3px;
    font-size: 11px;
    font-variant-numeric: tabular-nums;
  }
  .none {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    padding: 32px 16px;
    color: var(--dim);
  }
  .none p {
    margin: 0;
  }
  .help {
    margin-left: auto;
  }
  .help,
  .dismiss {
    flex: none;
    width: 26px;
    height: 24px;
    color: var(--dim);
    font-size: 16px;
  }
  .help:hover,
  .dismiss:hover,
  .end button:hover {
    color: var(--text);
    background: var(--hover);
  }
  .tools {
    display: flex;
    flex: none;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 24px;
    padding: 8px 16px;
    border-bottom: 1px solid var(--line);
  }
  .action {
    padding: 3px 12px;
    border: 1px solid var(--line);
    border-radius: 5px;
  }
  .action:hover:not(:disabled) {
    background: var(--hover);
  }
  .by-time,
  .by-group {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  label {
    color: var(--dim);
  }
  input[type="number"] {
    box-sizing: border-box;
    width: 56px;
    margin: 0 2px;
    padding: 2px 6px;
    color: var(--text);
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: 4px;
    font: inherit;
  }
  select {
    box-sizing: border-box;
    max-width: 220px;
    margin-left: 4px;
    padding: 2px 4px;
    color: var(--text);
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: 4px;
    font: inherit;
  }
  input[type="checkbox"] {
    margin: 0;
    vertical-align: middle;
    accent-color: var(--accent);
  }
  .scroll {
    flex: 1;
    min-height: 0;
    overflow: auto;
    scrollbar-width: thin;
    scrollbar-color: color-mix(in srgb, var(--dim) 45%, transparent) transparent;
  }
  /* Fixed columns: a state that changes its words must not move anything else. */
  table {
    width: 100%;
    table-layout: fixed;
    border-collapse: collapse;
    user-select: none;
  }
  th {
    position: sticky;
    top: 0;
    z-index: 1;
    height: 26px;
    padding: 0 8px;
    color: var(--dim);
    background: var(--bg);
    box-shadow: 0 1px 0 var(--line);
    font-size: 11px;
    font-weight: 600;
    text-align: left;
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }
  th button {
    font-weight: inherit;
    text-transform: inherit;
    letter-spacing: inherit;
  }
  th button:hover,
  th[aria-sort] {
    color: var(--text);
  }
  th[aria-sort="ascending"] button::after {
    content: " ▲";
    font-size: 8px;
  }
  th[aria-sort="descending"] button::after {
    content: " ▼";
    font-size: 8px;
  }
  .pick {
    width: 24px;
    padding-left: 12px;
  }
  th.state {
    width: 190px;
  }
  th.project {
    width: 18%;
  }
  th.group {
    width: 18%;
  }
  th.time {
    width: 46px;
    text-align: right;
  }
  th.end {
    width: 30px;
  }
  td {
    height: 28px;
    padding: 0 8px;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  td.pick {
    padding: 0 8px 0 12px;
    text-overflow: clip;
  }
  td.end,
  th.end {
    padding: 0 4px 0 0;
  }
  .end button {
    width: 24px;
    height: 22px;
    color: var(--dim);
  }
  tbody tr {
    cursor: pointer;
    scroll-margin: 28px 0 2px;
  }
  tbody tr.heading {
    cursor: default;
  }
  .heading th {
    position: static;
    height: 28px;
    padding-left: 12px;
    overflow: hidden;
    color: var(--text);
    box-shadow: 0 1px 0 var(--line);
    letter-spacing: normal;
    text-overflow: ellipsis;
    text-transform: none;
    vertical-align: bottom;
    white-space: nowrap;
  }
  tbody tr:not(.heading):hover {
    background: var(--hover);
  }
  tbody tr.attention {
    background: color-mix(in srgb, var(--attention) 14%, transparent);
  }
  tbody tr.picked {
    background: var(--selected);
  }
  /* The tab that is on screen behind the view, as in the tree. */
  tbody tr.current td.pick {
    box-shadow: inset 2px 0 0 var(--accent);
  }
  .dot {
    display: inline-flex;
    margin-right: 8px;
    vertical-align: -2px;
  }
  .name div {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .name .text {
    overflow: hidden;
    color: var(--calm);
    text-overflow: ellipsis;
  }
  .waiting .name .text,
  .attention .name .text {
    color: var(--bright);
  }
  .idle .name .text,
  .ended .name .text,
  .off .name .text,
  .off .label,
  .ended .label,
  .idle .label,
  .unknown .label,
  .project,
  .group,
  .time {
    color: var(--dim);
  }
  th.project,
  th.group,
  th.time {
    color: var(--dim);
  }
  th.time[aria-sort] {
    color: var(--text);
  }
  .attention .label {
    color: var(--attention);
  }
  .time {
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    text-align: right;
  }
  .waiting .time.waits,
  .seen .time.waits,
  .attention .time.waits {
    color: var(--text);
  }
  .chip {
    display: inline-block;
    flex: none;
    width: 8px;
    height: 8px;
    margin-right: 4px;
    background: var(--group);
    border-radius: 2px;
  }
  .chip.plain {
    box-sizing: border-box;
    border: 1px solid var(--dim);
  }
  .chip.inline {
    display: none;
    margin: 0;
  }
  .empty {
    display: flex;
    flex: 1;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 16px;
    color: var(--dim);
    text-align: center;
  }
  .empty p {
    margin: 0;
  }
  .note {
    flex: none;
    margin: 0;
    padding: 0 16px;
    color: var(--warn);
    overflow-wrap: anywhere;
  }
  .note:not(:empty) {
    padding-block: 6px;
    border-top: 1px solid var(--line);
  }
  .spoken {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
  /* A narrow window: the group is a chip before the name, then the state is its dot alone, and
     last the project goes. */
  @container (max-width: 720px) {
    .group {
      display: none;
    }
    .chip.inline {
      display: inline-block;
    }
  }
  @container (max-width: 560px) {
    th.state {
      width: 16px;
    }
    th.project {
      width: 26%;
    }
    .label,
    .heading {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
    .dot {
      margin: 0;
    }
  }
  @container (max-width: 420px) {
    .project {
      display: none;
    }
  }
</style>

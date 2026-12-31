<script lang="ts">
  import { tick } from "svelte";
  import type { BackgroundActivity, Project, SearchResult, SearchScope, SearchSpan } from "../lib/contract";
  import type { AppController } from "../lib/state/controller";
  import { exactDate, openWith, relativeDate } from "../lib/state/pastSessions";
  import { marked, scopeOf, searchable, searchSummary } from "../lib/state/sessionSearch";
  import { sectionOf } from "../lib/state/sections";
  import { activeProject } from "../lib/state/snapshot";
  import { activityText } from "../lib/state/background";
  import { backgroundSession, WORDS } from "../lib/state/markWords";
  import BackgroundMark from "./BackgroundMark.svelte";
  import Chevron from "./Chevron.svelte";
  import { fromPointer, menu, type MenuItem } from "./menu";
  import OpenMark from "./OpenMark.svelte";
  import { pieces } from "./pieces";
  import SearchField from "./SearchField.svelte";
  import SearchSnippets from "./SearchSnippets.svelte";

  let { app }: { app: AppController } = $props();
  const ui = $derived(app.state);
  const open = $derived(!sectionOf($ui.sections, "past").collapsed);
  // svelte-ignore state_referenced_locally
  const past = app.past.state;
  const project = $derived(activeProject($ui.snapshot));
  /** By project, what was picked in "Open with". */
  let picked = $state<Record<string, string>>({});
  /** A row may be of another project, which has its own profile. */
  const targetOf = (of: Project | null | undefined) =>
    openWith($ui.settings?.profiles ?? [], of?.lastClaudeProfileId ?? null, of ? (picked[of.id] ?? null) : null);
  const target = $derived(targetOf(project));

  // svelte-ignore state_referenced_locally
  const search = app.search.state;
  /** With enough text in the field the rows are the results. */
  const searching = $derived(searchable($search.text));
  const scope = $derived(scopeOf($search));
  const byId = $derived(new Map($ui.snapshot?.projects.map((p) => [p.id, p])));
  interface Row {
    id: string;
    projectId: string | undefined;
    title: string | null;
    titleSpans: SearchSpan[];
    lastActivity: string | null;
    background?: BackgroundActivity | null;
    result: SearchResult | null;
  }
  /** One row per result for as long as it is there, so that a new batch leaves it alone. */
  const made = new WeakMap<SearchResult, Row>();
  function rowOf(r: SearchResult): Row {
    const row = made.get(r) ?? { ...r, id: r.session, projectId: r.project, result: r };
    made.set(r, row);
    return row;
  }
  const rows = $derived<Row[]>(
    searching
      ? $search.results.slice(0, $search.limit).map(rowOf)
      : $past.sessions.map((s) => ({ ...s, projectId: project?.id, titleSpans: [], result: null })),
  );
  const now = $derived(searching ? $search.searchedAt : $past.loadedAt);
  let field = $state<ReturnType<typeof SearchField>>();
  const inTabs = $derived(
    new Set($ui.snapshot?.projects.flatMap((p) => p.tabs.map((t) => t.claudeSessionId))),
  );
  /** The one row the Tab key stops at; the arrows move among the rest. */
  let current = $state(0);
  const stop = $derived(current < rows.length ? current : 0);

  const selected = $derived(new Set($past.selected));
  let section: HTMLElement;
  /** A Space used on a selection must not also click the row on its way up. */
  let spaceTaken = false;

  const buttons = () => [...section.querySelectorAll<HTMLButtonElement>("li button")];

  // After whatever closed a dialog has given the focus back to the terminal.
  $effect(() => {
    const at = $past.focus;
    if (at === null || $past.status === "loading") return;
    void tick().then(() =>
      setTimeout(() => {
        app.past.focusRow(null);
        const all = buttons();
        const row = all[Math.min(at, all.length - 1)];
        (at < 0 || !row ? section.querySelector<HTMLButtonElement>("h2 button") : row)?.focus();
      }),
    );
  });

  function onKeydown(event: KeyboardEvent, index: number) {
    const session = rows[index];
    const last = rows.length - 1;
    const next = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: last }[event.key];
    if (next !== undefined) {
      const to = Math.min(last, Math.max(0, next));
      if (event.shiftKey) app.past.pickTo(rows[to].id, session.id);
      buttons()[to]?.focus();
    } else if (event.key === " " && event.ctrlKey) {
      spaceTaken = true;
      app.past.pick(session.id);
    } else if (event.key === "Escape" && selected.size) {
      app.past.clearSelection();
      event.stopPropagation();
    } else if (event.key === "Escape" && $search.text) {
      app.search.close();
      field?.focus();
      event.stopPropagation();
    } else if (event.key === "Enter" && searching && $search.stale) {
      // A row of an earlier text: only the click that would follow is stopped.
    } else if (event.key === "Delete" && !event.ctrlKey && !event.altKey) {
      void app.deleteSessions(selected.size ? [...$past.selected] : [session.id]);
    } else return;
    event.preventDefault();
  }

  function onClick(event: MouseEvent, session: Row) {
    if (event.ctrlKey) app.past.pick(session.id);
    else if (event.shiftKey) app.past.pickTo(session.id);
    else {
      app.past.clearSelection();
      resume(session);
    }
  }

  function resume(session: Row, profileId?: string) {
    const of = byId.get(session.projectId ?? "");
    const profile = profileId ?? targetOf(of).selected;
    if (of && profile) void app.openSession(of.id, profile, session.id);
  }

  function openFirst() {
    if (!searching) return;
    const from = section.ownerDocument.activeElement;
    app.search.first((result) => {
      // Not when the keyboard has gone elsewhere while the result was waited for.
      if (section.ownerDocument.activeElement === from) resume(rowOf(result));
    });
  }

  async function showMore() {
    const drawn = rows.length;
    app.search.more();
    await tick();
    buttons()[drawn]?.focus();
  }

  function onSearch(text: string) {
    app.past.clearSelection();
    current = 0;
    app.search.setText(text);
  }

  function escapeSearch() {
    if ($search.text) return onSearch("");
    app.focusTerminal(app.main);
  }

  async function onContextMenu(event: MouseEvent & { currentTarget: HTMLElement }, session: Row) {
    event.preventDefault();
    event.stopPropagation();
    const row = event.currentTarget;
    const byPointer = fromPointer(event);
    const rect = row.getBoundingClientRect();
    const at = {
      x: byPointer ? event.clientX : rect.left,
      y: byPointer ? event.clientY : rect.bottom,
      origin: byPointer ? null : row,
    };
    const show = (items: MenuItem[]) => menu.set({ ...at, items });
    if (selected.has(session.id) && selected.size > 1) {
      const ids = [...$past.selected];
      show([{ label: `Delete ${ids.length} sessions…`, run: () => void app.deleteSessions(ids) }]);
      return;
    }
    if (!selected.has(session.id)) app.past.clearSelection();
    const plan = (await app.planDelete([session.id]))?.[0];
    if (!row.isConnected) return;
    const of = byId.get(session.projectId ?? "");
    const missing = !!of?.missing;
    const running = plan?.tabId && !plan.heldByTab && plan.blocked ? plan.tabId : null;
    const items: MenuItem[] = [
      { label: "Open", disabled: missing, run: () => resume(session) },
      {
        label: "Open with profile…",
        disabled: missing,
        run: () =>
          show(
            targetOf(of).choices.map((profile) => ({
              label: profile.name,
              color: profile.color ?? null,
              run: () => resume(session, profile.id),
            })),
          ),
      },
      { label: "Copy session ID", separated: true, run: () => app.copyText(session.id) },
      { label: "Reveal transcript in Explorer", run: () => void app.revealSession(session.id) },
    ];
    if (running) {
      items.push({ label: "Go to its tab", separated: true, run: () => void app.activateTab(running) });
    }
    items.push({
      label: "Delete session…",
      separated: !running,
      disabled: !!plan?.blocked,
      note: plan?.blocked ?? undefined,
      run: () => void app.deleteSessions([session.id]),
    });
    show(items);
  }
</script>

<section bind:this={section} class="past" aria-label="Past sessions">
  <div class="head">
    <h2>
      <button data-section-head aria-expanded={open} onclick={() => app.toggleSection("past")}>
        <Chevron {open} />
        <span>Past sessions</span>
      </button>
    </h2>
    {#if open && project && !searching}
      <button
        class="refresh"
        aria-label="Refresh past sessions"
        title="Refresh"
        onclick={() => void app.past.load()}>↻</button
      >
    {/if}
  </div>
  {#if open}
    {#if !project}
      <p>No project selected.</p>
    {:else if !target.selected}
      <p>No Claude profile is defined. <button class="link" onclick={() => app.openSettings()}>Open Settings</button></p>
    {:else}
      {#if target.choices.length > 1}
        <label>
          Open with
          <span
            class="swatch"
            style:background={target.choices.find((p) => p.id === target.selected)?.color}
            aria-hidden="true"
          ></span>
          <select
            value={target.selected}
            onchange={(e) => (picked[project.id] = e.currentTarget.value)}
          >
            {#each target.choices as profile (profile.id)}
              <option value={profile.id}>{profile.name}</option>
            {/each}
          </select>
        </label>
      {/if}
      <SearchField
        bind:this={field}
        value={$search.text}
        oninput={onSearch}
        onenter={openFirst}
        ondown={() => buttons()[0]?.focus()}
        onescape={escapeSearch}
      />
      <!-- While there is text, the choices and the results scroll as one: the section is low. -->
      <div class={{ scroll: true, typed: !!$search.text }}>
      {#if $search.text}
        <div class="choices">
          <select
            aria-label="Where to search"
            value={scope}
            onchange={(e) => app.search.setScope(e.currentTarget.value as SearchScope)}
          >
            <option value="project">This project</option>
            {#if $search.groupId}<option value="group">This project group</option>{/if}
            <option value="all">All projects</option>
          </select>
          <label
            class="tools"
            title="Also search what tools were given and returned, attached files, the output of ! commands and messages from other sessions"
          >
            <input
              type="checkbox"
              checked={$search.toolOutput}
              onchange={(e) => app.search.setToolOutput(e.currentTarget.checked)}
            />
            Include tool output
          </label>
        </div>
      {/if}
      <div role="status">
        {#if searching}
          <p class={{ error: $search.status === "error" }}>{searchSummary($search)}</p>
        {:else if $search.text}
          <p>Type at least 2 characters.</p>
        {/if}
        {#if searching}
          <!-- Nothing about the list while the results are there. -->
        {:else if $past.status === "loading" && !$past.sessions.length}
          <p>Loading...</p>
        {:else if $past.status === "error"}
          <p class="error">Could not read the sessions: {$past.error}</p>
        {:else if $past.status === "ready" && !$past.sessions.length}
          <p>No past sessions in this project.</p>
        {/if}
      </div>
      <ul aria-busy={searching ? $search.status === "searching" : $past.status === "loading"}>
        {#each rows as session, index (session.id)}
          {const title = $derived(session.title ?? "Untitled session")}
          {const opened = $derived(inTabs.has(session.id))}
          {const picked = $derived(selected.has(session.id))}
          {const of = $derived(byId.get(session.projectId ?? ""))}
          {const elsewhere = $derived(of && of.id !== project.id ? of.name : null)}
          <li class={{ found: !!session.result }}>
            <button
              class={{ picked }}
              tabindex={index === stop ? 0 : -1}
              disabled={of?.missing}
              title={[
                title,
                elsewhere,
                exactDate(session.lastActivity),
                opened ? WORDS.openInTab : "",
                session.background ? backgroundSession(activityText(session.background)) : "",
              ]
                .filter(Boolean)
                .join("\n")}
              onfocus={() => (current = index)}
              onkeydown={(e) => onKeydown(e, index)}
              onkeyup={(e) => {
                if (e.key === " " && spaceTaken) e.preventDefault();
                spaceTaken = false;
              }}
              onclick={(e) => onClick(e, session)}
              oncontextmenu={(e) => void onContextMenu(e, session)}
            >
              {#if picked}<span class="spoken">Selected:</span>{/if}
              <span class={{ line: true, marked: session.titleSpans.length > 0 }}>
                <span class="dot">
                  {#if opened}<OpenMark /><span class="spoken">{WORDS.openInTab}:</span>{/if}
                </span>
                <span class="title">
                  {#if session.titleSpans.length}
                    {#each pieces(title, marked(session.titleSpans)) as piece, i (i)}{#if piece.hit}<mark
                          >{piece.text}</mark
                        >{:else}{piece.text}{/if}{/each}
                  {:else}{title}{/if}
                </span>
                {#if session.background}<BackgroundMark activity={session.background} />{/if}
                <span class="date">{relativeDate(session.lastActivity, now)}</span>
              </span>
              {#if session.result}<SearchSnippets result={session.result} project={elsewhere} />{/if}
            </button>
          </li>
        {/each}
      </ul>
      {#if searching && $search.results.length > rows.length}
        <button class="link showmore" onclick={() => void showMore()}>Show more</button>
      {/if}
      </div>
    {/if}
  {/if}
</section>

<style>
  .past {
    display: flex;
    flex-direction: column;
    min-height: 0;
    overflow: hidden;
  }
  .head {
    display: flex;
    flex: none;
    align-items: center;
    padding-right: 4px;
  }
  h2 {
    flex: 1;
    margin: 0;
    font-size: 11px;
  }
  .refresh {
    width: 22px;
    color: var(--dim);
  }
  p {
    margin: 0;
    padding: 2px 12px 6px 20px;
    color: var(--dim);
  }
  .error {
    color: var(--error);
    overflow-wrap: anywhere;
  }
  .link {
    color: var(--accent);
  }
  .showmore {
    display: block;
    flex: none;
    min-height: 24px;
    padding: 0 8px 2px 22px;
  }
  label {
    display: flex;
    flex: none;
    align-items: center;
    gap: 6px;
    padding: 0 8px 4px 20px;
    color: var(--dim);
  }
  .swatch {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 2px;
  }
  select {
    flex: 1;
    min-width: 0;
    color: var(--text);
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: 3px;
    font: inherit;
  }
  ul {
    flex: 1;
    min-height: 0;
    margin: 0;
    padding: 0 0 4px;
    overflow-y: auto;
    list-style: none;
  }
  li {
    /* Rows out of sight are not laid out: the list may hold hundreds. */
    content-visibility: auto;
    contain-intrinsic-size: auto 24px;
  }
  li.found {
    contain-intrinsic-size: auto 56px;
  }
  li button {
    display: block;
    width: 100%;
    min-height: 24px;
    padding: 0 8px 0 0;
    text-align: left;
  }
  .found button {
    padding-bottom: 4px;
  }
  .line {
    display: flex;
    align-items: center;
    height: 24px;
  }
  /* Two lines where the title holds a match, which one line would often cut off. */
  .line.marked {
    height: auto;
    min-height: 24px;
  }
  .marked .title {
    display: -webkit-box;
    overflow-wrap: anywhere;
    white-space: normal;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    line-height: 16px;
  }
  mark {
    color: var(--text);
    background: none;
    font-weight: 600;
  }
  .scroll {
    display: contents;
  }
  .scroll.typed {
    display: block;
    flex: 1;
    min-height: 0;
    overflow-y: auto;
  }
  .typed ul {
    overflow: visible;
  }
  .choices {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px 8px;
    padding: 0 6px 4px;
    color: var(--dim);
    font-size: 11px;
  }
  .choices select {
    flex: 1 1 80px;
  }
  .tools {
    gap: 4px;
    padding: 0;
    white-space: nowrap;
  }
  .tools input {
    margin: 0;
  }
  li button:hover:not(:disabled) {
    background: var(--hover);
  }
  li button.picked,
  li button.picked:hover {
    background: var(--hover);
    box-shadow: inset 2px 0 var(--accent);
  }
  .dot {
    flex: none;
    width: 22px;
    font-size: 9px;
    text-align: center;
  }
  .title {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .date {
    flex: none;
    margin-left: 6px;
    color: var(--dim);
    font-size: 11px;
  }
  .spoken {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
</style>

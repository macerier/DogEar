<script lang="ts">
  import { tick } from "svelte";
  import type { PastSession } from "../lib/contract";
  import type { AppController } from "../lib/state/controller";
  import { exactDate, openWith, relativeDate } from "../lib/state/pastSessions";
  import { activeProject } from "../lib/state/snapshot";
  import { activityText } from "../lib/state/background";
  import BackgroundMark from "./BackgroundMark.svelte";
  import { menu, type MenuItem } from "./menu";

  let { app }: { app: AppController } = $props();
  const ui = $derived(app.state);
  // svelte-ignore state_referenced_locally
  const past = app.past.state;
  const project = $derived(activeProject($ui.snapshot));
  /** By project, what was picked in "Open with". */
  let picked = $state<Record<string, string>>({});
  const target = $derived(
    openWith(
      $ui.settings?.profiles ?? [],
      project?.lastClaudeProfileId ?? null,
      project ? (picked[project.id] ?? null) : null,
    ),
  );
  const inTabs = $derived(
    new Set($ui.snapshot?.projects.flatMap((p) => p.tabs.map((t) => t.claudeSessionId))),
  );
  /** The one row the Tab key stops at; the arrows move among the rest. */
  let current = $state(0);
  const stop = $derived(current < $past.sessions.length ? current : 0);

  const selected = $derived(new Set($past.selected));
  let section: HTMLElement;
  /** A Space used on a selection must not also click the row on its way up. */
  let spaceTaken = false;

  const rowsIn = () => [...section.querySelectorAll<HTMLButtonElement>("li button")];

  // After whatever closed a dialog has given the focus back to the terminal.
  $effect(() => {
    const at = $past.focus;
    if (at === null || $past.status === "loading") return;
    void tick().then(() =>
      setTimeout(() => {
        app.past.focusRow(null);
        const rows = rowsIn();
        const row = rows[Math.min(at, rows.length - 1)];
        (at < 0 || !row ? section.querySelector<HTMLButtonElement>("h2 button") : row)?.focus();
      }),
    );
  });

  function onKeydown(event: KeyboardEvent, index: number) {
    const session = $past.sessions[index];
    const last = $past.sessions.length - 1;
    const next = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: last }[event.key];
    if (next !== undefined) {
      const to = Math.min(last, Math.max(0, next));
      if (event.shiftKey) app.past.pickTo($past.sessions[to].id, session.id);
      rowsIn()[to]?.focus();
    } else if (event.key === " " && event.ctrlKey) {
      spaceTaken = true;
      app.past.pick(session.id);
    } else if (event.key === "Escape" && selected.size) {
      app.past.clearSelection();
      event.stopPropagation();
    } else if (event.key === "Delete" && !event.ctrlKey && !event.altKey) {
      void app.deleteSessions(selected.size ? [...$past.selected] : [session.id]);
    } else return;
    event.preventDefault();
  }

  function onClick(event: MouseEvent, session: PastSession) {
    if (event.ctrlKey) app.past.pick(session.id);
    else if (event.shiftKey) app.past.pickTo(session.id);
    else {
      app.past.clearSelection();
      open(session.id);
    }
  }

  function open(sessionId: string, profileId = target.selected) {
    if (project && profileId) void app.openSession(project.id, profileId, sessionId);
  }

  async function onContextMenu(event: MouseEvent & { currentTarget: HTMLElement }, session: PastSession) {
    event.preventDefault();
    event.stopPropagation();
    const row = event.currentTarget;
    const byPointer = event.clientX > 0 || event.clientY > 0;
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
    const missing = !!project?.missing;
    const running = plan?.tabId && !plan.heldByTab && plan.blocked ? plan.tabId : null;
    const items: MenuItem[] = [
      { label: "Open", disabled: missing, run: () => open(session.id) },
      {
        label: "Open with profile…",
        disabled: missing,
        run: () =>
          show(
            target.choices.map((profile) => ({
              label: profile.name,
              color: profile.color ?? null,
              run: () => open(session.id, profile.id),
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

<section bind:this={section} class={["past", { open: $past.open }]} aria-label="Past sessions">
  <div class="head">
    <h2>
      <button aria-expanded={$past.open} onclick={() => app.past.toggle()}>
        <span aria-hidden="true">{$past.open ? "▾" : "▸"}</span> Past sessions
      </button>
    </h2>
    {#if $past.open && project}
      <button
        class="refresh"
        aria-label="Refresh past sessions"
        title="Refresh"
        onclick={() => void app.past.load()}>↻</button
      >
    {/if}
  </div>
  {#if $past.open}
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
      <div role="status">
        {#if $past.status === "loading" && !$past.sessions.length}
          <p>Loading...</p>
        {:else if $past.status === "error"}
          <p class="error">Could not read the sessions: {$past.error}</p>
        {:else if $past.status === "ready" && !$past.sessions.length}
          <p>No past sessions in this project.</p>
        {/if}
      </div>
      <ul aria-busy={$past.status === "loading"}>
        {#each $past.sessions as session, index (session.id)}
          {const title = $derived(session.title ?? "Untitled session")}
          {const opened = $derived(inTabs.has(session.id))}
          {const picked = $derived(selected.has(session.id))}
          <li>
            <button
              class={{ picked }}
              tabindex={index === stop ? 0 : -1}
              disabled={project.missing}
              title={[
                title,
                exactDate(session.lastActivity),
                opened ? "Open in a tab" : "",
                session.background ? `Background session, ${activityText(session.background)}` : "",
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
              <span class="dot">
                {#if opened}<span aria-hidden="true">●</span><span class="spoken">Open in a tab:</span>{/if}
              </span>
              <span class="title">{title}</span>
              {#if session.background}<BackgroundMark activity={session.background} />{/if}
              <span class="date">{relativeDate(session.lastActivity, $past.loadedAt)}</span>
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  {/if}
</section>

<style>
  .past {
    display: flex;
    flex: none;
    flex-direction: column;
    border-top: 1px solid var(--line);
  }
  .past.open {
    flex: 1 1 50%;
    min-height: 0;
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
  h2 button {
    width: 100%;
    padding: 8px 8px 6px;
    color: var(--dim);
    font-weight: 600;
    text-align: left;
    text-transform: uppercase;
    letter-spacing: 0.06em;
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
  li button {
    display: flex;
    align-items: center;
    width: 100%;
    height: 24px;
    padding-right: 8px;
    text-align: left;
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
    color: var(--ok);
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

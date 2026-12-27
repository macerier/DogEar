<script lang="ts">
  import type { AppController } from "../lib/state/controller";
  import { exactDate, openWith, relativeDate } from "../lib/state/pastSessions";
  import { activeProject } from "../lib/state/snapshot";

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

  function onKeydown(event: KeyboardEvent & { currentTarget: HTMLElement }, index: number) {
    const last = $past.sessions.length - 1;
    const next = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: last }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const rows = event.currentTarget.closest("ul")!.querySelectorAll<HTMLElement>("button");
    rows[Math.min(last, Math.max(0, next))]?.focus();
  }

  function open(sessionId: string) {
    if (project && target.selected) void app.openSession(project.id, target.selected, sessionId);
  }
</script>

<section class={["past", { open: $past.open }]} aria-label="Past sessions">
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
          <li>
            <button
              tabindex={index === stop ? 0 : -1}
              disabled={project.missing}
              title={[title, exactDate(session.lastActivity), opened ? "Open in a tab" : ""]
                .filter(Boolean)
                .join("\n")}
              onfocus={() => (current = index)}
              onkeydown={(e) => onKeydown(e, index)}
              onclick={() => open(session.id)}
            >
              <span class="dot">
                {#if opened}<span aria-hidden="true">●</span><span class="spoken">Open in a tab:</span>{/if}
              </span>
              <span class="title">{title}</span>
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

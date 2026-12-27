<script lang="ts">
  import type { AppController } from "../lib/state/controller";
  import { kindOf } from "../lib/state/sessions";

  let { app }: { app: AppController } = $props();
  const ui = $derived(app.state);
  const dialog = $derived($ui.dialog);

  const texts = {
    closeSessions: { title: "Close these sessions?", confirm: "Close sessions" },
    closeTab: { title: "Close this terminal?", confirm: "Close terminal" },
    closeGroup: { title: "Close this group?", confirm: "Close group" },
    removeProject: { title: "Remove this project?", confirm: "Remove project" },
    closeApp: { title: "Close DogEar?", confirm: "Close" },
    paste: { title: "Paste multiple lines?", confirm: "Paste" },
    deleteProfile: { title: "Delete this profile?", confirm: "Delete profile" },
  };

  // Modal: the rest of the window is inert, and Escape raises `cancel`.
  function show(element: HTMLDialogElement) {
    element.showModal();
    element.querySelector<HTMLButtonElement>("[data-default]")?.focus();
  }

  // The quick way to accept a paste; a reflex Enter after Ctrl+V cannot produce it.
  function onKeydown(event: KeyboardEvent) {
    if (dialog?.type !== "paste" || event.code !== "KeyP" || event.repeat) return;
    if (!event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    void app.confirmDialog();
  }
</script>

{#if dialog}
  {#key dialog}
    <dialog
      {@attach show}
      aria-labelledby="dialog-title"
      onkeydown={onKeydown}
      oncancel={(e) => {
        e.preventDefault();
        app.cancelDialog();
      }}
    >
      <h1 id="dialog-title">
        {dialog.type === "closeSessions" && dialog.items.length === 1
          ? "Close this session?"
          : texts[dialog.type].title}
      </h1>
      {#if dialog.type === "closeSessions"}
        {const busy = $derived(dialog.items.filter((i) => kindOf(i.indicator) !== "rests").length)}
        {#if dialog.hours !== null}
          <p>Waiting for you for more than {dialog.hours} {dialog.hours === 1 ? "hour" : "hours"}:</p>
        {/if}
        <ul class="sessions">
          {#each dialog.items as item (item.id)}
            <li>
              <strong>{item.name}</strong>
              <span class="project">{item.project}</span>
              <span class="state">{item.idle === null ? item.label : `idle ${item.idle}`}</span>
              {#if item.processes.length}<small>Running: {item.processes.join(", ")}</small>{/if}
            </li>
          {/each}
        </ul>
        {#if busy}
          <p class="warning">
            {busy === 1
              ? "1 of them is still working or needs your answer."
              : `${busy} of them are still working or need your answer.`}
            Closing stops what they are doing.
          </p>
        {/if}
        <p class="dim">The conversations stay in Past sessions.</p>
      {:else if dialog.type === "paste"}
        <p>
          {dialog.lines === 1 ? "1 line, ending with Enter" : `${dialog.lines} lines`}. The shell may run
          the text as soon as it arrives.
        </p>
        <pre>{dialog.shown}</pre>
        {#if dialog.hidden}
          <p>{dialog.hidden} more {dialog.hidden === 1 ? "line is" : "lines are"} not shown.</p>
        {/if}
      {:else if dialog.type === "deleteProfile"}
        <p class="name"><strong>{dialog.name}</strong></p>
        <p>
          {#if dialog.tabs === 0}
            No open tab uses it.
          {:else if dialog.tabs === 1}
            1 open tab uses it. It keeps running as it is and comes back as Shell when it is started
            again.
          {:else}
            {dialog.tabs} open tabs use it. They keep running as they are and come back as Shell when they
            are started again.
          {/if}
        </p>
        {#if dialog.isDefault}<p>It is the default for new tabs; Shell takes its place.</p>{/if}
      {:else if dialog.items.length || dialog.type === "closeGroup"}
        {#if dialog.type === "closeGroup"}
          {#if dialog.changed}<p>The group has changed since you were asked.</p>{/if}
          <p class="name">
            <strong>{dialog.name}</strong> and its {dialog.tabs === 1 ? "terminal" : `${dialog.tabs} terminals`}
            will be closed.
          </p>
        {/if}
        {#if dialog.items.length}
          <p>These processes are still running and will be stopped:</p>
          <ul>
            {#each dialog.items as item}
              <li><strong>{item.label}</strong> {item.processes.join(", ")}</li>
            {/each}
          </ul>
        {/if}
      {/if}
      <footer>
        <!-- Enter cancels: nothing is killed or run by a reflex. -->
        <button data-default onclick={() => app.cancelDialog()}>Cancel</button>
        <button
          class="primary"
          aria-keyshortcuts={dialog.type === "paste" ? "Alt+P" : undefined}
          onclick={() => void app.confirmDialog()}
          >{dialog.type === "closeSessions"
            ? `Close ${dialog.items.length} ${dialog.items.length === 1 ? "session" : "sessions"}`
            : texts[dialog.type].confirm}{dialog.type === "paste" ? " (Alt+P)" : ""}</button
        >
      </footer>
    </dialog>
  {/key}
{/if}

<style>
  dialog {
    width: min(480px, 90vw);
    padding: 16px 20px;
    color: var(--text);
    background: var(--raised);
    border: 1px solid var(--line);
    border-radius: 8px;
  }
  dialog::backdrop {
    background: #0009;
  }
  h1 {
    margin: 0 0 8px;
    font-size: 15px;
  }
  pre {
    max-height: 160px;
    padding: 8px;
    overflow: auto;
    background: var(--bg);
    border-radius: 4px;
  }
  .name,
  li {
    overflow-wrap: anywhere;
  }
  ul {
    max-height: 200px;
    padding-left: 18px;
    overflow: auto;
  }
  .sessions {
    max-height: 50vh;
    padding: 0;
    list-style: none;
    border-block: 1px solid var(--line);
  }
  /* Three columns: the name, the project, how long. */
  .sessions li {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 110px) 72px;
    align-items: baseline;
    column-gap: 10px;
    padding: 3px 0;
  }
  .sessions strong {
    font-weight: 600;
  }
  .project,
  .state,
  small,
  .dim {
    color: var(--dim);
  }
  .project {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .state {
    font-variant-numeric: tabular-nums;
    text-align: right;
  }
  small {
    grid-column: 1 / -1;
  }
  .warning {
    color: var(--warn);
  }
  footer {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 14px;
  }
  button {
    padding: 5px 14px;
    border: 1px solid var(--line);
    border-radius: 5px;
  }
  .primary {
    background: var(--accent);
    border-color: var(--accent);
    color: #fff;
  }
</style>

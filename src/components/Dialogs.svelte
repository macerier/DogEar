<script lang="ts">
  import { nameOf } from "../lib/files/paths";
  import { shownName } from "../lib/files/shownName";
  import type { AppController } from "../lib/state/controller";
  import { exactDate } from "../lib/state/pastSessions";
  import { importRisks } from "../lib/state/profileForm";
  import { defaultButton } from "../lib/state/dialogDefault";
  import { kindOf } from "../lib/state/sessions";
  import type { Profile } from "../lib/contract";
  import { freshKeysOnly } from "./dialogKeys";

  let { app }: { app: AppController } = $props();
  const ui = $derived(app.state);
  const dialog = $derived($ui.dialog);

  const texts = {
    closeSessions: { title: "Close these sessions?", confirm: "Close sessions" },
    closeTab: { title: "Close this terminal?", confirm: "Close terminal" },
    closeGroup: { title: "Close this group?", confirm: "Close group" },
    closeTabs: { title: "Close these tabs?", confirm: "Close tabs" },
    removeProject: { title: "Remove this project?", confirm: "Remove project" },
    closeApp: { title: "Close DogEar?", confirm: "Close" },
    paste: { title: "Paste multiple lines?", confirm: "Paste" },
    addProjects: { title: "Add this folder as a project?", confirm: "Add project" },
    copyInto: { title: "Copy into this folder?", confirm: "Replace" },
    deleteProfile: { title: "Delete this profile?", confirm: "Delete profile" },
    deleteSessions: { title: "Delete this session?", confirm: "Delete session" },
    exportProfiles: { title: "Export variables too?", confirm: "Leave them out" },
    importProfiles: { title: "Import these profiles?", confirm: "Import" },
    deletePath: { title: "Delete this file?", confirm: "Delete" },
    runFile: { title: "This will run the file", confirm: "Run" },
    stopping: { title: "Stopping the background session…", confirm: "" },
  };

  /** The project group a drop adds to, by name. */
  const intoGroup = $derived(
    dialog?.type === "addProjects" && dialog.groupId
      ? $ui.snapshot?.projectGroups.find((g) => g.id === dialog.groupId)?.name
      : undefined,
  );

  const importing = $derived(dialog?.type === "importProfiles" ? dialog.profiles : []);
  /** How many names of each kind the copy dialog lists. */
  const LISTED = 8;
  const taken = $derived(dialog?.type === "copyInto" ? dialog : null);

  const added = $derived(`Add ${importing.length} ${importing.length === 1 ? "profile" : "profiles"}`);

  /** The files with unsaved text that closing would touch. */
  const unsaved = $derived(dialog && "files" in dialog ? (dialog.files ?? []) : []);
  const closing = $derived(dialog?.type === "closeApp");
  /** Deleted files whose text is only in their tab. */
  const gone = $derived(dialog && "gone" in dialog ? (dialog.gone ?? []) : []);
  /** Set when a text left unsaved may not be, or will not be, there at the next start. */
  const keep = $derived(dialog?.type === "closeApp" ? dialog.keep : undefined);

  const plans = $derived(dialog?.type === "deleteSessions" ? dialog.plans : []);
  const going = $derived(plans.filter((p) => !p.blocked));
  const skipped = $derived(plans.filter((p) => p.blocked));
  const deleting = $derived(
    !going.length
      ? { title: "Nothing to delete", confirm: "" }
      : going.length === 1
        ? texts.deleteSessions
        : { title: `Delete ${going.length} sessions?`, confirm: `Delete ${going.length} sessions` },
  );
  const sizeText = (bytes: number) =>
    bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

  // Modal: the rest of the window is inert, and Escape raises `cancel`.
  function show(element: HTMLDialogElement) {
    element.showModal();
    element.querySelector<HTMLButtonElement>("[data-default]")?.focus();
  }

  /** What an imported profile would run, where the program alone does not say it. */
  const templates = (profile: Profile) =>
    [profile.launchTemplate && `Start: ${profile.launchTemplate}`, profile.resumeTemplate && `Resume: ${profile.resumeTemplate}`]
      .filter((line): line is string => !!line);

  // A second way to accept a paste from the keyboard.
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
      {@attach freshKeysOnly}
      onclickcapture={(e) => {
        // The second click of a double click began on the question this one replaced.
        if (e.detail <= 1) return;
        e.preventDefault();
        e.stopPropagation();
      }}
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
          : dialog.type === "deleteSessions"
            ? deleting.title
            : dialog.type === "stopping" && dialog.count > 1
              ? "Stopping the background sessions…"
            : dialog.type === "importProfiles" && !importing.length
              ? "Nothing to import"
            : dialog.type === "addProjects" && intoGroup
              ? `Add ${dialog.paths.length > 1 ? "these folders" : "this folder"} to ${intoGroup}?`
            : dialog.type === "addProjects" && dialog.paths.length > 1
              ? "Add these folders as projects?"
            : dialog.type === "deletePath" && dialog.kind === "dir"
              ? "Delete this folder?"
            : dialog.type === "closeTab" && unsaved.length
              ? "Save your changes?"
            : dialog.type === "closeTabs" && dialog.tabs === 1
              ? "Close this tab?"
              : texts[dialog.type].title}
      </h1>
      {#if dialog.type === "stopping"}
        <p role="status">
          This can take up to 15 seconds. Nothing is closed until {dialog.count === 1 ? "it has" : "they have"} stopped.
        </p>
        <progress aria-label="Stopping"></progress>
      {:else if dialog.type === "closeSessions"}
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
            {dialog.items.length === 1
              ? "It is still working or needs your answer."
              : busy === 1
                ? "1 of them is still working or needs your answer."
                : `${busy} of them are still working or need your answer.`}
            {dialog.behind ? "Closing stops what they are doing, except in background sessions." : "Closing stops what they are doing."}
          </p>
        {/if}
        <p class="dim">The conversations stay in Past sessions.</p>
      {:else if dialog.type === "deleteSessions"}
        {#if going.length}
          <p>
            {going.length === 1 ? "The transcript and the other files of this session" : "The transcripts and the other files of these sessions"}
            go to the Recycle Bin ({sizeText(going.reduce((sum, p) => sum + p.size, 0))}).
          </p>
          <!-- The keyboard can scroll it. -->
          <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
          <ul class="doomed" tabindex="0" aria-label="Sessions to delete">
            {#each going as plan (plan.id)}
              <li>
                <strong>{plan.title ?? "Untitled session"}</strong>
                <span class="dim">{exactDate(plan.lastActivity)}</span>
                <small>{plan.transcript}</small>
                {#if plan.heldByTab}
                  <small class="warning">A tab still holds it. At its next start that tab will say the session was not found and start a new one.</small>
                {/if}
              </li>
            {/each}
          </ul>
        {/if}
        {#if skipped.length}
          <p>{going.length ? "Left as they are:" : ""}</p>
          <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
          <ul class="doomed" tabindex="0" aria-label="Sessions left as they are">
            {#each skipped as plan (plan.id)}
              <li>
                <strong>{plan.title ?? "Untitled session"}</strong>
                <small>{plan.blocked}</small>
              </li>
            {/each}
          </ul>
        {/if}
      {:else if dialog.type === "exportProfiles"}
        <p>
          {dialog.names.length === 1 ? "This profile has" : "These profiles have"} variables, in the form or in
          the <code>env</code> block of the extra settings. They can be secrets, such as keys.
        </p>
        <p>Commands, templates, extra arguments and the added prompt are exported as they are.</p>
        <ul>
          {#each dialog.names as name}<li><strong>{name}</strong></li>{/each}
        </ul>
      {:else if dialog.type === "importProfiles"}
        {#if importing.length}
          <p>They are added at the end of the list. Nothing is replaced.</p>
          <p class="warning">A profile can run programs on your computer. Import only from someone you trust.</p>
          <!-- The keyboard can scroll it. -->
          <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
          <ul class="doomed" tabindex="0" aria-label="Profiles to add">
            {#each importing as profile (profile.id)}
              <li>
                <strong>{profile.name}</strong>
                <span class="dim">{profile.command ?? "default shell"}</span>
                {#each templates(profile) as line}<small>{line}</small>{/each}
                {#each importRisks(profile) as line}<small>{line}</small>{/each}
              </li>
            {/each}
          </ul>
        {/if}
        {#if dialog.notes.length}
          <ul aria-label="Notes">
            {#each dialog.notes as note}<li>{note}</li>{/each}
          </ul>
        {/if}
      {:else if dialog.type === "paste"}
        <p>
          {dialog.lines === 1 ? "1 line, ending with Enter" : `${dialog.lines} lines`}. The shell may run
          the text as soon as it arrives.
        </p>
        <pre>{dialog.shown}</pre>
        {#if dialog.hidden}
          <p>{dialog.hidden} more {dialog.hidden === 1 ? "line is" : "lines are"} not shown.</p>
        {/if}
      {:else if dialog.type === "addProjects"}
        {#each dialog.paths as path (path)}
          <p class="name"><strong>{nameOf(path)}</strong><br /><span class="dim">{path}</span></p>
        {/each}
      {:else if dialog.type === "copyInto"}
        {#snippet names(paths: string[])}
          <ul>
            {#each paths.slice(0, LISTED) as path (path)}<li title={path}><strong>{nameOf(path)}</strong></li>{/each}
            {#if paths.length > LISTED}<li class="dim">and {paths.length - LISTED} more</li>{/if}
          </ul>
        {/snippet}
        {#if dialog.conflicts.length}
          <p>
            {dialog.conflicts.length === 1 ? "A file" : `${dialog.conflicts.length} files`} in {dialog.name}
            already {dialog.conflicts.length === 1 ? "has this name" : "have these names"}:
          </p>
          {@render names(dialog.conflicts)}
        {/if}
        {#if dialog.dirty.length}
          <p class="warning">
            Unsaved changes in a tab. The text stays in the tab if the file is replaced:
          </p>
          {@render names(dialog.dirty)}
        {/if}
        {#if dialog.merged.length}
          <p>
            {dialog.merged.length === 1 ? "A folder is" : "Folders are"} already there. What is copied goes
            into {dialog.merged.length === 1 ? "it" : "them"}, and nothing there is removed:
          </p>
          {@render names(dialog.merged)}
        {/if}
        {#if dialog.refused.length}
          <p class="warning">These will not be copied:</p>
          <ul>
            {#each dialog.refused.slice(0, LISTED) as item (item.path)}
              <li><strong>{nameOf(item.path)}</strong> {item.message}</li>
            {/each}
            {#if dialog.refused.length > LISTED}<li class="dim">and {dialog.refused.length - LISTED} more</li>{/if}
          </ul>
        {/if}
      {:else if dialog.type === "deletePath"}
        <p class="name"><strong>{nameOf(dialog.path)}</strong><br /><span class="dim">{dialog.path}</span></p>
        <p>
          {dialog.kind === "dir" ? "The folder and everything in it go" : "It goes"} to the Recycle Bin.
        </p>
        {#if dialog.unsaved}
          <p class="warning">
            {dialog.kind === "file"
              ? "It has unsaved changes. Its tab stays open with the text."
              : dialog.unsaved === 1
                ? "1 open file in it has unsaved changes. Its tab stays open with the text."
                : `${dialog.unsaved} open files in it have unsaved changes. Their tabs stay open with the text.`}
          </p>
        {/if}
      {:else if dialog.type === "runFile"}
        <p class="name">
          <strong class="literal">{shownName(nameOf(dialog.path))}</strong><br />
          <span class="dim literal">{shownName(dialog.path)}</span>
        </p>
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
      {:else if dialog.type === "closeGroup" || dialog.type === "closeTabs"}
        {#if dialog.type === "closeGroup"}
          {#if dialog.changed}<p>The group has changed since you were asked.</p>{/if}
          {const what = $derived(dialog.mixed ? "tab" : "terminal")}
          <p class="name">
            <strong>{dialog.name}</strong> and its {dialog.tabs === 1 ? what : `${dialog.tabs} ${what}s`}
            will be closed.
          </p>
        {:else}
          <p class="name">
            {#if dialog.name !== undefined}<strong>{dialog.name}</strong>:{/if}
            {dialog.tabs === 1 ? "1 tab" : `${dialog.tabs} tabs`} will be closed.
          </p>
        {/if}
        {#each dialog.kinds as kind (kind.kind)}
          {#if kind.alone && kind.rows.length === 1}
            <p class="name"><strong>{kind.rows[0].label}</strong> {kind.alone}</p>
          {:else}
            <p class={{ warning: kind.warning }}>{kind.title}</p>
            <ul>
              {#each kind.rows as row (row.id)}
                <li><strong>{row.label}</strong> {row.detail}</li>
              {/each}
            </ul>
          {/if}
        {/each}
        {#if dialog.claude}<p class="dim">The Claude conversations stay in Past sessions.</p>{/if}
      {:else if dialog.items.length || unsaved.length || gone.length}
        {#if unsaved.length === 1}
          <p class="name"><strong>{unsaved[0]}</strong> has unsaved changes.</p>
        {:else if unsaved.length}
          <p>These files have unsaved changes:</p>
          <ul>
            {#each unsaved as file}
              <li><strong>{file}</strong></li>
            {/each}
          </ul>
        {/if}
        <!-- Where a line below says why the text would not come back, the loss is said there. -->
        {const said = $derived(!unsaved.length && keep)}
        {#if gone.length === 1}
          <p class="name">
            <strong>{gone[0]}</strong> was deleted on disk. Its text exists only here{said ? "." : ", and closing loses it."}
          </p>
        {:else if gone.length}
          <p>These files were deleted on disk. Their text exists only here{said ? ":" : ", and closing loses it:"}</p>
          <ul>
            {#each gone as file}
              <li><strong>{file}</strong></li>
            {/each}
          </ul>
        {/if}
        {#if unsaved.length && keep}
          <p class="warning">
            {keep === "lost"
              ? "The unsaved text could not be kept for next time, so closing without saving loses it."
              : keep === "off"
              ? "DogEar is not saving its state, so unsaved text would not come back at the next start."
              : "DogEar could not save its state, so unsaved text may not come back at the next start."}
          </p>
        {:else if gone.length && keep}
          {const these = $derived(gone.length === 1 ? "this text" : "these texts")}
          <p class="warning">
            {keep === "lost"
              ? `The draft could not be written, so closing loses ${these}.`
              : keep === "off"
              ? `DogEar is not saving its state, so ${these} would not come back at the next start.`
              : `DogEar could not save its state, so ${these} may not come back at the next start.`}
          </p>
        {:else if unsaved.length && closing}
          <p class="dim">Text kept for next time comes back when DogEar starts again.</p>
        {/if}
        {#if dialog.items.length}
          <p>
            {dialog.items.length === 1 && dialog.items[0].processes.length === 1
              ? "This process is still running and will be stopped:"
              : "These processes are still running and will be stopped:"}
          </p>
          <ul>
            {#each dialog.items as item}
              <li><strong>{item.label}</strong> {item.processes.join(", ")}</li>
            {/each}
          </ul>
        {/if}
      {/if}
      {#if "behind" in dialog && dialog.behind}
        {const behind = $derived(dialog.behind)}
        {const many = $derived(behind.items.length > 1)}
        <p>{many ? "These are background sessions:" : "This is a background session:"}</p>
        <ul aria-label="Background sessions">
          {#each behind.items as item (item.tabIds[0])}
            <li><strong>{item.label}</strong> {item.activity === "working" ? "working now" : "waiting for you"}</li>
          {/each}
        </ul>
        <fieldset>
          <legend class="dim">Closing does not stop {many ? "them" : "it"}. What should happen to {many ? "them" : "it"}?</legend>
          <label>
            <input type="radio" name="behind" checked={!behind.stop} onchange={() => app.setStopBehind(false)} />
            {many ? "Leave them running" : "Leave it running"}
          </label>
          <label>
            <input type="radio" name="behind" checked={behind.stop} onchange={() => app.setStopBehind(true)} />
            <span>{many ? "Stop them" : "Stop it"}
            <span class="dim">(the conversation is kept; only an answer or command in progress is lost; stopping can take up to 15 seconds)</span></span>
          </label>
        </fieldset>
      {/if}
      <footer>
        <!--
          Enter does what the user has just asked for, Esc cancels. `defaultButton` says where the
          focus starts and why it is on "Cancel" in some.
        -->
        {const nothing = $derived(
          (dialog.type === "deleteSessions" && !going.length) ||
            (dialog.type === "importProfiles" && !importing.length) ||
            dialog.type === "stopping",
        )}
        {const first = $derived(defaultButton(dialog))}
        <button data-default={first === "cancel" ? "" : undefined} onclick={() => app.cancelDialog()}
          >{dialog.type === "stopping" ? "Don't close" : nothing ? "Close" : "Cancel"}</button
        >
        {#if dialog.type === "exportProfiles"}
          <button onclick={() => void app.confirmDialog(true)}>Include them</button>
        {/if}
        {#if taken?.conflicts.length}
          <button onclick={() => void app.confirmDialog(true)}>Skip those</button>
        {/if}
        {#if unsaved.length}
          <button onclick={() => void app.discardDialog()}
            >{keep === "off"
              ? "Close and lose the unsaved text"
              : keep
                ? "Close without saving"
                : closing
                  ? "Close and keep for next time"
                  : "Don't save"}</button
          >
        {/if}
        {#if !nothing}
        <button
          class="primary"
          data-default={first === "confirm" ? "" : undefined}
          aria-keyshortcuts={dialog.type === "paste" ? "Alt+P" : undefined}
          onclick={() => void app.confirmDialog()}
          >{unsaved.length
            ? closing
              ? "Save all and close"
              : "Save"
            : dialog.type === "closeSessions"
            ? `Close ${dialog.items.length} ${dialog.items.length === 1 ? "session" : "sessions"}`
            : dialog.type === "deleteSessions"
              ? deleting.confirm
              : dialog.type === "importProfiles"
                ? added
                : taken && !taken.conflicts.length
                ? "Copy"
                : dialog.type === "closeTabs"
                  ? `Close ${dialog.tabs === 1 ? "tab" : `${dialog.tabs} tabs`}`
                  : texts[dialog.type].confirm}{dialog.type === "paste" ? " (Alt+P)" : ""}</button
        >
        {/if}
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
  .doomed {
    max-height: 40vh;
    padding: 0;
    list-style: none;
    border-block: 1px solid var(--line);
  }
  .doomed li {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    column-gap: 10px;
    padding: 4px 0;
  }
  .doomed small {
    flex-basis: 100%;
  }
  .doomed small.warning {
    color: var(--warn);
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
  fieldset {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin: 8px 0 0;
    padding: 0;
    border: 0;
  }
  legend {
    margin-bottom: 4px;
    padding: 0;
  }
  fieldset label {
    display: flex;
    align-items: baseline;
    gap: 6px;
  }
  progress {
    width: 100%;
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
  /* `:focus-visible` does not show for a question that the mouse opened. */
  button:focus {
    outline: 2px solid var(--bright);
    outline-offset: 2px;
  }
  .literal {
    direction: ltr;
    unicode-bidi: bidi-override;
  }
  .primary {
    background: var(--accent);
    border-color: var(--accent);
    color: #fff;
  }
</style>

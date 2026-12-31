<script lang="ts">
  import type { ClaudeCapabilities, Profile, ProfilePreview } from "../lib/contract";
  import { customTemplates, profileFromDraft, type ProfileDraft } from "../lib/state/profileForm";
  import ClaudeFields from "./ClaudeFields.svelte";
  import Preview from "./ProfilePreview.svelte";

  // The fields only; what is typed is kept and saved by the caller.
  let {
    id,
    stored,
    tools,
    values,
    base,
    shell,
    shellChoice,
    label,
    error,
    busy,
    change,
    save,
    cancel,
  }: {
    /** Empty for a new profile. */
    id: string;
    /** The profile as saved. */
    stored: Profile | undefined;
    tools: {
      preview: (profile: Profile) => Promise<ProfilePreview>;
      capabilities: (program: string, path: string | null) => Promise<ClaudeCapabilities>;
      pickFile: () => Promise<string | null>;
      pickFolder: () => Promise<string | null>;
    };
    values: ProfileDraft;
    /** The values the form opened with. */
    base: ProfileDraft;
    /** The Shell profile has no command. */
    shell: boolean;
    /** The shell of the saved settings, which the preview is made for. */
    shellChoice: string | null;
    label: string;
    error: string;
    busy: boolean;
    change: (values: ProfileDraft) => void;
    save: () => void;
    cancel: () => void;
  } = $props();

  // Light enough to be told apart on the dark background.
  const palette: [string, string][] = [
    ["#6c9ef8", "Blue"],
    ["#4cc3c7", "Teal"],
    ["#5fbf87", "Green"],
    ["#d9b44a", "Yellow"],
    ["#e8925a", "Orange"],
    ["#e5737a", "Red"],
    ["#b490ea", "Purple"],
  ];
  const known = (color: string) => palette.some(([value]) => value === color.toLowerCase());
  /** A colour written into the file by hand stays on offer. */
  const custom = $derived([base.color, values.color].find((c): c is string => !!c && !known(c)));
  const choices = $derived<[string | null, string][]>([
    [null, "None"],
    ...palette,
    ...(custom ? [[custom, `Custom ${custom}`] as [string, string]] : []),
  ]);
  const picked = (color: string | null) => (color?.toLowerCase() ?? null) === (values.color?.toLowerCase() ?? null);
  const colorName = $derived(choices.find(([color]) => picked(color))?.[1]);

  const set = (part: Partial<ProfileDraft>) => change({ ...values, ...part });
  const setRow = (index: number, part: Partial<ProfileDraft["env"][number]>) =>
    set({ env: values.env.map((row, i) => (i === index ? { ...row, ...part } : row)) });

  // As the form opens only: it must not close while a default is being typed back.
  // svelte-ignore state_referenced_locally
  const advanced = customTemplates(base) || customTemplates(values);

  const DEBOUNCE_MS = 300;
  const fields = $derived(!shell && values.claude && values.setup === "fields");
  /** What the preview is asked for; a string, so that only a change asks again. */
  const asked = $derived(fields ? JSON.stringify(profileFromDraft(id || "new", values, stored)) : "");
  const program = $derived(fields ? values.program.trim() || "claude" : "");
  /** The `PATH` the profile sets, where its program is looked for. */
  const searchPath = $derived(
    fields ? (values.env.find((row) => row.name.trim().toUpperCase() === "PATH")?.value ?? null) : null,
  );
  // Derived, so that other changes to the settings do not ask again.
  const configured = $derived(shellChoice);
  let preview = $state.raw<ProfilePreview | null>(null);
  let failed = $state("");
  let capabilities = $state.raw<ClaudeCapabilities | null>(null);
  // An answer for an older draft is ignored: the teardown runs before the next question.
  $effect(() => {
    const text = asked;
    void configured;
    if (!text) return;
    let current = true;
    const timer = setTimeout(() => {
      tools.preview(JSON.parse(text)).then(
        (answer) => {
          if (current) [preview, failed] = [answer, ""];
        },
        (error) => {
          if (current) [preview, failed] = [null, String(error)];
        },
      );
    }, DEBOUNCE_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  });
  $effect(() => {
    const of = program;
    const path = searchPath;
    if (!of) return;
    let current = true;
    const timer = setTimeout(() => {
      tools.capabilities(of, path).then(
        (answer) => {
          if (current) capabilities = answer;
        },
        // Not known: every option is then taken to be there.
        () => {
          if (current) capabilities = null;
        },
      );
    }, DEBOUNCE_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  });

  /** A command already typed is not hidden behind the fields. */
  function setClaude(claude: boolean) {
    const typed = values.command.trim();
    set(claude && typed && typed !== "claude" && values.setup === "fields" ? { claude, setup: "command" } : { claude });
  }

  let addVariable = $state<HTMLButtonElement>();

  function submit(event: SubmitEvent) {
    event.preventDefault();
    save();
  }

  function removeRow(index: number) {
    set({ env: values.env.filter((_, i) => i !== index) });
    addVariable?.focus();
  }

  function start(input: HTMLInputElement) {
    input.focus();
  }

  /** Set by the button, so that only a row that was just added takes the focus. */
  let added = false;
  function addRow() {
    added = true;
    set({ env: [...values.env, { name: "", value: "" }] });
  }
  const newRow = (input: HTMLInputElement) => {
    if (added) input.focus();
    added = false;
  };
</script>

<form onsubmit={submit} aria-label={label} data-nodrag>
  <label class="field">
    <span>Name</span>
    <input value={values.name} oninput={(e) => set({ name: e.currentTarget.value })} spellcheck="false" autocomplete="off" {@attach start} />
  </label>
  {#if shell}
    <p class="dim indent">Runs the default shell with no command.</p>
  {:else}
    <label class="check indent">
      <input type="checkbox" checked={values.claude} onchange={(e) => setClaude(e.currentTarget.checked)} />
      This starts Claude Code
    </label>
    {#if values.claude}
      <div class="setup indent" role="radiogroup" aria-label="How it is set up">
        <label>
          <input type="radio" name="profile-setup" checked={values.setup === "fields"} onchange={() => set({ setup: "fields" })} />
          Set it up here
        </label>
        <label>
          <input type="radio" name="profile-setup" checked={values.setup === "command"} onchange={() => set({ setup: "command" })} />
          Use my own command
        </label>
      </div>
    {/if}
    {#if fields}
      <ClaudeFields
        {values}
        {base}
        {capabilities}
        problems={preview?.problems ?? []}
        change={set}
        pickFile={tools.pickFile}
        pickFolder={tools.pickFolder}
      />
    {:else}
      <label class="field">
        <span>Command</span>
        <input value={values.command} oninput={(e) => set({ command: e.currentTarget.value })} spellcheck="false" autocomplete="off" />
      </label>
      {#if !values.claude}
        <label class="check indent">
          <input type="checkbox" checked={values.ownShell} onchange={(e) => set({ ownShell: e.currentTarget.checked })} aria-describedby="profile-ownShell-hint" />
          Run as the tab's shell
        </label>
        <p class="dim indent note" id="profile-ownShell-hint">
          The tab runs the command's program directly, not inside the default shell, and exit closes the tab. When the
          program is PowerShell, cmd or Git Bash waiting for commands, closing the tab asks only while something runs in
          it. With anything else, WSL included, it always asks.
        </p>
      {/if}
    {/if}
    {#if values.claude && !fields}
      <details open={advanced}>
        <summary>Advanced</summary>
        <label class="field">
          <span>Start command</span>
          <input value={values.launchTemplate} oninput={(e) => set({ launchTemplate: e.currentTarget.value })} spellcheck="false" autocomplete="off" />
        </label>
        <label class="field">
          <span>Resume command</span>
          <input value={values.resumeTemplate} oninput={(e) => set({ resumeTemplate: e.currentTarget.value })} spellcheck="false" autocomplete="off" />
        </label>
        <p class="dim indent">{"{command}"} is the command above, {"{session_id}"} the session to resume.</p>
        <p class="dim indent">
          DogEar puts in {"{claude_args}"} the option that lets it follow the session. Remove it, from both
          commands, only for a launcher that does not accept extra arguments; the tab then no longer returns to
          its exact session.
        </p>
      </details>
    {/if}
  {/if}

  <fieldset>
    <legend>Variables</legend>
    <div class="rows">
      {#each values.env as row, index}
        <div class="row">
          <input
            class="variable"
            aria-label="Name of variable {index + 1}"
            placeholder="NAME"
            value={row.name}
            oninput={(e) => setRow(index, { name: e.currentTarget.value })}
            spellcheck="false"
            autocomplete="off"
            {@attach newRow}
          />
          <span aria-hidden="true">=</span>
          <input
            aria-label="Value of variable {index + 1}"
            placeholder="value"
            value={row.value}
            oninput={(e) => setRow(index, { value: e.currentTarget.value })}
            spellcheck="false"
            autocomplete="off"
          />
          <button type="button" aria-label="Remove variable {row.name || index + 1}" title="Remove" onclick={() => removeRow(index)}>×</button>
        </div>
      {/each}
      <button type="button" bind:this={addVariable} onclick={addRow}>
        + Add variable
      </button>
      {#if values.env.length}<p class="dim kept">Kept unencrypted in DogEar's settings file.</p>{/if}
    </div>
  </fieldset>

  <fieldset>
    <legend>Colour</legend>
    <div class="colors">
      {#each choices as [color, name] (color)}
        <label class="color" title={name}>
          <input type="radio" name="profile-color" aria-label={name} checked={picked(color)} onchange={() => set({ color })} />
          <span class={["swatch", { none: !color }]} style:background={color}></span>
        </label>
      {/each}
      <span class="dim" aria-hidden="true">{colorName}</span>
    </div>
  </fieldset>

  {#if fields}<Preview {preview} {failed} env={values.env} />{/if}

  {#if error}<p class="error" role="alert">{error}</p>{/if}
  <div class="actions">
    <button class="primary" type="submit" disabled={busy}>Save profile</button>
    <button type="button" onclick={cancel}>Cancel</button>
    <span class="dim">Used the next time a tab starts.</span>
  </div>
</form>

<style>
  form {
    margin: 6px 0;
    padding: 10px 12px 2px;
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: 5px;
  }
  form :global(.field) {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 8px;
  }
  form :global(.field.tall) {
    align-items: flex-start;
  }
  form :global(.field > span),
  legend {
    flex: none;
    width: 120px;
    color: var(--dim);
  }
  form :global(.field > :is(input, select, textarea)) {
    flex: 1;
    min-width: 0;
  }
  form :global(.field.grow) {
    flex: 1;
    min-width: 0;
    margin: 0;
  }
  form :global(textarea) {
    padding: 3px 6px;
    color: var(--text);
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: 4px;
    font: inherit;
    resize: vertical;
  }
  form :global(textarea.code) {
    font-family: Consolas, monospace;
    font-size: 12px;
  }
  /* Said twice to win over the borders of the settings view. */
  form :global(:is(input, select, textarea)[aria-invalid="true"][aria-invalid="true"]) {
    border-color: var(--error);
  }
  form :global(:is(input, select, textarea):disabled) {
    opacity: 0.55;
  }
  form :global(.note) {
    margin-top: -4px;
    margin-bottom: 8px;
    font-size: 12px;
  }
  /* The settings view gives paragraphs their margin. */
  form :global(p.indent) {
    margin: 0 0 8px 128px;
  }
  form :global(p.note.indent) {
    margin: -4px 0 8px 128px;
  }
  form :global(.note p) {
    margin: 0;
  }
  .setup {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 16px;
    margin-bottom: 8px;
  }
  .setup label {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .setup input {
    margin: 0;
    accent-color: var(--accent);
  }
  .kept {
    font-size: 12px;
  }
  form :global(summary) {
    margin-bottom: 8px;
    color: var(--dim);
    cursor: pointer;
  }
  form :global(.indent) {
    margin-left: 128px;
  }
  .check {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-bottom: 8px;
  }
  fieldset {
    display: flex;
    gap: 8px;
    min-width: 0;
    margin: 0 0 8px;
    padding: 0;
    border: 0;
  }
  legend {
    float: left;
    padding: 3px 0 0;
  }
  .rows,
  .colors {
    flex: 1;
    min-width: 0;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-bottom: 6px;
  }
  .row input {
    flex: 3;
    min-width: 0;
  }
  .row .variable {
    flex: 2;
  }
  .colors {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
    min-height: 26px;
  }
  .color {
    position: relative;
    display: flex;
    padding: 3px;
    border: 2px solid transparent;
    border-radius: 6px;
  }
  .color:has(input:checked) {
    border-color: var(--text);
  }
  .color:has(input:focus-visible) {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .color input {
    position: absolute;
    inset: 0;
    margin: 0;
    opacity: 0;
    cursor: pointer;
  }
  .swatch {
    width: 16px;
    height: 16px;
    border-radius: 3px;
  }
  .swatch.none {
    border: 1px dashed var(--dim);
    box-sizing: border-box;
  }
  .actions {
    align-items: center;
  }
</style>

<script lang="ts">
  import { tick } from "svelte";
  import type { AppearanceImport, CursorShape } from "../lib/contract";
  import type { AppController } from "../lib/state/controller";
  import {
    appearanceFrom, importChanges, importedSettings, type AppearanceDraft,
  } from "../lib/state/settingsForms";
  import SchemePreview from "./SchemePreview.svelte";

  let { app }: { app: AppController } = $props();
  const ui = $derived(app.state);
  // svelte-ignore state_referenced_locally
  const forms = app.settingsForms;
  const typed = forms.state;
  const settings = $derived($ui.settings!);
  const values = $derived($typed.appearance?.values ?? appearanceFrom(settings));

  const custom = $derived(settings.customSchemes);
  const builtin = $derived($ui.schemes.filter((s) => !custom.some((c) => c.name === s.name)));
  const chosen = $derived(
    custom.find((s) => s.name === values.colorScheme) ?? builtin.find((s) => s.name === values.colorScheme),
  );

  const WEIGHTS: [string, string][] = [
    ["100", "Thin"], ["200", "Extra light"], ["300", "Light"], ["normal", "Normal"], ["500", "Medium"],
    ["600", "Semi-bold"], ["bold", "Bold"], ["800", "Extra bold"], ["900", "Black"],
  ];
  /** A weight written by hand, such as 400, stays listed. */
  const weights = $derived(
    WEIGHTS.some(([value]) => value === values.fontWeight)
      ? WEIGHTS
      : [...WEIGHTS, [values.fontWeight, values.fontWeight] as [string, string]],
  );

  let saved = $state(false);
  let saveButton = $state<HTMLButtonElement>();

  function set(part: Partial<AppearanceDraft>) {
    saved = false;
    forms.changeAppearance({ ...values, ...part });
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (!$typed.appearance) return;
    saved = await forms.saveAppearance();
  }

  async function revert() {
    forms.changeAppearance(appearanceFrom(settings));
    await tick();
    saveButton?.focus();
  }

  // Import from Windows Terminal

  /** Null until asked for, and again once applied or dismissed. */
  let preview = $state<{ found: AppearanceImport | null; error: string } | null>(null);
  let imported = $state(false);
  let importButton = $state<HTMLButtonElement>();
  const found = $derived(preview?.found ?? null);
  const changes = $derived(found ? importChanges(settings, found.appearance) : []);
  const theirScheme = $derived(
    found &&
      (found.appearance.scheme ??
        custom.find((s) => s.name === found.appearance.colorScheme) ??
        $ui.schemes.find((s) => s.name === found.appearance.colorScheme)),
  );

  async function ask() {
    imported = false;
    const answer = await app.previewImport();
    preview = "error" in answer ? { found: null, error: answer.error } : { found: answer.found, error: "" };
  }

  async function dismiss() {
    preview = null;
    await tick();
    importButton?.focus();
  }

  async function apply() {
    if (!found) return;
    const error = await app.saveSettings(importedSettings(settings, found.appearance));
    if (error !== null) {
      preview = { found, error };
      return;
    }
    imported = true;
    await dismiss();
  }
</script>

<section aria-labelledby="appearance-title">
  <h2 id="appearance-title">Appearance</h2>
  <form class="rows" aria-labelledby="appearance-title" onsubmit={submit}>
    <label class="field">
      <span>Font</span>
      <input value={values.fontFamily} oninput={(e) => set({ fontFamily: e.currentTarget.value })} spellcheck="false" autocomplete="off" />
    </label>
    <p class="dim hint">
      Separate several with commas; the first one installed is used, and Cascadia Mono or Consolas
      when none is.
    </p>

    <label class="field">
      <span>Font size</span>
      <input class="number" inputmode="decimal" value={values.fontSize} oninput={(e) => set({ fontSize: e.currentTarget.value })} autocomplete="off" />
    </label>
    <p class="dim hint">
      In pixels; 12 points in Windows Terminal are 16. Ctrl with the wheel, plus or minus zooms
      without saving; Ctrl+0 goes back to this size.
    </p>

    <label class="field">
      <span>Font weight</span>
      <select value={values.fontWeight} onchange={(e) => set({ fontWeight: e.currentTarget.value })}>
        {#each weights as [value, name] (value)}
          <option {value}>{name}</option>
        {/each}
      </select>
    </label>

    <label class="field">
      <span>Color scheme</span>
      <select value={values.colorScheme} onchange={(e) => set({ colorScheme: e.currentTarget.value })}>
        {#if !chosen}
          <option value={values.colorScheme}>{values.colorScheme} (not found, DogEar is shown)</option>
        {/if}
        {#each builtin as scheme (scheme.name)}
          <option value={scheme.name}>{scheme.name}</option>
        {/each}
        {#if custom.length}
          <optgroup label="Your own">
            {#each custom as scheme (scheme.name)}
              <option value={scheme.name}>{scheme.name}</option>
            {/each}
          </optgroup>
        {/if}
      </select>
    </label>

    <label class="field">
      <span>Cursor shape</span>
      <select value={values.cursorShape} onchange={(e) => set({ cursorShape: e.currentTarget.value as CursorShape })}>
        <option value="block">Block</option>
        <option value="bar">Bar</option>
        <option value="underline">Underline</option>
      </select>
    </label>

    {#if chosen ?? $ui.schemes[0]}
      <div class="sample">
        <SchemePreview
          scheme={chosen ?? $ui.schemes[0]}
          family={values.fontFamily}
          size={Number(values.fontSize) || settings.fontSize}
          weight={values.fontWeight}
          cursor={values.cursorShape}
        />
      </div>
    {/if}

    <label class="check">
      <input type="checkbox" checked={values.copyOnSelect} onchange={(e) => set({ copyOnSelect: e.currentTarget.checked })} />
      Copy on select
    </label>
    <p class="dim hint">
      What you select is copied at once, and a right click pastes. In a program that takes the mouse,
      hold Shift.
    </p>

    <label class="check">
      <input type="checkbox" checked={values.cleanCopiedText} onchange={(e) => set({ cleanCopiedText: e.currentTarget.checked })} />
      Clean copied text
    </label>
    <p class="dim hint">
      Drops invisible characters, blank space around the selection and the indentation that all its
      lines share.
    </p>

    <label class="check">
      <input type="checkbox" checked={values.trimClaudeIndent} disabled={values.cleanCopiedText} onchange={(e) => set({ trimClaudeIndent: e.currentTarget.checked })} />
      Trim Claude's indentation when copying
    </label>
    <p class="dim hint">
      {#if values.cleanCopiedText}Covered by "Clean copied text".{/if}
      Claude prints its answers two columns in. Without the margin a copied command still starts with
      its "!".
    </p>

    {#if $typed.appearanceError}<p class="error" role="alert">{$typed.appearanceError}</p>{/if}
    <div class="actions">
      <button bind:this={saveButton} class="primary" type="submit" disabled={$typed.busy}>Save appearance</button>
      {#if $typed.appearance}<button type="button" onclick={() => void revert()}>Revert</button>{/if}
      <span role="status">
        {#if $typed.appearance}<span class="warning">Unsaved changes</span>{:else if saved}<span class="dim">Saved.</span>{/if}
      </span>
    </div>
  </form>

  <div class="import">
    <div class="actions">
      <button bind:this={importButton} type="button" onclick={() => void ask()}>Import from Windows Terminal</button>
      <span role="status">{#if imported}<span class="dim">Imported.</span>{/if}</span>
    </div>
    {#if preview}
      <div class="found" role="group" aria-label="Import from Windows Terminal">
        {#if found}
          <p class="dim">Read from <code>{found.path}</code></p>
          {#if changes.length}
            <table>
              <thead><tr><th>Setting</th><th>Now</th><th>After the import</th></tr></thead>
              <tbody>
                {#each changes as change (change.label)}
                  <tr><th scope="row">{change.label}</th><td>{change.from}</td><td>{change.to}</td></tr>
                {/each}
              </tbody>
            </table>
            {#if theirScheme}
              <SchemePreview
                scheme={theirScheme}
                family={found.appearance.fontFamily}
                size={found.appearance.fontSize}
                weight={found.appearance.fontWeight}
                cursor={found.appearance.cursorShape}
              />
            {/if}
          {:else}
            <p>Nothing to change: DogEar already looks as Windows Terminal is set up.</p>
          {/if}
        {:else if !preview.error}
          <p>No settings of Windows Terminal were found, or they could not be read.</p>
        {/if}
        {#if preview.error}<p class="error" role="alert">{preview.error}</p>{/if}
        <div class="actions">
          {#if changes.length}<button type="button" class="primary" disabled={$typed.busy} onclick={() => void apply()}>Apply</button>{/if}
          <button type="button" onclick={() => void dismiss()}>{changes.length ? "Cancel" : "OK"}</button>
        </div>
      </div>
    {/if}
  </div>
</section>

<style>
  .sample {
    margin: 8px 0 8px 128px;
  }
  .import {
    margin-top: 16px;
  }
  .found {
    padding: 8px 10px;
    border: 1px solid var(--line);
    border-radius: 6px;
  }
  table {
    width: 100%;
    margin-bottom: 8px;
    border-collapse: collapse;
  }
  th,
  td {
    padding: 3px 8px 3px 0;
    text-align: left;
    vertical-align: top;
    border-bottom: 1px solid var(--line);
    overflow-wrap: anywhere;
  }
  th {
    color: var(--dim);
    font-weight: normal;
  }
  thead th {
    font-size: 12px;
  }
  code {
    overflow-wrap: anywhere;
  }
</style>

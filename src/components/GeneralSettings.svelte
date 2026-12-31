<script lang="ts">
  import { tick } from "svelte";
  import type { AppController } from "../lib/state/controller";
  import { SECTION_NAMES } from "../lib/state/sections";
  import { generalFrom, IDLE_MINUTES_MAX, SCROLLBACK_MAX, type GeneralDraft } from "../lib/state/profileForm";

  let { app }: { app: AppController } = $props();
  const ui = $derived(app.state);
  // svelte-ignore state_referenced_locally
  const forms = app.settingsForms;
  const typed = forms.state;
  const values = $derived($typed.general?.values ?? generalFrom($ui.settings!));
  const profiles = $derived($ui.settings?.profiles ?? []);
  let available = $state<string[]>([]);
  // svelte-ignore state_referenced_locally
  void app.shellsAvailable().then((found) => (available = found));
  /** The chosen shell stays listed when it is not found. */
  const shells = $derived(
    ["", "path", ...available].includes(values.shellChoice) ? available : [...available, values.shellChoice],
  );
  let saved = $state(false);
  let saveButton = $state<HTMLButtonElement>();
  let cleared = $state("");
  let clearFailed = $state("");

  async function clearHistory() {
    cleared = clearFailed = "";
    const error = await app.clearHistory();
    if (error) clearFailed = `Could not clear the saved history: ${error}`;
    else cleared = "Saved terminal history cleared.";
  }

  function set(part: Partial<GeneralDraft>) {
    saved = false;
    forms.changeGeneral({ ...values, ...part });
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (!$typed.general) return;
    saved = await forms.saveGeneral();
  }

  async function revert() {
    forms.changeGeneral(generalFrom($ui.settings!));
    await tick();
    saveButton?.focus();
  }
</script>

<section aria-labelledby="general-title">
  <h2 id="general-title">General</h2>
  <form class="rows" aria-labelledby="general-title" onsubmit={submit}>
    <label class="field">
      <span>Default profile</span>
      <select value={values.defaultProfileId} onchange={(e) => set({ defaultProfileId: e.currentTarget.value })}>
        {#each profiles as profile (profile.id)}
          <option value={profile.id}>{profile.name}</option>
        {/each}
      </select>
    </label>
    <p class="dim hint">For a new tab opened without choosing one.</p>

    <label class="field">
      <span>Default shell</span>
      <select value={values.shellChoice} onchange={(e) => set({ shellChoice: e.currentTarget.value })}>
        <option value="">Automatic</option>
        {#each shells as shell (shell)}
          <option value={shell}>{shell}{available.length && !available.includes(shell) ? " (not found)" : ""}</option>
        {/each}
        <option value="path">Full path...</option>
      </select>
    </label>
    {#if values.shellChoice === "path"}
      <label class="field">
        <span>Path of the shell</span>
        <input value={values.shellPath} oninput={(e) => set({ shellPath: e.currentTarget.value })} spellcheck="false" autocomplete="off" />
      </label>
    {/if}
    <p class="dim hint">
      Used by new terminals, except those of profiles that run as the tab's shell; open ones keep their
      shell. Automatic takes pwsh, powershell or cmd, in that order.
    </p>

    <label class="field">
      <span>Minutes until idle</span>
      <input class="number" inputmode="numeric" value={values.idleAfterMinutes} oninput={(e) => set({ idleAfterMinutes: e.currentTarget.value })} autocomplete="off" />
    </label>
    <p class="dim hint">
      1 to {IDLE_MINUTES_MAX}. A Claude session that has waited for your next message this long is
      no longer counted as waiting. One with an open question or permission always is.
    </p>

    <label class="field">
      <span>Scrollback lines</span>
      <input class="number" inputmode="numeric" value={values.scrollback} oninput={(e) => set({ scrollback: e.currentTarget.value })} autocomplete="off" />
    </label>
    <p class="dim hint">
      Per terminal, 0 to {SCROLLBACK_MAX}. Applies at once, and lowering it drops the older lines.
      Eight full terminals use about 185 MB at 2000 lines, 250 MB at 5000 and 360 MB at 10000.
    </p>

    <label class="check">
      <input type="checkbox" checked={values.saveTerminalHistory} onchange={(e) => set({ saveTerminalHistory: e.currentTarget.checked })} />
      Keep the text of tabs that do not run Claude between restarts
    </label>
    <p class="dim hint">
      What was on screen is shown again above the new prompt. It is written unencrypted to DogEar's
      data folder, passwords and tokens that were printed included. Switching this off deletes it.
    </p>
    <div class="actions">
      <button type="button" onclick={() => void clearHistory()}>Clear saved terminal history</button>
      <span role="status"><span class="dim">{cleared}</span></span>
    </div>
    <p class="dim hint">
      Deletes the saved text of every tab at once. Open terminals keep what they show; only what is
      run from now on is saved.
    </p>
    {#if clearFailed}<p class="error" role="alert">{clearFailed}</p>{/if}

    <label class="check">
      <input type="checkbox" checked={values.ctrlPOpensFiles} onchange={(e) => set({ ctrlPOpensFiles: e.currentTarget.checked })} />
      Ctrl+P opens files from terminals
    </label>
    <p class="dim hint">
      When this is off, Ctrl+P in a terminal goes to the program in it. Ctrl+Shift+P opens a file by name either way.
    </p>

    <label class="check">
      <input type="checkbox" checked={values.openFilesBeside} onchange={(e) => set({ openFilesBeside: e.currentTarget.checked })} />
      Open files from a terminal in another pane
    </label>
    <p class="dim hint">
      With two panes or more, a file opened with Ctrl+click goes beside the terminal. Off, it takes the terminal's pane.
    </p>

    {#if $typed.generalError}<p class="error" role="alert">{$typed.generalError}</p>{/if}
    <div class="actions">
      <button bind:this={saveButton} class="primary" type="submit" disabled={$typed.busy}>Save</button>
      {#if $typed.general}<button type="button" onclick={() => void revert()}>Revert</button>{/if}
      <span role="status">
        {#if $typed.general}<span class="warning">Unsaved changes</span>{:else if saved}<span class="dim">Saved.</span>{/if}
      </span>
    </div>
  </form>
  <!-- Saved at once, unlike the form above. -->
  <div class="rows">
    <div class="field" role="group" aria-label="Sidebar sections">
      <span>Sidebar sections</span>
      {#each $ui.sections as section (section.id)}
        <label class="tick">
          <input
            type="checkbox"
            checked={!section.hidden}
            disabled={section.id === "projects"}
            onchange={(e) => app.setSectionHidden(section.id, !e.currentTarget.checked)}
          />
          {SECTION_NAMES[section.id]}
        </label>
      {/each}
    </div>
    <div class="actions">
      <button type="button" onclick={() => app.restoreSectionOrder()}>Restore the default order</button>
    </div>
  </div>
</section>

<style>
  .field {
    flex-wrap: wrap;
    margin-top: 16px;
  }
  .tick {
    display: flex;
    align-items: center;
    gap: 4px;
    margin-right: 8px;
  }
</style>

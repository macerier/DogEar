<script lang="ts">
  import { tick } from "svelte";
  import type { AppController } from "../lib/state/controller";
  import { copyFrom, type CopyDraft } from "../lib/state/settingsForms";

  let { app }: { app: AppController } = $props();
  const ui = $derived(app.state);
  // svelte-ignore state_referenced_locally
  const forms = app.settingsForms;
  const typed = forms.state;
  const values = $derived($typed.copy?.values ?? copyFrom($ui.settings!));

  let saved = $state(false);
  let saveButton = $state<HTMLButtonElement>();

  function set(part: Partial<CopyDraft>) {
    saved = false;
    forms.changeCopy({ ...values, ...part });
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (!$typed.copy) return;
    saved = await forms.saveCopy();
  }

  async function revert() {
    forms.changeCopy(copyFrom($ui.settings!));
    await tick();
    saveButton?.focus();
  }
</script>

<section aria-labelledby="copy-title">
  <h2 id="copy-title">Copy and paste</h2>
  <form class="rows" aria-labelledby="copy-title" onsubmit={submit}>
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

    <label class="check">
      <input type="checkbox" checked={values.confirmMultilinePaste} onchange={(e) => set({ confirmMultilinePaste: e.currentTarget.checked })} />
      Ask before pasting several lines into a shell that would run them
    </label>

    {#if $typed.copyError}<p class="error" role="alert">{$typed.copyError}</p>{/if}
    <div class="actions">
      <button bind:this={saveButton} class="primary" type="submit" disabled={$typed.busy}>Save copy and paste</button>
      {#if $typed.copy}<button type="button" onclick={() => void revert()}>Revert</button>{/if}
      <span role="status">
        {#if $typed.copy}<span class="warning">Unsaved changes</span>{:else if saved}<span class="dim">Saved.</span>{/if}
      </span>
    </div>
  </form>
</section>

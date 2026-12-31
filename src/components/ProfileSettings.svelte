<script lang="ts">
  import { tick } from "svelte";
  import type { FoundShell, Profile } from "../lib/contract";
  import type { AppController } from "../lib/state/controller";
  import { profileSummary, SHELL_ID } from "../lib/state/profileForm";
  import { NEW_PROFILE } from "../lib/state/settingsForms";
  import FoundShells from "./FoundShells.svelte";
  import ProfileForm from "./ProfileForm.svelte";
  import { reorderable } from "./reorderable";

  let { app }: { app: AppController } = $props();
  const ui = $derived(app.state);
  // svelte-ignore state_referenced_locally
  const forms = app.settingsForms;
  const typed = forms.state;
  const profiles = $derived($ui.settings?.profiles ?? []);
  /** A form with no row of its own: a new profile, or one that is gone from the file. */
  const loose = $derived(
    $typed.editing !== null && !profiles.some((p) => p.id === $typed.editing) ? $typed.editing : null,
  );
  const unsaved = (id: string) => !!$typed.drafts[id] && forms.unsaved(id);

  let section = $state<HTMLElement>();
  let addButton = $state<HTMLButtonElement>();

  const button = (id: string, act: string) =>
    section?.querySelector<HTMLButtonElement>(`li[data-reorder="${CSS.escape(id)}"] [data-act="${act}"]`);

  /** The form that had the focus is gone; go to where it was opened. */
  async function leave(id: string) {
    await tick();
    (button(id, "edit") ?? addButton)?.focus();
  }

  const tools = {
    preview: (profile: Profile) => app.profilePreview(profile),
    capabilities: (program: string, path: string | null) => app.claudeCapabilities(program, path),
    pickFile: () => app.pickProfileFile(),
    pickFolder: () => app.pickProfileFolder(),
  };
  const exportable = $derived(profiles.filter((p) => p.id !== SHELL_ID).map((p) => p.id));

  /** The focus goes back to the button once the dialog is gone. */
  async function exportAndReturn(ids: string[], event: MouseEvent) {
    const from = event.currentTarget as HTMLButtonElement;
    await app.exportProfiles(ids);
    await tick();
    from.focus();
  }

  async function importAndReturn(event: MouseEvent) {
    const from = event.currentTarget as HTMLButtonElement;
    await app.importProfiles();
    await tick();
    from.focus();
  }

  /** Null while the list of shells is closed. */
  let shells = $state.raw<FoundShell[] | null>(null);
  let searching = $state(false);
  let findButton = $state<HTMLButtonElement>();

  async function findShells() {
    searching = true;
    shells = await app.foundShells();
    searching = false;
  }

  async function closeShells() {
    shells = null;
    await tick();
    findButton?.focus();
  }

  async function addShells(added: Profile[]) {
    if (await forms.add(added)) await closeShells();
  }

  async function save(id: string) {
    if (await forms.save(id)) await leave(id);
  }

  function cancel(id: string) {
    forms.cancel(id);
    void leave(id);
  }

  async function move(id: string, toIndex: number, act?: "up" | "down") {
    await forms.move(id, toIndex);
    await tick();
    if (!act) return;
    const same = button(id, act);
    (same?.disabled ? button(id, act === "up" ? "down" : "up") : same)?.focus();
  }

  async function remove(id: string, index: number) {
    const removed = await app.deleteProfile(id);
    await tick();
    if (!removed) return button(id, "delete")?.focus();
    const next = profiles[Math.min(index, profiles.length - 1)];
    (next && button(next.id, "edit"))?.focus();
  }
</script>

{#snippet form(id: string, label: string)}
  {const draft = $derived($typed.drafts[id])}
  {#if draft}
    {#key id}
      <ProfileForm
        {id}
        {tools}
        stored={profiles.find((p) => p.id === id)}
        values={draft.values}
        base={draft.base}
        shell={id === SHELL_ID}
        shellChoice={$ui.settings?.shell ?? null}
        {label}
        error={$typed.errors[id] ?? ""}
        busy={$typed.busy}
        change={(values) => forms.change(id, values)}
        save={() => void save(id)}
        cancel={() => cancel(id)}
      />
    {/key}
  {/if}
{/snippet}

<section aria-labelledby="profiles-title" bind:this={section}>
  <h2 id="profiles-title">Launch profiles</h2>
  <p class="dim">What a new tab can run. The + button of the tab bar lists them in this order.</p>
  <ul {@attach reorderable({ axis: "y", move: (id, to) => void move(id, to) })}>
    {#each profiles as profile, index (profile.id)}
      <li data-reorder={profile.id}>
        <div class="row">
          <span class="swatch" style:background={profile.color} aria-hidden="true"></span>
          <span class="name" title={profile.name}>{profile.name}</span>
          <code title={profileSummary(profile)}>{profileSummary(profile)}</code>
          {#if unsaved(profile.id)}<span class="warning note">Unsaved</span>{/if}
          {#if profile.kind === "claude"}<span class="dim note">Claude Code</span>{/if}
          <span class="buttons">
            <button data-act="up" data-nodrag disabled={index === 0} aria-label="Move {profile.name} up" title="Move up" onclick={() => void move(profile.id, index - 1, "up")}>↑</button>
            <button data-act="down" data-nodrag disabled={index === profiles.length - 1} aria-label="Move {profile.name} down" title="Move down" onclick={() => void move(profile.id, index + 1, "down")}>↓</button>
            <button data-act="edit" data-nodrag aria-label="Edit {profile.name}" aria-expanded={$typed.editing === profile.id} onclick={() => forms.edit(profile.id)}>Edit</button>
            <button data-act="export" data-nodrag class={{ absent: profile.id === SHELL_ID }} disabled={profile.id === SHELL_ID} aria-label="Export {profile.name}" onclick={(e) => void exportAndReturn([profile.id], e)}>Export…</button>
            <!-- Shell stays; the empty places keep the columns in line. -->
            <button data-act="delete" data-nodrag class={{ absent: profile.id === SHELL_ID }} disabled={profile.id === SHELL_ID} aria-label="Delete {profile.name}" onclick={() => void remove(profile.id, index)}>Delete</button>
          </span>
        </div>
        {#if $typed.editing === profile.id}{@render form(profile.id, `Profile ${profile.name}`)}{/if}
      </li>
    {/each}
  </ul>
  {#if $typed.listError}<p class="error" role="alert">{$typed.listError}</p>{/if}
  {#if loose !== null}
    {@render form(loose, loose === NEW_PROFILE ? "New profile" : "Removed profile")}
  {/if}
  <div class="actions">
    {#if loose === null}
      <button bind:this={addButton} onclick={() => forms.edit(NEW_PROFILE)}>+ Add profile</button>
    {/if}
      <button bind:this={findButton} disabled={searching} aria-expanded={!!shells} onclick={() => void findShells()}>Find shells…</button>
      <button onclick={(e) => void importAndReturn(e)}>Import…</button>
      <button disabled={!exportable.length} onclick={(e) => void exportAndReturn(exportable, e)}>Export all…</button>
    {#if loose === null && unsaved(NEW_PROFILE)}<span class="warning">A new profile is not saved yet.</span>{/if}
  </div>
  {#if shells}
    <FoundShells found={shells} busy={$typed.busy} add={(added) => void addShells(added)} close={() => void closeShells()} />
  {/if}
  <p class="dim">
    An export holds commands, templates, extra arguments and the added prompt as they are. Keep secrets out of them.
    Without variables, the file is written with no question first.
  </p>
</section>

<style>
  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  li {
    border-bottom: 1px solid var(--line);
  }
  li:global(.dragging) {
    opacity: 0.5;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 32px;
    cursor: grab;
  }
  .swatch {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 2px;
  }
  .name,
  code {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .name {
    flex: none;
    width: 110px;
  }
  code {
    flex: 1;
    min-width: 0;
    color: var(--dim);
  }
  .note {
    flex: none;
    font-size: 11px;
  }
  .buttons {
    display: flex;
    flex: none;
    gap: 4px;
  }
  .row .buttons button {
    padding: 2px 8px;
  }
  .row .buttons .absent {
    visibility: hidden;
  }
  .actions {
    align-items: center;
  }
</style>

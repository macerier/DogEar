<script lang="ts">
  import { get } from "svelte/store";
  import type { AppController } from "../lib/state/controller";
  import AboutSettings from "./AboutSettings.svelte";
  import AppearanceSettings from "./AppearanceSettings.svelte";
  import CopySettings from "./CopySettings.svelte";
  import GeneralSettings from "./GeneralSettings.svelte";
  import HookSettings from "./HookSettings.svelte";
  import ProfileSettings from "./ProfileSettings.svelte";

  let { app }: { app: AppController } = $props();

  // Modal: the terminals behind keep running but take no input, and Escape raises `cancel`.
  function show(element: HTMLDialogElement) {
    element.showModal();
    // Read without following it, or a change of the state would open the view again.
    const at = get(app.state).settingsAt;
    const heading = at && element.querySelector<HTMLElement>(`#${at}-title`);
    if (!heading) return element.querySelector<HTMLButtonElement>("[data-default]")?.focus();
    heading.focus({ preventScroll: true });
    return keepInView(element, heading);
  }

  /** Sections above fill in after they are first drawn; until the user acts, the heading stays. */
  function keepInView(view: HTMLElement, heading: HTMLElement) {
    if (!("ResizeObserver" in window)) return;
    const observer = new ResizeObserver(() => heading.scrollIntoView());
    for (const section of view.querySelectorAll("section")) observer.observe(section);
    const stop = () => observer.disconnect();
    for (const type of ["wheel", "pointerdown", "keydown"]) view.addEventListener(type, stop, { once: true });
    return stop;
  }
</script>

<dialog
  class="settings"
  {@attach show}
  aria-labelledby="settings-title"
  oncancel={(e) => {
    e.preventDefault();
    app.closeSettings();
  }}
  onclose={() => app.closeSettings()}
>
  <header>
    <h1 id="settings-title">Settings</h1>
    <button data-default title="Close (Esc)" onclick={() => app.closeSettings()}>Close</button>
  </header>
  <div class="body">
    <ProfileSettings {app} />
    <GeneralSettings {app} />
    <AppearanceSettings {app} />
    <CopySettings {app} />
    <HookSettings {app} />
    <AboutSettings {app} />
  </div>
</dialog>

<style>
  .settings {
    box-sizing: border-box;
    color-scheme: dark;
    width: 100%;
    max-width: 100%;
    height: 100%;
    max-height: 100%;
    margin: 0;
    padding: 0;
    color: var(--text);
    background: var(--bg);
    border: 0;
  }
  .settings[open] {
    display: flex;
    flex-direction: column;
  }
  header {
    display: flex;
    flex: none;
    align-items: center;
    justify-content: space-between;
    padding: 6px 16px;
    background: var(--panel);
    border-bottom: 1px solid var(--line);
  }
  h1 {
    margin: 0;
    font-size: 15px;
  }
  .body {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: 4px 16px 24px;
  }
  /* Shared by the parts of this view. */
  .settings :global(section) {
    max-width: 720px;
    margin: 0 auto;
    padding: 12px 0;
  }
  .settings :global(h2) {
    margin: 0 0 8px;
    color: var(--dim);
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }
  .settings :global(p) {
    margin: 0 0 8px;
  }
  .settings :global(button) {
    padding: 4px 12px;
    border: 1px solid var(--line);
    border-radius: 5px;
  }
  .settings :global(button.primary) {
    color: #fff;
    background: var(--accent);
    border-color: var(--accent);
  }
  .settings :global(input:not([type="checkbox"], [type="radio"])),
  .settings :global(select) {
    padding: 3px 6px;
    color: var(--text);
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: 4px;
    font: inherit;
  }
  .settings :global(input[type="checkbox"]) {
    margin: 0;
    accent-color: var(--accent);
  }
  .settings :global(.actions) {
    display: flex;
    gap: 8px;
    margin: 8px 0;
  }
  .settings :global(.error) {
    color: var(--error);
    overflow-wrap: anywhere;
  }
  .settings :global(.warning) {
    color: var(--warn);
  }
  .settings :global(.dim) {
    color: var(--dim);
    overflow-wrap: anywhere;
  }
  /* A label beside each field, as in the General and Appearance forms. */
  .settings :global(.rows .field) {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 4px;
  }
  .settings :global(.rows .field > span) {
    flex: none;
    width: 120px;
    color: var(--dim);
  }
  .settings :global(.rows .field > :is(select, input)) {
    flex: 1;
    min-width: 0;
    max-width: 360px;
  }
  .settings :global(.rows .field > .number) {
    max-width: 100px;
  }
  .settings :global(.rows .hint) {
    margin-left: 128px;
    font-size: 12px;
  }
  .settings :global(.rows .check) {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 12px 0 8px 128px;
  }
  .settings :global(.rows .actions) {
    align-items: center;
  }
</style>

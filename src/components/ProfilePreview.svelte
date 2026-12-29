<script lang="ts">
  import type { ProfileField, ProfilePreview } from "../lib/contract";
  import { MASK, maskedSettings, type EnvRow } from "../lib/state/profileForm";

  // What the profile as typed would run; read only.
  let {
    preview,
    failed,
    env,
  }: {
    /** Null until the first answer. */
    preview: ProfilePreview | null;
    failed: string;
    env: EnvRow[];
  } = $props();

  const LABELS: Partial<Record<ProfileField, string>> = {
    appendSystemPrompt: "Added to the system prompt",
    settings: "Extra settings (JSON)",
    mcp: "MCP servers",
  };
  /** Until the form closes. */
  let shown = $state(false);
  const variables = $derived(env.filter((row) => row.name.trim()));
  const content = (field: ProfileField, text: string) => (field === "settings" && !shown ? maskedSettings(text) : text);
  const hidden = $derived(
    variables.length > 0 || !!preview?.files.some((f) => f.field === "settings" && maskedSettings(f.content) !== f.content),
  );
  /** Those with no field of their own in the form. */
  const general = $derived(preview?.problems.filter((p) => p.field === "plugin" || p.field === "resume") ?? []);
</script>

<section class="preview" aria-label="Preview" aria-busy={!preview && !failed}>
  <h3>What will run</h3>
  {#if failed}<p class="error" role="alert">The preview could not be made: {failed}</p>{/if}
  <dl>
    {#each [["Start", preview?.start], ["Resume", preview?.resume]] as [label, line] (label)}
      <dt>{label}</dt>
      <dd>
        <!-- The keyboard can scroll it. -->
        <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
        <pre tabindex="0" aria-label="{label} command">{line ?? (preview ? "No command; see the problems above." : failed ? "Not available." : "…")}</pre>
      </dd>
    {/each}
  </dl>
  {#if preview?.variables?.length}
    <p>Set for the tab: {#each preview.variables as variable}<code>{variable}</code>{/each}</p>
  {/if}
  {#each general as problem}
    <p class={problem.warning ? "warning" : "error"}>{problem.message}</p>
  {/each}
  {#if preview?.files.length}
    <details>
      <summary>Files it points to ({preview.files.length})</summary>
      {#each preview.files as file (file.path)}
        <p class="path"><strong>{LABELS[file.field] ?? file.field}</strong> <span class="dim">{file.path}</span></p>
        <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
        <pre tabindex="0" aria-label="Content of the file for {LABELS[file.field] ?? file.field}">{content(file.field, file.content)}</pre>
      {/each}
    </details>
  {/if}
  {#if variables.length}
    <ul aria-label="Variables">
      {#each variables as row}<li><code>{row.name.trim()}={shown ? row.value : MASK}</code></li>{/each}
    </ul>
  {/if}
  {#if hidden}
    <button type="button" onclick={() => (shown = !shown)}>{shown ? "Hide values" : "Show values"}</button>
  {/if}
</section>

<style>
  .preview {
    margin: 4px 0 8px;
    padding: 8px 0 0;
    border-top: 1px solid var(--line);
  }
  h3 {
    margin: 0 0 6px;
    color: var(--dim);
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }
  dl {
    display: grid;
    grid-template-columns: 120px minmax(0, 1fr);
    gap: 6px 8px;
    margin: 0 0 8px;
  }
  dt {
    padding-top: 4px;
    color: var(--dim);
  }
  dd {
    margin: 0;
    min-width: 0;
  }
  pre {
    margin: 0;
    padding: 4px 8px;
    overflow: auto;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    background: var(--bg);
    border-radius: 4px;
    font-family: Consolas, monospace;
    font-size: 12px;
  }
  details pre {
    max-height: 200px;
  }
  .path {
    margin: 6px 0 2px;
    overflow-wrap: anywhere;
  }
  ul {
    margin: 0 0 6px;
    padding: 0;
    list-style: none;
    overflow-wrap: anywhere;
  }
  details {
    margin-bottom: 8px;
  }
</style>

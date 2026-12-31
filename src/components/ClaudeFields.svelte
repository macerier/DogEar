<script lang="ts">
  import type { ClaudeCapabilities, ProfileField, ProfileProblem } from "../lib/contract";
  import { hasMoreOptions, MORE_FIELDS, shellOverrides, type ProfileDraft } from "../lib/state/profileForm";

  // The fields of a Claude profile that is set up here.
  let {
    values,
    base,
    capabilities,
    problems,
    change,
    pickFile,
    pickFolder,
  }: {
    values: ProfileDraft;
    base: ProfileDraft;
    /** Null while not known. */
    capabilities: ClaudeCapabilities | null;
    problems: ProfileProblem[];
    change: (part: Partial<ProfileDraft>) => void;
    pickFile: () => Promise<string | null>;
    pickFolder: () => Promise<string | null>;
  } = $props();

  const MODELS = ["opus", "sonnet", "fable", "haiku"];
  /** For a Claude Code whose help does not list them. */
  const MODES = ["acceptEdits", "auto", "bypassPermissions", "manual", "dontAsk", "plan"];
  const modes = $derived.by(() => {
    const listed = capabilities?.permissionModes.length ? capabilities.permissionModes : MODES;
    const typed = values.permissionMode;
    return typed && !listed.includes(typed) ? [...listed, typed] : listed;
  });

  const has = (option: string) => !capabilities?.options || capabilities.options.includes(option);
  /** Why the installed Claude Code cannot take what these options say; "" when it can. */
  function lacks(...options: string[]): string {
    const missing = options.filter((option) => !has(option));
    if (!missing.length) return "";
    const which = capabilities?.version ? `Claude Code ${capabilities.version}` : "This Claude Code";
    return `${which} does not have ${missing.join(" or ")}.`;
  }
  /** Goes by the version only, and never keeps Claude from starting. */
  const NO_FLICKER = "CLAUDE_CODE_NO_FLICKER";
  const noInterface = $derived(
    has(NO_FLICKER)
      ? ""
      : `Claude Code ${capabilities?.version} starts without it; DogEar sets it from ${capabilities?.noFlickerSince} on.`,
  );
  const typedInterface = $derived(values.env.some((row) => row.name.trim().toUpperCase() === NO_FLICKER));
  const interfaceHint = $derived(
    "In Fullscreen Claude has the mouse; hold Shift to select text or right-click in DogEar." +
      (typedInterface ? ` ${NO_FLICKER} in this profile's variables wins over this choice.` : ""),
  );
  /** A key of the settings file that goes by the version, like the variable above. */
  const DEFAULT_SHELL = "defaultShell";
  const noShell = $derived(
    has(DEFAULT_SHELL)
      ? ""
      : `Claude Code ${capabilities?.version} starts without it; DogEar sets it from ${capabilities?.defaultShellSince} on.`,
  );
  const overridden = $derived(noShell ? [] : shellOverrides(values));
  const shellHint = $derived(
    "The shell that runs ! commands. With PowerShell, Claude also gets the PowerShell tool. " +
      "Bash needs Git for Windows; without it Claude uses PowerShell." +
      (overridden.length ? ` This choice wins over ${overridden.join(" and ")}.` : ""),
  );
  const noModel = $derived(lacks("--model"));
  const noMode = $derived(lacks("--permission-mode"));
  const noPrompt = $derived(lacks("--append-system-prompt-file"));
  const noSettings = $derived(lacks("--settings"));
  const noMcp = $derived(lacks("--mcp-config", "--strict-mcp-config"));
  const noOn = $derived(lacks("--chrome"));
  const noOff = $derived(lacks("--no-chrome"));
  const noChrome = $derived(
    values.chrome === "on" ? noOn : values.chrome === "off" ? noOff : noOn && noOff ? lacks("--chrome", "--no-chrome") : "",
  );
  const noAllowed = $derived(lacks("--allowedTools"));
  const noDisallowed = $derived(lacks("--disallowedTools"));
  const noDirs = $derived(lacks("--add-dir"));

  const of = (field: ProfileField) => problems.filter((p) => p.field === field);
  const invalid = (field: ProfileField) => (of(field).some((p) => !p.warning) ? true : undefined);
  /** The ids of the texts that belong to a field. */
  const described = (field: ProfileField, ...others: (string | false)[]) =>
    [...others, of(field).length > 0 && "problem"]
      .filter(Boolean)
      .map((part) => `profile-${field}-${part}`)
      .join(" ") || undefined;

  // As the form opens, and when something in it is wrong; closing it stays the user's choice.
  // svelte-ignore state_referenced_locally
  let more = $state(hasMoreOptions(base) || hasMoreOptions(values));
  const wrong = $derived(problems.some((p) => MORE_FIELDS.includes(p.field)));
  $effect(() => {
    if (wrong) more = true;
  });

  async function chooseFile() {
    const path = await pickFile();
    if (path) change({ mcpFile: path });
  }

  async function addFolder() {
    const path = await pickFolder();
    if (!path) return;
    const before = values.addDirs.replace(/\n+$/, "");
    change({ addDirs: before ? `${before}\n${path}` : path });
  }
</script>

{#snippet notes(field: ProfileField, missing: string, hint: string, clear?: Partial<ProfileDraft>)}
  {#if missing}
    <p class="indent note" id="profile-{field}-missing">
      <span class="warning">{missing}</span>
      {#if clear}<button type="button" onclick={() => change(clear)}>Clear</button>{/if}
    </p>
  {/if}
  {#if hint}<p class="dim indent note" id="profile-{field}-hint">{hint}</p>{/if}
  {#if of(field).length}
    <div class="indent note" id="profile-{field}-problem">
      {#each of(field) as problem}
        <p class={problem.warning ? "warning" : "error"}>{problem.message}</p>
      {/each}
    </div>
  {/if}
{/snippet}

<label class="field">
  <span>Program</span>
  <input
    value={values.program}
    oninput={(e) => change({ program: e.currentTarget.value })}
    placeholder="claude"
    aria-invalid={invalid("executable")}
    aria-describedby={described("executable")}
    spellcheck="false"
    autocomplete="off"
  />
</label>
{@render notes("executable", "", "")}

<label class="field">
  <span>Model</span>
  <input
    value={values.model}
    oninput={(e) => change({ model: e.currentTarget.value })}
    list="profile-models"
    placeholder="Claude's default"
    disabled={!!noModel}
    aria-invalid={invalid("model")}
    aria-describedby={described("model", !!noModel && "missing")}
    spellcheck="false"
    autocomplete="off"
  />
</label>
<datalist id="profile-models">
  {#each MODELS as model}<option value={model}></option>{/each}
</datalist>
{@render notes("model", noModel, "", values.model ? { model: "" } : undefined)}

<label class="field">
  <span>Permission mode</span>
  <select
    value={values.permissionMode}
    onchange={(e) => change({ permissionMode: e.currentTarget.value })}
    disabled={!!noMode}
    aria-invalid={invalid("permissionMode")}
    aria-describedby={described("permissionMode", !!noMode && "missing", values.permissionMode === "bypassPermissions" && "risk")}
  >
    <option value="">Claude's default</option>
    {#each modes as mode}<option value={mode}>{mode}</option>{/each}
  </select>
</label>
{#if values.permissionMode === "bypassPermissions"}
  <p class="indent note warning" id="profile-permissionMode-risk">Claude then runs any tool without asking you.</p>
{/if}
{@render notes("permissionMode", noMode, "", values.permissionMode ? { permissionMode: "" } : undefined)}

<label class="field">
  <span>Interface</span>
  <select
    value={values.interface}
    onchange={(e) => change({ interface: e.currentTarget.value as ProfileDraft["interface"] })}
    disabled={!!noInterface}
    aria-describedby={described("interface", !!noInterface && "missing", "hint")}
  >
    <option value="">Claude's default</option>
    <option value="fullscreen">Fullscreen</option>
    <option value="classic">Classic</option>
  </select>
</label>
{@render notes("interface", noInterface, interfaceHint, values.interface ? { interface: "" } : undefined)}

<label class="field">
  <span>Shell for commands</span>
  <select
    value={values.commandShell}
    onchange={(e) => change({ commandShell: e.currentTarget.value as ProfileDraft["commandShell"] })}
    disabled={!!noShell}
    aria-describedby={described("commandShell", !!noShell && "missing", "hint")}
  >
    <option value="">Claude's default</option>
    <option value="bash">Bash</option>
    <option value="powershell">PowerShell</option>
  </select>
</label>
{@render notes("commandShell", noShell, shellHint, values.commandShell ? { commandShell: "" } : undefined)}

<label class="field tall">
  <span>Added to the system prompt</span>
  <textarea
    rows="3"
    value={values.appendSystemPrompt}
    oninput={(e) => change({ appendSystemPrompt: e.currentTarget.value })}
    disabled={!!noPrompt}
    aria-invalid={invalid("appendSystemPrompt")}
    aria-describedby={described("appendSystemPrompt", !!noPrompt && "missing", "hint")}></textarea>
</label>
{@render notes(
  "appendSystemPrompt",
  noPrompt,
  "A change applies to new conversations, and to existing ones only after they are compacted.",
  values.appendSystemPrompt ? { appendSystemPrompt: "" } : undefined,
)}

<details bind:open={more}>
  <summary>More options</summary>

  <label class="field tall">
    <span>Extra settings (JSON)</span>
    <textarea
      class="code"
      rows="4"
      value={values.settings}
      oninput={(e) => change({ settings: e.currentTarget.value })}
      disabled={!!noSettings}
      aria-invalid={invalid("settings")}
      aria-describedby={described("settings", !!noSettings && "missing", "hint")}
      spellcheck="false"></textarea>
  </label>
  {@render notes(
    "settings",
    noSettings,
    "Added to your own settings, for this profile only. Kept unencrypted in DogEar's settings file.",
    values.settings ? { settings: "" } : undefined,
  )}

  <label class="field">
    <span>MCP servers</span>
    <select
      value={values.mcp}
      onchange={(e) => change({ mcp: e.currentTarget.value as ProfileDraft["mcp"] })}
      disabled={!!noMcp}
      aria-invalid={invalid("mcp")}
      aria-describedby={described("mcp", !!noMcp && "missing", values.mcp !== "default" && "hint")}
    >
      <option value="default">Your usual ones</option>
      <option value="file">Only those in a file</option>
      <option value="none">None</option>
    </select>
  </label>
  {#if values.mcp === "file"}
    <div class="field">
      <label class="field grow">
        <span>MCP file</span>
        <input
          value={values.mcpFile}
          oninput={(e) => change({ mcpFile: e.currentTarget.value })}
          disabled={!!noMcp}
          aria-describedby={described("mcp", "hint")}
          spellcheck="false"
          autocomplete="off"
        />
      </label>
      <button type="button" aria-label="Choose the MCP file" disabled={!!noMcp} onclick={() => void chooseFile()}>Choose…</button>
    </div>
  {/if}
  {@render notes(
    "mcp",
    noMcp,
    values.mcp === "default" ? "" : "This also leaves out the claude.ai connectors.",
    values.mcp !== "default" ? { mcp: "default" } : undefined,
  )}

  <label class="field">
    <span>Claude in Chrome</span>
    <select
      value={values.chrome}
      onchange={(e) => change({ chrome: e.currentTarget.value as ProfileDraft["chrome"] })}
      disabled={!!noChrome}
      aria-invalid={invalid("chrome")}
      aria-describedby={described("chrome", !!noChrome && "missing")}
    >
      <option value="">Claude's default</option>
      <option value="on" disabled={!!noOn}>On</option>
      <option value="off" disabled={!!noOff}>Off</option>
    </select>
  </label>
  {@render notes("chrome", noChrome, "", values.chrome ? { chrome: "" } : undefined)}

  <label class="field tall">
    <span>Allowed tools</span>
    <textarea
      class="code"
      rows="2"
      value={values.allowedTools}
      oninput={(e) => change({ allowedTools: e.currentTarget.value })}
      disabled={!!noAllowed}
      aria-invalid={invalid("allowedTools")}
      aria-describedby={described("allowedTools", !!noAllowed && "missing", "hint")}
      spellcheck="false"></textarea>
  </label>
  {@render notes("allowedTools", noAllowed, "One per line.", values.allowedTools ? { allowedTools: "" } : undefined)}

  <label class="field tall">
    <span>Disallowed tools</span>
    <textarea
      class="code"
      rows="2"
      value={values.disallowedTools}
      oninput={(e) => change({ disallowedTools: e.currentTarget.value })}
      disabled={!!noDisallowed}
      aria-invalid={invalid("disallowedTools")}
      aria-describedby={described("disallowedTools", !!noDisallowed && "missing", "hint")}
      spellcheck="false"></textarea>
  </label>
  {@render notes("disallowedTools", noDisallowed, "One per line.", values.disallowedTools ? { disallowedTools: "" } : undefined)}

  <label class="field tall">
    <span>Additional folders</span>
    <textarea
      class="code"
      rows="2"
      value={values.addDirs}
      oninput={(e) => change({ addDirs: e.currentTarget.value })}
      disabled={!!noDirs}
      aria-invalid={invalid("addDirs")}
      aria-describedby={described("addDirs", !!noDirs && "missing", "hint")}
      spellcheck="false"></textarea>
  </label>
  {@render notes("addDirs", noDirs, "One per line.", values.addDirs ? { addDirs: "" } : undefined)}
  <div class="indent note">
    <button type="button" disabled={!!noDirs} onclick={() => void addFolder()}>Add folder…</button>
  </div>

  <label class="field">
    <span>Extra arguments</span>
    <input
      value={values.extraArgs}
      oninput={(e) => change({ extraArgs: e.currentTarget.value })}
      aria-invalid={invalid("extraArgs")}
      aria-describedby={described("extraArgs", "hint")}
      spellcheck="false"
      autocomplete="off"
    />
  </label>
  {@render notes("extraArgs", "", "Split at spaces; double quotes group.")}
</details>

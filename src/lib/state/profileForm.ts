// The fields of the settings forms and what they stand for in the settings.
import type { ClaudeOptions, McpMode, Profile, ProfileField, Settings } from "../contract";

export const DEFAULT_LAUNCH = "{command} {claude_args}";
export const DEFAULT_RESUME = "{command} --resume {session_id} {claude_args}";
/** The default of earlier versions; see `oldMeansDefault`. */
const OLD_DEFAULT_RESUME = "{command} --resume {session_id}";
export const SHELL_ID = "shell";
/** The names `shells_available` can answer with. */
const KNOWN_SHELLS = ["pwsh", "powershell", "cmd"];
export const SCROLLBACK_MAX = 100_000;
/** A week. */
export const IDLE_MINUTES_MAX = 10_080;

export interface EnvRow {
  name: string;
  value: string;
}

export interface ProfileDraft {
  name: string;
  command: string;
  claude: boolean;
  launchTemplate: string;
  resumeTemplate: string;
  env: EnvRow[];
  color: string | null;
  /** "Run as the tab's shell"; for a command that is not Claude's. */
  ownShell: boolean;
  /** How a Claude profile is set up: with the fields below, or with `command` and the templates. */
  setup: "fields" | "command";
  /** The fields; empty means Claude's default. Lists have one entry on a line. */
  program: string;
  model: string;
  permissionMode: string;
  appendSystemPrompt: string;
  settings: string;
  mcp: McpMode;
  mcpFile: string;
  chrome: "" | "on" | "off";
  interface: "" | "fullscreen" | "classic";
  commandShell: "" | "bash" | "powershell";
  allowedTools: string;
  disallowedTools: string;
  addDirs: string;
  extraArgs: string;
}

const NO_FIELDS = {
  program: "",
  model: "",
  permissionMode: "",
  appendSystemPrompt: "",
  settings: "",
  mcp: "default" as McpMode,
  mcpFile: "",
  chrome: "" as const,
  interface: "" as const,
  commandShell: "" as const,
  allowedTools: "",
  disallowedTools: "",
  addDirs: "",
  extraArgs: "",
};

export function emptyDraft(): ProfileDraft {
  return {
    name: "", command: "", claude: false,
    launchTemplate: DEFAULT_LAUNCH, resumeTemplate: DEFAULT_RESUME, env: [], color: null,
    ownShell: false, setup: "fields", ...NO_FIELDS,
  };
}

/**
 * The old default resume command means the new one only while the start command in effect has
 * `{claude_args}`. Without it the marker was removed on purpose, and the text is taken as written.
 */
function oldMeansDefault(launchTemplate: string): boolean {
  const launch = launchTemplate.includes("{command}") ? launchTemplate : DEFAULT_LAUNCH;
  return launch.includes("{claude_args}");
}

/** The resume commands that are saved as null. */
const resumeDefaults = (launchTemplate: string) =>
  oldMeansDefault(launchTemplate) ? [DEFAULT_RESUME, OLD_DEFAULT_RESUME] : [DEFAULT_RESUME];

export function draftFrom(profile: Profile): ProfileDraft {
  return {
    name: profile.name,
    command: profile.command ?? "",
    claude: profile.kind === "claude",
    launchTemplate: profile.launchTemplate ?? DEFAULT_LAUNCH,
    resumeTemplate:
      !profile.resumeTemplate || resumeDefaults(profile.launchTemplate ?? DEFAULT_LAUNCH).includes(profile.resumeTemplate)
        ? DEFAULT_RESUME
        : profile.resumeTemplate,
    env: Object.entries(profile.env).map(([name, value]) => ({ name, value })),
    color: profile.color,
    ownShell: profile.ownShell === true,
    setup: profile.kind === "claude" && profile.claudeOptions ? "fields" : "command",
    ...fieldsFrom(profile),
  };
}

function fieldsFrom({ command, claudeOptions: options }: Profile) {
  if (!options) return NO_FIELDS;
  return {
    program: command ?? "",
    model: options.model ?? "",
    permissionMode: options.permissionMode ?? "",
    appendSystemPrompt: options.appendSystemPrompt ?? "",
    settings: options.settings ?? "",
    mcp: options.mcp?.mode ?? "default",
    mcpFile: options.mcp?.file ?? "",
    chrome: options.chrome === true ? "on" as const : options.chrome === false ? "off" as const : "" as const,
    interface: options.interface ?? "" as const,
    commandShell: options.commandShell ?? "" as const,
    allowedTools: options.allowedTools.join("\n"),
    disallowedTools: options.disallowedTools.join("\n"),
    addDirs: options.addDirs.join("\n"),
    extraArgs: options.extraArgs ?? "",
  };
}

const lines = (text: string) => text.split("\n").map((line) => line.trim()).filter(Boolean);
/** Explorer copies a path in quotes. */
const unquoted = (path: string) => path.trim().replace(/^"(.*)"$/, "$1");
/** Kept as typed, unless there is nothing in it. */
const text = (typed: string) => (typed.trim() ? typed : null);

function optionsFrom(draft: ProfileDraft, base: ClaudeOptions | null | undefined): ClaudeOptions {
  const file = unquoted(draft.mcpFile) || null;
  // A stored choice that was not touched stays as it is written.
  const stored = base?.mcp && base.mcp.mode === draft.mcp && (base.mcp.file ?? "") === draft.mcpFile ? base.mcp : undefined;
  return {
    model: draft.model.trim() || null,
    permissionMode: draft.permissionMode || null,
    appendSystemPrompt: text(draft.appendSystemPrompt),
    settings: text(draft.settings),
    mcp: stored ?? (draft.mcp === "default" ? null : { mode: draft.mcp, file: draft.mcp === "file" ? file : null }),
    chrome: draft.chrome === "" ? null : draft.chrome === "on",
    allowedTools: lines(draft.allowedTools),
    disallowedTools: lines(draft.disallowedTools),
    addDirs: lines(draft.addDirs).map(unquoted),
    extraArgs: draft.extraArgs.trim() || null,
    ...(draft.interface ? { interface: draft.interface } : {}),
    ...(draft.commandShell ? { commandShell: draft.commandShell } : {}),
  };
}

/** Whether something is set among the fields under "More options". */
export const hasMoreOptions = (draft: ProfileDraft) =>
  [draft.settings, draft.allowedTools, draft.disallowedTools, draft.addDirs, draft.extraArgs, draft.chrome]
    .some((value) => value.trim() !== "") || draft.mcp !== "default";

/** The settings text as an object; undefined when it is not one. */
function settingsObject(settings: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(settings.replace(/^\uFEFF/, ""));
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

const POWERSHELL_TOOL = "CLAUDE_CODE_USE_POWERSHELL_TOOL";
const isTool = (name: string) => name.trim().toUpperCase() === POWERSHELL_TOOL;

/**
 * Where the extra settings or the variables say otherwise than "Shell for commands", which wins.
 * Bash leaves the variable as it is.
 */
export function shellOverrides({ commandShell, settings, env }: ProfileDraft): string[] {
  if (!commandShell) return [];
  const object = settingsObject(settings);
  const places: string[] = [];
  const said = object?.defaultShell;
  if (said !== undefined && said !== commandShell) places.push("defaultShell in the extra settings");
  if (commandShell === "powershell") {
    const inside = Object.entries(Object(object?.env) as Record<string, unknown>);
    if (inside.some(([name, value]) => isTool(name) && value !== "1")) {
      places.push(`${POWERSHELL_TOOL} in the extra settings`);
    }
    if (env.some((row) => isTool(row.name) && row.value !== "1")) {
      places.push(`${POWERSHELL_TOOL} in the variables`);
    }
  }
  return places;
}

export const MASK = "••••";

/** A settings file as it may be shown: the values of its `env` block are hidden. */
export function maskedSettings(content: string): string {
  const object = settingsObject(content);
  // What cannot be read cannot be searched for values.
  if (!object) return MASK;
  if (!("env" in object)) return content;
  const env = object.env;
  const block = env && typeof env === "object" && !Array.isArray(env) ? Object.entries(env) : null;
  // What "Shell for commands" writes is no secret.
  const plain = ([name, value]: [string, unknown]) => name === POWERSHELL_TOOL && value === "1";
  if (block?.length && block.every(plain)) return content;
  const hidden = block
    ? Object.fromEntries(block.map((entry) => [entry[0], plain(entry) ? entry[1] : MASK]))
    : MASK;
  return JSON.stringify({ ...object, env: hidden }, null, 2);
}

/** Whether the profile holds something that can be a secret: variables, here or in its settings. */
export function hasSecrets(profile: Profile): boolean {
  if (Object.keys(profile.env).length) return true;
  const settings = profile.claudeOptions?.settings;
  if (!settings?.trim()) return false;
  const object = settingsObject(settings);
  return !object || "env" in object;
}

/** Keys of a settings file that run something or widen what Claude may do. */
const RISKY_SETTINGS = [
  "hooks", "env", "apiKeyHelper", "awsAuthRefresh", "awsCredentialExport", "gcpAuthRefresh", "otelHeadersHelper",
  "statusLine", "subagentStatusLine", "fileSuggestion", "permissions", "enabledPlugins", "extraKnownMarketplaces",
];
const LOOSE_MODES = ["bypassPermissions", "auto", "acceptEdits"];

function settingsRisk(settings: string): string {
  const object = settingsObject(settings);
  if (!object) return "Extra settings (JSON) that cannot be read";
  // A plugin that is only switched off runs nothing.
  const found = RISKY_SETTINGS.filter((key) =>
    key === "enabledPlugins" ? Object.values(Object(object[key])).some(Boolean) : key in object,
  );
  return found.length ? `Extra settings (JSON), with ${found.join(", ")}` : "Extra settings (JSON)";
}

/** What an imported profile can run or allow beyond its program and commands; variables by name. */
export function importRisks({ env, claudeOptions: options }: Profile): string[] {
  const lines: (string | false | undefined)[] = [];
  if (options) {
    const { permissionMode: mode, settings, mcp, chrome, extraArgs, allowedTools, addDirs } = options;
    lines.push(
      !!mode && LOOSE_MODES.includes(mode) && `Permission mode: ${mode}`,
      !!allowedTools.length && `Allowed without asking: ${allowedTools.join(", ")}`,
      !!settings?.trim() && settingsRisk(settings),
      mcp?.mode === "file" && `MCP file: ${mcp.file}`,
      chrome === true && "Claude in Chrome: on",
      !!addDirs.length && `Additional folders: ${addDirs.join(", ")}`,
      !!extraArgs?.trim() && `Extra arguments: ${extraArgs}`,
    );
  }
  const names = Object.keys(env);
  lines.push(!!names.length && `Variables: ${names.join(", ")}`);
  return lines.filter((line): line is string => !!line);
}

/** The model and the program of a profile with fields, its command otherwise. */
export function profileSummary({ command, claudeOptions }: Profile): string {
  if (!claudeOptions) return command ?? "default shell";
  return [command?.trim() || "claude", claudeOptions.model].filter(Boolean).join(" · ");
}

/** The fields of the form that a problem of the backend belongs to. */
export const MORE_FIELDS: ProfileField[] =
  ["settings", "mcp", "chrome", "allowedTools", "disallowedTools", "addDirs", "extraArgs"];

const filled = (row: EnvRow) => row.name.trim() !== "" || row.value !== "";

/** Whether one of the templates of the form is not the default. */
export const customTemplates = (draft: ProfileDraft) =>
  draft.launchTemplate !== DEFAULT_LAUNCH || !resumeDefaults(draft.launchTemplate).includes(draft.resumeTemplate);

/** A template as it is saved: null for a blank one and for the defaults. */
function template(typed: string, ...defaults: string[]): string | null {
  const value = typed.trim();
  return !value || defaults.includes(value) ? null : value;
}

/** What would be lost on the way into an object of variables; the backend checks the rest. */
export function envError(rows: EnvRow[]): string | null {
  const seen = new Set<string>();
  for (const row of rows.filter(filled)) {
    // Windows compares variable names without case.
    const name = row.name.trim().toUpperCase();
    if (!name) return "A variable has a value but no name.";
    if (seen.has(name)) return `The variable "${row.name.trim()}" is set twice.`;
    seen.add(name);
  }
  return null;
}

/** What the form does not show comes from `base`. The backend validates. */
export function profileFromDraft(
  id: string,
  draft: ProfileDraft,
  base: Pick<Profile, "icon" | "claudeOptions"> = { icon: null },
): Profile {
  // Shell is the configured shell and nothing else.
  const shell = id === SHELL_ID;
  const claude = !shell && draft.claude;
  const fields = claude && draft.setup === "fields";
  const own = claude && !fields;
  const ownShell = !shell && !claude && draft.ownShell && !!draft.command.trim();
  return {
    id,
    name: draft.name.trim(),
    command: shell ? null : fields ? draft.program.trim() || "claude" : draft.command.trim() || null,
    kind: claude ? "claude" : "command",
    launchTemplate: own ? template(draft.launchTemplate, DEFAULT_LAUNCH) : null,
    resumeTemplate: own ? template(draft.resumeTemplate, ...resumeDefaults(draft.launchTemplate.trim())) : null,
    color: draft.color,
    icon: base.icon,
    env: Object.fromEntries(draft.env.filter(filled).map((row) => [row.name.trim(), row.value])),
    ...(ownShell ? { ownShell } : {}),
    ...(fields
      ? { claudeOptions: optionsFrom(draft, base.claudeOptions) }
      : base.claudeOptions !== undefined ? { claudeOptions: null } : {}),
  };
}

export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * A form that was open while the settings changed: the fields that were not touched follow the
 * new values, the others keep what was typed.
 */
export function rebase<T extends object>(base: T, values: T, next: T): T {
  const result = { ...next };
  for (const key of Object.keys(values) as (keyof T)[]) {
    if (!same(values[key], base[key])) result[key] = values[key];
  }
  return result;
}

export interface GeneralDraft {
  defaultProfileId: string;
  /** "" is automatic, "path" the field below, anything else the name of a shell. */
  shellChoice: string;
  shellPath: string;
  scrollback: string;
  saveTerminalHistory: boolean;
  idleAfterMinutes: string;
  ctrlPOpensFiles: boolean;
  openFilesBeside: boolean;
}

export function generalFrom(settings: Settings): GeneralDraft {
  const shell = settings.shell ?? "";
  const named = shell === "" || KNOWN_SHELLS.includes(shell);
  return {
    defaultProfileId: settings.defaultProfileId,
    shellChoice: named ? shell : "path",
    shellPath: named ? "" : shell,
    scrollback: String(settings.scrollback),
    saveTerminalHistory: settings.saveTerminalHistory,
    idleAfterMinutes: String(settings.idleAfterMinutes),
    ctrlPOpensFiles: settings.ctrlPOpensFiles,
    openFilesBeside: settings.openFilesBeside,
  };
}

/** Only what differs from `base` is written; the rest stays as the settings have it. */
export function generalToSettings(
  base: GeneralDraft,
  values: GeneralDraft,
  settings: Settings,
): { settings: Settings } | { error: string } {
  const next = { ...settings };
  if (values.defaultProfileId !== base.defaultProfileId) next.defaultProfileId = values.defaultProfileId;
  if (values.saveTerminalHistory !== base.saveTerminalHistory) {
    next.saveTerminalHistory = values.saveTerminalHistory;
  }
  if (values.ctrlPOpensFiles !== base.ctrlPOpensFiles) next.ctrlPOpensFiles = values.ctrlPOpensFiles;
  if (values.openFilesBeside !== base.openFilesBeside) next.openFilesBeside = values.openFilesBeside;
  if (values.idleAfterMinutes !== base.idleAfterMinutes) {
    const minutes = values.idleAfterMinutes.trim();
    if (!/^\d+$/.test(minutes) || Number(minutes) < 1 || Number(minutes) > IDLE_MINUTES_MAX) {
      return { error: `Idle must be a whole number of minutes from 1 to ${IDLE_MINUTES_MAX}.` };
    }
    next.idleAfterMinutes = Number(minutes);
  }
  if (values.scrollback !== base.scrollback) {
    const lines = values.scrollback.trim();
    if (!/^\d+$/.test(lines) || Number(lines) > SCROLLBACK_MAX) {
      return { error: `Scrollback must be a whole number from 0 to ${SCROLLBACK_MAX}.` };
    }
    next.scrollback = Number(lines);
  }
  if (values.shellChoice !== base.shellChoice || values.shellPath !== base.shellPath) {
    if (values.shellChoice !== "path") next.shell = values.shellChoice || null;
    else {
      const path = values.shellPath.trim().replace(/^"(.*)"$/, "$1");
      if (!/^([a-z]:[\\/]|\\\\)/i.test(path)) {
        return { error: "Give the full path of the shell, for example C:\\folder\\shell.exe." };
      }
      next.shell = path;
    }
  }
  return { settings: next };
}

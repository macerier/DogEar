// The fields of the settings forms and what they stand for in the settings.
import type { Profile, Settings } from "../contract";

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
}

export function emptyDraft(): ProfileDraft {
  return {
    name: "", command: "", claude: false,
    launchTemplate: DEFAULT_LAUNCH, resumeTemplate: DEFAULT_RESUME, env: [], color: null,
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
  };
}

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
export function profileFromDraft(id: string, draft: ProfileDraft, base: Pick<Profile, "icon"> = { icon: null }): Profile {
  // Shell is the configured shell and nothing else.
  const shell = id === SHELL_ID;
  const claude = !shell && draft.claude;
  return {
    id,
    name: draft.name.trim(),
    command: shell ? null : draft.command.trim() || null,
    kind: claude ? "claude" : "command",
    launchTemplate: claude ? template(draft.launchTemplate, DEFAULT_LAUNCH) : null,
    resumeTemplate: claude ? template(draft.resumeTemplate, ...resumeDefaults(draft.launchTemplate.trim())) : null,
    color: draft.color,
    icon: base.icon,
    env: Object.fromEntries(draft.env.filter(filled).map((row) => [row.name.trim(), row.value])),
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
  confirmMultilinePaste: boolean;
  saveTerminalHistory: boolean;
  idleAfterMinutes: string;
}

export function generalFrom(settings: Settings): GeneralDraft {
  const shell = settings.shell ?? "";
  const named = shell === "" || KNOWN_SHELLS.includes(shell);
  return {
    defaultProfileId: settings.defaultProfileId,
    shellChoice: named ? shell : "path",
    shellPath: named ? "" : shell,
    scrollback: String(settings.scrollback),
    confirmMultilinePaste: settings.confirmMultilinePaste,
    saveTerminalHistory: settings.saveTerminalHistory,
    idleAfterMinutes: String(settings.idleAfterMinutes),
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
  if (values.confirmMultilinePaste !== base.confirmMultilinePaste) {
    next.confirmMultilinePaste = values.confirmMultilinePaste;
  }
  if (values.saveTerminalHistory !== base.saveTerminalHistory) {
    next.saveTerminalHistory = values.saveTerminalHistory;
  }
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

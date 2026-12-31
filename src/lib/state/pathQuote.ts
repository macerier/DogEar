// A dropped path as one literal argument for whatever reads the line of a terminal.
import type { SessionState } from "../contract";

export type Shell = "powershell" | "cmd" | "posix" | "fish" | "tcsh" | "other";
/** Whether Claude reads what is typed; `maybe` when a Claude tab has not said either way. */
export type Claude = "running" | "maybe" | "no";

/** What makes a path be quoted where nothing narrower is known. */
const SPECIAL = /[\s\u0085&|<>^%;()`$'!,@#{}[\]~=\u2018-\u201b\u201c-\u201e]/;
/** PowerShell also takes a leading dash for a parameter, and a number for its value. */
const PS_OPTION_OR_NUMBER =
  /^([-\u2013-\u2015]|\+?(0x[\da-f]+|0b[01]+|(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?)(u[lsy]?|[lsynd])?([kmgtp]b)?$)/i;
/** What PowerShell reads as something else inside double quotes; the last three end them. */
const PS_IN_QUOTES = /[$`\u201c-\u201e]/;
const CMD_SPECIAL = /[\s\u0085&|<>^()%;,=]/;
const POSIX_PLAIN = /^[\w./:+,@%=\u0080-\uffff-]+$/;

function powershell(path: string): string {
  if (PS_IN_QUOTES.test(path)) return `'${path.replace(/['\u2018-\u201b]/g, "$&$&")}'`;
  return SPECIAL.test(path) || PS_OPTION_OR_NUMBER.test(path) ? `"${path}"` : path;
}

/** `%NAME%` expands inside quotes too; only carets, after each `%` as well, keep it. */
function carets(path: string): string {
  let out = "";
  let afterPercent = false;
  for (const c of `"${path}"`) {
    out += afterPercent || /[()%!^"<>&|]/.test(c) ? `^${c}` : c;
    afterPercent = c === "%";
  }
  return out;
}

function cmd(path: string): string {
  if (/%[^%]*%/.test(path)) return carets(path);
  return CMD_SPECIAL.test(path) ? `"${path}"` : path;
}

const QUOTE: Record<Shell, (path: string) => string> = {
  powershell,
  cmd,
  posix: (path) => (POSIX_PLAIN.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`),
  // Single quotes in both, where each has its own way out of them.
  fish: (path) => (POSIX_PLAIN.test(path) ? path : `'${path.replace(/[\\']/g, "\\$&")}'`),
  // `!` recalls history inside single quotes too.
  tcsh: (path) => (POSIX_PLAIN.test(path) ? path : `'${path.replaceAll("'", "'\\''").replaceAll("!", "\\!")}'`),
  other: (path) => (SPECIAL.test(path) ? `"${path}"` : path),
};

/** The shells that run or expand part of a path in double quotes. */
const EXPANDING: Shell[] = ["powershell", "posix", "fish", "tcsh"];

export function quotePath(path: string, shell: Shell, claude: Claude): string {
  if (claude === "no") return QUOTE[shell](path);
  // A shell may be what is left: where it would expand the path, its own form, which
  // Claude reads as well for an image.
  // Also while it is said to run: that may be a few seconds old.
  if (EXPANDING.includes(shell) && /[$`\u201c-\u201e]/.test(path)) {
    return QUOTE[shell](path);
  }
  return SPECIAL.test(path) ? `"${path}"` : path;
}

const SHELLS: Record<string, Shell> = {
  pwsh: "powershell",
  powershell: "powershell",
  cmd: "cmd",
  bash: "posix",
  sh: "posix",
  zsh: "posix",
  dash: "posix",
  ksh: "posix",
  wsl: "posix",
  fish: "fish",
  nu: "other",
  elvish: "other",
  xonsh: "other",
  tcsh: "tcsh",
};

/** A line that runs something and ends, which leaves the shell it was typed into. */
const ONE_SHOT: Partial<Record<Shell, RegExp>> = {
  cmd: /\s\/c/i,
  posix: /\s-c\s/,
  fish: /\s-c\s/,
  tcsh: /\s-c\s/,
  powershell: /^(?!.*\s-noe).*\s-(c|command|f|file)\s/i,
};

/** The shell a command line, or the setting of the shell, starts; null for none that is known. */
function shellIn(line: string): Shell | null {
  const text = line.trim().replace(/^&\s*/, "");
  const quote = text[0] === '"' || text[0] === "'" ? text[0] : "";
  const first = quote ? text.slice(1, text.indexOf(quote, 1)) : text.split(/\s/)[0];
  // An unquoted path with spaces, as the shell setting allows.
  for (const program of [first, text]) {
    const name = program.slice(program.search(/[^\\/]*$/)).toLowerCase().replace(/\.exe$/, "");
    if (Object.hasOwn(SHELLS, name)) return SHELLS[name];
  }
  return null;
}

/** The same for a tab whose own shell is the program of its command: the setting plays no part. */
export const ownShellOf = (command: string): Shell => shellIn(command) ?? "other";

/**
 * What reads the lines of a tab, told by name: the shell the profile's command stays in, else
 * the one of the setting. With no setting the backend takes `pwsh`, then `powershell`.
 */
export function shellOf(command: string | null | undefined, setting: string | null | undefined): Shell {
  const run = command ? shellIn(command) : null;
  if (run && !ONE_SHOT[run]?.test(command!)) return run;
  return setting?.trim() ? (shellIn(setting) ?? "other") : "powershell";
}

/**
 * A Claude tab is told by the state its hooks report, a shell tab by a process named
 * `claude` in it.
 */
export function claudeIn(
  claudeTab: boolean,
  state: SessionState | undefined,
  processes: string[] | undefined,
): Claude {
  if (claudeTab) return state === "ended" ? "no" : state === "working" || state === "waiting" ? "running" : "maybe";
  return processes?.some((name) => /^claude(\.exe)?$/i.test(name)) ? "running" : "no";
}

import type { NotStopped } from "../contract";

// What the user reads for each notice code of the backend.
const SENTENCES: Record<string, string> = {
  old_state_not_copied:
    "The data saved by Organisator could not be copied, so DogEar started empty. The old folder is unchanged. To try again, close DogEar, delete its new data folder and start it again.",
  state_corrupt: "The saved state file was damaged, so DogEar started empty.",
  state_newer_version:
    "The saved state was written by a newer version of DogEar, so this one started empty.",
  state_unreadable: "The saved state could not be read, so DogEar started empty.",
  state_backup_failed: "A backup copy of the state file could not be made.",
  state_repaired: "Parts of the saved state were invalid and have been repaired.",
  draft_unreadable:
    "The unsaved text of a file could not be read, so its tab shows the file as it is on disk. The text was kept here:",
  state_save_failed: "Your latest changes could not be saved.",
  state_saving_disabled: "Saving is off: changes made now will be lost when DogEar closes.",
  settings_invalid: "settings.json contains an error, so the default settings are in use.",
  settings_invalid_kept: "settings.json contains an error, so the settings that were in use stay in use.",
  settings_unreadable: "settings.json could not be read, so the default settings are in use.",
  settings_create_failed: "settings.json could not be created; the default settings are in use.",
  settings_newer_version:
    "settings.json was written by a newer version of DogEar, so this one reads what it can and does not change it.",
  settings_duplicate_profile:
    "settings.json has more than one profile with the same id; only the first is used.",
  settings_claude_without_command:
    "A Claude Code profile in settings.json has no command, so its tabs open as plain shells.",
  settings_unknown_option:
    "settings.json has options of a Claude profile that DogEar does not know. They have no effect.",
  settings_invalid_scheme:
    "A color scheme in settings.json is not complete, so it is left out.",
  settings_import_not_saved:
    "The look imported from Windows Terminal could not be saved; it will be imported again at the next start.",
  settings_migrate_failed:
    "settings.json could not be updated to the current format; the settings are in use, but the file is unchanged.",
};

const REOPEN = "close this tab and open the session from Past sessions";

// What to do about a session that is not being recorded, by cause.
const UNTRACKED: Record<string, string> = {
  outdated: `Claude Code is older than 2.1.139: update it, then ${REOPEN}.`,
  disabled: `Hooks are turned off in Claude's settings (disableAllHooks): remove that setting, then ${REOPEN}.`,
  files: "DogEar could not write its own files. Check that its data folder can be written to, then open a new Claude tab.",
  no_args: `The command of its profile has no {claude_args}: put it back under Advanced in the profile, then ${REOPEN}.`,
  launcher:
    "If its profile starts Claude through a launcher or script, make that pass its arguments on to Claude, or turn on \"Track sessions started by hand\" in Settings. If Claude has not begun the session yet, this message goes away once it does.",
};

// About the whole application, with a detail that is part of the sentence.
const DETAILED: Record<string, (detail: string) => string> = {
  whats_new: (version) => `DogEar was updated to ${version}.`,
  claude_outdated: (version) =>
    `Claude Code ${version} is older than 2.1.139. Claude tabs work, but may not return to their session after a restart. Update Claude Code.`,
};

// About one tab; `tab` names it.
/** Why `claude attach` or `claude stop` may not reach a background session. */
const NOT_REACHED =
  "Likely causes: a launcher of your own that gives Claude Code a separate configuration folder (DogEar runs " +
  "this command without your launcher), or agent view turned off (disableAgentView). Older versions of " +
  "Claude Code may not have the command.";

/** The detail of `stop_failed` and `resume_stop_failed`: the causes only when the command failed. */
export const whyNotStopped = ({ error, command }: NotStopped): string => (command ? `${error} ${NOT_REACHED}` : error);

const TAB_SENTENCES: Record<string, (tab: string, detail: string) => string> = {
  session_untracked: (tab, cause) =>
    `${tab}: this session is not being recorded, so the tab may not return to it after a restart. ${UNTRACKED[cause] ?? UNTRACKED.launcher}`,
  session_elsewhere: (tab, holder) =>
    `${tab}: its Claude session is open in ${holder}, so this tab was opened as a plain shell. Starting Claude here begins a new session.`,
  session_foreign: (tab, folder) =>
    `${tab}: the Claude session recorded for it belongs to ${folder}, so this tab was opened as a plain shell. The session itself is untouched, and you can find it under Past sessions if that folder is a project in DogEar. Starting Claude here begins a new session.`,
  session_missing: (tab) =>
    `${tab}: the saved Claude session was not found, so a new session was started. Other sessions of this project are listed under Past sessions.`,
  resume_failed: (tab) =>
    `${tab}: the Claude session could not be resumed, so the tab is now a shell. The session is kept and will be tried again at the next start; you can also close this tab and open it from Past sessions.`,
  attach_failed: (tab, job) =>
    `${tab}: claude attach ${job} failed, so the tab is a shell; what it said is above the prompt. The background session is kept. ${NOT_REACHED}`,
  stop_failed: (tab, why) => `${tab}: nothing was closed. ${why}`,
  resume_stop_failed: (tab, why) => `${tab}: the session was not resumed here. ${why}`,
  claude_not_started: (tab, why) =>
    `${tab}: Claude Code was not started, so the tab is a shell. ${why}`,
  profile_missing: (tab) =>
    `${tab}: the launch profile of this tab no longer exists, so it was opened as a shell. To use another profile, close the tab and open a new one.`,
};

/** Notices whose detail is part of the sentence. */
const WORDED = new Set(["session_untracked", "session_elsewhere", "session_foreign", "claude_not_started", "attach_failed", "stop_failed", "resume_stop_failed"]);

/** Codes of notices that stay on screen: the condition lasts as long as the application runs. */
export const PERSISTENT_NOTICES = new Set(["state_saving_disabled"]);

export function describeNotice(
  code: string,
  detail: string,
  tab = "A terminal",
): { message: string; detail: string } {
  if (Object.hasOwn(TAB_SENTENCES, code)) {
    return { message: TAB_SENTENCES[code](tab, detail), detail: WORDED.has(code) ? "" : detail };
  }
  if (Object.hasOwn(DETAILED, code)) return { message: DETAILED[code](detail), detail: "" };
  const message = Object.hasOwn(SENTENCES, code)
    ? SENTENCES[code]
    : `DogEar reported a problem (${code}).`;
  // The sentence about saving already says all that its detail does.
  return { message, detail: code === "state_saving_disabled" ? "" : detail };
}

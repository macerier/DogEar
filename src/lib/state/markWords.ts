// The words of the marks, for their tooltips and for the legend, so that both say the same.
// What a tooltip fills in from data, the legend fills with a general word.

export const WORDS = {
  off: "Not started",
  starting: "Starting",
  unknown: "State not known yet",
  resumedUnknown: "Resumed, state not known yet",
  ended: "Claude has exited, the shell remains",
  attention: "Needs your answer",
  waiting: "Waiting for you",
  seen: "seen",
  working: "Working",
  background: "Working in the background",
  away: "Running as a background session",
  command: "A background command is still running",
  terminal: "Terminal running",
  prompt: "At the prompt",
  failedToStart: "Failed to start",
  elsewhere: "In another window",
  unsaved: "Unsaved changes",
  conflict: "Changed on disk, with unsaved edits",
  deleted: "Deleted on disk",
  noFolder: "Folder not found",
  openInTab: "Open in a tab",
} as const;

export const idleFor = (time: string) => `Idle for ${time}`;
export const running = (what: string) => `Running ${what}`;
export const exitedWith = (code: number | string | null | undefined) => `Exited with code ${code}`;
export const backgroundSession = (activity: string) => `Background session, ${activity}`;
export const sameSession = (other: string) => `Same Claude session as ${other}`;
export const workingCount = (n: number | string) => `${n} working`;
export const waitingCount = (n: number | string) => `${n} waiting for you`;
export const answerCount = (n: number | string) => `(${n} ${n === 1 ? "needs" : "need"} your answer)`;

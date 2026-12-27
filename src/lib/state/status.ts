// What a tab is doing, as one thing to draw and one sentence to say. Pure: the clock is passed in.
import type { Profile, Tab, TabStatus } from "../contract";
import type { TabRuntime } from "./runtime";
import { profileOf } from "./snapshot";

export type Indicator =
  | "attention"
  | "waiting"
  /** Waiting for an hour or more. */
  | "idle"
  | "working"
  /** The turn is over, subagents are not. */
  | "background"
  | "unknown"
  | "ended"
  /** A shell with a process in it, and one at its prompt. */
  | "running"
  | "prompt"
  | "starting"
  | "off"
  | "failed";

export interface Condition {
  indicator: Indicator;
  text: string;
  /** Since when the session waits for the user; null when it does not. */
  since: number | null;
}

/** The default of the setting `idleAfterMinutes`, for as long as the settings are not there. */
export const IDLE_AFTER_MINUTES = 60;

/** Rounded down, in the largest unit that is at least one: `<1m`, `12m`, `3h`, `2d`. */
export function idleText(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "<1m";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

export interface Subject {
  claude: boolean;
  /** The session has a conversation, so it was resumed rather than begun. */
  resumed: boolean;
  runtime: TabRuntime | undefined;
  status: TabStatus | undefined;
  /** Of a shell tab, from `ptyBusy`; undefined until asked. */
  processes: string[] | undefined;
  /** After this long a session that waits for the next message is idle. */
  idleAfterMinutes?: number;
}

export function conditionOf(subject: Subject, now: number): Condition {
  const { claude, resumed, runtime, status, processes } = subject;
  const is = (indicator: Indicator, text: string, since: number | null = null) => ({ indicator, text, since });

  if (!runtime) return is("off", "Not started");
  if (runtime.status === "failed") return is("failed", "Failed to start");
  if (runtime.status === "exited") return is("failed", `Exited with code ${runtime.code}`);
  if (runtime.status === "starting") return is("starting", "Starting");
  if (!claude) {
    if (!processes) return is("prompt", "Terminal running");
    return processes.length ? is("running", `Running ${processes.join(", ")}`) : is("prompt", "At the prompt");
  }

  if (!status || status.state === "unknown") {
    return is("unknown", resumed ? "Resumed, state not known yet" : "State not known yet");
  }
  if (status.state === "ended") return is("ended", "Claude has exited, the shell remains");
  // The clock ticks slower than events arrive.
  const waited = status.since === null ? 0 : Math.max(0, now - status.since);
  const time = status.since === null ? "" : `, ${idleText(waited)}`;
  if (status.attention) return is("attention", `Needs your answer${time}`, status.since);
  if (status.background) return is("background", "Working in the background");
  if (status.state === "working") return is("working", "Working");
  return waited >= (subject.idleAfterMinutes ?? IDLE_AFTER_MINUTES) * 60_000
    ? is("idle", `Idle for ${idleText(waited)}`, status.since)
    : is("waiting", `Waiting for you${time}`, status.since);
}

export interface TabSources {
  runtime: Record<string, TabRuntime>;
  statuses: Record<string, TabStatus>;
  busy: Record<string, string[]>;
  settings?: { idleAfterMinutes: number } | null;
}

export function conditions(tabs: Tab[], profiles: Profile[], sources: TabSources, now: number) {
  return Object.fromEntries(
    tabs.map((tab): [string, Condition] => [
      tab.id,
      conditionOf(
        {
          claude: profileOf(profiles, tab.profileId)?.kind === "claude",
          resumed: tab.hadConversation,
          runtime: sources.runtime[tab.id],
          status: sources.statuses[tab.id],
          processes: sources.busy[tab.id],
          idleAfterMinutes: sources.settings?.idleAfterMinutes,
        },
        now,
      ),
    ]),
  );
}

/** Waits for the user: for an answer, or for the next message and not yet long enough to be idle. */
export const isDue = (indicator: Indicator) => indicator === "attention" || indicator === "waiting";

export const isBusy = (indicator: Indicator) => indicator === "working" || indicator === "background";

/** Of the sessions of a group, a project or the window. */
export interface Counts {
  waiting: number;
  /** Of those waiting, the ones with an open question or permission. */
  asking: number;
  working: number;
}

export function countsOf(all: { indicator: Indicator }[]): Counts {
  const count = (test: (indicator: Indicator) => boolean) => all.filter((c) => test(c.indicator)).length;
  return { waiting: count(isDue), asking: count((i) => i === "attention"), working: count(isBusy) };
}

/** Empty when nothing waits or works. */
export function countText({ waiting, asking, working }: Counts): string {
  const answers = asking ? ` (${asking} ${asking === 1 ? "needs" : "need"} your answer)` : "";
  const parts = [working && `${working} working`, waiting && `${waiting} waiting for you${answers}`];
  return parts.filter(Boolean).join(", ");
}

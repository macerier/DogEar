// What a tab is doing, as one thing to draw and one sentence to say. Pure: the clock is passed in.
import type { Background, BackgroundActivity, Profile, Seen, Tab, TabStatus } from "../contract";
import type { TabRuntime } from "./runtime";
import { hasSeen } from "./seen";
import { profileOf } from "./snapshot";

export type Indicator =
  | "attention"
  | "waiting"
  /** Waiting, and the user has looked at it. */
  | "seen"
  /** Waiting for an hour or more. */
  | "idle"
  | "working"
  /** The turn is over, subagents are not. */
  | "background"
  | "unknown"
  | "ended"
  /** Runs as a background session that the tab does not show. */
  | "away"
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
  /** The user has looked at what it waits with. */
  seen?: boolean;
  /** It waits, and a command is left running in the background. */
  command?: boolean;
  /** Its session runs as a background session, shown by the tab or not. */
  behind?: BackgroundActivity;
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
  /** Whether the user has seen what began then. */
  seen?: (since: number | null) => boolean;
  background?: Background;
}

export function conditionOf(subject: Subject, now: number): Condition {
  const { runtime, background } = subject;
  if (runtime?.status !== "running" || !background) return tabCondition(subject, now);
  const { activity, attached } = background;
  if (attached) return { ...tabCondition(subject, now), behind: activity };
  const said = activity === "working" ? "working" : "waiting for you";
  return { indicator: "away", text: `Running as a background session, ${said}`, since: null, behind: activity };
}

function tabCondition(subject: Subject, now: number): Condition {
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
  const seen = !!subject.seen?.(status.since);
  const said = seen ? `, seen${time}` : time;
  // It stays marked as a question: the session is blocked, seen or not.
  if (status.attention) return { ...is("attention", `Needs your answer${said}`, status.since), seen };
  if (status.background) return is("background", "Working in the background");
  if (status.state === "working") return is("working", "Working");
  const { commandSince } = status;
  const command = commandSince !== undefined;
  const left = command
    ? `. A background command is still running, started ${idleText(Math.max(0, now - commandSince))} ago`
    : "";
  const waits = (indicator: Indicator, text: string) => ({
    ...is(indicator, text + left, status.since),
    ...(command && { command }),
  });
  if (seen) return { ...waits("seen", `Waiting for you${said}`), seen };
  return waited >= (subject.idleAfterMinutes ?? IDLE_AFTER_MINUTES) * 60_000
    ? waits("idle", `Idle for ${idleText(waited)}`)
    : waits("waiting", `Waiting for you${time}`);
}

export interface TabSources {
  runtime: Record<string, TabRuntime>;
  statuses: Record<string, TabStatus>;
  busy: Record<string, string[]>;
  behind?: Record<string, Background>;
  settings?: { idleAfterMinutes: number } | null;
  /** What was marked in this page; where it says nothing, the tab's own mark holds. */
  seen?: Record<string, Seen | null>;
}

export const seenOf = (tab: Tab, sources: TabSources) => (since: number | null) => {
  const mine = sources.seen?.[tab.id];
  return hasSeen(mine === undefined ? tab.seen : mine, tab, since);
};

export function conditions(tabs: Tab[], profiles: Profile[], sources: TabSources, now: number) {
  return Object.fromEntries(
    tabs.map((tab): [string, Condition] => [
      tab.id,
      // A file has no state; this counts nowhere.
      tab.file ? { indicator: "off", text: "File", since: null } : conditionOf(
        {
          claude: profileOf(profiles, tab.profileId)?.kind === "claude",
          resumed: tab.hadConversation,
          runtime: sources.runtime[tab.id],
          status: sources.statuses[tab.id],
          processes: sources.busy[tab.id],
          background: sources.behind?.[tab.id],
          idleAfterMinutes: sources.settings?.idleAfterMinutes,
          seen: seenOf(tab, sources),
        },
        now,
      ),
    ]),
  );
}

/**
 * What every count, the title and the taskbar icon mean by waiting: for an answer, or for the
 * next message and not yet long enough to be idle, and not seen.
 */
export const isDue = ({ indicator, seen }: { indicator: Indicator; seen?: boolean }) =>
  !seen && (indicator === "attention" || indicator === "waiting");

export const isBusy = (indicator: Indicator) => indicator === "working" || indicator === "background";

/** Of the sessions of a group, a project or the window. */
export interface Counts {
  waiting: number;
  /** Of those waiting, the ones with an open question or permission. */
  asking: number;
  working: number;
}

export function countsOf(all: { indicator: Indicator; seen?: boolean }[]): Counts {
  const due = all.filter(isDue);
  return {
    waiting: due.length,
    asking: due.filter((c) => c.indicator === "attention").length,
    working: all.filter((c) => isBusy(c.indicator)).length,
  };
}

/** Empty when nothing waits or works. */
export function countText({ waiting, asking, working }: Counts): string {
  const answers = asking ? ` (${asking} ${asking === 1 ? "needs" : "need"} your answer)` : "";
  const parts = [working && `${working} working`, waiting && `${waiting} waiting for you${answers}`];
  return parts.filter(Boolean).join(", ");
}

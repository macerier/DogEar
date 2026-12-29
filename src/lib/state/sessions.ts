// The Claude sessions of every project as one list: how it is ordered and what of it may be
// closed together. Pure: the clock is passed in.
import type { Profile, Snapshot } from "../contract";
import { profileOf, sharedSessions, tabTitles, twinText } from "./snapshot";
import { conditionOf, isBusy, seenOf, type Condition, type Indicator, type TabSources } from "./status";

export interface SessionRow {
  id: string;
  name: string;
  project: string;
  group: { name: string; color: string | null } | null;
  indicator: Indicator;
  /** The state in a few words, without the time. */
  label: string;
  /** The whole sentence, as on the tab. */
  text: string;
  /** Since when it has been in this state; null when that is not known. */
  since: number | null;
  /** The user has looked at what it waits with. */
  seen?: boolean;
  command?: boolean;
  /** Set when an earlier tab holds the same session. */
  twin: string | null;
}

const LABELS: Partial<Record<Indicator, string>> = {
  attention: "Needs your answer",
  waiting: "Waiting for you",
  seen: "Waiting for you",
  idle: "Idle",
  working: "Working",
  background: "Working in background",
  ended: "Ended",
  away: "Background session",
  off: "Not started",
  starting: "Starting",
};

function labelOf({ indicator, text, seen }: Condition, resumed: boolean): string {
  if (indicator === "unknown") return resumed ? "Resumed, not known yet" : "Not known yet";
  const label = LABELS[indicator] ?? text;
  return seen ? `${label} (seen)` : label;
}

export function sessionRows(
  snapshot: Snapshot | null,
  profiles: Profile[],
  sources: TabSources,
  now: number,
): SessionRow[] {
  const shared = sharedSessions(snapshot, profiles);
  return (snapshot?.projects ?? []).flatMap((project) => {
    const titles = tabTitles(project, profiles);
    return project.tabs
      .filter((tab) => profileOf(profiles, tab.profileId)?.kind === "claude")
      .map((tab): SessionRow => {
        const runtime = sources.runtime[tab.id];
        const status = sources.statuses[tab.id];
        const resumed = tab.hadConversation;
        const condition = conditionOf(
          {
            ...{ claude: true, resumed, runtime, status, processes: undefined },
            idleAfterMinutes: sources.settings?.idleAfterMinutes,
            seen: seenOf(tab, sources),
            background: sources.behind?.[tab.id],
          },
          now,
        );
        const group = project.groups.find((g) => g.id === tab.groupId);
        const known = runtime?.status === "running" && !!status && status.state !== "unknown";
        return {
          id: tab.id,
          name: titles[tab.id],
          project: project.name,
          group: group ? { name: group.name, color: group.color } : null,
          indicator: condition.indicator,
          label: labelOf(condition, resumed),
          text: condition.text,
          since: known ? status.since : null,
          seen: condition.seen,
          command: condition.command,
          twin: twinText(snapshot!, profiles, shared[tab.id]),
        };
      });
  });
}

/** What closing a session would interrupt: a question, work, or nothing. */
export function kindOf(indicator: Indicator): "asks" | "works" | "rests" {
  if (indicator === "attention") return "asks";
  return isBusy(indicator) ? "works" : "rests";
}

/**
 * What the Sessions view lists. "waiting" has those the counts call waiting and the ones seen;
 * idle ones are not listed.
 */
export type SessionsFilter = "all" | "waiting" | "working";

export const matches = (filter: SessionsFilter, indicator: Indicator) =>
  filter === "all" || (filter === "waiting" ? awaits : isBusy)(indicator);

const awaits = (indicator: Indicator) =>
  indicator === "attention" || indicator === "waiting" || indicator === "seen";

/** Waits for the next message only. */
export const isWaiting = (indicator: Indicator) =>
  indicator === "waiting" || indicator === "seen" || indicator === "idle";

/** How long it has waited for the next message; null when it does not, or since when is unknown. */
export function idleFor(row: SessionRow, now: number): number | null {
  return isWaiting(row.indicator) && row.since !== null ? Math.max(0, now - row.since) : null;
}

export const idleLonger = (rows: SessionRow[], hours: number, now: number) =>
  rows.filter((row) => (idleFor(row, now) ?? -1) >= hours * 3_600_000);

export interface Sort {
  by: "state" | "idle";
  reverse: boolean;
}

const RANK: Partial<Record<Indicator, number>> = {
  attention: 0,
  waiting: 1,
  idle: 1,
  seen: 1.5,
  working: 2,
  background: 2,
  ended: 3,
  away: 3,
  failed: 3,
  unknown: 4,
  starting: 4,
  off: 5,
};

/** Earlier first; what has no time goes last. */
function byTime(a: number | null, b: number | null): number {
  if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
  return a - b;
}

export function sortRows(rows: SessionRow[], { by, reverse }: Sort): SessionRow[] {
  const turn = reverse ? -1 : 1;
  // A seen question goes behind the ones not seen.
  const rank = (row: SessionRow) => RANK[row.indicator]! + (row.seen && row.indicator === "attention" ? 0.5 : 0);
  const byState = (a: SessionRow, b: SessionRow) => rank(a) - rank(b) || byTime(a.since, b.since);
  const waited = (row: SessionRow) =>
    row.indicator === "attention" || isWaiting(row.indicator) ? row.since : null;
  const byIdle = (a: SessionRow, b: SessionRow) => {
    const [x, y] = [waited(a), waited(b)];
    if (x !== null && y !== null) return turn * (x - y);
    return byTime(x, y) || byState(a, b);
  };
  const byRank = (a: SessionRow, b: SessionRow) =>
    turn * (rank(a) - rank(b)) || byTime(a.since, b.since);
  return [...rows].sort(by === "idle" ? byIdle : byRank);
}

/** The order while it must not change under the user's hand: what is new goes to the end. */
export function holdOrder(held: string[], sorted: string[]): string[] {
  const kept = held.filter((id) => sorted.includes(id));
  return [...kept, ...sorted.filter((id) => !kept.includes(id))];
}

/**
 * Whether a session listed in the dialog as `asked` may still be closed. Picked by idle time,
 * it has to be idle for that long still. Picked by hand, it must not have begun work or a
 * question the dialog did not show, nor have taken a turn since.
 */
export function stillQualifies(
  row: SessionRow,
  asked: SessionRow,
  hours: number | null,
  now: number,
): boolean {
  if (hours !== null) return idleLonger([row], hours, now).length > 0;
  const kind = kindOf(row.indicator);
  if (kind !== "rests") return kind === kindOf(asked.indicator);
  return !(isWaiting(row.indicator) && isWaiting(asked.indicator) && row.since !== asked.since);
}

/**
 * A Claude that waits has no shell under it; one there is a command it left running. Its MCP
 * servers run as programs or through `cmd`.
 */
export const runsACommand = (processes: string[]) =>
  processes.some((name) => /^(bash|sh|zsh|pwsh|powershell)\.exe$/i.test(name));

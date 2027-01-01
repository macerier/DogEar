// What a question about closing many tabs lists, by kind, and which tabs came to need attention
// while it was open. Pure.
import type { BusyTab, Project } from "../contract";
import { blocks } from "./groups";
import { isWaiting, kindOf, runsACommand, stillQualifies, type SessionRow } from "./sessions";

/** More tabs than this are not closed without a question, whatever is in them. */
export const ASK_ABOVE = 3;

export type KindName = "unsaved" | "gone" | "claude" | "waiting" | "processes";

export interface KindRow {
  /** The tab. */
  id: string;
  label: string;
  detail?: string;
  /** A session that waits for the next message and has left a command running. */
  command?: boolean;
}

export interface Kind {
  kind: KindName;
  title: string;
  rows: KindRow[];
  /** Said after the name, in place of the title and the list, when there is only one row. */
  alone?: string;
  /** The title says what is lost by closing. */
  warning?: boolean;
}

/** What was found in the tabs that are about to close. */
export interface Findings {
  tabIds: string[];
  /** By tab, of the Claude ones. */
  sessions: ReadonlyMap<string, SessionRow>;
  /** The tabs whose session runs as a background session: it goes on, and the dialog says so apart. */
  behind: ReadonlySet<string>;
  /** Without the windows on background sessions. */
  busy: BusyTab[];
  unsaved: string[];
  /** Deleted files whose text is only in their tab. */
  gone: string[];
  label(tabId: string): string | undefined;
}

/** Whether closing the session would stop its work or drop its question. */
export const interrupts = (row: SessionRow | undefined) => !!row && kindOf(row.indicator) !== "rests";

/** The only place that collects the kinds; those with nothing in them are left out. */
export function kindsOf({ tabIds, sessions, behind, busy, unsaved, gone, label }: Findings): Kind[] {
  const running = new Map(busy.map((b) => [b.tabId, b.processes]));
  const rows = (ids: string[], other: string, detail?: (id: string) => string): KindRow[] =>
    ids.map((id) => ({ id, label: label(id) ?? other, ...(detail && { detail: detail(id) }) }));
  const interrupted = (id: string) => !behind.has(id) && interrupts(sessions.get(id));
  const waits = (id: string) => !behind.has(id) && isWaiting(sessions.get(id)?.indicator ?? "off");
  // As in the Sessions view: a Claude that waits has processes worth naming only with a command.
  const command = (id: string) => runsACommand(running.get(id) ?? []);
  const waiting = (id: string): KindRow => {
    const { label: state } = sessions.get(id)!;
    const row = { id, label: label(id) ?? "Terminal" };
    if (!command(id)) return { ...row, detail: state };
    return { ...row, detail: `${state}. Running: ${running.get(id)!.join(", ")}`, command: true };
  };
  // Those listed as sessions are not listed again.
  const others = (id: string) => running.has(id) && !interrupted(id) && !waits(id);
  const all: (Kind & { single?: string })[] = [
    {
      kind: "unsaved",
      title: "These files have unsaved changes:",
      alone: "has unsaved changes.",
      rows: rows(unsaved, "A file"),
    },
    {
      kind: "gone",
      title: "These files were deleted on disk. Their text exists only here, and closing loses it:",
      alone: "was deleted on disk. Its text exists only here, and closing loses it.",
      rows: rows(gone, "A file"),
    },
    {
      kind: "claude",
      title: "These Claude sessions are working or need your answer, and closing stops that:",
      single: "This Claude session is working or needs your answer, and closing stops that:",
      warning: true,
      rows: rows(tabIds.filter(interrupted), "Terminal", (id) => sessions.get(id)!.label),
    },
    {
      kind: "waiting",
      title: "These Claude sessions are waiting for your next message:",
      single: "This Claude session is waiting for your next message:",
      rows: tabIds.filter(waits).map(waiting),
    },
    {
      kind: "processes",
      title: "These processes are still running and will be stopped:",
      // A tab may have several.
      ...(tabIds.filter(others).flatMap((id) => running.get(id)!).length === 1 && {
        single: "This process is still running and will be stopped:",
      }),
      rows: rows(tabIds.filter(others), "Terminal", (id) => running.get(id)!.join(", ")),
    },
  ];
  return all
    .filter((k) => k.rows.length)
    .map(({ single, ...kind }) => (single && kind.rows.length === 1 ? { ...kind, title: single } : kind));
}

export interface Shown {
  kinds: Kind[];
  sessions: ReadonlyMap<string, SessionRow>;
  behind: ReadonlySet<string>;
}

/** What a tab was listed for, as far as closing it loses something. */
const lost = (kinds: Kind[], id: string): KindName[] =>
  kinds.flatMap(({ kind, rows }) => {
    const row = rows.find((r) => r.id === id);
    if (!row || (kind === "waiting" && !row.command)) return [];
    // A command a session left running is a process like any other.
    return [kind === "waiting" ? "processes" : kind];
  });

/** Of `tabIds`, those that now need attention in a way the question did not show. */
export function changedSince(tabIds: string[], asked: Shown, now: Shown, time: number): string[] {
  return tabIds.filter((id) => {
    const before = lost(asked.kinds, id);
    const [was, is] = [asked.sessions.get(id), now.sessions.get(id)];
    // What a background session does meanwhile is not stopped by closing.
    if (was && is && !now.behind.has(id) && !stillQualifies(is, was, null, time)) return true;
    return lost(now.kinds, id).some((kind) => !before.includes(kind));
  });
}

/** The tabs of a project as the bar has them, those of collapsed groups included. */
export const barOrder = (project: Project): string[] =>
  blocks(project).flatMap((block) => block.tabs.map((t) => t.id));

export const otherTabs = (order: string[], tabId: string) => order.filter((id) => id !== tabId);

/** Right of the tab in the bar, below it in the tree. */
export function tabsAfter(order: string[], tabId: string): string[] {
  const at = order.indexOf(tabId);
  return at < 0 ? [] : order.slice(at + 1);
}

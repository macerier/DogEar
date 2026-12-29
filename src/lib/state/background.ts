// The tabs whose Claude Code session runs as a background session: what the question in a tab
// and the one about closing say of them. Pure.
import type { BackgroundActivity, BackgroundListed, BusyTab, TabBackground } from "../contract";

/** What a tab asks about its session, which was not resumed. */
export interface BackgroundQuestion {
  /** The program "Open it" runs. */
  program: string;
  job: string;
  activity: BackgroundActivity;
  /** The session ended while the question was open: the usual resume is offered. */
  ended: boolean;
  /** The choice that is being carried out: the buttons act once. */
  answered: "open" | "stop" | null;
}

export const activityText = (activity: BackgroundActivity) => (activity === "working" ? "working" : "waiting for you");

/** The question after `event`; undefined: there is none. */
export function questionAfter(
  asked: BackgroundQuestion | undefined,
  { background, ask }: TabBackground,
): BackgroundQuestion | undefined {
  if (ask !== undefined && background) {
    const { job, activity } = background;
    return { program: ask, job, activity, ended: false, answered: null };
  }
  if (!asked) return undefined;
  // Its own "Stop it" ends the session too.
  if (!background) return asked.answered === "stop" ? asked : { ...asked, ended: true };
  // Opened by hand in the tab's shell: nothing is left to ask.
  if (background.attached) return undefined;
  return { ...asked, job: background.job, activity: background.activity, ended: false };
}

export const questionText = ({ activity }: BackgroundQuestion) =>
  `its Claude session runs as a background session and is ${activityText(activity)} now, so it was not resumed.`;

/** What each of the two choices does, said next to its button. */
export const openCost = ({ program, job }: BackgroundQuestion) =>
  `Runs ${program} attach ${job}. The session keeps the options it was started with, not those of this ` +
  `profile. It is always fullscreen, and closing the tab does not stop it.`;

export const stopCost = ({ job }: BackgroundQuestion) =>
  `Runs claude stop ${job} first: the conversation is kept; only an answer or command in progress is lost.`;

/** One background session, as the closing dialog lists it. */
export interface BehindItem {
  /** The tabs being closed that hold it. */
  tabIds: string[];
  label: string;
  activity: BackgroundActivity;
}

/** The sessions of the dialog, and what the user chose for them. */
export interface Behind {
  items: BehindItem[];
  stop: boolean;
}

/** One item for each session: two tabs may hold the same one. */
export function behindItems(listed: BackgroundListed[], label: (tabId: string) => string): BehindItem[] {
  const jobs = new Map<string, BehindItem>();
  for (const { job, tabId, activity } of listed) {
    const item = jobs.get(job);
    if (item) item.tabIds.push(tabId);
    else jobs.set(job, { tabIds: [tabId], label: label(tabId), activity });
  }
  return [...jobs.values()];
}

/** A session in the middle of something is asked about; one that waits is only listed. */
export const worthAQuestion = (items: BehindItem[]) => items.some((i) => i.activity !== "waiting");

/**
 * What runs in the tabs without the window on a background session: ending it does not stop the
 * session, so it is not listed as something that will be stopped. The backend names the
 * processes of the window; only as many of each name are taken out.
 */
export function withoutClients(busy: BusyTab[], listed: BackgroundListed[]): BusyTab[] {
  return busy.flatMap((tab) => {
    const window = listed.find((l) => l.tabId === tab.tabId)?.window;
    if (!window?.length) return [tab];
    const processes = [...tab.processes];
    for (const name of window) {
      const at = processes.indexOf(name);
      if (at >= 0) processes.splice(at, 1);
    }
    return processes.length ? [{ ...tab, processes }] : [];
  });
}

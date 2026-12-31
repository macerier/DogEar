// What the legend says of every mark and number, with the tooltips' own words.
import { activityText } from "../lib/state/background";
import * as say from "../lib/state/markWords";
import { WORDS } from "../lib/state/markWords";
import { countText, idleText, type Indicator } from "../lib/state/status";
import type { BackgroundActivity } from "../lib/contract";
import type { fileState } from "./fileTab";
import { ELSEWHERE } from "./WindowMark.svelte";

export const LEGEND_TITLE = "What the marks mean";

export interface Line {
  text: string;
  /** What the words of the tooltip do not tell. */
  more?: string;
}

/** Every state a tab can be in; a new one does not type-check until it is here. */
export const stateLines = (idleAfterMinutes: number): Record<Indicator, Line> => ({
  attention: { text: WORDS.attention, more: "A permission or a question of Claude's." },
  waiting: { text: WORDS.waiting, more: "Claude waits for your next message." },
  seen: { text: `${WORDS.waiting}, ${WORDS.seen}`, more: "You have looked at it, so it is not counted." },
  idle: {
    text: say.idleFor(`${idleText(idleAfterMinutes * 60_000)} or more`),
    more: "Not counted. The time can be changed in Settings.",
  },
  working: { text: WORDS.working },
  background: { text: WORDS.background, more: "The turn is over, but subagents or their commands still run." },
  unknown: { text: WORDS.unknown },
  starting: { text: WORDS.starting },
  ended: { text: WORDS.ended },
  away: { text: WORDS.away, more: "This tab does not show the session." },
  off: { text: WORDS.off },
  failed: { text: WORDS.failedToStart, more: `Also a terminal that has stopped: ${say.exitedWith("N")}.` },
  running: { text: say.running("a program"), more: "A terminal without Claude. The tooltip names the program." },
  prompt: {
    text: WORDS.prompt,
    more: `A terminal without Claude. Just after it starts: ${WORDS.terminal}.`,
  },
});

/** The states that can have the small square. */
export const COMMAND: Line & { on: Indicator } = {
  on: "waiting",
  text: WORDS.command,
  more: "Small square beside the dot of a session that waits.",
};

export const BACKGROUND_LINES: Record<BackgroundActivity, Line> = {
  working: { text: say.backgroundSession(activityText("working")), more: "Closing the tab does not stop it." },
  waiting: { text: say.backgroundSession(activityText("waiting")) },
  // Drawn and said as waiting: it has no line of its own.
  asking: { text: say.backgroundSession(activityText("asking")) },
};

type FileKind = NonNullable<ReturnType<typeof fileState>>["kind"];

export const FILE_LINES: Record<FileKind, Line> = {
  dirty: { text: WORDS.unsaved },
  conflict: { text: WORDS.conflict },
  deleted: { text: WORDS.deleted, more: "The name is struck through too." },
};

export const NAME_LINES = {
  elsewhere: { text: ELSEWHERE },
  twin: { text: say.sameSession("another tab") },
  exit: { text: say.exitedWith("N"), more: "Or \"failed\" when it did not start." },
  missing: { text: WORDS.noFolder, more: "Of a project. Its name is struck through." },
  home: { text: "Group of the tab", more: "In a window other than the main one." },
  past: { text: WORDS.openInTab, more: "In the list of past sessions." },
} satisfies Record<string, Line>;

export const COUNT_LINES = {
  working: {
    text: say.workingCount("N"),
    more: "On a project, a group, a project group or the Sessions button. One alone has no number, except on that button.",
  },
  one: {
    text: countText({ working: 0, waiting: 1, asking: 0 }),
    more: "A dot without a number. The Sessions button shows the 1.",
  },
  waiting: {
    text: say.waitingCount("N"),
    more: "Sessions that are idle or seen are left out.",
  },
  asking: {
    text: `${say.waitingCount("N")} ${say.answerCount("N")}`,
    more: "Orange, with \"!\", when at least one needs an answer.",
  },
  tabs: {
    text: "Number after a name",
    more: "Tabs in a collapsed project or group. A group in the tree always has it, and a project group counts its projects.",
  },
  time: {
    text: "Time at the end of a tab",
    more: "How long it has waited for you. In the Sessions view, \"For\" is the time in its state.",
  },
  seen: { text: `+N ${WORDS.seen}`, more: "Sessions view: listed under Waiting, not counted." },
  icon: {
    text: say.waitingCount("N"),
    more: "In the window's title and on the taskbar icon. Orange when one needs an answer, 9+ above nine.",
  },
} satisfies Record<string, Line>;

export const COLOUR_LINES = {
  profile: { text: "Line above a tab", more: "The colour of its profile." },
  group: { text: "Block around tabs", more: "A group, in its colour." },
  projectGroup: { text: "Band over projects", more: "A project group, in its colour." },
} satisfies Record<string, Line>;

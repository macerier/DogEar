import { describe, expect, it } from "vitest";
import type { TabStatus } from "../contract";
import { makeGroup, makeProject, makeSettings, makeTab } from "../testing/fakeBackend";
import {
  holdOrder,
  idleLonger,
  matches,
  runsACommand,
  sessionRows,
  sortRows,
  stillQualifies,
  type SessionRow,
} from "./sessions";
import type { Indicator } from "./status";

const HOUR = 3_600_000;
const NOW = 100 * HOUR;

const row = (id: string, indicator: Indicator, hoursAgo: number | null = null): SessionRow => ({
  id,
  name: id,
  project: "web",
  group: null,
  indicator,
  label: indicator,
  text: indicator,
  since: hoursAgo === null ? null : NOW - hoursAgo * HOUR,
  twin: null,
});

const ids = (rows: SessionRow[]) => rows.map((r) => r.id);

describe("the rows", () => {
  const claude = (id: string, extra = {}) => makeTab(id, { profileId: "claude", ...extra });
  const snapshot = {
    revision: 1,
    version: 2,
    activeProjectId: "web",
    panels: { sidebarWidth: 240, bottomVisible: false, bottomHeight: 200, filesHeight: 220, sections: [] },
    projectGroups: [],
    windows: [],
    projects: [
      makeProject("web", [claude("a", { title: "alpha", groupId: "g" }), makeTab("sh")], {
        groups: [makeGroup("g", { name: "Checkout", color: "#123456" })],
      }),
      makeProject("api", [claude("b", { claudeSessionId: "S1" }), claude("c", { claudeSessionId: "s1" })]),
    ],
  };
  const status = (tabId: string, extra: Partial<TabStatus> = {}): TabStatus => ({
    tabId,
    state: "waiting",
    attention: false,
    background: false,
    since: NOW - 2 * HOUR,
    ...extra,
  });
  const running = { status: "running" as const, generation: 1 };

  it("lists the tabs of Claude profiles of every project", () => {
    const rows = sessionRows(
      snapshot,
      makeSettings().profiles,
      { runtime: { a: running }, statuses: { a: status("a") }, busy: {} },
      NOW,
    );
    expect(ids(rows)).toEqual(["a", "b", "c"]);
    expect(rows[0]).toMatchObject({
      name: "alpha",
      project: "web",
      group: { name: "Checkout", color: "#123456" },
      indicator: "idle",
      label: "Idle",
      text: "Idle for 2h",
      since: NOW - 2 * HOUR,
    });
  });

  it("says that a session of a project not shown yet has not started", () => {
    const rows = sessionRows(snapshot, makeSettings().profiles, { runtime: {}, statuses: {}, busy: {} }, NOW);
    expect(rows.map((r) => [r.indicator, r.label, r.since])).toEqual(
      Array(3).fill(["off", "Not started", null]),
    );
  });

  it("keeps the time of every state, and none for an unknown one", () => {
    const since = NOW - HOUR;
    const rows = sessionRows(
      snapshot,
      makeSettings().profiles,
      {
        runtime: { a: running, b: running, c: running },
        statuses: {
          a: status("a", { state: "working", since }),
          b: status("b", { state: "ended", since }),
          c: status("c", { state: "unknown", since: null }),
        },
        busy: {},
      },
      NOW,
    );
    expect(rows.map((r) => [r.label, r.since])).toEqual([
      ["Working", since],
      ["Ended", since],
      ["Not known yet", null],
    ]);
  });

  it("marks the tab that holds the session of an earlier one, as the tab bar does", () => {
    const rows = sessionRows(snapshot, makeSettings().profiles, { runtime: {}, statuses: {}, busy: {} }, NOW);
    expect(rows.map((r) => r.twin)).toEqual([null, null, 'Same Claude session as api, tab "Claude 1"']);
  });
});

describe("the order", () => {
  const rows = [
    row("off", "off"),
    row("unknown", "unknown"),
    row("ended", "ended", 9),
    row("working", "working", 1),
    row("new", "waiting", 0.1),
    row("old", "idle", 5),
    row("blank", "waiting"),
    row("asks", "attention", 0.2),
    row("background", "background", 3),
  ];

  it("is by state: answers first, then the longest waiting", () => {
    expect(ids(sortRows(rows, { by: "state", reverse: false }))).toEqual([
      "asks", "old", "new", "blank", "background", "working", "ended", "unknown", "off",
    ]);
  });

  it("turns the states round and keeps the longest first within one", () => {
    expect(ids(sortRows(rows, { by: "state", reverse: true }))).toEqual([
      "off", "unknown", "ended", "background", "working", "old", "new", "blank", "asks",
    ]);
  });

  it("is by idle time, whoever waits before whoever does not", () => {
    expect(ids(sortRows(rows, { by: "idle", reverse: false }))).toEqual([
      "old", "asks", "new", "blank", "background", "working", "ended", "unknown", "off",
    ]);
    expect(ids(sortRows(rows, { by: "idle", reverse: true })).slice(0, 4)).toEqual([
      "new", "asks", "old", "blank",
    ]);
  });

  it("can be held: rows stay where they are, new ones go to the end", () => {
    expect(holdOrder(["a", "b", "c"], ["c", "d", "a"])).toEqual(["a", "c", "d"]);
    expect(holdOrder([], ["b", "a"])).toEqual(["b", "a"]);
  });
});

describe("what counts as idle", () => {
  it("is waiting, for a known time, with nothing else going on", () => {
    const rows = [
      row("old", "idle", 5),
      row("fresh", "waiting", 0.5),
      row("blank", "waiting"),
      row("asks", "attention", 9),
      row("background", "background", 9),
      row("working", "working", 9),
      row("ended", "ended", 9),
      row("off", "off"),
    ];
    expect(ids(idleLonger(rows, 4, NOW))).toEqual(["old"]);
    expect(ids(idleLonger(rows, 0.25, NOW))).toEqual(["old", "fresh"]);
    expect(idleLonger(rows, 5.5, NOW)).toEqual([]);
  });
});

describe("what still qualifies when the dialog is answered", () => {
  const asked = (indicator: Indicator, hoursAgo: number | null = null) => row("a", indicator, hoursAgo);

  it("by idle time: only what is still idle for that long", () => {
    const was = asked("idle", 5);
    expect(stillQualifies(row("a", "idle", 5), was, 4, NOW)).toBe(true);
    expect(stillQualifies(row("a", "working", 0), was, 4, NOW)).toBe(false);
    expect(stillQualifies(row("a", "waiting", 0), was, 4, NOW)).toBe(false);
    expect(stillQualifies(row("a", "attention", 5), was, 4, NOW)).toBe(false);
    expect(stillQualifies(row("a", "background", 5), was, 4, NOW)).toBe(false);
  });

  it.each([
    ["waits as before", asked("waiting", 1), row("a", "waiting", 1), true],
    ["has turned idle meanwhile", asked("waiting", 1), row("a", "idle", 1), true],
    ["answered a message meanwhile", asked("waiting", 1), row("a", "waiting", 0), false],
    ["began to work", asked("waiting", 1), row("a", "working", 0), false],
    ["began to ask", asked("waiting", 1), row("a", "attention", 0), false],
    ["was listed as working and still is", asked("working", 1), row("a", "background", 0), true],
    ["was listed as working and has finished", asked("working", 1), row("a", "waiting", 0), true],
    ["was listed as working and now asks", asked("working", 1), row("a", "attention", 0), false],
    ["was listed as asking and still is", asked("attention", 1), row("a", "attention", 1), true],
    ["has ended", asked("waiting", 1), row("a", "ended", 0), true],
    ["had not started and now waits", asked("off"), row("a", "waiting", 3), true],
    ["was unknown and now works", asked("unknown"), row("a", "working", 0), false],
  ])("selected: a session that %s", (_, was, now, expected) => {
    expect(stillQualifies(now, was, null, NOW)).toBe(expected);
  });
});

describe("a command left running under a waiting Claude", () => {
  it("is told by its shell", () => {
    expect(runsACommand(["claude.exe", "bash.exe"])).toBe(true);
    expect(runsACommand(["claude.exe", "PWSH.EXE"])).toBe(true);
    expect(runsACommand(["claude.exe", "powershell.exe", "node.exe"])).toBe(true);
    // What Claude itself and its MCP servers run as.
    expect(runsACommand(["claude.exe", "node.exe", "cmd.exe", "python.exe"])).toBe(false);
  });
});

describe("the filter", () => {
  const all: Indicator[] = ["attention", "waiting", "idle", "working", "background", "ended", "off", "unknown"];
  const shown = (filter: Parameters<typeof matches>[0]) => all.filter((i) => matches(filter, i));

  it("keeps under Waiting what the counts count, and under Working the work", () => {
    expect(shown("waiting")).toEqual(["attention", "waiting"]);
    expect(shown("working")).toEqual(["working", "background"]);
    expect(shown("all")).toEqual(all);
  });

  it("takes the threshold of the settings for the rows", () => {
    const tab = makeTab("a", { profileId: "claude" });
    const snapshot = {
      ...{ revision: 1, version: 2, activeProjectId: "web" },
      panels: { sidebarWidth: 240, bottomVisible: false, bottomHeight: 200, filesHeight: 220, sections: [] },
      projectGroups: [],
      windows: [],
      projects: [makeProject("web", [tab])],
    };
    const status: TabStatus = {
      ...{ tabId: "a", state: "waiting", attention: false, background: false },
      since: NOW - HOUR / 2,
    };
    const indicator = (idleAfterMinutes: number) =>
      sessionRows(
        snapshot,
        makeSettings().profiles,
        {
          runtime: { a: { status: "running", generation: 1 } },
          statuses: { a: status },
          busy: {},
          settings: { idleAfterMinutes },
        },
        NOW,
      )[0].indicator;
    expect([indicator(31), indicator(30)]).toEqual(["waiting", "idle"]);
  });
});

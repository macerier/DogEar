import { describe, expect, it } from "vitest";
import { makeGroup, makeProject, makeTab } from "../testing/fakeBackend";
import { barOrder, changedSince, kindsOf, otherTabs, tabsAfter, type Findings } from "./closing";
import type { SessionRow } from "./sessions";
import type { Indicator } from "./status";

const session = (id: string, indicator: Indicator, since = 1): SessionRow => ({
  ...{ id, name: id, project: "p", group: null, twin: null, indicator, since },
  label: indicator,
  text: indicator,
});

const found = (over: Partial<Findings> = {}): Findings => ({
  tabIds: [],
  sessions: new Map(),
  behind: new Set(),
  busy: [],
  unsaved: [],
  gone: [],
  label: (id) => `p: ${id}`,
  ...over,
});

/** Claude tabs named after what they do, and a shell. */
const claude = (...rows: SessionRow[]) => new Map(rows.map((r) => [r.id, r]));
const listed = (f: Findings) => Object.fromEntries(kindsOf(f).map((k) => [k.kind, k.rows.map((r) => r.id)]));

describe("the kinds of the question", () => {
  it("are none when there is nothing to say", () => {
    expect(kindsOf(found({ tabIds: ["a"] }))).toEqual([]);
  });

  it("name a session that works or asks as a session, whether or not a process was found", () => {
    const sessions = claude(session("w", "working"), session("q", "attention"), session("g", "background"));
    const f = found({ tabIds: ["w", "q", "g"], sessions, busy: [{ tabId: "w", processes: ["claude.exe"] }] });
    expect(listed(f)).toEqual({ claude: ["w", "q", "g"] });
  });

  it("list the waiting sessions apart, naming what runs only with a command", () => {
    const sessions = claude(session("a", "waiting"), session("b", "idle"), session("c", "seen"));
    const busy = [
      { tabId: "a", processes: ["claude.exe", "node.exe"] },
      { tabId: "b", processes: ["claude.exe", "bash.exe"] },
      { tabId: "c", processes: ["claude.exe"] },
    ];
    const [waiting, ...others] = kindsOf(found({ tabIds: ["a", "b", "c"], sessions, busy }));
    expect(others).toEqual([]);
    expect(waiting).toMatchObject({ kind: "waiting" });
    expect(waiting.warning).toBeUndefined();
    expect(waiting.rows.map((r) => r.detail)).toEqual(["waiting", "idle. Running: claude.exe, bash.exe", "seen"]);
  });

  it("name what runs in shells, unsaved files and deleted ones", () => {
    const busy = [{ tabId: "s", processes: ["node.exe", "git.exe"] }];
    const kinds = kindsOf(found({ tabIds: ["s", "f", "g"], busy, unsaved: ["f"], gone: ["g"] }));
    expect(kinds.map((k) => k.kind)).toEqual(["unsaved", "gone", "processes"]);
    expect(kinds[2].rows).toEqual([{ id: "s", label: "p: s", detail: "node.exe, git.exe" }]);
  });

  it("leave out a background session, but not what else runs in its tab", () => {
    const sessions = claude(session("w", "working"), session("a", "waiting"), session("x", "away"));
    const busy = [{ tabId: "a", processes: ["node.exe"] }];
    const f = found({ tabIds: ["w", "a", "x"], sessions, behind: new Set(["w", "a", "x"]), busy });
    expect(listed(f)).toEqual({ processes: ["a"] });
  });
});

describe("the titles for one", () => {
  const titles = (f: Findings) => kindsOf(f).map((k) => k.title);

  it("are in the singular", () => {
    const one = found({ tabIds: ["w", "q"], sessions: claude(session("w", "working"), session("q", "waiting")) });
    expect(titles(one)).toEqual([
      "This Claude session is working or needs your answer, and closing stops that:",
      "This Claude session is waiting for your next message:",
    ]);
    const process = found({ tabIds: ["a"], busy: [{ tabId: "a", processes: ["node.exe"] }] });
    expect(titles(process)).toEqual(["This process is still running and will be stopped:"]);
    const two = found({ tabIds: ["a"], busy: [{ tabId: "a", processes: ["node.exe", "git.exe"] }] });
    expect(titles(two)).toEqual(["These processes are still running and will be stopped:"]);
  });
});

describe("what changed while the question was open", () => {
  const shown = (f: Findings) => ({ sessions: f.sessions, behind: f.behind, kinds: kindsOf(f) });
  const since = (before: Partial<Findings>, after: Partial<Findings>) =>
    changedSince(["a"], shown(found({ tabIds: ["a"], ...before })), shown(found({ tabIds: ["a"], ...after })), 100);
  const as = (indicator: Indicator, at = 1) => ({ sessions: claude(session("a", indicator, at)) });
  const node = { busy: [{ tabId: "a", processes: ["node.exe"] }] };

  it("leaves a shell that began to run something, or a file that was typed in", () => {
    expect(since({}, node)).toEqual(["a"]);
    expect(since({}, { unsaved: ["a"] })).toEqual(["a"]);
    expect(since(node, node)).toEqual([]);
    expect(since(node, {})).toEqual([]);
  });

  it("leaves a waiting session that has started a command", () => {
    const bash = { busy: [{ tabId: "a", processes: ["bash.exe"] }] };
    expect(since(as("waiting"), { ...as("waiting"), ...bash })).toEqual(["a"]);
    expect(since({ ...as("waiting"), ...bash }, { ...as("waiting"), ...bash })).toEqual([]);
  });

  it("leaves a session that began to work, asks now, or has taken a turn", () => {
    expect(since(as("waiting"), as("working"))).toEqual(["a"]);
    expect(since(as("working"), as("attention"))).toEqual(["a"]);
    expect(since(as("waiting"), as("waiting", 2))).toEqual(["a"]);
    expect(since(as("working"), as("working", 2))).toEqual([]);
    expect(since(as("working"), as("waiting", 2))).toEqual([]);
    expect(since(as("waiting"), as("idle"))).toEqual([]);
  });

  it("closes a background session's tab whatever the session does, and not one that came back", () => {
    const behind = { behind: new Set(["a"]) };
    expect(since({ ...as("waiting"), ...behind }, { ...as("working"), ...behind })).toEqual([]);
    expect(since(as("waiting"), { ...as("working"), ...behind })).toEqual([]);
    expect(since({ ...as("working"), ...behind }, as("working"))).toEqual(["a"]);
  });
});

describe("the order of the bar", () => {
  const project = makeProject(
    "p",
    [makeTab("a"), makeTab("b", { groupId: "g" }), makeTab("c", { groupId: "g" }), makeTab("d")],
    { groups: [makeGroup("g", { collapsed: true })] },
  );

  it("counts the tabs hidden in a collapsed group", () => {
    expect(barOrder(project)).toEqual(["a", "b", "c", "d"]);
    expect(otherTabs(barOrder(project), "c")).toEqual(["a", "b", "d"]);
    expect(tabsAfter(barOrder(project), "a")).toEqual(["b", "c", "d"]);
    expect(tabsAfter(barOrder(project), "d")).toEqual([]);
    expect(tabsAfter(barOrder(project), "nobody")).toEqual([]);
  });
});

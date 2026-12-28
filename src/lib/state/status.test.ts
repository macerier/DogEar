import { describe, expect, it } from "vitest";
import type { TabStatus } from "../contract";
import { conditionOf, countsOf, countText, idleText, type Subject } from "./status";

const now = 10_000_000;
const HOUR = 3_600_000;
const running = { status: "running", generation: 1 } as const;
const status = (extra: Partial<TabStatus>): TabStatus => ({
  tabId: "a",
  state: "waiting",
  attention: false,
  background: false,
  since: now - 12 * 60_000,
  ...extra,
});
const claude = (extra: Partial<Subject> = {}): Subject => ({
  claude: true,
  resumed: false,
  runtime: running,
  status: undefined,
  processes: undefined,
  ...extra,
});
const of = (subject: Subject) => {
  const { indicator, text } = conditionOf(subject, now);
  return [indicator, text];
};

it("writes a time in its largest unit", () => {
  const minute = 60_000;
  const times = [0, 59_000, 12 * minute, 60 * minute, 179 * minute, 49 * 60 * minute];
  expect(times.map(idleText)).toEqual(["<1m", "<1m", "12m", "1h", "2h", "2d"]);
});

describe("a Claude tab", () => {
  it.each([
    [{}, ["waiting", "Waiting for you, 12m"]],
    [{ attention: true }, ["attention", "Needs your answer, 12m"]],
    [{ since: now - HOUR }, ["idle", "Idle for 1h"]],
    [{ state: "working" as const }, ["working", "Working"]],
    [{ background: true }, ["background", "Working in the background"]],
    [{ background: true, attention: true }, ["attention", "Needs your answer, 12m"]],
    [{ state: "ended" as const }, ["ended", "Claude has exited, the shell remains"]],
    [{ state: "unknown" as const, since: null }, ["unknown", "State not known yet"]],
  ])("with %o", (extra, expected) => {
    expect(of(claude({ status: status(extra) }))).toEqual(expected);
  });

  it("never guesses a state that was not reported", () => {
    expect(of(claude({ resumed: true }))).toEqual(["unknown", "Resumed, state not known yet"]);
    expect(of(claude())).toEqual(["unknown", "State not known yet"]);
  });

  it("keeps the time of a waiting session only", () => {
    expect(conditionOf(claude({ status: status({}) }), now).since).toBe(now - 12 * 60_000);
    expect(conditionOf(claude({ status: status({ state: "working" }) }), now).since).toBeNull();
    // An event newer than the last tick of the clock.
    expect(of(claude({ status: status({ since: now + 500 }) }))[1]).toBe("Waiting for you, <1m");
  });

  it("shows no time when the backend knows none", () => {
    const resumed = claude({ status: status({ since: null }) });
    expect(of(resumed)).toEqual(["waiting", "Waiting for you"]);
    expect(conditionOf(resumed, now).since).toBeNull();
    // Subagents still at work after the turn: not a session to close.
    expect(of(claude({ status: status({ state: "working", background: true }) }))[0]).toBe("background");
  });

  it("says first what the terminal itself did", () => {
    const waiting = status({});
    expect(of(claude({ status: waiting, runtime: undefined }))).toEqual(["off", "Not started"]);
    const exited = { status: "exited", generation: 1, code: 3 } as const;
    expect(of(claude({ status: waiting, runtime: exited }))).toEqual(["failed", "Exited with code 3"]);
    expect(of(claude({ runtime: { status: "failed", generation: 1 } }))[0]).toBe("failed");
    expect(of(claude({ runtime: { status: "starting", generation: 1 } }))[0]).toBe("starting");
  });
});

it("says of a shell tab what runs in it", () => {
  const shell = (processes?: string[]) => of(claude({ claude: false, processes }));
  expect(shell()).toEqual(["prompt", "Terminal running"]);
  expect(shell([])).toEqual(["prompt", "At the prompt"]);
  expect(shell(["node.exe", "git.exe"])).toEqual(["running", "Running node.exe, git.exe"]);
});

describe("the threshold", () => {
  const waited = (minutes: number, extra: Partial<TabStatus> = {}, idleAfterMinutes?: number) =>
    conditionOf(claude({ status: status({ since: now - minutes * 60_000, ...extra }), idleAfterMinutes }), now)
      .indicator;

  it("is an hour unless the settings say otherwise", () => {
    expect([waited(59), waited(60)]).toEqual(["waiting", "idle"]);
    expect([waited(4, {}, 5), waited(5, {}, 5)]).toEqual(["waiting", "idle"]);
    expect(waited(300, {}, 600)).toBe("waiting");
  });

  it("does not reach a session that needs an answer, or one that works", () => {
    expect(waited(3000, { attention: true }, 1)).toBe("attention");
    expect(waited(3000, { state: "working" }, 1)).toBe("working");
    expect(waited(3000, { state: "working", background: true }, 1)).toBe("background");
  });

  it("leaves a session waiting while it is not known since when", () => {
    expect(waited(0, { since: null }, 1)).toBe("waiting");
  });
});

describe("several tabs", () => {
  const working = claude({ status: status({ state: "working" }) });
  const waiting = claude({ status: status({}) });
  const idle = claude({ status: status({ since: 0 }) });
  const asking = claude({ status: status({ attention: true }) });
  const behind = claude({ status: status({ background: true }) });
  const counts = (...all: Subject[]) => countsOf(all.map((s) => conditionOf(s, now)));

  it("count what waits and what works apart, leaving the idle ones out", () => {
    expect(counts(asking, waiting, idle, working, behind)).toEqual({ waiting: 2, asking: 1, working: 2 });
    expect(counts(idle)).toEqual({ waiting: 0, asking: 0, working: 0 });
  });

  it("count nothing for shells and tabs that are not at work", () => {
    expect(counts(claude(), claude({ claude: false, processes: ["node.exe"] }))).toEqual(counts());
  });

  it("are said in words, work first", () => {
    expect(countText(counts(working, behind, waiting))).toBe("2 working, 1 waiting for you");
    expect(countText(counts(asking, waiting))).toBe("2 waiting for you (1 needs your answer)");
    expect(countText(counts(asking, asking))).toBe("2 waiting for you (2 need your answer)");
    expect(countText(counts(working))).toBe("1 working");
    expect(countText(counts(idle))).toBe("");
  });
});

describe("a command left running in the background", () => {
  const left = { commandSince: now - 40 * 60_000 };
  const said = ". A background command is still running, started 40m ago";
  const read = (extra: Partial<TabStatus>, more: Partial<Subject> = {}) =>
    conditionOf(claude({ status: status({ ...left, ...extra }), ...more }), now);

  it("is told and marked while the session waits, seen or idle", () => {
    expect(read({})).toMatchObject({ indicator: "waiting", text: `Waiting for you, 12m${said}`, command: true });
    expect(read({}, { seen: () => true })).toMatchObject({
      indicator: "seen",
      text: `Waiting for you, seen, 12m${said}`,
      command: true,
    });
    expect(read({}, { idleAfterMinutes: 10 })).toMatchObject({
      indicator: "idle",
      text: `Idle for 12m${said}`,
      command: true,
    });
    expect(read({ since: null }).text).toBe(`Waiting for you${said}`);
  });

  it("changes nothing in what counts as waiting", () => {
    expect(countsOf([read({})])).toEqual({ waiting: 1, asking: 0, working: 0 });
  });

  it("is left out of a question and of work", () => {
    expect(read({ attention: true })).toMatchObject({ indicator: "attention", text: "Needs your answer, 12m" });
    expect(read({ attention: true }).command).toBeUndefined();
    expect(read({ state: "working" })).toMatchObject({ text: "Working" });
    expect(read({ state: "working" }).command).toBeUndefined();
  });
});

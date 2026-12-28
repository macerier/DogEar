import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import type { TabStatus } from "../contract";
import { FakeBackend, makeProject, makeTab } from "../testing/fakeBackend";
import { FakeView } from "../testing/fakeView";
import { AppController } from "./controller";
import { SEEN_AFTER_MS } from "./seen";
import { matches, sessionRows, sortRows, idleLonger } from "./sessions";
import { conditions, countsOf } from "./status";
import { FakeFiles } from "../testing/fakeFiles";

const HOUR = 3_600_000;
const claude = (id: string, extra = {}) => makeTab(id, { profileId: "claude", claudeSessionId: `s-${id}`, ...extra });
const backendWith = (...tabs: ReturnType<typeof claude>[]) => new FakeBackend([makeProject("p1", tabs)]);
const after = (ms: number) => vi.advanceTimersByTimeAsync(ms);

async function open(backend: FakeBackend, focused = true) {
  const app = new AppController(backend, (_, events, size) => new FakeView(events, size), new FakeFiles());
  app.setFocused(focused);
  const booted = app.boot();
  await after(50);
  await booted;
  const state = () => get(app.state);
  const rows = (now = Date.now()) => sessionRows(state().snapshot, state().settings!.profiles, state(), now);
  const row = (id: string) => rows().find((r) => r.id === id)!;
  const condition = (id: string) =>
    conditions(state().snapshot!.projects[0].tabs, state().settings!.profiles, state(), Date.now())[id];
  const counts = () => countsOf(rows());
  const status = async (tabId: string, extra: Partial<TabStatus> = {}) => {
    backend.emitStatus({ tabId, state: "waiting", attention: false, background: false, since: Date.now(), ...extra });
    // What follows begins later than this wait.
    await after(10);
  };
  const activate = async (id: string) => {
    void app.activateTab(id);
    await after(10);
  };
  return { app, backend, state, rows, row, condition, counts, status, activate };
}

/** `a` is on screen, `b` behind it. */
const two = () => open(backendWith(claude("a"), claude("b")));

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("a wait is seen", () => {
  it("after its tab has been in front for a second", async () => {
    const t = await two();
    await t.status("b");
    expect(t.counts().waiting).toBe(1);
    await t.activate("b");
    await after(SEEN_AFTER_MS - 100);
    expect(t.counts().waiting).toBe(1);
    await after(200);
    expect(t.counts().waiting).toBe(0);
    expect(t.condition("b")).toMatchObject({ indicator: "seen", seen: true });
    expect(t.condition("b").text).toMatch(/^Waiting for you, seen/);
    expect(t.backend.calls.filter(([name]) => name === "tabSeen")).toHaveLength(1);
  });

  it("not by passing over the tab", async () => {
    const t = await two();
    await t.status("b");
    for (let i = 0; i < 3; i++) {
      await t.activate("b");
      await after(400);
      await t.activate("a");
      await after(400);
    }
    await after(5 * SEEN_AFTER_MS);
    expect(t.counts().waiting).toBe(1);
  });

  it("only while the window has the focus and no view covers the tab", async () => {
    const t = await two();
    await t.status("b");
    t.app.setFocused(false);
    await t.activate("b");
    await after(5 * SEEN_AFTER_MS);
    expect(t.counts().waiting).toBe(1);
    t.app.setFocused(true);
    t.app.showSessions();
    await after(5 * SEEN_AFTER_MS);
    expect(t.counts().waiting).toBe(1);
    t.app.hideSessions();
    t.app.openSettings();
    await after(5 * SEEN_AFTER_MS);
    expect(t.counts().waiting).toBe(1);
    t.app.closeSettings();
    await after(SEEN_AFTER_MS);
    expect(t.counts().waiting).toBe(0);
  });

  it("from the first moment when it begins under the user's eyes", async () => {
    const t = await two();
    await t.status("a", { state: "working", since: Date.now() });
    const counted: number[] = [];
    const stop = t.app.state.subscribe(() => counted.push(t.state().snapshot ? t.counts().waiting : 0));
    await t.status("a");
    stop();
    expect(Math.max(...counted)).toBe(0);
    expect(t.backend.calls.filter(([name]) => name === "windowBadge").map((c) => c[1])).not.toContain(1);
    expect(t.row("a")).toMatchObject({ indicator: "seen", label: "Waiting for you (seen)" });
  });
});

describe("a new cycle", () => {
  it("is unseen: work and another wait, a question, a second question", async () => {
    const t = await two();
    await t.status("b");
    await t.activate("b");
    await after(SEEN_AFTER_MS);
    await t.activate("a");
    expect(t.counts().waiting).toBe(0);
    await after(10);
    await t.status("b", { state: "working" });
    await t.status("b");
    expect(t.counts()).toMatchObject({ waiting: 1, asking: 0 });
    await t.activate("b");
    await after(SEEN_AFTER_MS);
    await t.activate("a");
    await after(10);
    for (let question = 0; question < 2; question++) {
      await t.status("b", { attention: true });
      expect(t.counts()).toMatchObject({ waiting: 1, asking: 1 });
      await t.activate("b");
      await after(SEEN_AFTER_MS);
      // Not counted, and still marked as a question.
      expect(t.counts()).toMatchObject({ waiting: 0, asking: 0 });
      expect(t.condition("b")).toMatchObject({ indicator: "attention", seen: true });
      expect(t.row("b").label).toBe("Needs your answer (seen)");
      await t.activate("a");
      await t.status("b", { state: "working" });
      await after(10);
    }
  });
});

describe("mark as unread", () => {
  it("holds on the tab on screen until the user has been away", async () => {
    const t = await two();
    await t.status("a");
    expect(t.counts().waiting).toBe(0);
    void t.app.markUnread("a");
    await after(5 * SEEN_AFTER_MS);
    expect(t.counts().waiting).toBe(1);
    t.app.setFocused(false);
    t.app.setFocused(true);
    await after(SEEN_AFTER_MS);
    expect(t.counts().waiting).toBe(0);
    void t.app.markUnread("a");
    await t.activate("b");
    await t.activate("a");
    await after(SEEN_AFTER_MS);
    expect(t.counts().waiting).toBe(0);
  });

  it("does not hold against a later wait", async () => {
    const t = await two();
    await t.status("a");
    void t.app.markUnread("a");
    await after(10);
    await t.status("a", { state: "working" });
    await t.status("a");
    expect(t.counts().waiting).toBe(0);
  });

  it("counts a tab that is not on screen", async () => {
    const t = await two();
    await t.status("b");
    await t.activate("b");
    await after(SEEN_AFTER_MS);
    await t.activate("a");
    void t.app.markUnread("b");
    await after(0);
    expect(t.counts().waiting).toBe(1);
  });
});

describe("after a restart", () => {
  it("keeps what was seen and what was not, with the resumed wait dated back", async () => {
    const before = await two();
    await before.status("a");
    await before.status("b");
    const saved = structuredClone(before.state().snapshot!.projects[0].tabs) as ReturnType<typeof claude>[];
    expect(saved[0].seen).toMatchObject({ sessionId: "s-a" });
    await after(HOUR);

    const t = await open(backendWith(...saved), false);
    await t.status("a", { since: saved[0].seen!.at - 5000 });
    await t.status("b", { since: saved[0].seen!.at - 5000 });
    expect(t.row("a").indicator).toBe("seen");
    expect(t.row("b").indicator).toBe("idle");
  });

  it("knows the mark for that session only", async () => {
    const seen = { sessionId: "another", at: Date.now() };
    const t = await open(backendWith(claude("a", { seen })), false);
    await t.status("a", { since: seen.at - 1 });
    expect(t.counts().waiting).toBe(1);
  });
});

describe("seen and idle", () => {
  it("does not turn idle, is listed as waiting and still closes by its waiting time", async () => {
    const t = await two();
    await t.status("a");
    await t.status("b");
    const later = Date.now() + 5 * HOUR;
    const rows = t.rows(later);
    expect(rows.map((r) => r.indicator)).toEqual(["seen", "idle"]);
    expect(rows.filter((r) => matches("waiting", r.indicator)).map((r) => r.id)).toEqual(["a"]);
    expect(idleLonger(rows, 4, later)).toHaveLength(2);
  });

  it("goes behind the unseen ones", async () => {
    const t = await open(backendWith(claude("a"), claude("b"), claude("c")));
    await t.status("a", { attention: true });
    await t.status("b");
    await t.status("c", { attention: true });
    expect(sortRows(t.rows(), { by: "state", reverse: false }).map((r) => r.id)).toEqual(["c", "a", "b"]);
  });

  it("leaves the Sessions button nothing to go to", async () => {
    const t = await two();
    await t.status("a");
    await t.status("b");
    await t.activate("b");
    await after(SEEN_AFTER_MS);
    await t.activate("a");
    await t.app.goToWaiting();
    expect(t.state()).toMatchObject({ sessionsOpen: true, sessionsFilter: "all" });
  });
});

import { describe, expect, it } from "vitest";
import type { Panes, PaneNode } from "../panes/tree";
import { FakeBackend, makeProject, makeTab } from "../testing/fakeBackend";
import { inPane, PaneFocus } from "./paneFocus";

const flush = () => new Promise((r) => setTimeout(r, 0));
const row = (...tabs: string[]): PaneNode => ({
  split: "row",
  children: tabs.map((tab) => ({ tab })),
  sizes: tabs.map(() => 1 / tabs.length),
});
const snapshot = (panes: Panes, activeTabId: string) =>
  new FakeBackend([
    makeProject("p", ["a", "b", "c"].map((id) => makeTab(id)), { panes, activeTabId }),
    makeProject("q", [makeTab("x")]),
  ]).snapshot;
const activeIn = (s: { projects: { activeTabId: string | null }[] }) => s.projects[0].activeTabId;

function deferred() {
  let done!: () => void;
  let fail!: (e: Error) => void;
  const promise = new Promise<void>((a, b) => ((done = a), (fail = b)));
  return { promise, done, fail };
}

describe("the queue", () => {
  it("starts at once when idle, then one at a time, past a failure", async () => {
    const focus = new PaneFocus();
    const [one, two] = [deferred(), deferred()];
    const begun: number[] = [];
    const first = focus.run(() => (begun.push(1), one.promise));
    expect(begun).toEqual([1]);
    void focus.run(() => (begun.push(2), two.promise));
    let idle = false;
    void focus.idle().then(() => (idle = true));
    await flush();
    expect(begun).toEqual([1]);
    one.fail(new Error("no"));
    await expect(first).rejects.toThrow("no");
    await flush();
    expect(begun).toEqual([1, 2]);
    expect([idle, focus.busy]).toEqual([false, true]);
    two.done();
    await flush();
    expect([idle, focus.busy]).toEqual([true, false]);
    void focus.run(() => (begun.push(3), Promise.resolve()));
    expect(begun).toEqual([1, 2, 3]);
  });
});

describe("an aim", () => {
  it("is held over snapshots until it is released, the last one first", () => {
    const focus = new PaneFocus();
    const raw = snapshot(row("a", "b", "c"), "a");
    expect(focus.over(raw)).toBe(raw);
    const one = focus.aim("project:p", "b", true);
    const two = focus.aim("project:p", "c", true);
    expect(activeIn(focus.over(raw))).toBe("c");
    expect(activeIn(raw)).toBe("a");
    focus.release(one);
    expect(activeIn(focus.over(raw))).toBe("c");
    focus.release(two);
    expect(focus.over(raw)).toBe(raw);
  });

  it("changes nothing where its tab is in no pane or is active already", () => {
    const focus = new PaneFocus();
    focus.aim("project:p", "c", true);
    for (const raw of [snapshot(row("a", "b"), "a"), snapshot(null, "a"), snapshot(row("b", "c"), "c")]) {
      expect(focus.over(raw)).toBe(raw);
    }
  });

  it("follows its pane, unless a tab was asked for or the arrangement changed", () => {
    const focus = new PaneFocus();
    const pane = focus.aim("project:p", "a", true);
    const tab = focus.aim("project:p", "a", false);
    const before = snapshot(row("a", "b"), "a");
    focus.follow(before, snapshot(row("a", "b", "c"), "a"));
    expect(pane.tab).toBe("a");
    focus.follow(before, snapshot(row("c", "b"), "c"));
    expect([pane.tab, tab.tab]).toEqual(["c", "a"]);
    focus.follow(snapshot(row("c", "b"), "c"), snapshot(null, "b"));
    expect(pane.tab).toBe("c");
    expect(inPane(snapshot(null, "c"), pane)).toBe(false);
  });
});

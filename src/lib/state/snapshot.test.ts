import { describe, expect, it } from "vitest";
import { makeProject, makeSettings, makeTab } from "../testing/fakeBackend";
import { dropIndex } from "./reorder";
import { isNewer, sharedSessions, tabTitles } from "./snapshot";
import type { Snapshot } from "../contract";

describe("isNewer", () => {
  it("rejects only a lower revision", () => {
    expect(isNewer(null, { revision: 1 })).toBe(true);
    expect(isNewer({ revision: 5 }, { revision: 4 })).toBe(false);
    expect(isNewer({ revision: 5 }, { revision: 5 })).toBe(true);
  });
});

describe("tabTitles", () => {
  it("uses the profile name, numbered when several share it", () => {
    const project = makeProject("p", [
      makeTab("a"),
      makeTab("b", { profileId: "claude" }),
      makeTab("c"),
      makeTab("d", { title: "Build" }),
      makeTab("e", { profileId: "gone" }),
    ]);
    expect(tabTitles(project, makeSettings().profiles)).toEqual({
      a: "Shell 1",
      b: "Claude",
      c: "Shell 2",
      d: "Build",
      e: "Shell 3",
    });
  });
});

describe("dropIndex", () => {
  const spans = [0, 100, 200].map((start) => ({ start, size: 100 }));
  it("gives the position of the item once it has been taken out", () => {
    expect(dropIndex(spans, 0, 260)).toBe(2);
    expect(dropIndex(spans, 2, 10)).toBe(0);
    expect(dropIndex(spans, 1, 150)).toBe(1);
    expect(dropIndex(spans, 0, 140)).toBe(0);
    expect(dropIndex(spans, 0, 160)).toBe(1);
  });
});

describe("sharedSessions", () => {
  it("marks every Claude tab after the first that holds a session, across projects", () => {
    const claude = (id: string, session: string | null) =>
      makeTab(id, { profileId: "claude", claudeSessionId: session });
    const snapshot = {
      projects: [
        makeProject("a", [makeTab("shell", { claudeSessionId: "X" }), claude("one", "x")]),
        makeProject("b", [claude("two", "X"), claude("other", "y"), claude("none", null)]),
      ],
    } as unknown as Snapshot;
    expect(sharedSessions(snapshot, makeSettings().profiles)).toEqual({ two: "one" });
  });
});

import { describe, expect, it } from "vitest";
import { get } from "svelte/store";
import type { PastSession } from "../contract";
import { makeSettings } from "../testing/fakeBackend";
import { openWith, PastSessions, relativeDate } from "./pastSessions";

const session = (id: string): PastSession => ({ id, title: id, lastActivity: null, tabId: null });

function setup() {
  const asked: { id: string; resolve(list: PastSession[]): void; reject(e: unknown): void }[] = [];
  const past = new PastSessions(
    (id) => new Promise((resolve, reject) => asked.push({ id, resolve, reject })),
  );
  return { past, asked, state: () => get(past.state) };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("PastSessions", () => {
  it("is collapsed and loads nothing until opened", () => {
    const { past, asked, state } = setup();
    past.setProject("p1");
    expect(state().open).toBe(false);
    expect(asked).toHaveLength(0);
    past.setOpen(true);
    expect(asked.map((a) => a.id)).toEqual(["p1"]);
    expect(state().status).toBe("loading");
  });

  it("loads again when the project changes while open and on refresh, not otherwise", async () => {
    const { past, asked, state } = setup();
    past.setProject("p1");
    past.setOpen(true);
    asked[0].resolve([session("a")]);
    await flush();
    past.setProject("p1");
    expect(asked).toHaveLength(1);
    void past.load();
    expect(state().sessions).toHaveLength(1); // the old list stays during a refresh
    past.setProject("p2");
    expect(state().sessions).toEqual([]);
    expect(asked.map((a) => a.id)).toEqual(["p1", "p1", "p2"]);
    past.setOpen(false);
    past.setProject("p1");
    expect(asked).toHaveLength(3);
  });

  it("ignores a late answer for another project", async () => {
    const { past, asked, state } = setup();
    past.setProject("p1");
    past.setOpen(true);
    past.setProject("p2");
    asked[1].resolve([session("b")]);
    asked[0].resolve([session("a")]);
    await flush();
    expect(state().sessions.map((s) => s.id)).toEqual(["b"]);
    expect(state().status).toBe("ready");
  });

  it("keeps an error until the next load", async () => {
    const { past, asked, state } = setup();
    past.setProject("p1");
    past.setOpen(true);
    asked[0].reject("no access");
    await flush();
    expect(state()).toMatchObject({ status: "error", error: "no access" });
    void past.load();
    expect(state()).toMatchObject({ status: "loading", error: "" });
  });
});

describe("openWith", () => {
  const base = makeSettings().profiles;
  const work = { ...base[1], id: "work", name: "Work" };

  it("offers the Claude profiles, preferring the last one used", () => {
    expect(openWith([...base, work], "work", null).selected).toBe("work");
    expect(openWith([...base, work], "gone", null).selected).toBe("claude");
    expect(openWith([...base, work], "work", "claude").selected).toBe("claude");
    expect(openWith([...base, work], null, null).choices.map((p) => p.id)).toEqual(["claude", "work"]);
  });

  it("selects nothing without a Claude profile", () => {
    expect(openWith([base[0]], "claude", null).selected).toBeNull();
  });
});

describe("relativeDate", () => {
  const now = Date.parse("2026-12-27T12:00:00Z");
  const ago = (seconds: number) => relativeDate(new Date(now - seconds * 1000).toISOString(), now);

  it("rounds down to the largest unit", () => {
    expect(ago(20)).toBe("just now");
    expect(ago(-20)).toBe("just now");
    expect(ago(5 * 60)).toBe("5 min ago");
    expect(ago(3 * 3600 + 100)).toBe("3 h ago");
    expect(ago(30 * 3600)).toBe("1 d ago");
    expect(ago(45 * 86400)).toBe("1 mo ago");
    expect(ago(800 * 86400)).toBe("2 y ago");
  });

  it("is empty without a readable date", () => {
    expect(relativeDate(null, now)).toBe("");
    expect(relativeDate("nonsense", now)).toBe("");
  });
});

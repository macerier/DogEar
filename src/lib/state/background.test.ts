import { describe, expect, it } from "vitest";
import type { BackgroundListed } from "../contract";
import { behindItems, questionAfter, withoutClients, worthAQuestion } from "./background";
import { conditionOf } from "./status";

const listed = (tabId: string, more: Partial<BackgroundListed> = {}): BackgroundListed => ({
  tabId,
  job: tabId,
  activity: "waiting",
  attached: false,
  window: [],
  ...more,
});
const behind = { job: "j", activity: "waiting" as const, attached: false };

describe("the question of a tab", () => {
  const asked = questionAfter(undefined, { tabId: "a", background: behind, ask: "claude" })!;

  it("is raised only when the backend asks", () => {
    expect(asked).toMatchObject({ program: "claude", job: "j", ended: false });
    expect(questionAfter(undefined, { tabId: "a", background: behind })).toBeUndefined();
  });

  it("follows the session, and offers the resume once it has ended", () => {
    const busy = questionAfter(asked, { tabId: "a", background: { ...behind, activity: "working" } });
    expect(busy).toMatchObject({ activity: "working", ended: false });
    expect(questionAfter(asked, { tabId: "a", background: null })).toMatchObject({ ended: true });
  });

  it("goes when the session is opened by hand", () => {
    expect(questionAfter(asked, { tabId: "a", background: { ...behind, attached: true } })).toBeUndefined();
  });
});

describe("closing", () => {
  it("lists a session once, and asks only for one at work", () => {
    const items = behindItems([listed("a"), listed("b", { job: "a" }), listed("c")], (id) => id);
    expect(items.map((i) => i.tabIds)).toEqual([["a", "b"], ["c"]]);
    expect(worthAQuestion(items)).toBe(false);
    expect(worthAQuestion(behindItems([listed("a", { activity: "working" })], (id) => id))).toBe(true);
  });

  it("takes out of what runs only the processes of the window on a session", () => {
    const busy = [
      { tabId: "a", processes: ["node.exe", "cmd.exe", "node.exe"] },
      { tabId: "b", processes: ["node.exe"] },
      { tabId: "c", processes: ["claude.exe", "ping.exe"] },
    ];
    const attached = [
      listed("a", { attached: true, window: ["cmd.exe", "node.exe"] }),
      listed("b"),
      listed("c", { attached: true, window: ["claude.exe"] }),
    ];
    expect(withoutClients(busy, attached)).toEqual([
      { tabId: "a", processes: ["node.exe"] },
      busy[1],
      { tabId: "c", processes: ["ping.exe"] },
    ]);
  });
});

describe("the state of a tab with a background session", () => {
  const subject = {
    claude: true,
    resumed: true,
    runtime: { status: "running" as const, generation: 1 },
    status: { tabId: "a", state: "ended" as const, attention: false, background: false, since: 1 },
    processes: undefined,
  };

  it("is neither ended nor active while no terminal shows it", () => {
    const condition = conditionOf({ ...subject, background: { ...behind, activity: "working" } }, 2);
    expect(condition).toMatchObject({ indicator: "away", behind: "working", since: null });
    expect(condition.text).toBe("Running as a background session, working");
  });

  it("is that of the session while the tab shows it, and marked", () => {
    const condition = conditionOf({ ...subject, background: { ...behind, attached: true } }, 2);
    expect(condition).toMatchObject({ indicator: "ended", behind: "waiting" });
  });
});

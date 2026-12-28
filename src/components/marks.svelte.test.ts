// The marks of a session: what each state draws, and what the styles that move them go by.
// The motion itself needs a real engine: scripts/e2e/suites/marks.mjs.
import { flushSync, mount, unmount } from "svelte";
import { afterEach, describe, expect, it } from "vitest";
import { AppController } from "../lib/state/controller";
import type { Indicator } from "../lib/state/status";
import { FakeBackend } from "../lib/testing/fakeBackend";
import { FakeView } from "../lib/testing/fakeView";
import Marks from "./Marks.svelte";
import StatusDot from "./StatusDot.svelte";
import { FakeFiles } from "../lib/testing/fakeFiles";

const mounted: Record<string, unknown>[] = [];
afterEach(async () => {
  for (const component of mounted.splice(0)) await unmount(component);
  document.body.innerHTML = "";
});

function dot(indicator: Indicator, command?: boolean) {
  mounted.push(mount(StatusDot, { target: document.body, props: { indicator, text: indicator, command } }));
  flushSync();
  return document.body.lastElementChild!;
}
const shapes = (mark: Element) =>
  [...mark.querySelector("svg")!.children].map((e) => `${e.tagName}.${e.getAttribute("class")}:${e.getAttribute("r")}`);

describe("StatusDot", () => {
  it("draws working as a ring and work in the background as a ring around a dot", () => {
    const working = dot("working");
    expect(working.classList.contains("working")).toBe(true);
    expect(shapes(working)).toEqual([expect.stringMatching(/^circle\.stroke.*:3\.7$/)]);
    const background = dot("background");
    expect(background.classList.contains("background")).toBe(true);
    expect(shapes(background)).toEqual([
      expect.stringMatching(/^circle\.stroke.*:4\.2$/),
      expect.stringMatching(/^circle\.fill.*:1\.7$/),
    ]);
  });

  it("gives no other state a class that moves", () => {
    const others: Indicator[] = ["attention", "waiting", "idle", "unknown", "starting", "ended", "failed", "running", "prompt"];
    for (const indicator of others) {
      expect([...dot(indicator).classList].filter((c) => c === "working" || c === "background")).toEqual([]);
    }
  });
});

describe("the mark of a command left running", () => {
  it("is a still square beside the dot of every waiting state, and of no other mark", () => {
    for (const indicator of ["waiting", "seen", "idle"] as const) {
      const marked = dot(indicator, true);
      expect(marked.querySelectorAll("rect.command")).toHaveLength(1);
      expect(shapes(marked).slice(0, -1)).toEqual(shapes(dot(indicator)));
      expect([...marked.classList].filter((c) => c === "working" || c === "background")).toEqual([]);
      expect(dot(indicator).querySelector(".command")).toBeNull();
    }
  });
});

describe("Marks", () => {
  it("has the ring of work only when something works", () => {
    mounted.push(mount(Marks, { target: document.body, props: { counts: { waiting: 2, asking: 1, working: 0 } } }));
    flushSync();
    expect(document.querySelector(".ring")).toBeNull();
    mounted.push(mount(Marks, { target: document.body, props: { counts: { waiting: 0, asking: 0, working: 3 } } }));
    flushSync();
    expect(document.querySelectorAll(".ring")).toHaveLength(1);
  });
});

describe("a minimised window", () => {
  it("is marked on the page for as long as it is", async () => {
    const backend = new FakeBackend();
    const app = new AppController(backend, (_, events, size) => new FakeView(events, size), new FakeFiles());
    await app.boot();
    const marked = () => document.documentElement.hasAttribute("data-minimised");
    expect(marked()).toBe(false);
    backend.emitMinimised(true);
    expect(marked()).toBe(true);
    backend.emitMinimised(false);
    expect(marked()).toBe(false);
  });
});

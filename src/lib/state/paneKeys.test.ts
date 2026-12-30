// The keys of the panes: where they are taken, and where they go on as before.
import { describe, expect, it } from "vitest";
import { get } from "svelte/store";
import type { PaneNode } from "../panes/tree";
import { FakeBackend, makeProject, makeTab } from "../testing/fakeBackend";
import { FakeFiles } from "../testing/fakeFiles";
import { FakeView } from "../testing/fakeView";
import { AppController } from "./controller";
import { handleKey, handleKeyAfter } from "./keyboard";

const flush = async () => {
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
};
const row = (...tabs: string[]): PaneNode => ({
  split: "row",
  children: tabs.map((tab) => ({ tab })),
  sizes: tabs.map(() => 1 / tabs.length),
});

const ctrlShift = (code: string) => ({ code, ctrlKey: true, shiftKey: true });
const ctrlAlt = (code: string, shiftKey = false) => ({ code, ctrlKey: true, altKey: true, shiftKey });
const ARROWS = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"];
/** Those that mean nothing with one pane. */
const WHEN_SPLIT = [
  ...ARROWS.flatMap((code) => [ctrlAlt(code), ctrlAlt(code, true)]),
  ...["KeyX", "KeyQ", "KeyU"].map(ctrlShift),
];
/** Keys of WebView2 or of the browser in it. */
const PAGE_KEYS = ["KeyX", "KeyQ", "KeyU"];

async function setup(panes: PaneNode | null) {
  const project = makeProject("p", [makeTab("a"), makeTab("b"), makeTab("c")], { panes });
  const backend = new FakeBackend([project]);
  const app = new AppController(backend, (_, events) => new FakeView(events), new FakeFiles());
  app.setArea({ width: 1001, height: 626 });
  await app.boot();
  await flush();

  document.body.innerHTML = `
    <div class="terminal"><textarea></textarea></div>
    <div class="cm-editor"><div contenteditable="true"></div></div>
    <div data-pane-header="a"><button></button></div>
    <input />
    <button class="plain"></button>`;
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)!;
  const terminal = find("textarea");
  const editor = find("[contenteditable]");
  const header = find("[data-pane-header] button");

  function press(target: Element, init: KeyboardEventInit, altGraph = false) {
    const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
    if (altGraph) Object.defineProperty(event, "getModifierState", { value: (key: string) => key === "AltGraph" });
    let reached = false;
    let prevented = false;
    // What the target is told, which CodeMirror ignores when it is already prevented.
    const listener = (e: Event) => ((reached = true), (prevented = e.defaultPrevented));
    const first = (e: Event) => handleKey(e as KeyboardEvent, app, () => {});
    const after = (e: Event) => handleKeyAfter(e as KeyboardEvent);
    window.addEventListener("keydown", first, true);
    window.addEventListener("keydown", after);
    target.addEventListener("keydown", listener);
    target.dispatchEvent(event);
    window.removeEventListener("keydown", first, true);
    window.removeEventListener("keydown", after);
    target.removeEventListener("keydown", listener);
    return { reached, seenPrevented: prevented, prevented: event.defaultPrevented };
  }

  const shown = () => get(app.state).snapshot!.projects[0];
  const sent = () => backend.calls.filter(([name]) => /^(tab|pane)/.test(name) && name !== "tabSeen");
  return { app, backend, press, terminal, editor, header, shown, sent, find };
}

describe("pane keys with one pane", () => {
  it.each(WHEN_SPLIT)("leave $code (shift $shiftKey) to the program", async (init) => {
    const { press, terminal, sent } = await setup(null);
    const result = press(terminal, init);
    await flush();
    expect(result.reached).toBe(true);
    expect(result.prevented).toBe(PAGE_KEYS.includes(init.code));
    expect(sent()).toEqual([]);
  });

  it.each(WHEN_SPLIT)("leave $code (shift $shiftKey) to the editor first", async (init) => {
    const { press, editor, sent } = await setup(null);
    const result = press(editor, init);
    await flush();
    expect(result).toMatchObject({ reached: true, seenPrevented: false });
    expect(sent()).toEqual([]);
  });

  it.each([
    ["KeyE", "right"],
    ["KeyO", "down"],
  ])("split with Ctrl+Shift+%s, from a terminal and an editor", async (code) => {
    for (const from of ["terminal", "editor"] as const) {
      const all = await setup(null);
      expect(all.press(all[from], ctrlShift(code)).reached).toBe(false);
      await flush();
      expect(all.sent().map(([name]) => name)).toEqual(["paneSplit"]);
      // The tab stays, on the near side, and the next hidden one comes after it.
      expect(all.shown().activeTabId).toBe("a");
      expect(JSON.stringify(all.shown().panes)).toContain('[{"tab":"a"},{"tab":"b"}]');
    }
  });
});

describe("pane keys when split", () => {
  it.each(["terminal", "editor", "header"] as const)("win over the %s", async (from) => {
    for (const init of [ctrlAlt("ArrowRight"), ctrlAlt("ArrowUp"), ctrlShift("KeyU")]) {
      const all = await setup(row("a", "b"));
      const result = all.press(all[from], init);
      expect(result).toMatchObject({ reached: false, prevented: true });
    }
  });

  it("move the focus, also while held", async () => {
    const { press, terminal, shown } = await setup(row("a", "b", "c"));
    press(terminal, ctrlAlt("ArrowRight"));
    press(terminal, { ...ctrlAlt("ArrowRight"), repeat: true });
    await flush();
    expect(shown().activeTabId).toBe("c");
  });

  it("move the tab, once however long it is held", async () => {
    const { press, terminal, shown, sent } = await setup(row("a", "b", "c"));
    press(terminal, ctrlAlt("ArrowRight", true));
    press(terminal, { ...ctrlAlt("ArrowRight", true), repeat: true });
    await flush();
    expect(sent()).toEqual([["panePlace", "b", "a"]]);
    expect(shown().activeTabId).toBe("a");
    expect(shown().panes).toEqual(row("b", "a", "c"));
  });

  it("maximise and restore, close the pane and even out", async () => {
    const uneven: PaneNode = { split: "row", children: [{ tab: "a" }, { tab: "b" }], sizes: [0.7, 0.3] };
    const { app, press, terminal, shown } = await setup(uneven);
    press(terminal, ctrlShift("KeyX"));
    await flush();
    expect(get(app.state).maximised).toEqual({ "project:p": true });
    press(terminal, ctrlShift("KeyX"));
    await flush();
    expect(get(app.state).maximised).toEqual({});
    press(terminal, ctrlShift("KeyU"));
    await flush();
    expect(shown().panes).toEqual(row("a", "b"));
    press(terminal, ctrlShift("KeyQ"));
    await flush();
    expect(shown().panes).toBeNull();
    expect(shown().tabs).toHaveLength(3);
  });

  it("are not taken with AltGr", async () => {
    const { press, terminal, editor, sent } = await setup(row("a", "b"));
    for (const init of [...WHEN_SPLIT, ctrlShift("KeyE")]) {
      for (const target of [terminal, editor]) expect(press(target, init, true).reached).toBe(true);
    }
    await flush();
    expect(sent()).toEqual([]);
  });

  it("are not taken from elsewhere, from Settings or behind the Sessions view", async () => {
    const all = await setup(row("a", "b"));
    for (const selector of ["input", ".plain"]) {
      expect(all.press(all.find(selector), ctrlAlt("ArrowRight")).reached).toBe(true);
    }
    all.app.showSessions();
    expect(all.press(all.terminal, ctrlShift("KeyQ")).reached).toBe(true);
    all.app.hideSessions();
    all.app.openSettings();
    expect(all.press(all.terminal, ctrlShift("KeyE")).reached).toBe(true);
    await flush();
    expect(all.sent()).toEqual([]);
  });
});

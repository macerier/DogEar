// The bar, the panes and the menu of a second window: in another document, with its own keys.
import { EditorView } from "@codemirror/view";
import { flushSync, mount, tick, unmount } from "svelte";
import { get } from "svelte/store";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { BackgroundActivity } from "../lib/contract";
import type { PaneNode, Panes } from "../lib/panes/tree";
import { AppController } from "../lib/state/controller";
import { focusOf } from "../lib/state/keyboard";
import type { Stage } from "../lib/state/stage";
import { listenOn } from "../lib/state/windowInput";
import { FakeBackend, makeFileTab, makeProject, makeTab } from "../lib/testing/fakeBackend";
import { FakeFiles } from "../lib/testing/fakeFiles";
import { FakeView } from "../lib/testing/fakeView";
import BackgroundQuestion from "./BackgroundQuestion.svelte";
import MainArea from "./MainArea.svelte";
import Menu from "./Menu.svelte";
import { menu } from "./menu";
import TabBar from "./TabBar.svelte";
import TerminalArea from "./TerminalArea.svelte";

const F = "00000000-0000-4000-8000-00000000000f";
const FILE = "C:\\work\\one.txt";
const row = (...tabs: string[]): PaneNode => ({
  split: "row",
  children: tabs.map((tab) => ({ tab })),
  sizes: tabs.map(() => 1 / tabs.length),
});
const bounds = { x: 0, y: 0, width: 900, height: 600, maximized: false };
const flush = async () => {
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
  await tick();
  flushSync();
};

class Observer {
  observe() {}
  unobserve() {}
  disconnect() {}
}
beforeAll(() => {
  // jsdom lays nothing out.
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Element.prototype.scrollIntoView ??= () => {};
});
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", Observer);
  const real = Element.prototype.getBoundingClientRect;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this.classList.contains("asking")) return new DOMRect(0, 0, 400, 90);
    if (!this.classList.contains("area")) return real.call(this);
    return this.ownerDocument === document ? new DOMRect(0, 0, 1001, 626) : new DOMRect(0, 0, 801, 426);
  });
});

const undo: (() => unknown)[] = [];
afterEach(async () => {
  for (const each of undo.splice(0).reverse()) await each();
  menu.set(null);
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function setup(own: Panes = row("x", "y")) {
  const backend = new FakeBackend([
    makeProject("p", [makeTab("a"), makeTab("b"), makeFileTab(F, FILE)]),
    makeProject("q", [makeTab("x"), makeTab("y"), makeTab("z")]),
  ]);
  backend.snapshot.windows = [{ id: "w", bounds, tabs: ["x", "y", "z"], activeTabId: "x", panes: own }];
  const elements: Record<string, HTMLElement> = {};
  const app = new AppController(
    backend,
    (id, events, size, env) => {
      const view = new FakeView(events, size);
      const element = (elements[id] = env.host.ownerDocument.createElement("div"));
      element.className = "terminal";
      element.dataset.tab = id;
      const field = element.appendChild(element.ownerDocument.createElement("textarea"));
      env.host.append(element);
      view.focus = () => field.focus();
      view.moveTo = (host) => host.append(element);
      return view;
    },
    new FakeFiles({ [FILE]: "one\n" }),
  );
  const put = (component: typeof TabBar, target: HTMLElement, props: Record<string, unknown>) => {
    const made = mount(component as never, { target, props: { app, ...props } as never });
    undo.push(() => unmount(made));
  };
  put(BackgroundQuestion as never, document.body, {});
  put(MainArea as never, document.body, {});
  put(Menu as never, document.body, {});
  undo.push(listenOn(window, app, app.main));
  await app.boot();
  await flush();

  const frame = document.body.appendChild(document.createElement("iframe"));
  const page = frame.contentDocument!;
  Object.assign(frame.contentWindow!, { ResizeObserver: Observer });
  const stage: Stage = app.addStage("w");
  put(TabBar, page.body, { stage });
  put(BackgroundQuestion as never, page.body, { stage });
  put(TerminalArea as never, page.body, { stage });
  put(Menu as never, page.body, { page });
  undo.push(listenOn(frame.contentWindow!, app, stage));
  await flush();
  const find = (selector: string) => page.querySelector<HTMLElement>(selector)!;
  const key = (target: Element, init: KeyboardEventInit) => {
    const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(event);
    return event;
  };
  const shown = () => get(app.state).snapshot!;
  return { app, backend, stage, page, own: frame.contentWindow!, elements, find, key, shown };
}

describe("a second window", () => {
  it("has the bar and the panes of its own tabs, in its document", async () => {
    const { page, elements, find, stage, app } = await setup();
    expect([...page.querySelectorAll(".tab .text")].map((e) => e.textContent)).toEqual(["Shell 1", "Shell 2", "Shell 3"]);
    expect(find(".tab.active .text").textContent).toBe("Shell 1");
    expect([...page.querySelectorAll<HTMLElement>("[data-pane-header]")].map((e) => e.dataset.paneHeader)).toEqual(["x", "y"]);
    expect([elements.x.ownerDocument, elements.a.ownerDocument]).toEqual([page, document]);
    expect(stage.host).toBe(find(".host"));
    expect([app.stageOf(elements.x), app.stageOf(page), app.stageOf(document.body)]).toEqual([stage, stage, app.main]);
    expect(page.querySelector(".empty")).toBeNull();
  });

  it("knows what the keyboard is on, though its elements are of other classes", async () => {
    const { page, find } = await setup();
    expect(page.createElement("div") instanceof Element).toBe(false);
    const made = page.body.appendChild(page.createElement("input"));
    expect([focusOf(made), focusOf(find(".terminal textarea")), focusOf(page), focusOf(null)]).toEqual([
      ...["input", "terminal"],
      ...["other", "other"],
    ]);
  });

  it("takes keys for its own panes, and gives the keyboard where they say", async () => {
    const { app, backend, page, elements, find, key, shown } = await setup();
    const right = { key: "ArrowRight", code: "ArrowRight", ctrlKey: true, altKey: true };
    expect(key(elements.x.querySelector("textarea")!, right).defaultPrevented).toBe(true);
    await flush();
    expect(shown().windows[0].activeTabId).toBe("y");
    expect(page.activeElement).toBe(elements.y.querySelector("textarea"));
    // The main window is not split: there the key goes to the program.
    expect(key(elements.a.querySelector("textarea")!, right).defaultPrevented).toBe(false);
    // What covers the main window does not stop the other.
    app.openSettings();
    key(elements.y.querySelector("textarea")!, { ...right, key: "ArrowLeft", code: "ArrowLeft" });
    await flush();
    expect(shown().windows[0].activeTabId).toBe("x");
    app.closeSettings();
    find("[role=tab][data-key='tab:z']").click();
    await flush();
    expect(shown().windows[0]).toMatchObject({ activeTabId: "z", panes: row("z", "y") });
    expect(backend.calls.some(([n]) => n === "projectActivate")).toBe(false);
  });

  it("follows a press in its panes, and gives the keyboard back after a click on nothing", async () => {
    const { page, elements, find, shown } = await setup();
    const at = { bubbles: true, clientX: 600, clientY: 200 };
    find(".host").dispatchEvent(new MouseEvent("pointerdown", at));
    await flush();
    expect(shown().windows[0].activeTabId).toBe("y");
    (page.activeElement as HTMLElement).blur();
    find(".bar").dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    await flush();
    expect(page.activeElement).toBe(elements.y.querySelector("textarea"));
  });

  it("opens a menu in itself only, which closes with a press there or when it loses the focus", async () => {
    const { page, own, find } = await setup();
    const open = async () => {
      find("[data-pane-header='x']").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 9, clientY: 9 }));
      await flush();
    };
    await open();
    expect([page.querySelectorAll("[role=menu]").length, document.querySelectorAll("[role=menu]").length]).toEqual([1, 0]);
    window.dispatchEvent(new Event("blur"));
    await flush();
    expect(page.querySelector("[role=menu]")).not.toBeNull();
    own.dispatchEvent(new Event("blur"));
    await flush();
    expect(get(menu)).toBeNull();
    await open();
    page.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    await flush();
    expect(get(menu)).toBeNull();
  });

  it("drags a separator with the frames and the keys of its window", async () => {
    const { app, backend, page, own, find } = await setup();
    const frames: FrameRequestCallback[] = [];
    own.requestAnimationFrame = (call) => frames.push(call);
    own.cancelAnimationFrame = () => {};
    const separator = find("[role=separator]");
    const fire = (type: string, clientX: number) =>
      separator.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX }));
    fire("pointerdown", 400);
    fire("pointermove", 300);
    expect(frames).toHaveLength(1);
    frames[0](0);
    expect(get(app.addStage("w").rects).x.width).toBe(300);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(get(app.addStage("w").rects).x.width).toBe(300);
    page.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(get(app.addStage("w").rects).x.width).toBe(400);
    expect(backend.calls.some(([n]) => n === "panesResize")).toBe(false);
  });

  it("tells whose window has the focus, and takes its listeners with it", async () => {
    const { app, own, stage, elements, key, shown } = await setup();
    own.dispatchEvent(new Event("focus"));
    expect(get(app.state).focused).toMatchObject({ w: true });
    own.dispatchEvent(new Event("blur"));
    expect(get(app.state).focused).toMatchObject({ w: false });
    const stop = listenOn(own, app, stage);
    stop();
    undo.pop()!();
    key(elements.x.querySelector("textarea")!, { key: "ArrowRight", code: "ArrowRight", ctrlKey: true, altKey: true });
    await flush();
    expect(shown().windows[0].activeTabId).toBe("x");
  });

  it("takes a file with its unsaved text, and the main window lets go of it", async () => {
    const { app, backend, page, shown } = await setup(null);
    const editor = (on: Document) => {
      const found = on.querySelector<HTMLElement>(`.editing[data-tab="${F}"] .cm-editor`);
      return found && EditorView.findFromDOM(found);
    };
    await app.activateTab(F);
    await vi.waitFor(() => expect(editor(document)?.state.doc.toString()).toContain("one"), { timeout: 5000 });
    editor(document)!.dispatch({ changes: { from: 0, insert: "new " }, userEvent: "input" });
    app.apply(await backend.panePlace("x", F));
    await vi.waitFor(() => expect(editor(page)?.state.doc.toString()).toBe("new one\n"));
    await flush();
    expect(document.querySelectorAll(".editing")).toHaveLength(0);
    expect(shown().windows[0].activeTabId).toBe(F);
    // It is the one that is saved from and typed into.
    editor(page)!.dispatch({ changes: { from: 0, insert: "a " }, userEvent: "input" });
    expect(app.workspace.document(F)!.text()).toBe("a new one\n");
    expect(app.workspace.document(F)!.dirty).toBe(true);
  });

  it("closes the others and those to the right of what its bar shows", async () => {
    const { app, backend, stage, page, find } = await setup();
    const open = async (id: string) => {
      const title = find(`[data-row="tab:${id}"] .title`);
      title.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }));
      await flush();
      return (label: string) =>
        [...page.querySelectorAll<HTMLButtonElement>("[role='menuitem']")].find((e) => e.textContent!.trim() === label)!;
    };
    let item = await open("z");
    expect([item("Close other tabs").disabled, item("Close tabs to the right").disabled]).toEqual([false, true]);
    menu.set(null);
    // A tab of another project in between, which that project's own bar has elsewhere.
    app.apply(await backend.tabToWindow("a", { window: "w" }));
    app.apply(await backend.windowTabMove("a", "z"));
    await flush();
    expect(stage.surface(get(app.state).snapshot)!.tabs.map((t) => t.id)).toEqual(["x", "y", "a", "z"]);
    item = await open("y");
    item("Close tabs to the right").click();
    await flush();
    expect(backend.calls.filter(([n]) => n === "tabsClose")).toEqual([["tabsClose", ["a", "z"]]]);
  });
});

describe("the question about a background session", () => {
  const ask = async (all: Awaited<ReturnType<typeof setup>>, tabId: string, activity: BackgroundActivity = "working") => {
    all.backend.emitBackground({ tabId, background: { job: `job-${tabId}`, activity, attached: false }, ask: "claude" });
    await flush();
  };
  const placed = (all: Awaited<ReturnType<typeof setup>>, id: string) =>
    (all.app.terminals!.get(id)!.view as FakeView).placed!;

  it("is at the top of its pane, which gives it the room, in several at once", async () => {
    const all = await setup();
    const { page, stage, app, elements } = all;
    const focused = page.activeElement;
    const [x, y] = [placed(all, "x"), placed(all, "y")];
    const before = get(stage.rects);
    await ask(all, "x");
    await ask(all, "y");
    const asked = [...page.querySelectorAll<HTMLElement>(".asking .question")];
    expect(asked.map((e) => e.dataset.tab)).toEqual(["x", "y"]);
    expect(asked[1].textContent).toContain("Shell 2: its Claude session runs");
    expect(page.querySelectorAll(".question")).toHaveLength(2);
    expect(document.querySelector(".question")).toBeNull();
    expect(placed(all, "x")).toEqual({ ...x, y: x.y + 90, height: x.height - 90 });
    expect(placed(all, "y")).toEqual({ ...y, y: y.y + 90, height: y.height - 90 });
    expect(page.activeElement).toBe(focused);
    // The panes themselves are where they were: headers, drops and presses go by them.
    expect(get(stage.rects)).toEqual(before);
    // A click in it makes the pane active, and its terminal has the keyboard.
    const press = { bubbles: true, clientX: y.x + 10, clientY: y.y + 10 };
    asked[1].dispatchEvent(new MouseEvent("pointerdown", press));
    asked[1].dispatchEvent(new MouseEvent("mouseup", press));
    await flush();
    expect(all.shown().windows[0].activeTabId).toBe("y");
    expect(page.activeElement).toBe(elements.y.querySelector("textarea"));
    // Answered: the room goes back.
    app.applyStatus({ tabId: "x", state: "waiting", attention: false, background: false, since: 1 });
    all.backend.emitBackground({ tabId: "x", background: { job: "job-x", activity: "working", attached: true } });
    await flush();
    expect(placed(all, "x")).toEqual(x);
    expect(page.querySelectorAll(".question")).toHaveLength(1);
  });

  it("is above the area of a window that is not split, and marks the tab there", async () => {
    const all = await setup(null);
    await ask(all, "x", "waiting");
    await ask(all, "y");
    const { page } = all;
    expect([...page.querySelectorAll<HTMLElement>(".question")].map((e) => e.dataset.tab)).toEqual(["x"]);
    expect(page.querySelector(".asking")).toBeNull();
    expect(page.querySelectorAll(".tab .behind")).toHaveLength(2);
  });

  it("is in the panes of the main window when that is split, with the mark in the header", async () => {
    const all = await setup();
    all.app.apply(await all.backend.paneSplit("a", "right", "b"));
    await flush();
    const before = placed(all, "a");
    await ask(all, "a");
    expect(document.querySelectorAll(".question")).toHaveLength(1);
    expect(document.querySelector<HTMLElement>(".asking .question")!.dataset.tab).toBe("a");
    expect(document.querySelectorAll("[data-pane-header='a'] .behind")).toHaveLength(1);
    expect(placed(all, "a").height).toBe(before.height - 90);
    // Back to one pane: over the area again, and the terminal is not made smaller twice.
    all.app.apply(await all.backend.paneClose("b"));
    await all.app.activateTab("a");
    await flush();
    expect(document.querySelector(".asking")).toBeNull();
    expect(document.querySelectorAll(".question")).toHaveLength(1);
    expect(all.app.main.asking.size).toBe(0);
  });
});

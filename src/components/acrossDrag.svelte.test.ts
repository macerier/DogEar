// Tabs dragged out of their window and between windows, with the real components in two documents.
import { flushSync, mount, tick, unmount } from "svelte";
import { get } from "svelte/store";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { UnderPointer } from "../lib/contract";
import type { PaneNode } from "../lib/panes/tree";
import { AppController } from "../lib/state/controller";
import { FakeBackend, makeFileTab, makeProject, makeTab } from "../lib/testing/fakeBackend";
import { FakeFiles } from "../lib/testing/fakeFiles";
import { FakeView } from "../lib/testing/fakeView";
import { menu } from "./menu";
import FileDrop from "./FileDrop.svelte";
import Menu from "./Menu.svelte";
import TabBar from "./TabBar.svelte";
import TerminalArea from "./TerminalArea.svelte";
import Tree from "./Tree.svelte";

const F = "00000000-0000-4000-8000-00000000000f";
const ONE = "C:\\work\\one.txt";
const DROPPED = "C:\\other\\dropped.txt";
const bounds = { x: 0, y: 0, width: 900, height: 600, maximized: false };
const row = (...tabs: string[]): PaneNode => ({
  split: "row",
  children: tabs.map((tab) => ({ tab })),
  sizes: tabs.map(() => 1 / tabs.length),
});

// The main window: the tree at the left, the bar over the panes. The other: a bar over them.
const MAIN_BOXES: Record<string, DOMRect> = {
  area: new DOMRect(200, 32, 801, 626),
  bar: new DOMRect(200, 0, 801, 32),
  tree: new DOMRect(0, 0, 200, 300),
};
const OTHER_BOXES: Record<string, DOMRect> = {
  area: new DOMRect(0, 32, 801, 426),
  bar: new DOMRect(0, 0, 801, 32),
};
/** Where the other window is, in the coordinates of the main one. */
const THERE = 2000;
const DESKTOP = { x: 1500, y: 300 };
const there = (x: number, y: number) => ({ x: THERE + x, y });
const PLACED: (from: string | null, x: number, y: number) => UnderPointer | null = (from, x, y) => {
  if (from === null) return x >= THERE ? { window: "w", x: x - THERE, y } : null;
  return x < 0 ? { window: null, x: x + THERE, y } : null;
};

const flush = async () => {
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
  await tick();
  flushSync();
};
/** A frame, in which the pointer outside is asked about, and the answer. */
const frame = async () => {
  await new Promise((r) => setTimeout(r, 40));
  await flush();
};

class Observer {
  observe() {}
  unobserve() {}
  disconnect() {}
}
beforeAll(() => {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Element.prototype.scrollIntoView = () => {};
});

const undo: (() => unknown)[] = [];
afterEach(async () => {
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  for (const each of undo.splice(0).reverse()) await each();
  menu.set(null);
  document.body.innerHTML = "";
  delete document.body.dataset.drag;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Svelte makes its elements in the main document, so one stand-in serves both. */
function measure() {
  const real = Element.prototype.getBoundingClientRect;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const boxes = this.ownerDocument === document ? MAIN_BOXES : OTHER_BOXES;
    const found = Object.keys(boxes).find((name) => this.classList.contains(name));
    if (found) return boxes[found];
    // The tabs of a bar, side by side, 100 wide.
    if (this.matches(".bar [data-row]")) {
      const at = [...this.ownerDocument.querySelectorAll(".bar [data-row]")].indexOf(this);
      return new DOMRect(boxes.bar.left + at * 100, 0, 100, 32);
    }
    if (!this.classList.contains("drop-pane")) return real.call(this);
    // Where its style puts it in the area.
    const [x, y, width, height] = ["left", "top", "width", "height"].map((name) =>
      parseFloat((this as HTMLElement).style.getPropertyValue(name)),
    );
    return new DOMRect(boxes.area.x + x, boxes.area.y + y, width, height);
  });
}

async function setup({ windows = true, project = "p" } = {}) {
  vi.stubGlobal("ResizeObserver", Observer);
  const backend = new FakeBackend([
    makeProject("p", [makeTab("a"), makeTab("b"), makeFileTab(F, ONE), makeTab("x"), makeTab("y")]),
    makeProject("q", [makeTab("m")]),
  ]);
  if (windows) {
    backend.snapshot.windows = [{ id: "w", bounds, tabs: ["x", "y"], activeTabId: "x", panes: row("x", "y") }];
  }
  backend.snapshot.activeProjectId = project;
  backend.under = PLACED;
  const elements: Record<string, HTMLElement> = {};
  const app = new AppController(
    backend,
    (id, events, size, env) => {
      const view = new FakeView(events, size);
      const element = (elements[id] = env.host.ownerDocument.createElement("div"));
      element.className = "terminal";
      element.dataset.tab = id;
      env.host.append(element);
      view.moveTo = (host) => host.append(element);
      return view;
    },
    new FakeFiles({ [ONE]: "one\n", [DROPPED]: "dropped\n" }),
  );
  const put = (component: unknown, target: HTMLElement, props: Record<string, unknown> = {}) => {
    const made = mount(component as never, { target, props: { app, ...props } as never });
    undo.push(() => unmount(made));
  };
  measure();
  for (const component of [TabBar, Tree, TerminalArea, FileDrop, Menu]) put(component, document.body);
  await app.boot();
  await flush();

  const holder = document.body.appendChild(document.createElement("iframe"));
  const page = holder.contentDocument!;
  const own = holder.contentWindow! as Window & typeof globalThis;
  Object.assign(own, { ResizeObserver: Observer });
  const stage = app.addStage("w");
  if (windows) {
    put(TabBar, page.body, { stage });
    put(TerminalArea, page.body, { stage });
    put(FileDrop, page.body, { stage });
  } else app.removeStage(stage);
  await flush();
  const shown = () => get(app.state).snapshot!;
  const calls = (...names: string[]) => backend.calls.filter(([name]) => names.includes(name as string));
  return { app, backend, page, own, elements, stage, shown, calls };
}

const bar = (tab: string, page: Document = document) =>
  page.querySelector(`.bar [data-row="tab:${tab}"] .title`)!;
const header = (tab: string, page: Document) => page.querySelector(`[data-pane-header="${tab}"] .title`)!;
const zone = (page: Document) => {
  const style = page.querySelector<HTMLElement>(".zone")?.style;
  return style ? [style.left, style.top, style.width, style.height].map((v) => parseInt(v)) : null;
};
const note = (page: Document = document) => page.querySelector(".drag-note")?.textContent ?? null;
const line = (page: Document) => page.querySelector<HTMLElement>(".drop-line:not([hidden])");

const pointer = (target: EventTarget, type: string, at: { x: number; y: number }, keys: MouseEventInit = {}) =>
  target.dispatchEvent(
    new MouseEvent(type, { bubbles: true, button: 0, buttons: 1, clientX: at.x, clientY: at.y, ...keys }),
  );
async function lift(from: Element, to: { x: number; y: number }, keys: MouseEventInit = {}) {
  const own = from.ownerDocument.defaultView!;
  pointer(from, "pointerdown", { x: 300, y: 10 }, keys);
  pointer(own, "pointermove", { x: 320, y: 10 }, keys);
  pointer(own, "pointermove", to, keys);
  await frame();
}
async function move(own: Window, to: { x: number; y: number }, keys: MouseEventInit = {}) {
  pointer(own, "pointermove", to, keys);
  await frame();
}
async function release(own: Window, at: { x: number; y: number }, keys: MouseEventInit = {}) {
  pointer(own, "pointerup", at, keys);
  await frame();
}
const escape = async (own: Window) => {
  own.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  await frame();
};

describe("with the main window alone", () => {
  it("asks for no window, says what a release does and makes one there", async () => {
    const { calls, shown } = await setup({ windows: false });
    await lift(bar("b"), DESKTOP);
    expect(note()).toBe("New window");
    await move(window, { x: 600, y: 300 });
    expect([note(), zone(document) !== null]).toEqual([null, true]);
    await move(window, DESKTOP);
    await release(window, DESKTOP);
    // Not on screen: the usual size.
    expect(calls("tabDropOutside")).toEqual([["tabDropOutside", "b", null, 1500, 300, null]]);
    expect(calls("windowAt")).toEqual([]);
    expect(shown().windows.map((w) => w.tabs)).toEqual([["b"]]);
    expect([note(), zone(document)]).toEqual([null, null]);
  });

  it("gives the new window the size of the pane, with its bar", async () => {
    const { calls } = await setup({ windows: false });
    await lift(bar("a"), DESKTOP);
    await release(window, DESKTOP);
    expect(calls("tabDropOutside")[0].at(-1)).toEqual([801, 626 + 32]);
  });

  it("sends a file out as a file, and with Shift as a tab", async () => {
    const { calls } = await setup({ windows: false });
    await lift(bar(F), DESKTOP);
    expect(calls("dragOut", "tabDropOutside")).toEqual([["dragOut", [ONE]]]);
    await release(window, DESKTOP);
    await lift(bar(F), DESKTOP, { shiftKey: true });
    expect(note()).toBe("New window");
    await release(window, DESKTOP, { shiftKey: true });
    expect(calls("tabDropOutside").map((c) => c[1])).toEqual([F]);
    expect(calls("dragOut")).toHaveLength(1);
  });

  it("asks for nothing and draws nothing for rows that are no tab", async () => {
    const { calls } = await setup({ windows: false });
    const project = document.querySelector('.tree [data-row="project:p"] button')!;
    await lift(project, DESKTOP);
    await release(window, DESKTOP);
    expect([note(), calls("windowAt", "tabDropOutside")]).toEqual([null, []]);
  });
});

describe("a tab of another window, on the panes of the main one", () => {
  const at = { x: 800, y: 600 };
  const tree = () => document.querySelector('.tree [data-row="tab:x"] button')!;

  it.each([
    ["its bar", () => bar("x")],
    ["the tree", tree],
  ])("comes back from %s, into the zone shown", async (_, from) => {
    const { calls, shown } = await setup();
    await lift(from(), at);
    expect(zone(document)).not.toBeNull();
    await release(window, at);
    expect(calls("paneSplit").map((c) => c[3])).toEqual(["x"]);
    expect(shown().windows[0].tabs).toEqual(["y"]);
    expect(zone(document)).toBeNull();
  });

  it("brings its project up when another is on screen", async () => {
    const { app, calls, shown } = await setup({ project: "q" });
    app.setProjectOpen("p", true);
    await flush();
    await lift(tree(), at);
    expect(zone(document)).toEqual([0, 0, 801, 626]);
    await release(window, at);
    expect(calls("tabToMain")).toEqual([["tabToMain", "x"]]);
    expect(shown().activeProjectId).toBe("p");
  });
});

describe("over another window", () => {
  it("shows the zone there, and a release splits that pane", async () => {
    const { page, calls, shown } = await setup();
    await lift(bar("b"), there(600, 450));
    expect([zone(page) !== null, zone(document), note()]).toEqual([true, null, null]);
    await release(window, there(600, 450));
    expect(calls("paneSplit")).toEqual([["paneSplit", "y", "down", "b"]]);
    expect(shown().windows[0].tabs).toEqual(["x", "y", "b"]);
    expect([zone(page), note()]).toEqual([null, null]);
  });

  it("takes it into its bar, at that place", async () => {
    const { page, calls, shown } = await setup();
    await lift(bar("b"), there(130, 10));
    expect([line(page) !== null, line(document), zone(page)]).toEqual([true, null, null]);
    await release(window, there(130, 10));
    expect(calls("tabToWindow", "windowTabMove")).toEqual([
      ["tabToWindow", "b", { window: "w" }],
      ["windowTabMove", "b", "y"],
    ]);
    expect(shown().windows[0].tabs).toEqual(["x", "b", "y"]);
    expect(line(page)).toBeNull();
  });

  it("takes a header of the main window too", async () => {
    const { app, calls } = await setup();
    await app.splitPane("a", "right", "b");
    await flush();
    await lift(header("a", document), there(200, 65));
    await release(window, there(200, 65));
    expect(calls("paneSplit").at(-1)).toEqual(["paneSplit", "x", "up", "a"]);
  });

  it("leaves no zone behind once the pointer is home, gone elsewhere or Escape was pressed", async () => {
    const { page, calls } = await setup();
    await lift(bar("b"), there(600, 450));
    await move(window, { x: 600, y: 300 });
    expect([zone(page), zone(document) !== null]).toEqual([null, true]);
    await move(window, there(600, 450));
    expect([zone(page) !== null, zone(document)]).toEqual([true, null]);
    await move(window, DESKTOP);
    expect([zone(page), note()]).toEqual([null, "New window"]);
    await move(window, there(600, 450));
    await escape(window);
    expect([zone(page), note(), document.body.classList.contains("dragging-item")]).toEqual([null, null, false]);
    await release(window, there(600, 450));
    expect(calls("paneSplit", "tabDropOutside", "tabToWindow")).toEqual([]);
  });

  it("hears Escape in the other window", async () => {
    const { page, own } = await setup();
    await lift(bar("b"), there(600, 450));
    await escape(own);
    expect([zone(page), document.body.classList.contains("dragging-item")]).toEqual([null, false]);
  });

  it("ends the drag when the tab is taken away, and when the button is up without a release", async () => {
    const { app, backend, page, calls } = await setup();
    await lift(bar("b"), there(600, 450));
    app.apply(await backend.tabsClose(["b"]));
    await frame();
    expect([zone(page), document.body.classList.contains("dragging-item")]).toEqual([null, false]);
    await release(window, there(600, 450));

    await lift(bar("a"), there(600, 450));
    pointer(window, "pointermove", there(600, 450), { buttons: 0 });
    await frame();
    expect([zone(page), document.body.classList.contains("dragging-item")]).toEqual([null, false]);
    expect(calls("paneSplit")).toEqual([]);
  });

  it("says nothing would happen over what takes no tab", async () => {
    const { page } = await setup();
    // Below its panes, as on its frame.
    await lift(bar("b"), there(400, 700));
    expect([zone(page), note(), document.body.dataset.drag]).toEqual([null, null, "none"]);
  });

  it("asks at most once a frame, one question at a time, and drops an old answer", async () => {
    const { page, backend, calls } = await setup();
    const answers: (() => void)[] = [];
    backend.under = (from, x, y) => new Promise((done) => answers.push(() => done(PLACED(from, x, y))));
    await lift(bar("b"), there(600, 450));
    for (const x of [500, 510, 520]) pointer(window, "pointermove", there(x, 450));
    await frame();
    expect(calls("windowAt")).toHaveLength(1);
    // Home before the answer: it is of no use any more.
    await move(window, { x: 600, y: 300 });
    answers.shift()!();
    await frame();
    expect([zone(page), note()]).toEqual([null, null]);
    await move(window, there(200, 450));
    pointer(window, "pointermove", there(600, 450));
    await frame();
    answers.shift()!();
    await frame();
    answers.shift()!();
    await frame();
    expect(calls("windowAt")).toHaveLength(3);
    expect(zone(page)![0]).toBeGreaterThan(400);
  });

  it("moves the window of a tab that is alone in it", async () => {
    const { page, own, backend, calls, app } = await setup();
    app.apply(await backend.tabToMain("y"));
    await flush();
    await lift(bar("x", page), { x: 1500, y: 300 });
    expect(note(page)).toBe("Move window");
    await release(own, { x: 1500, y: 300 });
    expect(calls("tabDropOutside")[0].slice(0, 3)).toEqual(["tabDropOutside", "x", "w"]);
  });

  it("brings a tab home to its own project, which comes up", async () => {
    const { page, own, calls, shown } = await setup({ project: "q" });
    const back = { x: -THERE + 600, y: 300 };
    await lift(bar("x", page), back);
    // No pane of the other project is offered: the whole area is.
    expect(zone(document)).toEqual([0, 0, 801, 626]);
    await release(own, back);
    expect(calls("tabToMain")).toEqual([["tabToMain", "x"]]);
    expect([shown().activeProjectId, shown().projects[0].activeTabId]).toEqual(["p", "x"]);
    expect(zone(document)).toBeNull();
  });

  it("takes files dropped on it by the events of its own label", async () => {
    const { backend, page, calls, elements } = await setup();
    backend.kinds = { [DROPPED]: "file" };
    const at = { paths: [DROPPED], x: 600, y: 200 };
    backend.emitFileDrag({ type: "enter", ...at }, "w");
    await flush();
    expect([page.querySelector(".drop-target")?.textContent?.trim(), document.querySelector(".drop-target")]).toEqual([
      "Insert path",
      null,
    ]);
    backend.emitFileDrag({ type: "drop", ...at }, "w");
    await flush();
    expect(page.querySelector(".drop-target")).toBeNull();
    expect(elements.y.ownerDocument).toBe(page);
    expect(calls("paneSplit", "panePlace")).toEqual([]);
  });

  it("drags a file of a secondary window out of that window", async () => {
    const { page, own, calls, app } = await setup();
    await app.moveToWindow(F, "w");
    await flush();
    await lift(bar(F, page), DESKTOP);
    await release(own, DESKTOP);
    expect(calls("dragOut")).toEqual([["dragOut", [ONE], "w"]]);
  });

  it("opens no window over one that is still opening, or when it cannot be told what is there", async () => {
    const { app, backend, stage, page, calls } = await setup();
    app.removeStage(stage);
    await lift(bar("b"), there(600, 450));
    expect([note(), zone(page), document.body.dataset.drag]).toEqual([null, null, "none"]);
    await release(window, there(600, 450));
    backend.under = () => Promise.reject(new Error("the window is gone"));
    await lift(bar("b"), DESKTOP);
    await release(window, DESKTOP);
    expect(calls("windowAt").length).toBeGreaterThan(1);
    expect(calls("tabDropOutside", "tabToWindow", "paneSplit")).toEqual([]);
  });

  it("changes nothing with a release while a question is open", async () => {
    const { app, backend, calls } = await setup();
    await lift(bar("b"), DESKTOP);
    expect(note()).toBe("New window");
    backend.busy = { b: ["node.exe"] };
    await app.closeTab("b");
    await release(window, DESKTOP);
    expect(get(app.state).dialog).toBeTruthy();
    expect(calls("tabDropOutside")).toEqual([]);
  });

  it("refuses files only in the window that has the box of files", async () => {
    const { app, backend, page } = await setup();
    backend.kinds = { [DROPPED]: "file" };
    expect(app.openQuickOpen(app.main)).toBe(true);
    const over = async (window?: string) => {
      backend.emitFileDrag({ type: "enter", paths: [DROPPED], x: 600, y: 200 }, window);
      await flush();
      const shown = (window ? page : document).querySelector(".drop-target")?.textContent?.trim() ?? null;
      backend.emitFileDrag({ type: "leave" }, window);
      await flush();
      return shown;
    };
    expect([await over("w"), await over()]).toEqual(["Insert path", null]);
  });

  it("is offered in the menu of a tab by the title of its active tab", async () => {
    const { calls, shown } = await setup();
    bar("b").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    await flush();
    const item = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((e) =>
      e.textContent!.includes("Move to Shell 3"),
    )!;
    item.click();
    await flush();
    expect(calls("tabToWindow")).toEqual([["tabToWindow", "b", { window: "w" }]]);
    expect(shown().windows[0].activeTabId).toBe("b");
  });
});

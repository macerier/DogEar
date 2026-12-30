// Tabs and headers dragged onto the panes, and files dropped on a pane, with the real components.
import { flushSync, mount, tick, unmount } from "svelte";
import { get } from "svelte/store";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Tab } from "../lib/contract";
import type { PaneNode, Panes } from "../lib/panes/tree";
import { AppController } from "../lib/state/controller";
import { FakeBackend, makeFileTab, makeGroup, makeProject, makeTab } from "../lib/testing/fakeBackend";
import { FakeFiles } from "../lib/testing/fakeFiles";
import { FakeView } from "../lib/testing/fakeView";
import FileDrop from "./FileDrop.svelte";
import TabBar from "./TabBar.svelte";
import TerminalArea from "./TerminalArea.svelte";
import Tree from "./Tree.svelte";

const F = "00000000-0000-4000-8000-00000000000f";
const ONE = "C:\\work\\one.txt";
const DROPPED = "C:\\other\\dropped.txt";
const row = (...tabs: string[]): PaneNode => ({
  split: "row",
  children: tabs.map((tab) => ({ tab })),
  sizes: tabs.map(() => 1 / tabs.length),
});

// The tree at the left, the bar over an area of 801 by 626.
const BOXES: Record<string, DOMRect> = {
  area: new DOMRect(200, 32, 801, 626),
  bar: new DOMRect(200, 0, 801, 32),
  tree: new DOMRect(0, 0, 200, 300),
};
const LEFT = { x: 210, y: 350 };
const RIGHT = { x: 990, y: 350 };
const MIDDLE = { x: 800, y: 350 };

const flush = async () => {
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
  await tick();
  flushSync();
};
beforeAll(() => {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Element.prototype.scrollIntoView = () => {};
});
beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const real = Element.prototype.getBoundingClientRect;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const found = Object.keys(BOXES).find((name) => this.classList.contains(name));
    if (found) return BOXES[found];
    if (!this.classList.contains("drop-pane")) return real.call(this);
    // Where its style puts it in the area.
    const { left, top, width, height } = (this as HTMLElement).style;
    const [x, y, w, h] = [left, top, width, height].map((v) => parseFloat(v));
    return new DOMRect(BOXES.area.x + x, BOXES.area.y + y, w, h);
  });
});
let mounted: Record<string, unknown>[] = [];
afterEach(async () => {
  for (const component of mounted.splice(0)) await unmount(component);
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function show(tabs: Tab[], panes: Panes, extra: Partial<Project> = {}, others: Project[] = []) {
  const project = makeProject("p", tabs, { panes, ...extra });
  const backend = new FakeBackend([project, ...others]);
  const views: Record<string, FakeView> = {};
  const app = new AppController(
    backend,
    (id, events, size) => {
      const view = (views[id] = new FakeView(events, size));
      const element = document.createElement("div");
      element.className = "terminal";
      element.dataset.tab = id;
      document.querySelector(".host")!.append(element);
      return view;
    },
    new FakeFiles({ [ONE]: "one\n", [DROPPED]: "dropped\n" }),
  );
  const props = { app };
  for (const component of [TabBar, Tree, TerminalArea, FileDrop]) {
    mounted.push(mount(component, { target: document.body, props }));
  }
  await app.boot();
  for (const other of [project, ...others]) app.setProjectOpen(other.id, true);
  await flush();
  const shown = () => get(app.state).snapshot!.projects[0];
  return { app, backend, views, shown };
}

const bar = (tab: string) => document.querySelector(`.bar [data-row="tab:${tab}"] .title`)!;
const inTree = (tab: string) => document.querySelector(`.tree [data-row="tab:${tab}"] button`)!;
const header = (tab: string) => document.querySelector(`[data-pane-header="${tab}"] .title`)!;
const zone = () => {
  const style = document.querySelector<HTMLElement>(".zone")?.style;
  return style && [style.left, style.top, style.width, style.height].map((v) => parseInt(v));
};
const pointer = (target: EventTarget, type: string, at: { x: number; y: number }, ctrlKey = false) =>
  target.dispatchEvent(
    new MouseEvent(type, { bubbles: true, button: 0, clientX: at.x, clientY: at.y, ctrlKey }),
  );
const key = (name: string) =>
  window.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
function lift(from: Element, to: { x: number; y: number }, ctrl = false) {
  pointer(from, "pointerdown", { x: 300, y: 10 }, ctrl);
  pointer(window, "pointermove", to, ctrl);
  flushSync();
}
async function drag(from: Element, to: { x: number; y: number }) {
  lift(from, to);
  pointer(window, "pointerup", to);
  // As the browser does right after a release.
  from.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  await flush();
}
const CHANGES = ["paneSplit", "panePlace", "tabActivate", "tabMove", "dragOut"];
const changes = (backend: FakeBackend) => backend.calls.filter(([name]) => CHANGES.includes(name));

describe.each([
  ["the bar", bar],
  ["the tree", inTree],
])("a tab from %s", (_name, from) => {
  it("splits a single pane on a side, the active tab too", async () => {
    const { backend, shown, app } = await show([makeTab("a"), makeTab("b")], null);
    lift(from("a"), RIGHT);
    expect(zone()).toEqual([401, 0, 400, 626]);
    pointer(window, "pointerup", RIGHT);
    await flush();
    expect(zone()).toBeUndefined();
    expect(changes(backend)).toEqual([["paneSplit", "a", "right", "a"]]);
    expect(shown()).toMatchObject({ activeTabId: "a", panes: row("b", "a") });
    expect(app.terminals!.visibleId).toBe("a");
  });

  it("is placed by the centre of a pane, and the release is not a click", async () => {
    const { backend, shown } = await show([makeTab("a"), makeTab("b"), makeTab("c")], row("a", "b"));
    await drag(from("c"), MIDDLE);
    expect(changes(backend)).toEqual([["panePlace", "b", "c"]]);
    expect(shown()).toMatchObject({ activeTabId: "c", panes: row("a", "c") });
  });
});

describe("a drag over the panes", () => {
  const three = () => show([makeTab("a"), makeTab("b"), makeTab("c")], row("a", "b"));

  it("reaches the top of a pane past the slack of the bar", async () => {
    const { backend } = await show([makeTab("a"), makeTab("b")], null);
    // 40 pixels under the bar a release still reorders, as with no panes at all.
    await drag(bar("a"), { x: 600, y: 72 });
    expect(changes(backend).filter(([name]) => name === "paneSplit")).toEqual([]);
    await drag(bar("a"), { x: 600, y: 73 });
    expect(changes(backend)).toContainEqual(["paneSplit", "a", "up", "a"]);
  });

  it("keeps less of that slack over a low pane, so that its top can be reached", async () => {
    const { backend, app } = await show([makeTab("a"), makeTab("b")], null);
    app.setArea({ width: 801, height: 256 });
    await drag(bar("a"), { x: 600, y: 64 });
    expect(changes(backend).filter(([name]) => name === "paneSplit")).toEqual([]);
    await drag(bar("a"), { x: 600, y: 65 });
    expect(changes(backend)).toContainEqual(["paneSplit", "a", "up", "a"]);
  });

  it("changes nothing after Escape", async () => {
    const { backend } = await three();
    lift(bar("c"), MIDDLE);
    expect(zone()).toBeDefined();
    key("Escape");
    flushSync();
    expect(zone()).toBeUndefined();
    pointer(window, "pointerup", MIDDLE);
    await flush();
    expect(changes(backend)).toEqual([]);
  });

  it("of a group has no zone", async () => {
    const tabs = [makeTab("a"), makeTab("b"), makeTab("c", { groupId: "g" })];
    const { backend } = await show(tabs, row("a", "b"), { groups: [makeGroup("g")] });
    lift(document.querySelector(".bar .label button")!, MIDDLE);
    expect(zone()).toBeUndefined();
    pointer(window, "pointerup", MIDDLE);
    await flush();
    expect(changes(backend)).toEqual([]);
  });

  it("of a tab of another project has none either", async () => {
    const other = makeProject("q", [makeTab("x")]);
    const { backend } = await show([makeTab("a"), makeTab("b")], null, {}, [other]);
    lift(inTree("x"), MIDDLE);
    expect(zone()).toBeUndefined();
    pointer(window, "pointerup", MIDDLE);
    await flush();
    expect(changes(backend)).toEqual([]);
  });

  it("of a header changes the places of two panes, and splits nothing over its own", async () => {
    const { backend, shown, app } = await three();
    await drag(header("a"), { x: 210, y: 350 });
    expect(changes(backend)).toEqual([]);
    await drag(header("a"), MIDDLE);
    expect(changes(backend)).toEqual([["panePlace", "b", "a"]]);
    expect(shown().panes).toEqual(row("b", "a"));
    expect(app.terminals!.visibleId).toBe("a");
  });

  it("of a header out of the window does nothing", async () => {
    const { backend } = await three();
    lift(header("a"), { x: 600, y: 900 });
    expect(zone()).toBeUndefined();
    pointer(window, "pointerup", { x: 600, y: 900 });
    await flush();
    expect(changes(backend)).toEqual([]);
  });

  it("offers only the centre of a maximised pane", async () => {
    const { backend, app } = await three();
    app.toggleMaximised("a");
    await flush();
    lift(bar("c"), MIDDLE);
    expect(zone()).toEqual([0, 0, 801, 626]);
    pointer(window, "pointerup", LEFT);
    await flush();
    expect(changes(backend)).toEqual([["panePlace", "a", "c"]]);
  });
});

describe("a tab and the edge of the window", () => {
  const tabs = () => [makeTab("a"), makeFileTab(F, ONE)];

  it("shows a file over the panes, without taking it out", async () => {
    const { backend } = await show(tabs(), null);
    await drag(bar(F), MIDDLE);
    expect(changes(backend)).toEqual([["panePlace", "a", F]]);
  });

  it("takes a file out when Ctrl is pressed, also in the middle of the drag", async () => {
    const { backend } = await show(tabs(), null);
    lift(bar(F), RIGHT);
    expect(zone()).toBeDefined();
    key("Control");
    await flush();
    expect(zone()).toBeUndefined();
    expect(changes(backend)).toEqual([["dragOut", [ONE]]]);
  });

  it("takes a file out from the tree with Ctrl held from the start", async () => {
    const { backend } = await show(tabs(), null);
    lift(inTree(F), MIDDLE, true);
    await flush();
    expect(changes(backend)).toEqual([["dragOut", [ONE]]]);
  });

  it("takes a file out when it leaves the window at once", async () => {
    const { backend } = await show(tabs(), null);
    lift(bar(F), { x: 1500, y: 350 });
    await flush();
    expect(changes(backend)).toEqual([["dragOut", [ONE]]]);
  });

  it("leaves a terminal where it is", async () => {
    const { backend } = await show(tabs(), null);
    lift(bar("a"), { x: -20, y: 350 }, true);
    pointer(window, "pointerup", { x: -20, y: 350 });
    await flush();
    expect(changes(backend)).toEqual([]);
  });
});

describe("files dropped on panes", () => {
  async function over(app: Awaited<ReturnType<typeof show>>, x: number, y: number) {
    app.backend.kinds[DROPPED] = "file";
    app.backend.emitFileDrag({ type: "enter", paths: [DROPPED], x, y });
    await flush();
    const outline = document.querySelector<HTMLElement>(".drop-target")!;
    const seen = [outline.textContent!.trim(), outline.style.left, outline.style.width];
    app.backend.emitFileDrag({ type: "drop", paths: [DROPPED], x, y });
    await flush();
    return seen;
  }

  it("insert the path in the terminal under the pointer and give it the focus", async () => {
    const shownApp = await show([makeTab("a"), makeTab("b")], row("a", "b"));
    expect(await over(shownApp, MIDDLE.x, MIDDLE.y)).toEqual(["Insert path", "601px", "400px"]);
    expect(shownApp.views.b.pasted).toEqual([DROPPED]);
    expect(shownApp.views.a.pasted).toEqual([]);
    expect(shownApp.shown().activeTabId).toBe("b");
  });

  it("open in the pane whose header they are on", async () => {
    const shownApp = await show([makeTab("a"), makeTab("b")], row("a", "b"));
    expect((await over(shownApp, MIDDLE.x, 40))[0]).toBe("Open");
    const { activeTabId, panes, tabs } = shownApp.shown();
    expect(tabs.find((t) => t.id === activeTabId)!.file!.path).toBe(DROPPED);
    expect(panes).toEqual(row("a", activeTabId!));
  });

  it("open in the pane of the editor they are on", async () => {
    const shownApp = await show([makeTab("a"), makeFileTab(F, ONE)], row("a", F));
    expect((await over(shownApp, MIDDLE.x, MIDDLE.y))[0]).toBe("Open");
    const { activeTabId, panes } = shownApp.shown();
    expect(panes).toEqual(row("a", activeTabId!));
    expect(activeTabId).not.toBe(F);
  });

  it("outline the whole area with one pane", async () => {
    const shownApp = await show([makeTab("a")], null);
    expect(await over(shownApp, MIDDLE.x, MIDDLE.y)).toEqual(["Insert path", "200px", "801px"]);
    expect(shownApp.views.a.pasted).toEqual([DROPPED]);
  });
});

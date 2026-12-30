// The area with several panes: a terminal or an editor in each, and what a press in them does.
import { EditorView } from "@codemirror/view";
import { flushSync, mount, tick, unmount } from "svelte";
import { get } from "svelte/store";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Tab } from "../lib/contract";
import type { Panes, PaneNode } from "../lib/panes/tree";
import { AppController } from "../lib/state/controller";
import { FakeBackend, makeFileTab, makeProject, makeTab } from "../lib/testing/fakeBackend";
import { FakeFiles } from "../lib/testing/fakeFiles";
import { FakeView } from "../lib/testing/fakeView";
import MainArea from "./MainArea.svelte";

const F = "00000000-0000-4000-8000-00000000000f";
const G = "00000000-0000-4000-8000-000000000001";
const ONE = "C:\\work\\one.txt";
const TWO = "C:\\work\\two.txt";
const row = (...tabs: string[]): PaneNode => ({
  split: "row",
  children: tabs.map((tab) => ({ tab })),
  sizes: tabs.map(() => 1 / tabs.length),
});

const flush = async () => {
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
  await tick();
  flushSync();
};
beforeAll(() => {
  // jsdom lays nothing out.
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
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
    return this.classList.contains("area") ? new DOMRect(100, 50, 1001, 626) : real.call(this);
  });
});
let mounted: Record<string, unknown> | undefined;
afterEach(async () => {
  if (mounted) await unmount(mounted);
  mounted = undefined;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function show(tabs: Tab[], panes: Panes, active = tabs[0].id, missing = false) {
  const backend = new FakeBackend([makeProject("p", tabs, { panes, activeTabId: active, missing })]);
  const files = new FakeFiles({ [ONE]: "one\n", [TWO]: "two\n" });
  const views: Record<string, FakeView> = {};
  const app = new AppController(
    backend,
    (id, events, size) => {
      const view = (views[id] = new FakeView(events, size));
      const element = document.createElement("div");
      element.className = "terminal";
      element.dataset.tab = id;
      const field = element.appendChild(document.createElement("textarea"));
      document.querySelector(".host")!.append(element);
      view.focus = () => field.focus();
      return view;
    },
    files,
  );
  mounted = mount(MainArea, { target: document.body, props: { app } });
  await app.boot();
  await flush();
  const shown = () => get(app.state).snapshot!.projects[0];
  return { app, backend, files, views, shown };
}

const editing = (tab: string) => document.querySelector<HTMLElement>(`.editing[data-tab="${tab}"]`);
const field = (tab: string) => document.querySelector<HTMLElement>(`.terminal[data-tab="${tab}"] textarea`)!;
const text = (tab: string) => {
  const editor = editing(tab)?.querySelector<HTMLElement>(".cm-editor");
  return editor ? EditorView.findFromDOM(editor)!.state.doc.toString() : null;
};
const box = ({ style }: HTMLElement) => [style.left, style.top, style.width, style.height];
/** At a point of the area. */
const press = (x: number, y: number, target: Element = document.querySelector(".host")!) =>
  target.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: x + 100, clientY: y + 50 }));
const activations = (backend: FakeBackend) => backend.calls.filter(([n]) => n === "tabActivate").map(([, id]) => id);

describe("one pane", () => {
  it("has no header, and a press or the focus sends nothing", async () => {
    const { backend, views } = await show([makeTab("a"), makeTab("b")], null);
    expect(document.querySelector(".frames")).toBeNull();
    expect(views.a.placed).toEqual({ x: 8, y: 6, width: 993, height: 620 });
    const before = backend.calls.length;
    press(500, 300);
    field("a").focus();
    await flush();
    expect(backend.calls).toHaveLength(before);
  });

  it("keeps one editor, out of sight behind a terminal and then for the next file", async () => {
    const { app } = await show([makeFileTab(F, ONE), makeTab("a"), makeFileTab(G, TWO)], null);
    await vi.waitFor(() => expect(text(F)).toContain("one"), { timeout: 5000 });
    expect(box(editing(F)!)).toEqual(["0px", "0px", "1001px", "626px"]);
    const editor = editing(F)!;
    await app.activateTab("a");
    await flush();
    expect(editor.isConnected && editor.classList.contains("off") && editor.inert).toBe(true);
    await app.activateTab(G);
    await vi.waitFor(() => expect(text(G)).toContain("two"));
    expect(document.querySelectorAll(".editing")).toHaveLength(1);
    expect(editing(G)).toBe(editor);
    expect(editor.classList.contains("off")).toBe(false);
  });
});

describe("two terminals", () => {
  const start = () => show([makeTab("a"), makeTab("b"), makeTab("c")], row("a", "b"));

  it("are both shown under headers that say what the tab bar says", async () => {
    const { views, app } = await start();
    expect([views.a.placed, views.b.placed]).toEqual([
      { x: 8, y: 32, width: 492, height: 594 },
      { x: 509, y: 32, width: 492, height: 594 },
    ]);
    const headers = [...document.querySelectorAll<HTMLElement>("[data-pane-header]")];
    expect(headers.map((h) => h.querySelector(".text")!.textContent)).toEqual(["Shell 1", "Shell 2"]);
    expect(headers[0].querySelector(".title")!.getAttribute("title")).toMatch(/^Shell 1 \(.+\)\. Profile: Shell$/);
    app.terminals!.get("b")!.stop("x");
    await flush();
    expect(headers.map((h) => h.classList.contains("focused"))).toEqual([true, false]);
  });

  it("take the focus from a press anywhere in the pane, margins included", async () => {
    const { app, backend } = await start();
    press(502, 28);
    expect(app.terminals!.visibleId).toBe("b");
    // On the header of the other one: not a press in its content.
    press(20, 10, document.querySelector("[data-pane-header='a']")!);
    expect(app.terminals!.visibleId).toBe("b");
    await flush();
    expect(activations(backend)).toEqual(["b"]);
    expect(document.querySelector(".focused")!.getAttribute("data-pane-header")).toBe("b");
  });

  it("take the focus when the keyboard arrives in them", async () => {
    const { app, backend } = await start();
    field("b").focus();
    expect(app.terminals!.visibleId).toBe("b");
    await flush();
    expect(document.activeElement).toBe(field("b"));
    expect(activations(backend)).toEqual(["b"]);
  });

  it("follow the keyboard into a header, which keeps it", async () => {
    const { app, backend } = await start();
    const title = document.querySelector<HTMLElement>("[data-pane-header='b'] .title")!;
    title.focus();
    expect(app.terminals!.visibleId).toBe("b");
    await flush();
    expect(activations(backend)).toEqual(["b"]);
    expect(document.activeElement).toBe(title);
  });

  it("do not move to a pane whose button is pressed", async () => {
    await start();
    for (const name of [".maximise", ".close"]) {
      const event = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
      document.querySelector(`[data-pane-header='b'] ${name}`)!.dispatchEvent(event);
      expect(event.defaultPrevented, name).toBe(true);
    }
  });

  it("are driven by the header: focus, maximise, close", async () => {
    const { app, views, shown } = await start();
    const button = (tab: string, name: string) =>
      document.querySelector<HTMLElement>(`[data-pane-header='${tab}'] ${name}`)!;
    button("b", ".title").click();
    await flush();
    expect(shown().activeTabId).toBe("b");
    expect(document.activeElement).toBe(field("b"));
    button("b", ".maximise").click();
    await flush();
    expect(views.b.placed).toEqual({ x: 8, y: 32, width: 993, height: 594 });
    expect(views.a.visible).toBe(false);
    button("b", ".maximise").click();
    await flush();
    expect(views.a.visible).toBe(true);
    button("b", ".close").click();
    await flush();
    expect(shown()).toMatchObject({ panes: null, activeTabId: "a" });
    expect(app.terminals!.visibleIds()).toEqual(["a"]);
  });

  it("follow a separator, and go back when the sizes cannot be stored", async () => {
    const { views, backend } = await start();
    const separator = () => document.querySelector<HTMLElement>("[role=separator]")!;
    const key = (name: string) =>
      separator().dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
    key("ArrowRight");
    await flush();
    expect(views.a.placed!.width).toBe(508);
    backend.failing.add("panesResize");
    key("ArrowRight");
    expect(views.a.placed!.width).toBe(524);
    await flush();
    expect(views.a.placed!.width).toBe(508);
    expect(separator().style.left).toBe("512px");
  });

  it("lie still under the Sessions view", async () => {
    const { app, backend } = await start();
    app.showSessions();
    await flush();
    press(700, 300, document.querySelector(".sessions")!);
    await flush();
    expect(activations(backend)).toEqual([]);
    expect(document.querySelector<HTMLElement>(".frames")!.parentElement!.inert).toBe(true);
  });

  it("each say that the folder is gone", async () => {
    await show([makeTab("a"), makeTab("b")], row("a", "b"), "a", true);
    const empty = [...document.querySelectorAll<HTMLElement>(".empty")];
    expect(empty.map((e) => e.style.left)).toEqual(["0px", "501px"]);
    expect(empty[1].textContent).toContain("was not found");
  });
});

describe("a terminal and a file", () => {
  const start = async (active = "a") => {
    const all = await show([makeTab("a"), makeFileTab(F, ONE), makeFileTab(G, TWO)], row("a", F), active);
    await vi.waitFor(() => expect(text(F)).toContain("one"), { timeout: 5000 });
    return all;
  };

  it("are both there, the editor in the rectangle of its pane", async () => {
    const { views, app } = await start();
    expect(box(editing(F)!)).toEqual(["501px", "26px", "500px", "600px"]);
    expect(editing(F)!.inert).toBe(false);
    expect(views.a.visible).toBe(true);
    expect(get(app.workspace.state).active).toBeNull();
    // Loading late, it left the keyboard where it was.
    expect(document.activeElement).toBe(field("a"));
  });

  it("take the keyboard from each other", async () => {
    const { app } = await start();
    await app.activateTab(F);
    await flush();
    expect(editing(F)!.contains(document.activeElement)).toBe(true);
    await app.activateTab("a");
    await flush();
    expect(document.activeElement).toBe(field("a"));
  });

  it("does not leave the keyboard to the terminal while a file is still loading", async () => {
    const { app, files } = await start();
    files.fileOpen = () => new Promise(() => {});
    await app.activateTab(G);
    await flush();
    expect(document.activeElement).not.toBe(field("a"));
  });
});

describe("two files", () => {
  const start = async () => {
    const all = await show([makeFileTab(F, ONE), makeFileTab(G, TWO), makeTab("a")], row(F, G), F);
    await vi.waitFor(() => expect([text(F), text(G)].join()).toMatch(/one\s,two/), { timeout: 5000 });
    return all;
  };

  it("have an editor each, kept through every change of the panes", async () => {
    const { app } = await start();
    const [one, two] = [editing(F)!, editing(G)!];
    await app.placeTab(F, G);
    await flush();
    expect(box(two)).toEqual(["0px", "26px", "500px", "600px"]);
    await app.splitPane(G, "down", "a");
    app.toggleMaximised(G);
    await flush();
    expect([one.classList.contains("off"), two.classList.contains("off")]).toEqual([true, false]);
    expect(box(one)).toEqual(["501px", "26px", "500px", "600px"]);
    app.toggleMaximised();
    await flush();
    expect([editing(F), editing(G)]).toEqual([one, two]);
    expect([text(F), text(G)]).toEqual(["one\n", "two\n"]);
  });

  it("save and focus the one that is active", async () => {
    const { app } = await start();
    expect(get(app.workspace.state).active).toBe(F);
    press(700, 300, editing(G)!);
    expect(get(app.workspace.state).active).toBe(G);
    await flush();
    app.focusContent();
    expect(editing(G)!.contains(document.activeElement)).toBe(true);
    const view = EditorView.findFromDOM(editing(G)!.querySelector<HTMLElement>(".cm-editor")!)!;
    view.dispatch({ changes: { from: 0, insert: "new " }, userEvent: "input.type" });
    expect(app.workspace.dirtyFiles().map((f) => f.tabId)).toEqual([G]);
  });

  it("leave the keyboard where it is when a line of the other one is shown", async () => {
    const { app } = await start();
    app.focusContent();
    app.workspace.open(TWO, { line: 1 });
    await flush();
    expect(editing(F)!.contains(document.activeElement)).toBe(true);
  });

  it("does not mistake the search field of the other one for typing", async () => {
    const { app } = await start();
    const search = editing(F)!.appendChild(document.createElement("input"));
    search.focus();
    await app.activateTab(G);
    await flush();
    expect(editing(G)!.contains(document.activeElement)).toBe(true);
  });
});

describe("the scroll of a file whose editor is taken down", () => {
  const long = Array.from({ length: 400 }, (_, i) => `line ${i + 1}`).join("\n");
  beforeEach(() => {
    // As browsers do: nothing that is out of the page is scrolled anywhere.
    const scrolls = new WeakMap<Element, number>();
    vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(function (this: Element) {
      return this.isConnected ? (scrolls.get(this) ?? 0) : 0;
    });
    vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(function (this: Element, top: number) {
      scrolls.set(this, top);
    });
  });

  const frame = () => new Promise((r) => setTimeout(r, 60));
  const scroller = (tab: string) => editing(tab)!.querySelector<HTMLElement>(".cm-scroller")!;
  async function scroll(tab: string, top: number) {
    scroller(tab).scrollTop = top;
    scroller(tab).dispatchEvent(new Event("scroll"));
    await frame();
  }

  async function start() {
    const tabs = [makeFileTab(F, ONE), makeFileTab(G, TWO), makeTab("a")];
    const backend = new FakeBackend([
      makeProject("p", tabs, { panes: row(F, G), activeTabId: F }),
      makeProject("q", [makeTab("x")], {}),
    ]);
    const app = new AppController(
      backend,
      (_, events, size) => new FakeView(events, size),
      new FakeFiles({ [ONE]: long, [TWO]: long }),
    );
    mounted = mount(MainArea, { target: document.body, props: { app } });
    await app.boot();
    await flush();
    await vi.waitFor(() => expect(text(F) && text(G)).toContain("line 400"), { timeout: 5000 });
    await frame();
    const top = (tab: string) => app.workspace.viewState(tab)!.topLine;
    const away = async () => {
      await app.activateProject("q");
      await flush();
    };
    return { app, top, away };
  }

  it("is kept when both files leave the screen at once", async () => {
    const { top, away } = await start();
    await scroll(F, 2500);
    await scroll(G, 2500);
    const before = [top(F), top(G)];
    expect(Math.min(...before)).toBeGreaterThan(50);
    await away();
    expect(document.querySelectorAll(".editing")).toHaveLength(1);
    expect([top(F), top(G)]).toEqual(before);
  });

  it("is kept for one that was behind a maximised pane while the window changed size", async () => {
    const { app, top, away } = await start();
    await scroll(F, 2500);
    await scroll(G, 1500);
    const before = [top(F), top(G)];
    app.toggleMaximised(G);
    app.setArea({ width: 700, height: 500 });
    await flush();
    await away();
    expect([top(F), top(G)]).toEqual(before);
  });

  it("is not lost when the editor goes before it has scrolled there", async () => {
    const { app, top, away } = await start();
    await scroll(F, 2500);
    await scroll(G, 2500);
    const before = [top(F), top(G)];
    await away();
    await app.activateProject("p");
    flushSync();
    await vi.waitFor(() => expect(text(F) && text(G)).toContain("line 400"));
    await away();
    expect([top(F), top(G)]).toEqual(before);
  });
});

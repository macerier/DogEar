// The panes as the controller drives them: what is on screen, where, in what order, and who has
// the keyboard.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import type { Project, Snapshot } from "../contract";
import type { Panes, PaneNode } from "../panes/tree";
import { FakeBackend, makeFileTab, makeProject, makeSettings, makeTab } from "../testing/fakeBackend";
import { FakeFiles } from "../testing/fakeFiles";
import { FakeView } from "../testing/fakeView";
import { AppController } from "./controller";

const flush = async () => {
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
};
const row = (...tabs: string[]): PaneNode => ({
  split: "row",
  children: tabs.map((tab) => ({ tab })),
  sizes: tabs.map(() => 1 / tabs.length),
});
const FILE = "C:\\work\\one.txt";
const OTHER = "C:\\work\\two.txt";
// Drafts are kept by UUID.
const F = "00000000-0000-4000-8000-00000000000f";
const G = "00000000-0000-4000-8000-000000000001";

let log: string[] = [];
beforeEach(() => (log = []));
afterEach(() => vi.useRealTimers());

/** 1001 by 626: two panes of 500 by 600 under their headers. */
async function setup(projects: Project[], options: { size?: boolean; ready?: Promise<boolean> } = {}) {
  const backend = new FakeBackend(projects);
  if (options.ready) backend.appReady = () => options.ready!;
  const views = new Map<string, FakeView>();
  const files = new FakeFiles({ [FILE]: "one\n", [OTHER]: "two\n" });
  const app = new AppController(
    backend,
    (id, events, size) => {
      const view = new FakeView(events, size);
      const place = view.place.bind(view);
      view.place = (box) => (log.push(`place ${id}`), place(box));
      views.set(id, view);
      return view;
    },
    files,
  );
  const start = backend.ptyStart.bind(backend);
  backend.ptyStart = (...args) => (log.push(`start ${args[0].tabId}`), start(...args));
  if (options.size !== false) app.setArea({ width: 1001, height: 626 });
  await app.boot();
  await flush();
  const state = () => get(app.state);
  const shown = () => state().snapshot!.projects.find((p) => p.id === state().snapshot!.activeProjectId)!;
  const sent = () => backend.calls.filter(([name]) => /^(tab|pane|project)/.test(name) && name !== "tabSeen");
  const rects = () => get(app.main.rects);
  const sizes = () => Object.fromEntries(backend.ptys.map((p) => [p.tabId, `${p.cols}x${p.rows}`]));
  return { app, backend, views, files, state, shown, sent, rects, sizes };
}

const tabs = (...ids: string[]) => ids.map((id) => makeTab(id));
const split = (panes: Panes, ids: string[], extra: Partial<Project> = {}) =>
  makeProject("p", tabs(...ids), { panes, ...extra });

/** Commands of one kind answer only when told, in any order. */
function hold(backend: FakeBackend, name: "tabActivate" | "panesResize" | "tabCreate" | "fileTabOpen" | "sessionOpen") {
  const waiting: { id: unknown; answer(): Promise<void>; fail(): Promise<void> }[] = [];
  const real = backend[name].bind(backend) as (...args: unknown[]) => Promise<Snapshot>;
  Object.assign(backend, {
    [name]: (...args: unknown[]) =>
      new Promise<Snapshot>((done, refused) => {
        waiting.push({
          id: args[0],
          answer: async () => (await real(...args).then(done, refused), flush()),
          fail: async () => (refused("refused"), flush()),
        });
      }),
  });
  return waiting;
}

describe("a project that is not split", () => {
  it("has its terminal in the whole area, inside the margin", async () => {
    const { views, rects, sizes } = await setup([split(null, ["a", "b"])]);
    expect(rects()).toEqual({ a: { x: 0, y: 0, width: 1001, height: 626 } });
    expect(views.get("a")!.placed).toEqual({ x: 8, y: 6, width: 993, height: 620 });
    expect(sizes()).toEqual({ a: "99x31", b: "99x31" });
  });

  it("sends nothing new when it is pressed or clicked", async () => {
    const { app, backend } = await setup([split(null, ["a", "b"])]);
    const before = backend.calls.length;
    app.focusPane("a");
    app.focusPane("b");
    app.toggleMaximised();
    await flush();
    expect(backend.calls).toHaveLength(before);
    await app.activateTab("b");
    expect(backend.calls.slice(before)).toEqual([["tabActivate", "b"]]);
  });

  it("keeps the fractions of a scaled window", async () => {
    const { app, views } = await setup([split(null, ["a"])]);
    app.setArea({ width: 800.4, height: 600.8 });
    expect(views.get("a")!.placed!.width).toBeCloseTo(792.4);
    expect(views.get("a")!.placed!.height).toBeCloseTo(594.8);
  });

  it("ignores a size of nothing, and shows the terminal before there is one", async () => {
    const { app, views } = await setup([split(null, ["a"])], { size: false });
    expect(views.get("a")!.visible).toBe(true);
    expect(views.get("a")!.placed).toBeNull();
    app.setArea({ width: 0, height: 0 });
    expect(views.get("a")!.placed).toBeNull();
    app.setArea({ width: 500, height: 400 });
    app.setArea({ width: 0, height: 0 });
    expect(views.get("a")!.placed).toMatchObject({ width: 492, height: 394 });
  });
});

describe("a new size of the window", () => {
  it.each([
    ["one pane", null, ["a"]],
    ["two panes", row("a", "b"), ["a", "b"]],
  ])("fits each terminal on screen once, with %s", async (_, panes, shownIds) => {
    const { app, views } = await setup([split(panes, ["a", "b"])]);
    const before = shownIds.map((id) => views.get(id)!.fits);
    app.setArea({ width: 1201, height: 726 });
    expect(shownIds.map((id) => views.get(id)!.fits)).toEqual(before.map((n) => n + 1));
  });
});

describe("a split project", () => {
  it("places every terminal in a pane before anything starts, and starts it at its size", async () => {
    const panes: PaneNode = { ...(row("a", "b") as object), sizes: [0.6, 0.4] } as PaneNode;
    const { views, sizes, backend } = await setup([split(panes, ["a", "b", "c"])]);
    expect([...views].filter(([, v]) => v.visible).map(([id]) => id)).toEqual(["a", "b"]);
    const firstStart = log.findIndex((l) => l.startsWith("start"));
    for (const id of ["a", "b"]) expect(log.indexOf(`place ${id}`)).toBeLessThan(firstStart);
    // The hidden one gets that of the pane it would take.
    expect(sizes()).toEqual({ a: "59x29", b: "39x29", c: "59x29" });
    expect(backend.calls.filter(([n]) => n === "ptyResize")).toEqual([]);
  });

  it("starts what is on screen first while the window has yet to take its size", async () => {
    let ready!: (coming: boolean) => void;
    const answered = new Promise<boolean>((r) => (ready = r));
    const { backend } = await setup([split(row("b", "c"), ["a", "b", "c"], { activeTabId: "c" })], {
      ready: answered,
    });
    expect(backend.ptys.map((p) => p.tabId).sort()).toEqual(["b", "c"]);
    ready(false);
    await flush();
    expect(backend.ptys.map((p) => p.tabId)).toHaveLength(3);
  });

  it("starts the tabs of another project at the sizes of their panes", async () => {
    const other = makeProject("q", tabs("x", "y"), { panes: null });
    const { app, sizes } = await setup([split(row("a", "b"), ["a", "b"]), other]);
    await app.activateProject("q");
    await flush();
    expect(sizes()).toMatchObject({ x: "99x31", y: "99x31" });
    await app.activateProject("p");
    expect(app.terminals!.visibleIds().sort()).toEqual(["a", "b"]);
  });

  it("splits, places and closes panes", async () => {
    const { app, shown, sent, sizes, views } = await setup([split(null, ["a", "b", "c"])]);
    await app.splitPane("a", "right", "b");
    expect(shown()).toMatchObject({ panes: row("a", "b"), activeTabId: "b" });
    expect(app.terminals!.visibleId).toBe("b");
    expect(views.get("a")!.cols).toBe(49);
    await app.placeTab("a", "c");
    expect(shown()).toMatchObject({ panes: row("c", "b"), activeTabId: "c" });
    expect(views.get("a")!.visible).toBe(false);
    await app.closePane("c");
    expect(shown()).toMatchObject({ panes: null, activeTabId: "b" });
    expect(views.get("b")!.cols).toBe(99);
    expect(sent().map(([n]) => n)).toEqual(["paneSplit", "panePlace", "paneClose"]);
    expect(Object.keys(sizes())).toHaveLength(3);
  });

  it("refuses a split without room before asking for it", async () => {
    const { app, sent } = await setup([split(null, ["a", "b"])]);
    app.setArea({ width: 440, height: 626 });
    expect(app.canSplit("a", "right")).toBe(false);
    expect(app.canSplit("a", "down")).toBe(true);
    await app.splitPane("a", "right");
    expect(sent()).toEqual([]);
  });

  it("opens a tab and a file where it is told", async () => {
    const { app, backend, shown } = await setup([split(row("a", "b"), ["a", "b"])]);
    await app.newTab(null, null, undefined, undefined, { split: { target: "b", side: "down" } });
    const made = shown().activeTabId!;
    expect(shown().panes).toMatchObject({ children: [{ tab: "a" }, { split: "column", children: [{ tab: "b" }, { tab: made }] }] });
    await app.openFile(FILE, {}, { pane: "a" });
    const file = shown().activeTabId!;
    expect(shown().panes).toMatchObject({ children: [{ tab: file }, {}] });
    expect(backend.calls.find(([n]) => n === "fileTabOpen")!.at(-1)).toEqual({ pane: "a" });
  });

  it("shows the next hidden tab in the pane of a closed one, then does without the pane", async () => {
    const { app, shown, rects } = await setup([split(row("a", "b"), ["a", "b", "c"])]);
    await app.closeTab("a");
    expect(shown()).toMatchObject({ panes: row("c", "b"), activeTabId: "c" });
    await app.closeTab("c");
    expect(shown()).toMatchObject({ panes: null, activeTabId: "b" });
    expect(Object.keys(rects())).toEqual(["b"]);
  });

  it("leaves the terminals of a missing folder unstarted, and starts them once it is back", async () => {
    const { app, backend } = await setup([split(row("a", "b"), ["a", "b"], { missing: true })]);
    expect(backend.ptys).toEqual([]);
    backend.snapshot.projects[0].missing = false;
    await app.activateProject("p");
    await flush();
    expect(backend.ptys.map((p) => `${p.tabId} ${p.cols}`).sort()).toEqual(["a 49", "b 49"]);
  });
});

describe("dragging a separator", () => {
  const two = () => setup([split(row("a", "b"), ["a", "b", "c"])]);

  it("is not undone by a snapshot in the middle of it", async () => {
    const { app, rects, backend, views } = await two();
    app.setResizing(true);
    app.dragPanes([], [0.7, 0.3]);
    const dragged = rects();
    expect(dragged.a.width).toBe(700);
    await app.renameTab("a", "other");
    app.focusPane("b");
    await flush();
    app.applyStatus({ tabId: "a", state: "working", attention: false, background: false, since: 0 });
    expect(rects()).toBe(dragged);
    expect(views.get("a")!.placed!.width).toBe(692);
    expect(backend.calls.some(([n]) => n === "ptyResize")).toBe(false);
  });

  it("keeps the dragged sizes over a resized window until they are stored", async () => {
    const { app, backend, rects, shown } = await two();
    const waiting = hold(backend, "panesResize");
    app.setResizing(true);
    app.dragPanes([], [0.7, 0.3]);
    const stored = app.resizePanes([], [0.7, 0.3]);
    app.setResizing(false);
    app.setArea({ width: 2001, height: 626 });
    expect(rects().a.width).toBe(1400);
    await waiting[0].answer();
    expect(await stored).toBe(true);
    expect(rects().a.width).toBe(1400);
    expect(shown().panes).toMatchObject({ sizes: [0.7, 0.3] });
  });

  it("tells each program one size at the end", async () => {
    const { app, backend } = await two();
    app.setResizing(true);
    for (const at of [0.55, 0.6, 0.65, 0.7]) app.dragPanes([], [at, 1 - at]);
    void app.resizePanes([], [0.7, 0.3]);
    app.setResizing(false);
    await flush();
    const told = backend.calls.filter(([n]) => n === "ptyResize").map(([, ref, cols]) => [(ref as { tabId: string }).tabId, cols]);
    expect(told.filter(([id]) => id === "a")).toEqual([["a", 69]]);
    expect(told.filter(([id]) => id === "b")).toEqual([["b", 29]]);
  });

  it("goes back to the stored sizes when storing fails", async () => {
    const { app, backend, rects, state } = await two();
    backend.failing.add("panesResize");
    expect(await app.resizePanes([], [0.7, 0.3])).toBe(false);
    expect(rects().a.width).toBe(500);
    expect(state().notices).toHaveLength(1);
    // Nothing is left behind for the next one.
    backend.failing.clear();
    expect(await app.resizePanes([], [0.6, 0.4])).toBe(true);
    expect(rects().a.width).toBe(600);
  });

  it("does not touch another tree that comes up under the pointer", async () => {
    const other = makeProject("q", tabs("x", "y"), { panes: row("x", "y") });
    const { app, rects, sent } = await setup([split(row("a", "b"), ["a", "b"]), other]);
    app.setResizing(true);
    app.dragPanes([], [0.7, 0.3]);
    await app.activateProject("q");
    app.dragPanes([], [0.8, 0.2]);
    expect(await app.resizePanes([], [0.8, 0.2])).toBe(false);
    app.setResizing(false);
    expect(rects().x.width).toBe(500);
    expect(sent().map(([n]) => n)).toEqual(["projectActivate"]);
  });
});

describe("the focus", () => {
  const three = () => setup([split(row("a", "b", "c"), ["a", "b", "c", "h"])]);

  it("moves on screen at the press, before the answer", async () => {
    const { app, backend, shown, views } = await three();
    const waiting = hold(backend, "tabActivate");
    const focused = views.get("b")!.focused;
    app.focusPane("b");
    expect(app.terminals!.visibleId).toBe("b");
    expect(shown().activeTabId).toBe("b");
    // The press itself moves the keyboard.
    await flush();
    expect(views.get("b")!.focused).toBe(focused);
    await waiting[0].answer();
    expect(shown().activeTabId).toBe("b");
    app.focusPane("b");
    expect(waiting).toHaveLength(1);
  });

  it("stays in the second of two panes pressed quickly", async () => {
    const { app, backend, shown } = await three();
    const waiting = hold(backend, "tabActivate");
    const seen: (string | null)[] = [];
    app.focusPane("b");
    app.focusPane("c");
    app.state.subscribe(() => seen.push(app.terminals!.visibleId));
    // The second is not under way until the first has been answered.
    expect(waiting.map((w) => w.id)).toEqual(["b"]);
    await waiting[0].answer();
    expect(waiting.map((w) => w.id)).toEqual(["b", "c"]);
    // Something else that changed meanwhile says b is active.
    await app.renameTab("a", "x");
    expect(app.terminals!.visibleId).toBe("c");
    await waiting[1].answer();
    expect(backend.snapshot.projects[0].activeTabId).toBe("c");
    expect(shown().activeTabId).toBe("c");
    expect(new Set(seen)).toEqual(new Set(["c"]));
  });

  it("is not moved by the answer of an earlier command that comes last", async () => {
    const { app, backend, shown } = await three();
    const late = await backend.tabRename("a", "late");
    app.focusPane("b");
    await flush();
    app.focusPane("c");
    await flush();
    app.apply(late);
    expect(shown().activeTabId).toBe("c");
    expect(app.terminals!.visibleId).toBe("c");
  });

  it("survives the failure of the first, and goes back when the last one fails", async () => {
    const { app, backend, shown, views, state } = await three();
    const waiting = hold(backend, "tabActivate");
    app.focusPane("b");
    app.focusPane("c");
    await waiting[0].fail();
    expect(app.terminals!.visibleId).toBe("c");
    const focused = views.get("a")!.focused;
    await waiting[1].fail();
    expect(shown().activeTabId).toBe("a");
    expect(app.terminals!.visibleId).toBe("a");
    expect(views.get("a")!.focused).toBeGreaterThan(focused);
    expect(state().notices.length).toBeGreaterThan(0);
    // The queue goes on.
    app.focusPane("b");
    await waiting[2].answer();
    expect(shown().activeTabId).toBe("b");
  });

  it("goes at once to a tab that is in a pane already when it is chosen elsewhere", async () => {
    const { app, backend, shown, views } = await three();
    const waiting = hold(backend, "tabActivate");
    void app.activateTab("c");
    expect(app.terminals!.visibleId).toBe("c");
    await flush();
    expect(views.get("c")!.focused).toBeGreaterThan(0);
    await waiting[0].answer();
    expect(shown()).toMatchObject({ activeTabId: "c", panes: row("a", "b", "c") });
  });

  it("puts a hidden tab into the pane it was asked for, whatever is pressed after", async () => {
    const { app, backend, shown } = await three();
    const waiting = hold(backend, "tabActivate");
    void app.activateTab("h");
    app.focusPane("b");
    await waiting[0].answer();
    expect(shown().panes).toEqual(row("h", "b", "c"));
    expect(shown().activeTabId).toBe("b");
    await waiting[1].answer();
    expect(shown()).toMatchObject({ panes: row("h", "b", "c"), activeTabId: "b" });
  });

  it("follows a pane whose tab was replaced while it waited", async () => {
    const { app, backend, shown } = await three();
    const waiting = hold(backend, "tabActivate");
    void app.activateTab("h");
    app.focusPane("b");
    // Back to the first pane, which is about to show `h`.
    app.focusPane("a");
    await waiting[0].answer();
    expect(shown().activeTabId).toBe("h");
    await waiting[1].answer();
    expect(waiting.map((w) => w.id)).toEqual(["h", "b", "h"]);
    await waiting[2].answer();
    expect(shown()).toMatchObject({ panes: row("h", "b", "c"), activeTabId: "h" });
  });

  it("leaves the pane to the hidden tab that is on its way there", async () => {
    const { app, backend, shown } = await three();
    const waiting = hold(backend, "tabActivate");
    void app.activateTab("h");
    app.focusPane("a");
    await waiting[0].answer();
    expect(waiting).toHaveLength(1);
    expect(shown().activeTabId).toBe("h");
  });

  it("comes before a new tab, which takes the pane that was pressed", async () => {
    const { app, backend, shown } = await three();
    const waiting = hold(backend, "tabActivate");
    app.focusPane("c");
    void app.newTab();
    await flush();
    expect(backend.calls.some(([n]) => n === "tabCreate")).toBe(false);
    await waiting[0].answer();
    await flush();
    const made = shown().activeTabId!;
    expect(shown().panes).toEqual(row("a", "b", made));
  });

  it("comes before a file, which takes the pane that was pressed", async () => {
    const { app, backend, shown } = await three();
    const waiting = hold(backend, "tabActivate");
    app.focusPane("c");
    void app.openFile(FILE);
    await flush();
    expect(backend.calls.some(([n]) => n === "fileTabOpen")).toBe(false);
    await waiting[0].answer();
    await flush();
    expect(shown().panes).toEqual(row("a", "b", shown().activeTabId!));
  });

  it("does not wait for a new tab that is slow, which keeps to the pane it was asked from", async () => {
    const { app, backend, shown, views, sizes } = await three();
    const waiting = hold(backend, "tabCreate");
    void app.newTab();
    app.focusPane("b");
    await flush();
    expect(shown().activeTabId).toBe("b");
    expect(backend.calls.at(-1)).toEqual(["tabActivate", "b"]);
    const focused = views.get("b")!.focused;
    const seen: (string | null)[] = [];
    app.state.subscribe(() => seen.push(app.terminals!.visibleId));
    await waiting[0].answer();
    const made = shown().tabs.find((t) => t.id.endsWith("-new"))!.id;
    expect(shown()).toMatchObject({ panes: row(made, "b", "c"), activeTabId: "b" });
    expect(backend.snapshot.projects[0]).toMatchObject({ panes: row(made, "b", "c"), activeTabId: "b" });
    expect(new Set(seen)).toEqual(new Set(["b"]));
    expect(views.get(made)!.visible).toBe(true);
    expect(views.get(made)!.focused).toBe(0);
    expect(views.get("b")!.focused).toBe(focused);
    expect(sizes()[made]).toBeDefined();
  });

  it("gives a slow new tab the keyboard when the user is still in its pane", async () => {
    const { app, backend, shown, views } = await three();
    const waiting = hold(backend, "tabCreate");
    const tabbed = app.newTab();
    app.focusPane("b");
    app.focusPane("a");
    await flush();
    await waiting[0].answer();
    await tabbed;
    const made = shown().activeTabId!;
    expect(shown().panes).toEqual(row(made, "b", "c"));
    expect(views.get(made)!.focused).toBeGreaterThan(0);
  });

  it.each([
    ["has taken another tab", (app: AppController) => app.activateTab("h"), ["new", "b", "c"]],
    ["was closed", (app: AppController) => app.closePane("a"), ["new", "c"]],
  ])("finds a place for a slow new tab whose pane %s", async (_, change, panes) => {
    const { app, backend, shown, state } = await three();
    const waiting = hold(backend, "tabCreate");
    void app.newTab();
    await change(app);
    await flush();
    await waiting[0].answer();
    // Refused, the tab it was sent with being in no pane any more, and sent again.
    expect(waiting).toHaveLength(2);
    await waiting[1].answer();
    const made = shown().tabs.find((t) => t.id.endsWith("-new"))!.id;
    expect(shown().panes).toMatchObject({ children: panes.map((p) => ({ tab: p === "new" ? made : p })) });
    expect(state().notices).toEqual([]);
  });

  it("says once that a new tab was refused", async () => {
    const { app, backend, state } = await three();
    backend.failing.add("tabCreate");
    await app.newTab();
    expect(state().notices).toHaveLength(1);
    expect(backend.calls.filter(([n]) => n === "tabCreate")).toHaveLength(1);
  });

  it("does not bring back the project the user has left while a new tab was slow", async () => {
    const other = makeProject("q", tabs("x"));
    const { app, backend, state } = await setup([split(row("a", "b"), ["a", "b"]), other]);
    const waiting = hold(backend, "tabCreate");
    const tabbed = app.newTab();
    await app.activateProject("q");
    await flush();
    await waiting[0].answer();
    await tabbed;
    expect(state().snapshot!.activeProjectId).toBe("q");
    expect(app.terminals!.visibleId).toBe("x");
    expect(state().snapshot!.projects[0].tabs).toHaveLength(3);
  });

  it("keeps a file that is late to the pane it was asked from, and the keyboard where it went", async () => {
    const { app, backend, shown, views } = await three();
    const waiting = hold(backend, "fileTabOpen");
    const opened = app.openFile(FILE);
    app.focusPane("b");
    await flush();
    const focused = views.get("b")!.focused;
    await waiting[0].answer();
    await opened;
    const made = shown().tabs.find((t) => t.file)!.id;
    expect(shown()).toMatchObject({ panes: row(made, "b", "c"), activeTabId: "b" });
    expect(backend.snapshot.projects[0].activeTabId).toBe("b");
    expect(views.get("b")!.focused).toBe(focused);
  });

  it("does the same for a session", async () => {
    const { app, backend, shown, views } = await three();
    const waiting = hold(backend, "sessionOpen");
    const opened = app.openSession("p", "claude", "00000000-0000-4000-8000-0000000000aa");
    app.focusPane("b");
    await flush();
    const focused = views.get("b")!.focused;
    await waiting[0].answer();
    await opened;
    const made = shown().tabs.find((t) => t.id.endsWith("-new"))!.id;
    expect(shown()).toMatchObject({ panes: row(made, "b", "c"), activeTabId: "b" });
    expect(backend.snapshot.projects[0].activeTabId).toBe("b");
    expect(views.get("b")!.focused).toBe(focused);
  });
});

describe("a file that turns out to be open under another spelling", () => {
  const SHORT = "C:\\work\\ONE~1.TXT";

  /** `a` and `b` in panes; the file is open in `F`, which is in a pane when `beside`. */
  async function open(beside: boolean, read: number) {
    const panes = beside ? row("a", F) : row("a", "b");
    // `h` is first, so that it and not `a` would take a pane left empty.
    const tabList = [makeTab("h"), makeTab("a"), makeTab("b"), makeFileTab(F, FILE)];
    const all = await setup([makeProject("p", tabList, { panes, activeTabId: "a" })]);
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    await wait(5);
    const real = all.files.fileOpen.bind(all.files);
    all.files.fileOpen = async (path) => {
      if (path === SHORT) await wait(read);
      return real(path === SHORT ? FILE : path);
    };
    return { ...all, settled: async () => (await wait(read + 10), flush()) };
  }

  it.each([
    ["before the tab is made", 0],
    ["after it", 20],
  ])("leaves every pane its tab, read %s", async (_, read) => {
    const { app, shown, settled, state } = await open(true, read);
    await app.openFile(SHORT);
    await settled();
    expect(shown()).toMatchObject({ panes: row("a", F), activeTabId: F });
    expect(shown().tabs).toHaveLength(4);
    expect(state().notices).toEqual([]);
  });

  it("shows a file that was in no pane in the one asked for", async () => {
    const { app, shown, settled } = await open(false, 0);
    await app.openFile(SHORT);
    await settled();
    expect(shown()).toMatchObject({ panes: row(F, "b"), activeTabId: F });
  });

  it.each([
    [true, row("a", F)],
    [false, row(F, "b")],
  ])("leaves the keyboard where the user went (in a pane already: %s)", async (beside, panes) => {
    const { app, backend, shown, settled } = await open(beside, 0);
    const other = beside ? F : "b";
    expect(shown().activeTabId).toBe("a");
    const waiting = hold(backend, "fileTabOpen");
    const opened = app.openFile(SHORT);
    app.focusPane(other);
    await settled();
    await waiting[0].answer();
    await opened;
    await settled();
    expect(shown()).toMatchObject({ panes, activeTabId: other });
    expect(backend.snapshot.projects[0].activeTabId).toBe(other);
    expect(shown().tabs).toHaveLength(4);
  });
});

describe("a maximised pane", () => {
  const start = async () => {
    const made = await setup([split(row("a", "b", "c"), ["a", "b", "c", "h"])]);
    made.app.toggleMaximised("b");
    await flush();
    return made;
  };
  const on = (state: () => { maximised: Record<string, boolean> }) => state().maximised["project:p"] === true;

  it("fills the area under its header, alone", async () => {
    const { app, rects, state, shown } = await start();
    expect(on(state)).toBe(true);
    expect(shown().activeTabId).toBe("b");
    expect(rects()).toEqual({ b: { x: 0, y: 26, width: 1001, height: 600 } });
    expect(app.terminals!.visibleIds()).toEqual(["b"]);
    app.toggleMaximised();
    expect(Object.keys(rects())).toEqual(["a", "b", "c"]);
  });

  it("gives its place to a hidden tab", async () => {
    const { app, rects, state } = await start();
    await app.activateTab("h");
    expect(on(state)).toBe(true);
    expect(Object.keys(rects())).toEqual(["h"]);
  });

  it.each([
    ["the focus goes to another pane", (app: AppController) => app.activateTab("c")],
    ["a pane is added", (app: AppController) => app.splitPane("b", "down", "h")],
    ["the panes change places", (app: AppController) => app.placeTab("b", "c")],
  ])("ends when %s", async (_, change) => {
    const { app, state, rects } = await start();
    await change(app);
    expect(on(state)).toBe(false);
    expect(Object.keys(rects()).length).toBeGreaterThan(2);
  });

  it("ends with the last split, and does not come back with the next", async () => {
    const { app, state } = await start();
    await app.closePane("a");
    expect(on(state)).toBe(true);
    await app.closePane("c");
    expect(on(state)).toBe(false);
    await app.splitPane("b", "right", "a");
    expect(on(state)).toBe(false);
  });
});

describe("files and terminals in panes", () => {
  const mixed = (active: string) =>
    makeProject("p", [makeTab("a"), makeFileTab(F, FILE), makeFileTab(G, OTHER)], {
      panes: row("a", F, G),
      activeTabId: active,
    });

  it("reads every file on screen, with the focused one active", async () => {
    const { app } = await setup([mixed(F)]);
    expect(get(app.workspace.state).active).toBe(F);
    expect(app.workspace.document(F)!.status).toBe("text");
    expect(app.workspace.document(G)!.status).toBe("text");
    expect(app.terminals!.visibleId).toBeNull();
    expect(app.terminals!.visibleIds()).toEqual(["a"]);
    app.focusPane(G);
    expect(get(app.workspace.state).active).toBe(G);
    app.focusPane("a");
    expect(get(app.workspace.state).active).toBeNull();
    expect(app.terminals!.visibleId).toBe("a");
  });

  it("starts the terminal beside a focused file at the size of its own pane", async () => {
    const { sizes } = await setup([mixed(F)]);
    expect(sizes()).toEqual({ a: "32x29" });
  });
});

describe("what waits in several panes", () => {
  it("is all seen, but only the maximised one while one is", async () => {
    vi.useFakeTimers();
    const claude = ["a", "b", "c"].map((id) => makeTab(id, { profileId: "claude" }));
    const backend = new FakeBackend([makeProject("p", claude, { panes: row("a", "b") })], makeSettings());
    const app = new AppController(backend, (_, events, size) => new FakeView(events, size), new FakeFiles());
    app.setArea({ width: 1001, height: 626 });
    await app.boot();
    await vi.advanceTimersByTimeAsync(10);
    const waits = (tabId: string) =>
      app.applyStatus({ tabId, state: "waiting", attention: false, background: false, since: Date.now() - 5000 });
    for (const id of ["a", "b", "c"]) waits(id);
    const seen = () => backend.calls.filter(([n]) => n === "tabSeen").map(([, id]) => id);
    await vi.advanceTimersByTimeAsync(2000);
    expect(seen()).toEqual([]);
    app.toggleMaximised("a");
    app.setFocused(true);
    await vi.advanceTimersByTimeAsync(1100);
    expect(seen()).toEqual(["a"]);
    app.toggleMaximised("a");
    await vi.advanceTimersByTimeAsync(1100);
    expect(seen()).toEqual(["a", "b"]);
  });
});

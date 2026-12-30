// Two windows in one controller: each has its own panes, focus, sizes and drag, and a terminal goes
// from one to the other without its program noticing more than a new size.
import { describe, expect, it } from "vitest";
import { get } from "svelte/store";
import type { Snapshot } from "../contract";
import type { PaneNode, Panes } from "../panes/tree";
import { FakeBackend, makeFileTab, makeProject, makeTab } from "../testing/fakeBackend";
import { FakeFiles } from "../testing/fakeFiles";
import { FakeView } from "../testing/fakeView";
import { RESIZE_MS } from "../terminal/session";
import { AppController } from "./controller";
import { SEEN_AFTER_MS } from "./seen";

const wait = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const flush = async () => {
  for (let i = 0; i < 4; i++) await wait();
};
const row = (...tabs: string[]): PaneNode => ({
  split: "row",
  children: tabs.map((tab) => ({ tab })),
  sizes: tabs.map(() => 1 / tabs.length),
});
const bounds = { x: 0, y: 0, width: 900, height: 600, maximized: false };
const FILE = "C:\\work\\one.txt";
const F = "00000000-0000-4000-8000-00000000000f";

/** Project p with a, b, c in the main window; window w with x, y of project q, and z hidden there. */
async function setup(options: { main?: Panes; own?: Panes; open?: boolean } = {}) {
  const { main = row("a", "b"), own = row("x", "y") } = options;
  const tabs = (...ids: string[]) => ids.map((id) => makeTab(id));
  const backend = new FakeBackend([
    makeProject("p", tabs("a", "b", "c"), { panes: main }),
    makeProject("q", [...tabs("x", "y", "z", "u"), makeFileTab(F, FILE)], { activeTabId: "u" }),
  ]);
  backend.snapshot.windows = [{ id: "w", bounds, tabs: ["x", "y", "z"], activeTabId: "x", panes: own }];
  const views = new Map<string, FakeView>();
  const made: Record<string, HTMLElement> = {};
  const app = new AppController(
    backend,
    (id, events, size, env) => {
      made[id] = env.host;
      const view = new FakeView(events, size);
      views.set(id, view);
      return view;
    },
    new FakeFiles({ [FILE]: "one\n" }),
  );
  app.main.host = document.createElement("div");
  app.setArea({ width: 1001, height: 626 });
  await app.boot();
  await flush();
  const open = async () => {
    const stage = app.addStage("w");
    stage.host = document.createElement("div");
    app.setArea({ width: 801, height: 426 }, stage);
    await flush();
    return stage;
  };
  const stage = options.open === false ? app.main : await open();
  const state = () => get(app.state);
  const view = (id: string) => views.get(id)!;
  const started = () => backend.ptys.map((p) => p.tabId);
  const size = (id: string) => `${view(id).cols}x${view(id).rows}`;
  const resizes = (id: string) =>
    backend.calls.filter((c) => c[0] === "ptyResize" && (c[1] as { tabId: string }).tabId === id).map((c) => `${c[2]}x${c[3]}`);
  const activated = () => backend.calls.filter(([n]) => n === "tabActivate").map(([, id]) => id);
  const run = async (call: Promise<Snapshot>) => (app.apply(await call), flush());
  return { app, backend, stage, open, views, view, made, state, started, size, resizes, activated, run };
}

function hold(backend: FakeBackend, name: "tabActivate" | "panesResize" | "tabCreate") {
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

describe("a second window", () => {
  it("shows nothing, and starts nothing, until its stage has a host and a size", async () => {
    const { app, open, started, views, state } = await setup({ open: false });
    expect(started().sort()).toEqual(["a", "b", "c"]);
    expect(app.terminals!.visibleIds().sort()).toEqual(["a", "b"]);
    const stage = await open();
    expect(started().slice(3)).toEqual(["x", "y", "z"]);
    // The rest of that project was never on screen.
    expect(views.has("u")).toBe(false);
    expect(app.terminals!.visibleIds("w").sort()).toEqual(["x", "y"]);
    expect(Object.keys(get(app.main.rects))).toEqual(["a", "b"]);
    expect(Object.keys(get(stage.rects))).toEqual(["x", "y"]);
    expect(state().snapshot!.activeProjectId).toBe("p");
  });

  it("has its terminals in its own host, started once at the size they have there", async () => {
    const { app, stage, made, backend, size, resizes } = await setup();
    expect([made.a, made.x, made.z]).toEqual([app.main.host, stage.host, stage.host]);
    expect(Object.fromEntries(backend.ptys.map((p) => [p.tabId, `${p.cols}x${p.rows}`]))).toEqual({
      ...{ a: "49x29", b: "49x29", c: "49x29" },
      ...{ x: "39x19", y: "39x19", z: "39x19" },
    });
    expect([size("a"), size("x")]).toEqual(["49x29", "39x19"]);
    expect([resizes("a"), resizes("x")]).toEqual([[], []]);
  });

  it("keeps its hidden terminals at the size of the pane they will take, maximised or not", async () => {
    const { app, size } = await setup();
    app.toggleMaximised("x");
    await flush();
    expect([size("x"), size("z")]).toEqual(["79x19", "39x19"]);
  });

  it("changes its size alone", async () => {
    const { app, stage, view, size, resizes } = await setup();
    const fits = view("a").fits;
    app.setArea({ width: 1001, height: 426 }, stage);
    await flush();
    expect([size("x"), size("a"), view("a").fits]).toEqual(["49x19", "49x29", fits]);
    expect([resizes("x"), resizes("a")]).toEqual([["49x19"], []]);
  });

  it("is not hidden by another project in the main window, and leaves it be", async () => {
    const { app, view, activated } = await setup();
    await app.activateProject("q");
    await flush();
    expect([view("a").visible, view("u").visible, view("x").visible, view("y").visible]).toEqual([false, true, true, true]);
    await app.activateProject("p");
    app.showSessions();
    await app.activateTab("y");
    expect(get(app.state)).toMatchObject({ sessionsOpen: true, snapshot: { activeProjectId: "p" } });
    expect(activated()).toEqual(["y"]);
  });
});

describe("the focus", () => {
  const activeOf = (s: Snapshot) => [s.projects[0].activeTabId, s.windows[0].activeTabId];

  it("moves in each window at once, whatever the other waits for", async () => {
    const { app, backend, state } = await setup();
    const waiting = hold(backend, "tabActivate");
    app.focusPane("b");
    app.focusPane("y");
    expect(activeOf(state().snapshot!)).toEqual(["b", "y"]);
    expect(app.terminals!.visibleIn("main")!.tabId).toBe("b");
    expect(app.terminals!.visibleIn("w")!.tabId).toBe("y");
    // Neither window waits for the other.
    expect(waiting.map((w) => w.id)).toEqual(["b", "y"]);
    await waiting[1].answer();
    expect(activeOf(state().snapshot!)).toEqual(["b", "y"]);
    await waiting[0].answer();
    expect(activeOf(state().snapshot!)).toEqual(["b", "y"]);
  });

  it("is not pulled back by late answers, nor in one window by a refusal in the other", async () => {
    const { app, backend, state } = await setup({ main: row("a", "b", "c") });
    const waiting = hold(backend, "tabActivate");
    app.focusPane("b");
    app.focusPane("y");
    app.focusPane("c");
    await waiting[0].answer();
    expect(activeOf(state().snapshot!)).toEqual(["c", "y"]);
    await waiting[1].fail();
    expect(activeOf(state().snapshot!)).toEqual(["c", "x"]);
    await waiting[2].answer();
    expect(activeOf(state().snapshot!)).toEqual(["c", "x"]);
    expect(activeOf(backend.snapshot)).toEqual(["c", "x"]);
  });

  it("goes to the terminal of the window that is meant", async () => {
    const { app, stage, view } = await setup();
    const focused = () => ["a", "b", "x", "y"].map((id) => view(id).focused);
    const before = focused();
    await app.activateTab("y");
    await flush();
    expect(focused().map((n, i) => n > before[i])).toEqual([false, false, false, true]);
    app.setFocused(true, stage);
    await flush();
    const next = focused();
    app.focusTerminal();
    await flush();
    expect(focused().map((n, i) => n - next[i])).toEqual([0, 0, 0, 1]);
    app.setFocused(false, stage);
    app.setFocused(true);
    app.focusTerminal();
    await flush();
    expect(focused()[0]).toBeGreaterThan(next[0]);
  });

  it.each([[0, 1], [1, 0]])("a change that needs both windows waits for both (%s, then %s)", async (one, two) => {
    const { app, backend } = await setup();
    const waiting = hold(backend, "tabActivate");
    app.focusPane("b");
    app.focusPane("y");
    const placed = app.placeTab("x", "a");
    await flush();
    expect(backend.calls.some(([n]) => n === "panePlace")).toBe(false);
    await waiting[one].answer();
    expect(backend.calls.some(([n]) => n === "panePlace")).toBe(false);
    await waiting[two].answer();
    await placed;
    expect(backend.snapshot.windows[0].tabs).toEqual(["x", "y", "z", "a"]);
  });
});

describe("the methods find the window from the tab", () => {
  it("maximise, split, close and even out panes", async () => {
    const { app, backend, stage, state } = await setup();
    app.toggleMaximised("y");
    await flush();
    expect(state().maximised).toEqual({ "window:w": true });
    expect(app.terminals!.visibleIds("w")).toEqual(["y"]);
    expect(app.terminals!.visibleIds("main").sort()).toEqual(["a", "b"]);
    app.toggleMaximised("y");
    // The room is that of the window: 801 pixels take three panes, not four.
    expect(app.canSplit("x", "right", "z")).toBe(false);
    expect(app.canSplit("x", "down", "z")).toBe(true);
    expect(app.paneOptions("x")).toMatchObject({ split: true, maximised: false });
    await app.splitFrom("x", "down");
    expect(backend.snapshot.windows[0].tabs).toEqual(["x", "y", "z"]);
    expect(app.terminals!.visibleIds("w").sort()).toEqual(["x", "y", "z"]);
    await app.closePane("z");
    expect(app.terminals!.visibleIds("w").sort()).toEqual(["x", "y"]);
    await app.resizePanes([], [0.4, 0.6], stage);
    await app.evenPanes(stage);
    expect(backend.calls.filter(([n]) => n === "panesResize").map(([, area]) => area)).toEqual([{ window: "w" }, { window: "w" }]);
    expect(backend.snapshot.projects[0].panes).toEqual(row("a", "b"));
  });

  it("the shortcuts work on the surface of their window", async () => {
    const { app, backend, stage, state } = await setup();
    await app.run({ type: "focusPane", side: "right" }, stage);
    expect(state().snapshot!.windows[0].activeTabId).toBe("y");
    await app.run({ type: "stepTab", by: 1 }, stage);
    expect(state().snapshot!.windows[0].activeTabId).toBe("z");
    await app.run({ type: "newTab" }, stage);
    const [tab] = backend.snapshot.windows[0].tabs.slice(-1);
    expect(backend.snapshot.projects[1].tabs.some((t) => t.id === tab)).toBe(true);
    expect(state().snapshot).toMatchObject({ activeProjectId: "p", projects: [{ activeTabId: "a" }, {}] });
    await app.run({ type: "stepTab", by: 1 });
    expect(state().snapshot!.projects[0].activeTabId).toBe("b");
  });

  it("a new tab asked for in a window leaves the user where he went meanwhile", async () => {
    const { app, backend, stage, state } = await setup();
    const waiting = hold(backend, "tabCreate");
    const making = app.newTabIn(stage);
    await flush();
    app.focusPane("y");
    await flush();
    await waiting[0].answer();
    await making;
    const { panes, activeTabId, tabs } = state().snapshot!.windows[0];
    expect([activeTabId, tabs.length]).toEqual(["y", 4]);
    expect(panes).toEqual(row(tabs[3], "y"));
  });

  it("opens a file in the window it was asked for in", async () => {
    const { app, backend, stage, state } = await setup();
    await app.openFile("C:\\work\\new.txt", {}, undefined, stage);
    const { activeTabId } = state().snapshot!.windows[0];
    expect(backend.snapshot.projects[1].tabs.find((t) => t.id === activeTabId)?.file?.path).toBe("C:\\work\\new.txt");
    expect(state().snapshot!.activeProjectId).toBe("p");
  });
});

describe("a separator", () => {
  it("dragged in one window keeps its sizes while snapshots change the other", async () => {
    const { app, backend, stage, size, resizes, run } = await setup();
    app.setResizing(true, stage);
    app.dragPanes([], [0.4, 0.6], stage);
    const during = get(stage.rects);
    expect(during.x.width).toBe(320);
    await run(backend.panePlace("a", "c"));
    await run(backend.panesResize({ project: "p" }, [], [0.3, 0.7]));
    expect(get(stage.rects)).toBe(during);
    // The main window is not held: its programs know their sizes already.
    expect(size("b")).toBe("69x29");
    expect(resizes("b")).toEqual(["69x29"]);
    expect(resizes("x")).toEqual([]);
    expect(await app.resizePanes([], [0.4, 0.6], stage)).toBe(true);
    app.setResizing(false, stage);
    await flush();
    expect([resizes("x"), resizes("y")]).toEqual([["31x19"], ["47x19"]]);
    expect(get(app.main.rects).b.width).toBe(700);
  });

  it("dragged in both at once keeps both, and a failure brings back only its own", async () => {
    const { app, backend, stage } = await setup();
    const waiting = hold(backend, "panesResize");
    const one = app.resizePanes([], [0.3, 0.7]);
    const two = app.resizePanes([], [0.6, 0.4], stage);
    await waiting[0].fail();
    expect(await one).toBe(false);
    expect(get(app.main.rects).a.width).toBe(500);
    expect(get(stage.rects).x.width).toBe(480);
    await waiting[1].answer();
    expect(await two).toBe(true);
    expect(get(stage.rects).x.width).toBe(480);
  });
});

describe("a terminal that changes window", () => {
  it("goes to the other host without a restart, told its new size once", async () => {
    const { app, backend, stage, view, started, resizes, size, run } = await setup();
    const before = started().length;
    const b = view("b");
    const session = app.terminals!.get("b");
    await run(backend.panePlace("x", "b"));
    await wait(RESIZE_MS * 2);
    expect(view("b")).toBe(b);
    expect(app.terminals!.get("b")).toBe(session);
    expect(b.hosts).toEqual([stage.host]);
    expect([b.disposed, b.visible, size("b")]).toEqual([false, true, "39x19"]);
    expect(started()).toHaveLength(before);
    expect(resizes("b")).toEqual(["39x19"]);
    expect(app.terminals!.visibleIn("w")!.tabId).toBe("b");
    expect([view("x").visible, view("c").visible]).toEqual([false, true]);

    await run(backend.panePlace("a", "b"));
    await wait(RESIZE_MS * 2);
    expect(b.hosts).toEqual([stage.host, app.main.host]);
    expect(resizes("b")).toEqual(["39x19", "49x29"]);
    expect(started()).toHaveLength(before);
  });

  it("keeps its WebGL, but gets a new one when that went with the window", async () => {
    const { backend, view, run } = await setup();
    await run(backend.panePlace("x", "b"));
    expect([view("b").webgl, view("b").webglAttached]).toEqual([true, 1]);
    view("b").contextLost = true;
    await run(backend.panePlace("a", "b"));
    expect([view("b").webgl, view("b").webglAttached]).toEqual([true, 2]);
  });

  it("is in the main window again, hidden, before its own goes", async () => {
    const { app, backend, stage, view, state, run, started } = await setup();
    app.setFocused(true, stage);
    const before = started().length;
    app.removeStage(stage);
    expect(["x", "y", "z"].map((id) => view(id).hosts.at(-1))).toEqual(Array(3).fill(app.main.host));
    expect(app.terminals!.visibleIds().sort()).toEqual(["a", "b"]);
    expect(app.terminals!.visibleId).toBe("a");
    expect(state().focused).toEqual({});
    await run(backend.windowClose("w"));
    await app.activateTab("y");
    await flush();
    expect([view("y").visible, view("y").disposed, started().length]).toEqual([true, false, before + 1]);
    expect(started().at(-1)).toBe("u");
  });
});

describe("what was seen", () => {
  it("is in each window by itself, with the focus of the system", async () => {
    const { app, backend, stage, state } = await setup();
    const claude = (id: string) => {
      const tab = backend.snapshot.projects.flatMap((p) => p.tabs).find((t) => t.id === id)!;
      Object.assign(tab, { profileId: "claude", claudeSessionId: `s-${id}`, hadConversation: true });
    };
    for (const id of ["a", "x", "y", "z"]) claude(id);
    app.apply(await backend.tabRename("c", "c"));
    const since = Date.now();
    for (const tabId of ["a", "x", "y", "z"]) {
      app.applyStatus({ tabId, state: "waiting", since } as never);
    }
    app.setFocused(true, stage);
    await wait(SEEN_AFTER_MS + 100);
    expect(Object.keys(state().seen).sort()).toEqual(["x", "y"]);
    app.setFocused(false, stage);
    app.setFocused(true);
    // The Sessions view covers the main window, not the others.
    app.showSessions();
    await wait(SEEN_AFTER_MS + 100);
    expect(Object.keys(state().seen).sort()).toEqual(["x", "y"]);
    app.hideSessions();
    await wait(SEEN_AFTER_MS + 100);
    expect(Object.keys(state().seen).sort()).toEqual(["a", "x", "y"]);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeBackend } from "../testing/fakeBackend";
import { FakeView } from "../testing/fakeView";
import { DRAG_FIT_MS, TerminalManager } from "./manager";
import { RESIZE_MS, RESIZE_STILL_MS } from "./session";

function setup(limit = 8) {
  const views = new Map<string, FakeView>();
  const backend = new FakeBackend();
  const manager = new TerminalManager(
    backend,
    (tabId, events, size) => {
      const view = new FakeView(events, size);
      views.set(tabId, view);
      return view;
    },
    { restart() {}, paste() {}, error() {} },
    limit,
  );
  const open = (...ids: string[]) => ids.forEach((id) => manager.ensure(id));
  const view = (id: string) => views.get(id)!;
  const size = (id: string) => [view(id).cols, view(id).rows];
  const resizes = (id: string) =>
    backend.calls
      .filter((c) => c[0] === "ptyResize" && (c[1] as { tabId: string }).tabId === id)
      .map((c) => [c[2], c[3]]);
  return { manager, backend, views, open, view, size, resizes };
}

const box = (x: number, width: number, height = 406, y = 0) => ({ x, y, width, height });
/** Two panes side by side: 40 and 60 columns of 20 rows. */
const two = () => ({ a: box(0, 408), b: box(409, 608) });
const webgl = (t: ReturnType<typeof setup>, ...ids: string[]) => ids.map((id) => t.view(id).webgl);
const attached = (t: ReturnType<typeof setup>, ...ids: string[]) =>
  ids.map((id) => t.view(id).webglAttached);

describe("several panes", () => {
  it("places each terminal inside its rectangle, after the margin, and fits it", () => {
    const t = setup();
    t.open("a", "b", "c");
    t.manager.showPanes(two(), "b");
    expect(t.view("a").placed).toEqual({ x: 8, y: 6, width: 400, height: 400 });
    expect(t.view("b").placed).toEqual({ x: 417, y: 6, width: 600, height: 400 });
    expect([t.size("a"), t.size("b")]).toEqual([[40, 20], [60, 20]]);
    expect([t.view("a").visible, t.view("b").visible, t.view("c").visible]).toEqual([true, true, false]);
    expect(t.manager.visibleId).toBe("b");
    expect(t.manager.visible?.tabId).toBe("b");
    expect(t.manager.visibleIds()).toEqual(["b", "a"]);
    t.manager.focusVisible();
    expect([t.view("a").focused, t.view("b").focused]).toEqual([0, 1]);
  });

  it("fits again only what changed its rectangle, and nothing when the focus moves", () => {
    const t = setup();
    t.open("a", "b");
    t.manager.showPanes(two(), "a");
    const fits = () => [t.view("a").fits, t.view("b").fits];
    const before = fits();
    t.manager.showPanes(two(), "b");
    expect(fits()).toEqual(before);
    t.manager.showPanes({ ...two(), b: box(409, 508) }, "b");
    expect(fits()).toEqual([before[0], before[1] + 1]);
    expect(t.size("b")).toEqual([50, 20]);
  });

  it("tells each program its own size", async () => {
    const t = setup();
    for (const id of ["a", "b"]) await t.manager.ensure(id).start(1);
    t.manager.showPanes(two(), "a");
    await new Promise((done) => setTimeout(done, 0));
    expect(t.resizes("a")).toEqual([[40, 20]]);
    expect(t.resizes("b")).toEqual([[60, 20]]);
  });

  it("keeps the size of a hidden terminal and gives it the right one as it is shown", () => {
    const t = setup();
    t.open("a", "b", "c");
    t.manager.showPanes(two(), "a");
    t.manager.showPanes({ a: box(0, 408), c: box(409, 608) }, "c");
    expect(t.view("b").visible).toBe(false);
    t.manager.showPanes({ a: box(0, 308), c: box(309, 708) }, "c");
    expect(t.size("b")).toEqual([60, 20]);
    const atShow: number[][] = [];
    const view = t.view("b");
    const fit = view.fit.bind(view);
    view.fit = () => {
      fit();
      atShow.push(t.size("b"));
    };
    t.manager.showPanes({ a: box(0, 308), b: box(309, 708) }, "b");
    expect(atShow).toEqual([[70, 20]]);
  });

  it("shows a terminal made after its pane was asked for", () => {
    const t = setup();
    t.manager.showPanes(two(), "b");
    expect(t.manager.visibleId).toBeNull();
    t.open("b", "a");
    expect(t.manager.visibleIds()).toEqual(["b", "a"]);
    expect([t.size("a"), t.size("b")]).toEqual([[40, 20], [60, 20]]);
    t.manager.dispose("b");
    t.open("b");
    expect(t.manager.visibleId).toBe("b");
  });

  it("starts a never shown terminal with the size of its expected pane, else of the focused one", () => {
    const t = setup();
    t.open("a", "b", "c");
    t.manager.showPanes(two(), "b");
    expect(t.size("c")).toEqual([60, 20]);
    t.manager.expect({ c: box(0, 208), d: box(0, 308) });
    expect(t.size("c")).toEqual([20, 20]);
    t.open("d", "e");
    expect(t.size("d")).toEqual([30, 20]);
    expect(t.size("e")).toEqual([60, 20]);
    expect([t.view("c").visible, t.view("d").visible]).toEqual([false, false]);
    // A change of the panes reaches both kinds, the focus alone neither.
    t.manager.showPanes(two(), "a");
    expect(t.size("e")).toEqual([60, 20]);
    t.manager.showPanes({ a: box(0, 508), b: box(509, 508) }, "a");
    expect([t.size("c"), t.size("e")]).toEqual([[20, 20], [50, 20]]);
  });

  it("measures the focused pane when it shows no terminal", () => {
    const t = setup();
    t.open("a", "c");
    t.manager.showPanes({ a: box(0, 408), file: box(409, 308) }, "file");
    expect(t.manager.visibleId).toBeNull();
    expect(t.manager.visibleIds()).toEqual(["a"]);
    expect(t.size("c")).toEqual([30, 20]);
    t.manager.measure("d");
    expect(t.size("d")).toEqual([30, 20]);
    expect(t.size("a")).toEqual([40, 20]);
  });

  it("goes back to one pane that fills the host", () => {
    const t = setup();
    t.open("a", "b");
    t.manager.showPanes(two(), "a");
    t.manager.show("a");
    expect(t.view("a").placed).toBeNull();
    expect(t.size("a")).toEqual([120, 40]);
    expect(t.view("b").visible).toBe(false);
  });

  it("saves the focused history first, then the others on screen", async () => {
    const t = setup();
    for (const id of ["x", "a", "b"]) {
      t.backend.startKinds[id] = "command";
      await t.manager.ensure(id).start(1);
      t.view(id).text = id;
      t.backend.pty(id)!.send("out");
    }
    t.manager.showPanes(two(), "b");
    await t.manager.saveHistory();
    const saved = t.backend.calls.filter((c) => c[0] === "historySave").map((c) => c[1]);
    expect(saved).toEqual(["b", "a", "x"]);
  });
});

describe("dragging a separator", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const after = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  async function running() {
    const t = setup();
    for (const id of ["a", "b", "hidden"]) await t.manager.ensure(id).start(1);
    t.manager.showPanes(two(), "a");
    await after(500);
    t.backend.calls.length = 0;
    const at = (width: number) =>
      t.manager.showPanes({ a: box(0, width), b: box(width + 1, 1016 - width) }, "a");
    /** One frame every 16 ms, 10 px each. */
    const drag = async (from: number, frames: number) => {
      for (let i = 1; i <= frames; i++) {
        at(from + i * 10);
        await after(16);
      }
      return from + frames * 10;
    };
    return { ...t, at, drag };
  }

  it("moves the box at every frame, fits at a low rate and says nothing meanwhile", async () => {
    const t = await running();
    const fits = t.view("a").fits;
    t.manager.beginResize();
    const end = await t.drag(408, 30);
    expect(t.view("a").placed!.width).toBe(end - 8);
    expect(t.view("a").fits - fits).toBeLessThanOrEqual(Math.ceil((30 * 16) / DRAG_FIT_MS) + 1);
    expect(t.view("a").fits - fits).toBeGreaterThan(2);
    expect(t.backend.calls.filter((c) => c[0] === "ptyResize")).toEqual([]);
  });

  it("tells the size once the pointer rests", async () => {
    const t = await running();
    t.manager.beginResize();
    await t.drag(408, 10);
    await after(DRAG_FIT_MS + RESIZE_STILL_MS);
    expect(t.resizes("a")).toEqual([[50, 20]]);
    expect(t.resizes("b")).toEqual([[50, 20]]);
    expect(t.resizes("hidden")).toEqual([]);
  });

  it("fits and tells the final size at the end, the hidden ones too", async () => {
    const t = await running();
    t.manager.beginResize();
    await t.drag(408, 10);
    t.at(518);
    t.manager.endResize();
    expect(t.size("a")).toEqual([51, 20]);
    await after(0);
    expect(t.resizes("a")).toEqual([[51, 20]]);
    expect(t.resizes("b")).toEqual([[49, 20]]);
    expect(t.size("hidden")).toEqual([51, 20]);
    // Later changes go out as before.
    t.at(608);
    await after(RESIZE_MS);
    expect(t.resizes("a").at(-1)).toEqual([60, 20]);
  });

  it("holds back the program of a terminal made during the drag", async () => {
    const t = await running();
    t.manager.beginResize();
    await t.manager.ensure("late").start(1);
    t.view("late").resize({ cols: 33, rows: 20 });
    await after(RESIZE_STILL_MS - 10);
    expect(t.resizes("late")).toEqual([]);
  });

  it("leaves a window resize as it was: fitted and told at once", async () => {
    const t = await running();
    t.at(508);
    await after(0);
    expect(t.resizes("a")).toEqual([[50, 20]]);
  });
});

describe("WebGL with several panes", () => {
  const three = () => ({ a: box(0, 408), b: box(409, 408), c: box(818, 408) });

  it("never takes a context from a terminal on screen for a hidden one", () => {
    const t = setup(2);
    t.open("a", "b", "c");
    t.manager.showPanes(two(), "a");
    t.manager.expect({ c: box(0, 208) });
    t.manager.measure("d");
    expect(webgl(t, "a", "b", "c")).toEqual([true, true, false]);
  });

  it("takes the context of a hidden terminal for one on screen", () => {
    const t = setup(2);
    t.open("a", "b", "c");
    t.manager.show("c");
    t.manager.showPanes(two(), "a");
    expect(webgl(t, "a", "b", "c")).toEqual([true, true, false]);
  });

  it("swaps nothing when the focus moves within the limit", () => {
    const t = setup(3);
    t.open("a", "b", "c");
    t.manager.showPanes(three(), "a");
    for (const id of ["b", "c", "a"]) t.manager.showPanes(three(), id);
    expect(attached(t, "a", "b", "c")).toEqual([1, 1, 1]);
  });

  it("gives the focused one a context when the panes are more than the limit", () => {
    const t = setup(2);
    t.open("a", "b", "c");
    t.manager.showPanes(three(), "a");
    expect(webgl(t, "a", "b", "c")).toEqual([true, true, false]);
    t.manager.showPanes(three(), "b");
    expect(attached(t, "a", "b", "c")).toEqual([1, 1, 0]);
    const fits = [t.view("a").fits, t.view("b").fits, t.view("c").fits];
    t.manager.showPanes(three(), "c");
    // The one focused longest ago gives way; both that changed renderer are fitted again.
    expect(webgl(t, "a", "b", "c")).toEqual([false, true, true]);
    expect([t.view("a").fits, t.view("b").fits, t.view("c").fits]).toEqual([fits[0] + 1, fits[1], fits[2] + 1]);
  });

  it("refits only the terminal that lost its context, and tries it again when focused", () => {
    const t = setup();
    t.open("a", "b");
    t.manager.showPanes(two(), "a");
    const fits = [t.view("a").fits, t.view("b").fits];
    t.view("b").loseContext!();
    expect([t.view("a").fits, t.view("b").fits]).toEqual([fits[0], fits[1] + 1]);
    t.manager.showPanes({ ...two(), a: box(0, 398) }, "a");
    expect(t.view("b").webgl).toBe(false);
    t.manager.showPanes(two(), "b");
    expect(t.view("b").webgl).toBe(true);
  });
});

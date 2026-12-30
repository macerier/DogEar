// The terminals of several windows in one manager.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeBackend } from "../testing/fakeBackend";
import { FakeView } from "../testing/fakeView";
import { TerminalManager } from "./manager";

const box = (x: number, width: number, height = 406) => ({ x, y: 0, width, height });

function setup(limit = 8) {
  const views = new Map<string, FakeView>();
  const hosts = { main: document.createElement("div"), w: document.createElement("div") };
  const made: Record<string, string> = {};
  const manager = new TerminalManager(
    new FakeBackend(),
    (tabId, events, size, window) => {
      made[tabId] = window;
      const view = new FakeView(events, size);
      views.set(tabId, view);
      return view;
    },
    { restart() {}, paste() {}, error() {} },
    limit,
    (window) => hosts[window as "main"] ?? null,
  );
  const view = (id: string) => views.get(id)!;
  const homes = (...ids: string[]) => new Map(ids.map((id) => [id, "w"]));
  const webgl = () => [...views].filter(([, v]) => v.webgl).map(([id]) => id).sort();
  /** a and b in the main window, x and y in the other. */
  const both = () => {
    manager.assign(homes("x", "y"));
    for (const id of ["a", "b", "x", "y"]) manager.ensure(id);
    manager.showPanes({ a: box(0, 408), b: box(409, 608) }, "a");
    manager.showPanes({ x: box(0, 308), y: box(309, 508) }, "x", "w");
  };
  return { manager, view, homes, made, hosts, webgl, both };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("terminals of two windows", () => {
  it("are made in their own and shown side by side", () => {
    const { manager, view, made, both } = setup();
    both();
    expect(made).toEqual({ a: "main", b: "main", x: "w", y: "w" });
    expect(["a", "b", "x", "y"].every((id) => view(id).visible)).toBe(true);
    manager.showPanes({ b: box(0, 408) }, "b");
    expect(["a", "x", "y"].map((id) => view(id).visible)).toEqual([false, true, true]);
    expect([manager.visibleId, manager.visibleIn("w")?.tabId]).toEqual(["b", "x"]);
    expect(manager.visibleIds()[0]).toBe("b");
    manager.focusWindow("w");
    expect([manager.visibleId, manager.visibleIds()[0]]).toEqual(["x", "x"]);
  });

  it("size the hidden ones by the panes of their own window", () => {
    const { manager, view, homes, both } = setup();
    both();
    manager.assign(homes("x", "y", "z"));
    for (const id of ["c", "z"]) manager.ensure(id);
    manager.refit();
    manager.refit("w");
    expect([view("c").cols, view("z").cols]).toEqual([40, 30]);
  });

  it("hold back the sizes only where a separator is dragged", () => {
    const { manager, view, both } = setup();
    both();
    const fits = () => ["a", "x"].map((id) => view(id).fits);
    manager.beginResize("w");
    const before = fits();
    for (const width of [318, 328, 338]) manager.showPanes({ x: box(0, width), y: box(339, 478) }, "x", "w");
    for (const width of [418, 428, 438]) manager.showPanes({ a: box(0, width), b: box(439, 578) }, "a");
    expect(fits()).toEqual([before[0] + 3, before[1] + 1]);
    manager.endResize("w");
    expect(view("x").cols).toBe(33);
  });

  it("share one limit of WebGL, the window with the keyboard first", () => {
    const { manager, webgl, both } = setup(2);
    both();
    expect(webgl()).toEqual(["a", "b"]);
    manager.focusWindow("w");
    expect(webgl()).toHaveLength(2);
    expect(webgl()).toContain("x");
  });

  it("move while a separator is dragged, and are held as in the window they come to", () => {
    const { manager, view, homes, hosts, both } = setup();
    both();
    manager.beginResize("w");
    manager.assign(homes("x", "y", "a"));
    expect([view("a").visible, view("a").hosts]).toEqual([false, [hosts.w]]);
    manager.showAll([
      { window: "main", rects: { b: box(0, 1008) }, focused: "b" },
      { window: "w", rects: { a: box(0, 308), y: box(309, 508) }, focused: "a" },
    ]);
    expect([view("a").visible, view("a").cols, view("x").visible]).toEqual([true, 30, false]);
    manager.endResize("w");
    // The window is gone: all of them come back, and nothing of it is left.
    manager.assign(new Map());
    expect(["a", "x", "y"].map((id) => view(id).hosts.at(-1))).toEqual(Array(3).fill(hosts.main));
    expect(manager.visibleIds()).toEqual(["b"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stay where they are when the other window has no element for them yet", () => {
    const { manager, view } = setup();
    manager.ensure("a");
    manager.show("a");
    manager.assign(new Map([["a", "later"]]));
    expect([view("a").hosts, view("a").visible]).toEqual([[], true]);
  });
});

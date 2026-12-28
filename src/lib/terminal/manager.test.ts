import { describe, expect, it } from "vitest";
import { FakeBackend, makeSettings } from "../testing/fakeBackend";
import { FakeView } from "../testing/fakeView";
import { TerminalManager } from "./manager";

function setup(limit = 8) {
  const views = new Map<string, FakeView>();
  const manager = new TerminalManager(
    new FakeBackend(),
    (tabId, events, size) => {
      const view = new FakeView(events, size);
      views.set(tabId, view);
      return view;
    },
    { restart() {}, paste() {}, error() {} },
    makeSettings({ webglLimit: limit }).webglLimit,
  );
  return { manager, views };
}

describe("TerminalManager", () => {
  it("shows one terminal, never fitting hidden ones", () => {
    const { manager, views } = setup();
    manager.ensure("a");
    manager.ensure("b");
    manager.show("a");
    manager.refit();
    expect(views.get("a")!.visible).toBe(true);
    expect(views.get("b")!.fits).toBe(0);
    manager.show("b");
    const fitsOfA = views.get("a")!.fits;
    manager.refit();
    expect(views.get("a")!.visible).toBe(false);
    expect(views.get("a")!.fits).toBe(fitsOfA);
    expect(views.get("b")!.fits).toBeGreaterThan(0);
  });

  it("gives the new size of the area to the terminals never shown", () => {
    const { manager, views } = setup();
    manager.ensure("a");
    manager.show("a");
    manager.ensure("b");
    manager.ensure("seen");
    manager.show("seen");
    manager.show("a");
    for (const view of views.values()) view.fitsTo = { cols: 200, rows: 50 };
    manager.refit();
    expect(views.get("a")!.cols).toBe(200);
    expect(views.get("b")).toMatchObject({ cols: 200, rows: 50, fits: 0, visible: false });
    expect(views.get("seen")!.cols).toBe(120);
  });

  it("with nothing on screen, gives the window's size to the terminals never shown", () => {
    const { manager, views } = setup();
    manager.ensure("seen");
    manager.show("seen");
    manager.show(null);
    manager.measure("a");
    manager.ensure("b");
    for (const view of views.values()) view.fitsTo = { cols: 200, rows: 50 };
    manager.refit();
    expect(views.get("a")!.cols).toBe(200);
    expect(views.get("b")!.cols).toBe(200);
    expect(views.get("seen")!.cols).toBe(120);
    expect([...views.values()].some((view) => view.visible)).toBe(false);
  });

  it("gives a new hidden terminal the size of the visible one", () => {
    const { manager, views } = setup();
    manager.ensure("a");
    manager.show("a");
    manager.ensure("b");
    expect(views.get("b")!.cols).toBe(120);
  });

  it("gives the shown terminal WebGL before measuring it", () => {
    const { manager, views } = setup();
    manager.ensure("a");
    const view = views.get("a")!;
    const webglAtFit: boolean[] = [];
    view.fit = () => webglAtFit.push(view.webgl);
    manager.show("a");
    expect(view.webgl).toBe(true);
    expect(webglAtFit).toEqual([true]);
  });

  it("fits the visible terminal again when it loses its WebGL context", () => {
    const { manager, views } = setup();
    manager.ensure("a");
    manager.show("a");
    const view = views.get("a")!;
    const fits = view.fits;
    view.loseContext!();
    expect(view.fits).toBe(fits + 1);
  });

  it("does not fit a hidden terminal that loses its context", () => {
    const { manager, views } = setup();
    manager.ensure("a");
    manager.ensure("b");
    manager.show("a");
    manager.show("b");
    const fits = views.get("a")!.fits;
    views.get("a")!.loseContext!();
    expect(views.get("a")!.fits).toBe(fits);
  });

  it("disposes a closed tab and frees its WebGL context", () => {
    const { manager, views } = setup();
    manager.ensure("a");
    manager.show("a");
    manager.dispose("a");
    expect(views.get("a")!.disposed).toBe(true);
    expect(views.get("a")!.webgl).toBe(false);
    expect(manager.get("a")).toBeUndefined();
    expect(manager.visibleId).toBeNull();
  });
});

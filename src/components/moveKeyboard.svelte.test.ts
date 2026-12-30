// Who has the keyboard while a tab is on its way to another window.
import { flushSync, mount, tick, unmount } from "svelte";
import { get } from "svelte/store";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App.svelte";
import type { Snapshot, WorkWindow } from "../lib/contract";
import { FakeBackend, makeProject, makeTab } from "../lib/testing/fakeBackend";
import { FakeFiles } from "../lib/testing/fakeFiles";
import { FakeView } from "../lib/testing/fakeView";
import { asSent } from "../lib/testing/fakeWindows";
import { menu } from "./menu";

const made = vi.hoisted(() => ({ elements: {} as Record<string, HTMLElement> }));
vi.mock("../lib/terminal/xtermView", () => ({
  createXtermView: (events: never, size: never, env: { host: HTMLElement; tabId: string }) => {
    const view = new FakeView(events, size);
    const element = env.host.ownerDocument.createElement("div");
    made.elements[env.tabId] = element;
    element.className = "terminal";
    element.dataset.tab = env.tabId;
    const field = element.appendChild(element.ownerDocument.createElement("textarea"));
    env.host.append(element);
    view.focus = () => field.focus();
    view.moveTo = (host: HTMLElement) => host.append(element);
    return view;
  },
}));

const bounds = { x: 0, y: 0, width: 900, height: 600, maximized: false };
const windowOf = (id: string, ...tabs: string[]): WorkWindow => ({ id, bounds, tabs, activeTabId: tabs[0], panes: null });

class Observer {
  observe() {}
  unobserve() {}
  disconnect() {}
}
// The application loads the code of the windows with the first one. Loaded here, so that no test
// waits for the loading, which takes long on a busy machine.
beforeAll(() => import("./workWindow"));
beforeAll(() => {
  Element.prototype.scrollIntoView ??= () => {};
});

let frames: Record<string, HTMLIFrameElement> = {};
let refuse = 0;
beforeEach(() => {
  frames = {};
  refuse = 0;
  made.elements = {};
  vi.stubGlobal("ResizeObserver", Observer);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 0, 800, 500));
  vi.spyOn(window, "open").mockImplementation((_, name) => {
    if (refuse-- > 0) return null;
    const frame = document.documentElement.appendChild(document.createElement("iframe"));
    frames[name!] = frame;
    Object.assign(frame.contentWindow!, { ResizeObserver: Observer, innerWidth: 1024, innerHeight: 768, devicePixelRatio: 1 });
    return frame.contentWindow as never;
  });
});
const undo: (() => unknown)[] = [];
afterEach(async () => {
  for (const each of undo.splice(0).reverse()) await each();
  for (const frame of Object.values(frames)) frame.remove();
  menu.set(null);
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const flush = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
  await tick();
  flushSync();
};

/** Holds back the answers of a command until the returned function is called. */
function hold(backend: FakeBackend, name: "tabToWindow" | "tabToMain" | "paneSplit" | "windowReady") {
  const real = (backend[name] as (...args: unknown[]) => Promise<unknown>).bind(backend);
  let go!: () => void;
  const open = new Promise<void>((done) => (go = done));
  Object.assign(backend, { [name]: async (...args: unknown[]) => (await open, real(...args)) });
  return async () => {
    go();
    await flush();
    await flush();
  };
}

async function setup(windows: WorkWindow[] = []) {
  const backend = new FakeBackend([makeProject("p", [makeTab("a"), makeTab("b"), makeTab("c"), makeTab("x"), makeTab("y")])]);
  backend.snapshot.windows = windows;
  let app!: import("../lib/state/controller").AppController;
  const { AppController } = await import("../lib/state/controller");
  const boot = AppController.prototype.boot;
  vi.spyOn(AppController.prototype, "boot").mockImplementation(function (this: typeof app) {
    app = this;
    return boot.call(this);
  });
  const shown = mount(App, { target: document.body, props: { backend, files: new FakeFiles({}) } });
  undo.push(() => unmount(shown));
  await flush();
  const page = (id: string) => frames[id].contentDocument!;
  const of = (name: string) => backend.calls.filter(([n]) => n === name).map(([, ...args]) => args);
  /** The tab whose terminal has the keyboard in that document. */
  const has = (where: Document) => where.activeElement?.closest<HTMLElement>(".terminal")?.dataset.tab ?? null;
  const press = async (tab: string) => {
    const field = made.elements[tab].querySelector("textarea")!;
    field.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    field.focus();
    await flush();
  };
  const id = () => (get(app.state).snapshot as Snapshot).windows[0].id;
  return { app, backend, page, of, has, press, id };
}

describe("a tab on its way to a new window", () => {
  it("is moved from the menu and leaves the keyboard to no other", async () => {
    const { backend, page, has, id } = await setup();
    expect(has(document)).toBe("a");
    const ready = hold(backend, "windowReady");
    const tab = document.querySelector("[data-key='tab:a']")!;
    tab.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    await flush();
    [...document.querySelectorAll<HTMLElement>("[role=menuitem]")]
      .find((i) => i.textContent!.trim() === "Move to new window")!
      .click();
    await flush();
    expect(has(document)).toBeNull();
    // Neither when the window that lost it gets the focus again, nor by itself.
    window.dispatchEvent(new Event("focus"));
    made.elements.b.querySelector("textarea")!.focus();
    await flush();
    expect(has(document)).toBeNull();
    await ready();
    expect(has(page(id()))).toBe("a");
  });

  it("is dropped outside, and the window opens at the second attempt", async () => {
    const { app, page, has, id, of } = await setup();
    refuse = 1;
    await app.dropOutside("a", app.main, 2000, 10);
    await flush();
    expect(has(document)).toBeNull();
    await vi.waitFor(() => expect(of("windowReady")).toHaveLength(1));
    await flush();
    expect(of("windowReady")).toEqual([[id(), true]]);
    expect(has(page(id()))).toBe("a");
  });

  it("gets the keyboard where it ends up when no window can be opened", async () => {
    const { app, backend, has } = await setup();
    refuse = 9;
    await app.moveToNewWindow("a");
    await vi.waitFor(() => expect(backend.snapshot.windows).toEqual([]), { timeout: 4000 });
    await flush();
    expect(has(document)).toBe("a");
  });

  it("does not take it from a pane the user has pressed in meanwhile", async () => {
    const { app, page, has, id, of, press } = await setup();
    refuse = 1;
    await app.moveToNewWindow("a");
    await flush();
    await press("b");
    expect(has(document)).toBe("b");
    await vi.waitFor(() => expect(of("windowReady")).toHaveLength(1));
    await flush();
    expect(of("windowReady")).toEqual([[id(), false]]);
    expect([has(document), has(page(id()))]).toEqual(["b", null]);
  });

  it("does not take it from a press made while the window was being shown", async () => {
    const { app, backend, page, has, id, press } = await setup();
    const ready = hold(backend, "windowReady");
    await app.moveToNewWindow("a");
    await flush();
    await press("b");
    await ready();
    expect([has(document), has(page(id()))]).toEqual(["b", null]);
  });

  it("leaves it to the neighbour when it is closed before the window is there", async () => {
    const { app, backend, has } = await setup();
    hold(backend, "windowReady");
    await app.moveToNewWindow("a");
    await flush();
    app.apply(await backend.tabsClose(["a"]));
    await flush();
    expect(has(document)).toBe("b");
  });
});

describe("a tab on its way to a window that is there", () => {
  const there = async () => {
    const made = await setup([windowOf("w", "x", "y")]);
    made.page("w").querySelector<HTMLElement>(".terminal textarea")!.focus();
    await made.press("a");
    expect([made.has(document), made.has(made.page("w"))]).toEqual(["a", "x"]);
    return made;
  };

  it("moved there by its menu, leaves the keyboard to no terminal of either", async () => {
    const { app, backend, page, has } = await there();
    const moved = hold(backend, "tabToWindow");
    void app.moveToWindow("a", "w");
    await flush();
    frames.w.contentWindow!.dispatchEvent(new Event("focus"));
    await flush();
    expect([has(document), has(page("w"))]).toEqual([null, null]);
    await moved();
    expect(has(page("w"))).toBe("a");
  });

  it("dragged onto its panes, too", async () => {
    const { app, backend, page, has, of } = await there();
    const split = hold(backend, "paneSplit");
    const stage = app.stageOf(page("w"));
    app.awayDrop({ x: 790, y: 250 }, { kind: "tab", tab: "a" }, stage)!.run();
    await flush();
    expect([has(document), has(page("w"))]).toEqual([null, null]);
    await split();
    expect(of("paneSplit")).toHaveLength(1);
    expect(has(page("w"))).toBe("a");
  });

  it("moved back to the main window, leaves the keyboard to no terminal there", async () => {
    const { app, backend, has } = await there();
    const moved = hold(backend, "tabToMain");
    void app.moveToMain("x");
    await flush();
    window.dispatchEvent(new Event("focus"));
    await flush();
    expect(has(document)).toBeNull();
    await moved();
    expect(has(document)).toBe("x");
  });
});

describe("the user goes elsewhere while a tab is on its way", () => {
  /** As the system tells a page of its window. */
  const goes = async (where: Window, event: "focus" | "blur") => {
    where.dispatchEvent(new Event(event));
    await flush();
  };

  it("to another window of ours, which gets the keyboard and keeps it", async () => {
    const { app, backend, page, has } = await setup([windowOf("w", "x", "y")]);
    await goes(window, "focus");
    const ready = hold(backend, "windowReady");
    await app.moveToNewWindow("a");
    await flush();
    expect(has(document)).toBeNull();
    await goes(window, "blur");
    await goes(frames.w.contentWindow!, "focus");
    expect(has(page("w"))).toBe("x");
    await ready();
    expect(has(page("w"))).toBe("x");
    const made = (get(app.state).snapshot as Snapshot).windows[1].id;
    expect(has(page(made))).toBeNull();
  });

  it("and back to the window the tab left, where its neighbour gets it", async () => {
    const { app, backend, has } = await setup();
    hold(backend, "windowReady");
    await app.moveToNewWindow("a");
    await flush();
    await goes(window, "blur");
    expect(has(document)).toBeNull();
    await goes(window, "focus");
    expect(has(document)).toBe("b");
  });

  it("not at all, and the window never comes: the keyboard is not held for ever", async () => {
    const { app, backend, has } = await setup();
    hold(backend, "windowReady");
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    undo.push(() => vi.useRealTimers());
    await app.moveToNewWindow("a");
    await vi.advanceTimersByTimeAsync(4000);
    expect(has(document)).toBeNull();
    await vi.advanceTimersByTimeAsync(2000);
    expect(has(document)).toBe("b");
  });
});

// The windows as the snapshots ask for them: opened in another document, drawn, let go.
import { flushSync, mount, tick, unmount } from "svelte";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App.svelte";
import type { WorkWindow } from "../lib/contract";
import { FakeBackend, makeGroup, makeProject, makeTab } from "../lib/testing/fakeBackend";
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
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
});

let frames: Record<string, HTMLIFrameElement> = {};
let refuse = 0;
beforeEach(() => {
  frames = {};
  refuse = 0;
  made.elements = {};
  vi.stubGlobal("ResizeObserver", Observer);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 0, 800, 500));
  vi.spyOn(window, "open").mockImplementation((url, name) => {
    expect(url).toBe(`about:blank#${name}`);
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

async function setup(windows: WorkWindow[] = [], failing?: string) {
  const group = makeGroup("g", { color: "#123456" });
  const backend = new FakeBackend([
    makeProject("p", [makeTab("a"), makeTab("b", { groupId: "g" }), makeTab("c")], { groups: [group] }),
    makeProject("q", [makeTab("x"), makeTab("y")]),
  ]);
  backend.snapshot.windows = windows;
  if (failing) backend.failing.add(failing);
  const opens = !failing && !refuse;
  const shown = mount(App, { target: document.body, props: { backend, files: new FakeFiles({}) } });
  undo.push(() => unmount(shown));
  await flush();
  // Drawn when their code has run, not after so many turns.
  if (opens) {
    await vi.waitFor(() => windows.forEach((w) => expect(frames[w.id]?.contentDocument?.querySelector("[data-pane-area]")).toBeTruthy()));
    await flush();
  }
  const send = async () => {
    backend.snapshot.revision += 1;
    backend.emitSnapshot(asSent(backend.snapshot));
    await flush();
  };
  const of = (name: string) => backend.calls.filter(([n]) => n === name).map(([, ...args]) => args);
  const page = (id: string) => frames[id].contentDocument!;
  const seen = (id: string) => frames[id].contentWindow!.dispatchEvent(new Event("focus"));
  return { backend, send, of, page, seen };
}

const on = (root: ParentNode, selector: string) => root.querySelector<HTMLElement>(selector)!;
const texts = (root: ParentNode, selector: string) => [...root.querySelectorAll(selector)].map((e) => e.textContent!.trim());
const context = async (element: Element) => {
  element.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 9, clientY: 9 }));
  await flush();
};
const choose = async (root: ParentNode, label: string) => {
  const items = [...root.querySelectorAll<HTMLElement>("[role=menuitem]")];
  items.find((i) => i.textContent!.trim() === label)!.click();
  await flush();
  await flush();
};

describe("without a secondary window", () => {
  it("nothing is opened, asked or loaded for one", async () => {
    const { backend } = await setup();
    expect(window.open).not.toHaveBeenCalled();
    expect(backend.calls.filter(([n]) => /^window(?!Badge)/.test(n))).toEqual([]);
  });
});

describe("a secondary window", () => {
  it("offers every project in its Ctrl+P box, that of the tab shown there too", async () => {
    const { page, seen } = await setup([windowOf("w", "x")]);
    seen("w");
    const inWindow = frames.w.contentWindow as unknown as typeof globalThis;
    on(page("w"), "[data-tab=x] textarea").dispatchEvent(
      new inWindow.KeyboardEvent("keydown", { key: "p", code: "KeyP", ctrlKey: true, bubbles: true, cancelable: true }),
    );
    await flush();
    const input = on(page("w"), "[role=combobox]") as HTMLInputElement;
    input.value = "q";
    input.dispatchEvent(new inWindow.Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(texts(page("w"), "[role=option]").some((t) => t.startsWith("q"))).toBe(true));
  });

  it("comes back at the start, after the main one, without taking the keyboard", async () => {
    const { backend, page, of } = await setup([windowOf("w", "x", "b")]);
    const names = backend.calls.map(([n]) => n);
    expect(names.indexOf("appReady")).toBeLessThan(names.indexOf("windowReady"));
    expect(of("windowReady")).toEqual([["w", false]]);
    expect(texts(page("w"), ".tab .text")).toEqual(["Shell 1", "Shell 2"]);
    expect(made.elements.x.ownerDocument).toBe(page("w"));
    // Those of the project on screen, then those of the window, the hidden one too.
    expect(backend.ptys.map((p) => p.tabId)).toEqual(["a", "c", "x", "b"]);
    expect(of("windowTitle").at(-1)).toEqual(["w", "Shell 1 - DogEar"]);
    // What is left of a group there is its colour.
    expect(page("w").querySelectorAll(".home")).toHaveLength(1);
    expect(page("w").querySelector(".label, .grouped")).toBeNull();
  });

  it("is made for a tab from its menu, takes the keyboard, and gives the tab back", async () => {
    const { backend, page, of } = await setup();
    await context(on(document, ".bar [data-key='tab:a']"));
    expect(texts(document, "[role=menuitem]")).not.toContain("Move to main window");
    await choose(document, "Move to new window");
    const { id } = backend.snapshot.windows[0];
    expect(of("windowReady")).toEqual([[id, true]]);
    expect(made.elements.a.ownerDocument).toBe(page(id));
    expect(page(id).activeElement).toBe(made.elements.a.querySelector("textarea"));
    expect(backend.ptys.filter((p) => p.tabId === "a")).toHaveLength(1);
    frames[id].contentWindow!.dispatchEvent(new Event("focus"));

    await context(on(page(id), "[data-key='tab:a']"));
    const items = texts(page(id), "[role=menuitem]");
    expect(items).not.toContain("Move to new window");
    expect(items.filter((i) => /^Close/.test(i))).toEqual(["Close", "Close other tabs", "Close tabs to the right"]);
    await choose(page(id), "Move to main window");
    expect(backend.snapshot.windows).toEqual([]);
    expect(made.elements.a.ownerDocument).toBe(document);
    expect(of("windowDestroy")).toEqual([[id]]);
    expect(of("windowFocus")).toEqual([[null]]);
    expect(page(id).body.children).toHaveLength(0);
    expect(document.activeElement).toBe(made.elements.a.querySelector("textarea"));
  });

  it("closed by the user, is let go once everything is out of it", async () => {
    const { backend, send, page, of } = await setup([windowOf("w", "a")]);
    let inside: Document | undefined;
    const destroy = backend.windowDestroy.bind(backend);
    backend.windowDestroy = (id) => ((inside = made.elements.a.ownerDocument), destroy(id));
    backend.snapshot.windows = [];
    await send();
    await send();
    expect(inside).toBe(document);
    expect(of("windowDestroy")).toEqual([["w"]]);
    expect(page("w").body.children).toHaveLength(0);
  });

  it("that cannot be opened gives its tabs back, and says so", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    refuse = 9;
    const { backend } = await setup([windowOf("w", "a")]);
    await vi.waitFor(() => expect(backend.snapshot.windows).toEqual([]), { timeout: 4000 });
    await flush();
    expect(window.open).toHaveBeenCalledTimes(3);
    expect(document.body.textContent).toContain("A window could not be opened");
  });

  it("shows its tabs marked in the main window; a click brings it to the front", async () => {
    const { backend, of } = await setup([windowOf("w", "b")]);
    expect(document.querySelectorAll(".bar [aria-label='In another window']")).toHaveLength(1);
    expect(on(document, ".bar [data-key='tab:b']").title).toContain("In another window");
    on(document, ".bar [data-key='tab:b']").click();
    await flush();
    expect(of("windowFocus")).toEqual([["w"]]);
    expect(backend.snapshot.projects[0].activeTabId).toBe("a");
    expect(document.querySelector(".bar .tab.active .text")!.textContent).toBe("Shell 1");
  });

  it("can hold every tab of a project, which then offers to bring them back", async () => {
    const { backend } = await setup([windowOf("w", "a", "x"), windowOf("v", "b", "c")]);
    const area = on(document, ".area");
    expect(area.textContent).toContain("in other windows");
    [...area.querySelectorAll("button")].find((b) => b.textContent === "Bring them back")!.click();
    await flush();
    expect(backend.snapshot.windows.map((w) => w.tabs)).toEqual([["x"]]);
    expect(backend.snapshot.projects[0].activeTabId).toBe("a");
  });

  it("has an order of its own", async () => {
    const { backend, page } = await setup([windowOf("w", "a", "b", "x")]);
    const key = { key: "ArrowRight", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true };
    on(page("w"), "[data-key='tab:a']").dispatchEvent(new KeyboardEvent("keydown", key));
    await flush();
    expect(backend.snapshot.windows[0].tabs).toEqual(["b", "a", "x"]);
    await context(on(page("w"), "[data-key='tab:x']"));
    const right = [...page("w").querySelectorAll<HTMLButtonElement>("[role=menuitem]")].find((i) => i.textContent!.trim() === "Move right")!;
    expect(right.disabled).toBe(true);
    await choose(page("w"), "Move left");
    expect(backend.snapshot.windows[0].tabs).toEqual(["b", "x", "a"]);
    expect(backend.snapshot.projects[0].tabs.map((t) => t.id)).toEqual(["a", "b", "c"]);
  });

  it("shows the question asked in it, and the other windows wait", async () => {
    const { backend, page, seen, of } = await setup([windowOf("w", "x", "y")]);
    window.dispatchEvent(new Event("blur"));
    seen("w");
    backend.busy = { x: ["node.exe"] };
    on(page("w"), "[aria-label='Close Shell 1']").click();
    await flush();
    expect(page("w").querySelectorAll("dialog")).toHaveLength(1);
    expect([document.querySelectorAll("dialog").length, document.body.inert]).toEqual([0, true]);
    // A press in the window that waits shows which one it waits for.
    window.dispatchEvent(new Event("focus"));
    document.body.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    expect(of("windowFocus")).toEqual([["w"]]);
    // The window goes: the question stays, in the main one.
    backend.snapshot.windows = [];
    backend.snapshot.revision += 1;
    backend.emitSnapshot(asSent(backend.snapshot));
    await flush();
    expect(document.querySelectorAll("dialog")).toHaveLength(1);
    expect(document.body.inert).toBe(false);
  });

  it("has the box of files where the keys were pressed", async () => {
    const { page } = await setup([windowOf("w", "x")]);
    const press = (on: Element) =>
      on.dispatchEvent(new KeyboardEvent("keydown", { key: "P", code: "KeyP", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
    const boxes = () => [document, page("w")].map((d) => d.querySelectorAll("[role=dialog][aria-label^='Go to']").length);
    press(made.elements.x.querySelector("textarea")!);
    await flush();
    expect(boxes()).toEqual([0, 1]);
    press(made.elements.a.querySelector("textarea")!);
    await flush();
    expect(boxes()).toEqual([1, 0]);
  });

  it("sends to the main window for what only that has", async () => {
    const { seen, of, page } = await setup([windowOf("w", "x")]);
    seen("w");
    await flush();
    const press = async (init: KeyboardEventInit) => {
      made.elements.x.querySelector("textarea")!.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
      await flush();
    };
    await press({ key: "F6", code: "F6" });
    expect(document.activeElement!.closest(".sidebar")).not.toBeNull();
    await press({ key: "A", code: "KeyA", ctrlKey: true, shiftKey: true });
    expect(document.querySelector(".sessions")).not.toBeNull();
    expect(page("w").querySelector(".sessions")).toBeNull();
    expect(of("windowFocus")).toEqual([[null], [null]]);
  });
});

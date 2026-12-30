import { Terminal, type ILink, type ILinkProvider } from "@xterm/xterm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeScheme, makeSettings } from "../testing/fakeBackend";
import { createXtermView } from "./xtermView";

vi.hoisted(() => (HTMLCanvasElement.prototype.getContext = () => null));

describe("createXtermView", () => {
  it("makes links of the paths that exist, opened by Ctrl+click only", async () => {
    const register = vi.spyOn(Terminal.prototype, "registerLinkProvider");
    const openPath = vi.fn();
    const view = createXtermView(
      { data: () => {}, resize: () => {}, paste: () => {} },
      { cols: 80, rows: 24 },
      {
        host: document.body,
        settings: makeSettings(),
        windowsBuild: 26100,
        schemes: [makeScheme("DogEar", "#101014", "#d6d7db")],
        claudeTab: () => false,
        openUrl: () => {},
        copy: () => {},
        pasteClipboard: () => {},
        zoom: () => {},
        resolvePaths: async (asked) => asked.map((path) => ({ path: `C:\\app\\${path}`, kind: "file" })),
        openPath,
      },
    );
    await new Promise<void>((done) => view.write("see src/a.ts:12", done));
    // The one of the URLs comes first and wins where both would take the text.
    const paths: ILinkProvider = register.mock.calls.at(-1)![0];
    const links = await new Promise<ILink[] | undefined>((done) => paths.provideLinks(1, done));
    links![0].activate(new MouseEvent("mouseup", { button: 0 }), "");
    expect(openPath).not.toHaveBeenCalled();
    links![0].activate(new MouseEvent("mouseup", { button: 0, ctrlKey: true }), "");
    expect(openPath).toHaveBeenCalledWith({ path: "C:\\app\\src/a.ts", kind: "file", line: 12, column: null });
    expect(register.mock.calls.length).toBeGreaterThan(1);
    view.dispose();
  });

  it("is placed by style alone and fills the host again", () => {
    const host = document.createElement("div");
    const view = createXtermView(
      { data: () => {}, resize: () => {}, paste: () => {} },
      { cols: 80, rows: 24 },
      { host, settings: makeSettings(), schemes: [makeScheme("DogEar", "#101014", "#d6d7db")] } as never,
    );
    const element = host.firstElementChild as HTMLElement;
    view.place({ x: 8, y: 6, width: 400, height: 300 });
    expect(element.style).toMatchObject({ position: "absolute", left: "8px", top: "6px", width: "400px", height: "300px" });
    view.place(null);
    expect(element.style.cssText).toBe("display: none;");
    expect(host.firstElementChild).toBe(element);
    view.dispose();
  });

  it("copies on release only what was selected from a press of its own", () => {
    vi.spyOn(Terminal.prototype, "getSelection").mockReturnValue("text");
    const host = document.body.appendChild(document.createElement("div"));
    const copied: string[] = [];
    const [one, two] = ["one", "two"].map((tabId) =>
      createXtermView(
        { data: () => {}, resize: () => {}, paste: () => {} },
        { cols: 80, rows: 24 },
        {
          ...{ host, tabId, settings: makeSettings({ copyOnSelect: true }), claudeTab: () => false },
          ...{ schemes: [makeScheme("DogEar", "#101014", "#d6d7db")], copy: () => copied.push(tabId) },
        } as never,
      ),
    );
    const fire = (type: string, tabId: string) =>
      host.querySelector(`[data-tab="${tabId}"]`)!.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0 }));
    const taken = () => copied.splice(0);

    fire("mousedown", "one");
    fire("mouseup", "two");
    expect(taken()).toEqual(["one"]);
    fire("mouseup", "one");
    expect(taken()).toEqual([]);
    // The release of the first press never came, as when a dialog opened under the pointer.
    fire("mousedown", "one");
    fire("mousedown", "two");
    fire("mouseup", "two");
    expect(taken()).toEqual(["two"]);
    one.dispose();
    two.dispose();
    vi.restoreAllMocks();
  });
});

describe("a terminal that moves to another document", () => {
  const frames: HTMLIFrameElement[] = [];
  afterEach(() => {
    for (const frame of frames.splice(0)) frame.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /** jsdom lays nothing out and has no media queries. */
  function other(): Document {
    const frame = document.body.appendChild(document.createElement("iframe"));
    frames.push(frame);
    const query = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} });
    vi.stubGlobal("matchMedia", query);
    Object.assign(frame.contentWindow!, { matchMedia: query });
    return frame.contentDocument!;
  }

  function open(copy = vi.fn()) {
    const host = document.body.appendChild(document.createElement("div"));
    const data = vi.fn();
    const view = createXtermView(
      { data, resize: () => {}, paste: () => {} },
      { cols: 80, rows: 24 },
      {
        ...{ host, tabId: "a", settings: makeSettings({ copyOnSelect: true }), claudeTab: () => false },
        ...{ schemes: [makeScheme("DogEar", "#101014", "#d6d7db")], copy },
      } as never,
    );
    view.show();
    return { view, element: host.firstElementChild as HTMLElement, data, copy, host };
  }
  const listened = (page: Document) => vi.spyOn(page, "addEventListener");
  const types = (spy: ReturnType<typeof listened>) => spy.mock.calls.map(([type]) => type);

  // xterm.js 6 keeps that document in a private field, which `reopen` replaces. When this fails
  // after an update, look for the field that took its place in `CoreBrowserTerminal`.
  it("has xterm.js listen there for the release of a button that a program is told of", async () => {
    const page = other();
    const { view, element } = open();
    await new Promise<void>((done) => view.write("\x1b[?1002h\x1b[?1006h", done));
    const press = () =>
      element.querySelector(".xterm")!.dispatchEvent(new MouseEvent("mousedown", { button: 0, bubbles: true, cancelable: true }));
    const release = (on: Document) => on.dispatchEvent(new MouseEvent("mouseup", { button: 0 }));

    const here = listened(document);
    press();
    expect(types(here)).toEqual(expect.arrayContaining(["mouseup", "mousemove"]));
    release(document);
    here.mockClear();

    const there = listened(page);
    view.moveTo(page.body);
    expect([element.ownerDocument, element.parentElement]).toEqual([page, page.body]);
    press();
    expect(types(there)).toEqual(expect.arrayContaining(["mouseup", "mousemove"]));
    expect(types(here).filter((t) => t.startsWith("mouse"))).toEqual([]);
    release(page);
    view.dispose();
  });

  it("is drawn anew, keeps its text and tells no size by itself", async () => {
    const page = other();
    const refresh = vi.spyOn(Terminal.prototype, "refresh");
    const resized = vi.fn();
    const host = document.body.appendChild(document.createElement("div"));
    const view = createXtermView(
      { data: () => {}, resize: resized, paste: () => {} },
      { cols: 80, rows: 24 },
      { host, settings: makeSettings(), schemes: [makeScheme("DogEar", "#101014", "#d6d7db")] } as never,
    );
    view.show();
    await new Promise<void>((done) => view.write("kept", done));
    refresh.mockClear();
    view.moveTo(page.body);
    expect(refresh).toHaveBeenCalledWith(0, 23);
    expect(await view.history()).toContain("kept");
    expect(resized).not.toHaveBeenCalled();
    view.dispose();
    expect(page.body.childElementCount).toBe(0);
  });

  it("copies on a release in the window it is in, and no longer on one in the other", () => {
    vi.spyOn(Terminal.prototype, "getSelection").mockReturnValue("text");
    const page = other();
    const { view, element, copy } = open();
    const fire = (type: string, target: EventTarget) => target.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0 }));
    // Pressed before the move: that gesture is over.
    fire("mousedown", element);
    view.moveTo(page.body);
    fire("mouseup", page.defaultView!);
    expect(copy).not.toHaveBeenCalled();
    fire("mousedown", element);
    fire("mouseup", window);
    expect(copy).not.toHaveBeenCalled();
    fire("mouseup", page.defaultView!);
    expect(copy).toHaveBeenCalledTimes(1);
    view.dispose();
    fire("mouseup", page.defaultView!);
    expect(copy).toHaveBeenCalledTimes(1);
  });
});

describe("a terminal resized before it counts as visible", () => {
  // The window of the page, which is not the global object here.
  const page = document.defaultView!;
  const own = ["matchMedia", "IntersectionObserver", "requestAnimationFrame"].map(
    (name) => [name, Object.getOwnPropertyDescriptor(page, name)] as const,
  );
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    for (const [name, was] of own) {
      if (was) Object.defineProperty(page, name, was);
      else Reflect.deleteProperty(page, name);
    }
  });

  /** 200 lines in 30 rows. As in a browser, being on screen is reported only after a frame: here never. */
  async function hidden() {
    const query = () => ({ matches: false, addListener() {}, removeListener() {} });
    vi.stubGlobal("matchMedia", query);
    const due: FrameRequestCallback[] = [];
    const frame = () => {
      for (const callback of due.splice(0)) callback(0);
    };
    Object.assign(page, {
      matchMedia: query,
      requestAnimationFrame: (callback: FrameRequestCallback) => due.push(callback),
      IntersectionObserver: class {
        constructor(private report: (entries: { isIntersecting: boolean }[]) => void) {}
        observe() {
          this.report([{ isIntersecting: false }]);
        }
        disconnect() {}
      },
    });
    // Cells of 8 by 16.
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(256);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(16);
    const open = vi.spyOn(Terminal.prototype, "open");
    const view = createXtermView(
      { data: () => {}, resize: () => {}, paste: () => {} },
      { cols: 80, rows: 30 },
      { host: document.body, settings: makeSettings(), schemes: [makeScheme("DogEar", "#101014", "#d6d7db")] } as never,
    );
    view.show();
    const write = (text: string) => new Promise<void>((done) => view.write(text, done));
    await write(Array.from({ length: 200 }, (_, i) => `line ${i}`).join("\r\n"));
    frame();
    const terminal = open.mock.contexts[0] as Terminal;
    const buffer = terminal.buffer.active;
    const last = () => buffer.getLine(buffer.viewportY + terminal.rows - 1)!.translateToString(true);
    return { view, terminal, buffer, write, last, frame };
  }

  // The viewport of xterm.js 6 goes by the height of the renderer, which `resizeUnseen` keeps right
  // through private fields. When this fails after an update, look for them in `RenderService`.
  it("stays at the end with fewer rows and follows the output", async () => {
    const { view, buffer, write, last, frame } = await hidden();
    view.resize({ cols: 80, rows: 10 });
    frame();
    expect(last()).toBe("line 199");
    await write("\r\nmore\r\nand more");
    expect([buffer.viewportY, last()]).toEqual([buffer.baseY, "and more"]);
    view.dispose();
  });

  it("stays at the text being read when it was scrolled up", async () => {
    const { view, terminal, write, last, frame } = await hidden();
    terminal.scrollLines(-50);
    expect(last()).toBe("line 149");
    view.resize({ cols: 80, rows: 10 });
    frame();
    await write("\r\nmore");
    expect(last()).toBe("line 149");
    view.dispose();
  });
});

import { describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { FakeBackend, makeProject, makeTab } from "../testing/fakeBackend";
import { FakeView } from "../testing/fakeView";
import { AppController } from "./controller";
import { handleKey, handleMouseUp } from "./keyboard";

async function setup() {
  let view!: FakeView;
  const backend = new FakeBackend([makeProject("p", [makeTab("a")])]);
  const app = new AppController(backend, (_, events) => {
    return (view = new FakeView(events));
  });
  await app.boot();
  await new Promise((r) => setTimeout(r, 0));
  const terminal = document.createElement("div");
  terminal.className = "terminal";
  const textarea = terminal.appendChild(document.createElement("textarea"));
  const button = document.createElement("button");
  const copy = vi.fn();
  function press(target: Element, init: KeyboardEventInit) {
    document.body.append(terminal, button);
    const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
    const reached = vi.fn();
    const listener = (e: Event) => handleKey(e as KeyboardEvent, app, copy);
    window.addEventListener("keydown", listener, true);
    target.addEventListener("keydown", reached, { once: true });
    target.dispatchEvent(event);
    window.removeEventListener("keydown", listener, true);
    target.removeEventListener("keydown", reached);
    return { prevented: event.defaultPrevented, reached: reached.mock.calls.length > 0 };
  }
  return { app, backend, view, textarea, button, copy, press };
}

describe("handleKey", () => {
  it("copies with Ctrl+C only when something is selected", async () => {
    const { view, textarea, copy, press } = await setup();
    const ctrlC = { code: "KeyC", ctrlKey: true };
    expect(press(textarea, ctrlC)).toEqual({ prevented: false, reached: true });
    view.selection = "abc";
    expect(press(textarea, ctrlC)).toEqual({ prevented: true, reached: false });
    expect(copy).toHaveBeenCalledWith("abc");
  });

  it("copies nothing and interrupts nothing for a selection of blank space", async () => {
    const { view, textarea, copy, press } = await setup();
    view.blank = true;
    expect(press(textarea, { code: "KeyC", ctrlKey: true })).toEqual({ prevented: true, reached: false });
    expect(copy).not.toHaveBeenCalled();
  });

  it("lets the webview paste, keeping the key away from xterm", async () => {
    const { view, textarea, button, press } = await setup();
    expect(press(textarea, { code: "KeyV", ctrlKey: true })).toEqual({ prevented: false, reached: false });
    const focused = view.focused;
    press(button, { code: "KeyV", ctrlKey: true, shiftKey: true });
    expect(view.focused).toBe(focused + 1);
  });

  it("passes other keys on, suppressing harmful browser defaults", async () => {
    const { textarea, press } = await setup();
    expect(press(textarea, { code: "KeyR", ctrlKey: true })).toEqual({ prevented: true, reached: true });
    expect(press(textarea, { code: "KeyT", ctrlKey: true })).toEqual({ prevented: false, reached: true });
    expect(press(textarea, { code: "Escape" })).toEqual({ prevented: false, reached: true });
  });
});

const flush = () => new Promise((r) => setTimeout(r, 0));
const newTab = { code: "KeyT", ctrlKey: true, shiftKey: true };

describe("handleKey guards", () => {
  it("sends ESC CR for Shift+Enter and keeps the key from xterm", async () => {
    const { backend, textarea, press } = await setup();
    const result = press(textarea, { code: "Enter", shiftKey: true });
    await flush();
    expect(result).toEqual({ prevented: true, reached: false });
    expect(backend.writes.map((w) => w.text)).toEqual(["\x1b\r"]);
  });

  it("runs no shortcut under a dialog", async () => {
    const { app, backend, textarea, press } = await setup();
    backend.emitClose({ busy: [] });
    expect(get(app.state).dialog).not.toBeNull();
    expect(press(textarea, newTab)).toEqual({ prevented: false, reached: true });
    press(textarea, { code: "Enter", shiftKey: true });
    await flush();
    expect(backend.calls.some((c) => c[0] === "tabCreate")).toBe(false);
    expect(backend.writes).toEqual([]);
  });

  it("leaves the keys of an input method alone", async () => {
    const { backend, textarea, press } = await setup();
    expect(press(textarea, { ...newTab, isComposing: true })).toEqual({
      prevented: false,
      reached: true,
    });
    await flush();
    expect(backend.calls.some((c) => c[0] === "tabCreate")).toBe(false);
  });
});

describe("handleMouseUp", () => {
  it("gives the focus back after a click on nothing that takes the keyboard", async () => {
    const { app, view } = await setup();
    await flush();
    const click = async (html: string) => {
      document.body.innerHTML = html;
      const before = view.focused;
      handleMouseUp(document.querySelector("#t"), app);
      await flush();
      document.body.innerHTML = "";
      return view.focused - before;
    };
    expect(await click('<nav id="t"></nav>')).toBe(1);
    expect(await click('<button id="t"></button>')).toBe(1);
    expect(await click('<input id="t">')).toBe(0);
    expect(await click('<dialog><button id="t"></button></dialog>')).toBe(0);
    expect(await click('<div role="menu"><button id="t"></button></div>')).toBe(0);
    expect(await click('<div class="terminal"><div id="t"></div></div>')).toBe(0);
    expect(await click('<button id="t"></button><div role="menu"></div>')).toBe(0);
  });
});

describe("F6", () => {
  async function withSidebar() {
    const all = await setup();
    document.body.innerHTML = "";
    const sidebar = document.body.appendChild(document.createElement("nav"));
    sidebar.className = "sidebar";
    sidebar.innerHTML = `<button class="project">other</button><button class="project" aria-current="true">p</button>`;
    return { ...all, project: sidebar.querySelectorAll("button")[1] };
  }
  const f6 = { code: "F6", key: "F6" };

  it("goes from the terminal to the active project and back, without reaching either", async () => {
    const { view, textarea, project, press } = await withSidebar();
    expect(press(textarea, f6)).toEqual({ prevented: true, reached: false });
    expect(document.activeElement).toBe(project);
    const focused = view.focused;
    expect(press(project, f6)).toEqual({ prevented: true, reached: false });
    expect(view.focused).toBe(focused + 1);
  });

  it("goes to the terminal from anywhere else, an input too", async () => {
    const { view, button, press } = await withSidebar();
    const input = document.body.appendChild(document.createElement("input"));
    const focused = view.focused;
    press(button, f6);
    press(input, f6);
    expect(view.focused).toBe(focused + 2);
  });

  it("leaves F6 with modifiers to the program", async () => {
    const { textarea, press } = await withSidebar();
    expect(press(textarea, { ...f6, shiftKey: true })).toEqual({ prevented: false, reached: true });
    expect(press(textarea, { ...f6, ctrlKey: true })).toEqual({ prevented: false, reached: true });
  });

  it("does nothing while a dialog or Settings is open", async () => {
    const { app, view, button, press } = await withSidebar();
    app.openSettings();
    const focused = view.focused;
    press(button, f6);
    expect(view.focused).toBe(focused);
  });
});

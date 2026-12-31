import { flushSync, mount, unmount } from "svelte";
import { get } from "svelte/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "../App.svelte";
import { FakeBackend, makeFileTab, makeProject, makeTab } from "../lib/testing/fakeBackend";
import { FakeFiles } from "../lib/testing/fakeFiles";
import { menu } from "./menu";

vi.hoisted(() => {
  HTMLCanvasElement.prototype.getContext = () => null;
  // jsdom lays nothing out, and the editor measures.
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
});
vi.mock("../lib/terminal/xtermView", async () => {
  const { FakeView } = await import("../lib/testing/fakeView");
  return {
    createXtermView: (events: never, size: never, env: { host: HTMLElement }) => {
      const view = new FakeView(events, size);
      const element = env.host.appendChild(document.createElement("div"));
      element.className = "terminal";
      const textarea = element.appendChild(document.createElement("textarea"));
      view.focus = () => textarea.focus();
      return view;
    },
  };
});

const root = "C:\\work\\p1";
const settle = async () => {
  for (let i = 0; i < 4; i++) await new Promise((done) => setTimeout(done, 5));
  flushSync();
};

let mounted: ReturnType<typeof mount> | null = null;
afterEach(() => {
  if (mounted) void unmount(mounted);
  mounted = null;
  menu.set(null);
  document.body.innerHTML = "";
});

async function show(extra: Parameters<typeof makeProject>[2] = {}) {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  // jsdom has no modal dialogs.
  Element.prototype.scrollIntoView = () => {};
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  const files = new FakeFiles({ [`${root}\\one.ts`]: "1\n", [`${root}\\src\\two.ts`]: "2\n" });
  const backend = new FakeBackend([makeProject("p1", [makeTab("t")], extra), makeProject("p2")]);
  mounted = mount(App, { target: document.body, props: { backend, files } });
  await settle();
  const find = (selector: string) => document.querySelector<HTMLElement>(selector);
  const row = (name: string) =>
    [...document.querySelectorAll<HTMLElement>(".files [role=treeitem]")].find((el) => el.querySelector(".name")?.textContent === name)!;
  const key = async (target: Element, init: KeyboardEventInit) => {
    target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
    await settle();
  };
  const called = (name: string) => backend.calls.filter((c) => c[0] === name);
  return { backend, files, find, row, key, called };
}

it("names in the tooltip the shortcut the setting leaves for terminals", async () => {
  const { backend, find, row, key } = await show();
  const title = () => find('[aria-label="Go to a file, project or tab"]')!.title;
  expect(title()).toBe("Go to a file, project or tab (Ctrl+P)");
  find('[aria-label="Settings"]')!.click();
  await settle();
  const box = [...document.querySelectorAll("label.check")].find((l) => l.textContent!.includes("Ctrl+P"))!;
  box.querySelector("input")!.click();
  await settle();
  button("Save").click();
  await settle();
  expect(backend.settings.ctrlPOpensFiles).toBe(false);
  expect(title()).toBe("Go to a file, project or tab (Ctrl+Shift+P)");
});

const click = async (element: HTMLElement) => {
  element.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  element.click();
  await settle();
};
const choose = async (row: HTMLElement, label: string) => {
  row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  get(menu)!.items.find((item) => item.label === label)!.run!();
  await settle();
};
const button = (text: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent!.trim() === text)!;

describe("file tree in the sidebar", () => {
  it("opens a file, keeps the keyboard after a folder, and starts a terminal in it", async () => {
    const { find, row, called } = await show();
    await click(row("src"));
    expect(document.activeElement).toBe(find(".files [role=tree]"));
    await choose(row("src"), "Open terminal here");
    expect(called("tabCreate").at(-1)).toEqual(["tabCreate", "p1", "shell", null, `${root}\\src`]);
    await click(row("two.ts"));
    expect(called("fileTabOpen").at(-1)![2]).toBe(`${root}\\src\\two.ts`);
  });

  it("asks before it deletes, and tells the tabs", async () => {
    const { files, find, row } = await show();
    await click(row("one.ts"));
    await choose(row("one.ts"), "Delete");
    const dialog = find("dialog")!;
    expect(dialog.textContent).toContain("Recycle Bin");
    expect(dialog.textContent).toContain(`${root}\\one.ts`);
    await click(button("Cancel"));
    expect(files.exists(`${root}\\one.ts`)).toBe(true);
    await choose(row("one.ts"), "Delete");
    await click([...find("dialog")!.querySelectorAll("button")].at(-1)!);
    expect(files.exists(`${root}\\one.ts`)).toBe(false);
  });

  it("is not there for a missing project folder", async () => {
    const { find } = await show({ missing: true });
    expect(find(".files")).toBeNull();
  });
});

describe("quick open in the app", () => {
  const ctrlP = { key: "p", code: "KeyP", ctrlKey: true };

  it("gives the focus back on Escape", async () => {
    const { find, key } = await show();
    const terminal = find(".terminal textarea")!;
    terminal.focus();
    await key(terminal, ctrlP);
    const input = find("[role=combobox]")!;
    expect(document.activeElement).toBe(input);
    await key(input, { key: "Escape", code: "Escape" });
    expect(find("[role=combobox]")).toBeNull();
    expect(document.activeElement).toBe(terminal);
  });

  it("opens the chosen file", async () => {
    const { find, key, called } = await show();
    const terminal = find(".terminal textarea")!;
    await key(terminal, ctrlP);
    const input = find("[role=combobox]") as HTMLInputElement;
    input.value = "two:2";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
    await key(input, { key: "Enter", code: "Enter" });
    expect(find("[role=combobox]")).toBeNull();
    expect(called("fileTabOpen").at(-1)![2]).toBe(`${root}\\src\\two.ts`);
  });
});

// The sections of the sidebar: their order, collapsing, hiding, resizing and what is saved.
import { flushSync, mount, unmount } from "svelte";
import { get } from "svelte/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "../App.svelte";
import { defaultSections, patchSection } from "../lib/state/sections";
import { FakeBackend, makeProject, makeTab } from "../lib/testing/fakeBackend";
import { FakeFiles } from "../lib/testing/fakeFiles";
import { menu } from "./menu";

vi.hoisted(() => {
  HTMLCanvasElement.prototype.getContext = () => null;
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

const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((done) => setTimeout(done, 10));
  flushSync();
};

let mounted: ReturnType<typeof mount> | null = null;
afterEach(() => {
  if (mounted) void unmount(mounted);
  mounted = null;
  menu.set(null);
  document.body.innerHTML = "";
});

async function show(change: (backend: FakeBackend) => void = () => {}) {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => {};
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  const backend = new FakeBackend([makeProject("p1", [makeTab("t")]), makeProject("p2")]);
  change(backend);
  const files = new FakeFiles({ "C:\\work\\p1\\one.ts": "1\n" });
  mounted = mount(App, { target: document.body, props: { backend, files } });
  await settle();
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)!;
  const head = (id: string) => find(`[data-section="${id}"] [data-section-head]`);
  const order = () =>
    [...document.querySelectorAll<HTMLElement>("[data-section]")].map((e) => e.dataset.section).join(" ");
  const context = async (target: Element) => {
    target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    await settle();
  };
  const items = () => get(menu)!.items.map((i) => i.label);
  const run = async (label: string) => {
    const item = [...document.querySelectorAll<HTMLButtonElement>("[role=menu] button")].find(
      (b) => b.querySelector(".label")?.textContent === label,
    )!;
    item.click();
    await settle();
  };
  const key = async (target: Element, name: string) => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key: name, code: name, bubbles: true, cancelable: true }));
    await settle();
  };
  const reads = () => backend.calls.filter((c) => c[0] === "sessionsList").length;
  const saved = () => backend.snapshot.panels.sections;
  return { backend, find, head, order, context, items, run, key, reads, saved };
}

describe("sections of the sidebar", () => {
  it("come in the saved order, collapsed and hidden as they were", async () => {
    const sections = patchSection([...defaultSections()].reverse(), "past", { hidden: true });
    const { order, head, reads } = await show((b) => (b.snapshot.panels.sections = sections));
    expect(order()).toBe("files projects");
    expect(head("files").getAttribute("aria-expanded")).toBe("true");
    expect(reads()).toBe(0);
  });

  it("move by the menu of a heading, which the keyboard keeps", async () => {
    const { head, order, context, items, run, saved } = await show();
    expect(order()).toBe("projects past files");
    head("past").focus();
    await context(head("past"));
    expect(items()).toEqual(["Move up", "Move down", "Hide", "Sidebar sections", "What the marks mean"]);
    await run("Move up");
    expect(order()).toBe("past projects files");
    expect(document.activeElement).toBe(head("past"));
    expect(saved().map((s) => s.id)).toEqual(["past", "projects", "files"]);
    await context(head("projects"));
    expect(items()).toEqual(["New project group", "Move up", "Move down", "Sidebar sections", "What the marks mean"]);
  });

  it("hide and come back from the ticks, of which the projects cannot be taken", async () => {
    const { find, head, order, context, run, saved } = await show();
    await context(head("files"));
    await run("Hide");
    expect(order()).toBe("projects past");
    expect(saved()[2].hidden).toBe(true);
    // The empty part of the sidebar.
    await context(find(".sidebar .version"));
    const ticks = get(menu)!.items;
    expect(ticks.map((i) => [i.label, i.checked, !!i.disabled])).toEqual([
      ["Projects", true, true],
      ["Past sessions", true, false],
      ["Files", false, false],
      ["What the marks mean", undefined, false],
    ]);
    await run("Files");
    expect(order()).toBe("projects past files");
    await context(head("past"));
    await run("Sidebar sections");
    expect(document.querySelectorAll("[role=menuitemcheckbox]")).toHaveLength(3);
  });

  it("are ticked and put back in the default order in Settings", async () => {
    const { find, order } = await show((b) => (b.snapshot.panels.sections = [...defaultSections()].reverse()));
    find('[aria-label="Settings"]').click();
    await settle();
    const group = find('dialog [aria-label="Sidebar sections"]');
    const boxes = [...group.querySelectorAll("input")];
    expect(boxes.map((b) => [b.checked, b.disabled])).toEqual([[true, false], [true, false], [true, true]]);
    boxes[0].click();
    await settle();
    expect(order()).toBe("past projects");
    [...document.querySelectorAll("button")].find((b) => b.textContent === "Restore the default order")!.click();
    await settle();
    expect(order()).toBe("projects past");
  });

  it("read the past sessions only while their list is on screen", async () => {
    const { head, context, run, reads } = await show();
    expect(reads()).toBe(0);
    head("past").click();
    await settle();
    expect(reads()).toBe(1);
    await context(head("past"));
    await run("Hide");
    head("projects").click();
    await settle();
    expect(reads()).toBe(1);
  });

  it("read a list left open once the sidebar is drawn", async () => {
    const { reads } = await show(
      (b) => (b.snapshot.panels.sections = patchSection(defaultSections(), "past", { collapsed: false })),
    );
    expect(reads()).toBe(1);
  });

  it("collapse the projects, which F6 opens again", async () => {
    const { find, head, key, saved } = await show();
    head("projects").click();
    await settle();
    expect(document.querySelector(".sidebar .tree")).toBeNull();
    expect(saved()[0].collapsed).toBe(true);
    find(".terminal textarea").focus();
    await key(find(".terminal textarea"), "F6");
    expect(document.activeElement).toBe(find(".sidebar .project[aria-current='true']"));
    expect(saved()[0].collapsed).toBe(false);
  });

  it("have a separator towards the one that takes the rest, moved by the arrows", async () => {
    const { find, head, key, backend } = await show();
    const grip = () => find('[aria-label="Height of the file tree"]');
    expect(document.querySelector('[aria-label="Height of past sessions"]')).toBeNull();
    await key(grip(), "ArrowUp");
    expect(grip().getAttribute("aria-valuenow")).toBe("236");
    head("past").click();
    await settle();
    await key(find('[aria-label="Height of past sessions"]'), "ArrowDown");
    expect(find('[aria-label="Height of past sessions"]').getAttribute("aria-valuenow")).toBe("204");
    await new Promise((done) => setTimeout(done, 600));
    expect(backend.snapshot.panels.filesHeight).toBe(236);
    // Above the one that takes the rest, its separator is below it.
    head("projects").click();
    await settle();
    await key(find('[data-section="past"] [role=slider]'), "ArrowDown");
    expect(find('[data-section="past"] [role=slider]').className).toContain("bottom");
    expect(find('[data-section="past"] [role=slider]').getAttribute("aria-valuenow")).toBe("220");
  });

  it("move by dragging a heading, unless Escape ends it", async () => {
    const { head, order } = await show();
    const box = (top: number, height: number) => new DOMRect(0, top, 200, height);
    const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const id = (this as HTMLElement).dataset?.section;
      if (id) return box({ projects: 0, past: 300, files: 330 }[id]!, { projects: 300, past: 30, files: 200 }[id]!);
      return box(0, 600);
    });
    const pointer = (target: EventTarget, type: string, y: number) =>
      target.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, buttons: 1, clientX: 50, clientY: y }));

    pointer(head("files"), "pointerdown", 340);
    pointer(window, "pointermove", 50);
    const line = document.querySelector<HTMLElement>(".drop-line")!;
    expect(line.hidden).toBe(false);
    expect(line.style.top).toBe("-1px");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await settle();
    expect(document.querySelector(".drop-line")).toBeNull();
    expect(order()).toBe("projects past files");

    pointer(head("files"), "pointerdown", 340);
    pointer(window, "pointermove", 50);
    pointer(window, "pointerup", 50);
    await settle();
    expect(order()).toBe("files projects past");
    rect.mockRestore();
  });
});

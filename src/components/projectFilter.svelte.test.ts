// The project filter of the sidebar: what it shows, its keys, and Ctrl+Shift+F.
import { flushSync, mount, unmount } from "svelte";
import { get } from "svelte/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppController } from "../lib/state/controller";
import { handleKey } from "../lib/state/keyboard";
import { FakeBackend, makeGroup, makeProject, makeTab } from "../lib/testing/fakeBackend";
import { FakeFiles } from "../lib/testing/fakeFiles";
import { FakeView } from "../lib/testing/fakeView";
import { menu } from "./menu";
import Sidebar from "./Sidebar.svelte";

const flush = async () => {
  for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0));
  flushSync();
};
const mounted: Record<string, unknown>[] = [];
Element.prototype.scrollIntoView ??= () => {};
globalThis.CSS ??= { escape: (text: string) => text } as typeof CSS;
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
afterEach(async () => {
  for (const component of mounted.splice(0)) await unmount(component);
  document.body.innerHTML = "";
});

async function shown(extra = 0) {
  const project = (id: string, projectGroupId: string | null = null) =>
    makeProject(id, [makeTab(`t${id}`)], { projectGroupId, missing: true });
  const backend = new FakeBackend([
    project("alpha"),
    project("beta", "G"),
    project("gamma", "G"),
    project("delta"),
    ...Array.from({ length: extra }, (_, i) => project(`more${i}`)),
  ]);
  backend.snapshot.projectGroups = [makeGroup("G", { name: "Garden", collapsed: true })];
  const app = new AppController(backend, (_, events, size) => new FakeView(events, size), new FakeFiles());
  await app.boot();
  mounted.push(mount(Sidebar, { target: document.body, props: { app } }));
  await flush();
  return { app, backend, state: () => get(app.state) };
}

const field = () => document.querySelector<HTMLInputElement>("[aria-label='Filter projects']");
const names = () => [...document.querySelectorAll(".tree [role='treeitem'] .name")].map((n) => n.textContent);
const marks = () => [...document.querySelectorAll(".tree mark")].map((m) => m.textContent);
const type = async (text: string) => {
  field()!.value = text;
  field()!.dispatchEvent(new Event("input", { bubbles: true }));
  await flush();
};
const key = async (name: string) => {
  field()!.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));
  await flush();
};
const calls = (backend: FakeBackend, name: string) => backend.calls.filter((c) => c[0] === name);

describe("the project filter", () => {
  it("waits for its key with few projects, and is there with many", async () => {
    const { app } = await shown();
    expect(field()).toBeNull();
    await app.focusProjectFilter();
    await flush();
    expect(document.activeElement).toBe(field());
    field()!.blur();
    await flush();
    expect(field()).toBeNull();
    for (const component of mounted.splice(0)) await unmount(component);
    document.body.innerHTML = "";
    await shown(4);
    expect(field()).not.toBeNull();
  });

  it("narrows the tree as typed, into collapsed groups, saving and activating nothing", async () => {
    const { backend } = await shown(4);
    const before = backend.calls.length;
    await type("gam");
    expect(names()).toEqual(["Garden", "gamma"]);
    expect(marks()).toEqual(["gam"]);
    await type("gard");
    expect(names()).toEqual(["Garden", "beta", "gamma"]);
    await type("zzz");
    expect(names()).toEqual([]);
    expect(document.querySelector(".no-match")).not.toBeNull();
    await type("");
    expect(names()).toContain("Garden");
    expect(names()).not.toContain("gamma");
    expect(backend.calls.length).toBe(before);
  });

  it("chooses with the arrows, opens on Enter and clears", async () => {
    const { backend } = await shown(4);
    field()!.focus();
    await type("gard");
    const chosen = () => document.querySelector(".row.chosen .name")?.textContent;
    expect(chosen()).toBe("beta");
    await key("ArrowUp");
    expect(chosen()).toBe("gamma");
    await key("Enter");
    expect(calls(backend, "projectActivate").at(-1)).toEqual(["projectActivate", "gamma"]);
    expect(field()!.value).toBe("");
    expect(document.activeElement).not.toBe(field());
  });

  it("clears on Escape, and with nothing typed gives the keyboard back", async () => {
    const { app } = await shown(4);
    const focus = vi.spyOn(app, "focusTerminal");
    field()!.focus();
    await type("al");
    await key("Escape");
    expect(field()!.value).toBe("");
    expect(document.activeElement).toBe(field());
    await key("Escape");
    expect(document.activeElement).not.toBe(field());
    expect(focus).toHaveBeenCalled();
  });

  it("comes with Ctrl+Shift+F, out of a collapsed section and the Sessions view, but not under Settings", async () => {
    const { app, state } = await shown();
    const press = async () => {
      const event = new KeyboardEvent("keydown", { code: "KeyF", key: "F", ctrlKey: true, shiftKey: true, cancelable: true });
      document.body.addEventListener("keydown", (e) => handleKey(e, app, () => {}), { once: true });
      document.body.dispatchEvent(event);
      await flush();
      return event.defaultPrevented;
    };
    app.openSettings();
    await press();
    expect(field()).toBeNull();
    app.closeSettings();
    app.toggleSection("projects");
    app.showSessions();
    await flush();
    expect(await press()).toBe(true);
    expect(state().sessionsOpen).toBe(false);
    expect(document.activeElement).toBe(field());
  });

  const press = async (code: string, extra: KeyboardEventInit, app: AppController) => {
    const terminal = document.body.appendChild(document.createElement("div"));
    terminal.className = "terminal";
    terminal.tabIndex = 0;
    terminal.focus();
    terminal.addEventListener("keydown", (e) => handleKey(e, app, () => {}), { once: true });
    terminal.dispatchEvent(new KeyboardEvent("keydown", { code, key: code, cancelable: true, ...extra }));
    await flush();
  };

  it("is cleared by F6 when it hides the project on screen", async () => {
    const { app, state } = await shown(4);
    await type("zzz");
    expect(names()).toEqual([]);
    await press("F6", {}, app);
    expect(field()!.value).toBe("");
    const active = document.querySelector(".sidebar .project[aria-current='true']");
    expect(active).not.toBeNull();
    expect(document.activeElement).toBe(active);
    expect(state().snapshot!.activeProjectId).toBe("alpha");
  });

  it.each(["New group", "New project group"])("is cleared by %s, so that the name field is seen", async (label) => {
    await shown(4);
    await type("delta");
    document
      .querySelector("[data-row='project:delta'] [role='treeitem']")!
      .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    await flush();
    get(menu)!.items.find((i) => i.label === label)!.run!();
    await flush();
    expect(field()!.value).toBe("");
    expect(document.querySelector(".tree input")).not.toBeNull();
  });

  it("is cleared by New project group of the empty part of the list", async () => {
    await shown(4);
    await type("delta");
    document.querySelector(".section.projects .add")!
      .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    await flush();
    get(menu)!.items.find((i) => i.label === "New project group")!.run!();
    await flush();
    expect(field()!.value).toBe("");
    expect(document.querySelector(".tree input")).not.toBeNull();
  });

  it("stays, empty, until the click that took the keyboard from it has landed", async () => {
    const { app } = await shown();
    await app.focusProjectFilter();
    await flush();
    const row = document.querySelector<HTMLElement>("[data-row='project:delta'] [role='treeitem']")!;
    row.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    row.focus();
    await flush();
    expect(field()).not.toBeNull();
    row.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }));
    await flush();
    expect(field()).toBeNull();
  });
});

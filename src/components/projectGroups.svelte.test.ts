// Groups of projects in the tree, the Sessions view, Ctrl+digits and drops from outside.
import { flushSync, mount, unmount } from "svelte";
import { get } from "svelte/store";
import { afterEach, describe, expect, it } from "vitest";
import { AppController } from "../lib/state/controller";
import { FakeBackend, makeGroup, makeProject, makeTab } from "../lib/testing/fakeBackend";
import { FakeFiles } from "../lib/testing/fakeFiles";
import { FakeView } from "../lib/testing/fakeView";
import { menu } from "./menu";
import MainArea from "./MainArea.svelte";
import Menu from "./Menu.svelte";
import SessionsView from "./SessionsView.svelte";
import Sidebar from "./Sidebar.svelte";

const flush = async () => {
  for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0));
  flushSync();
};
const mounted: Record<string, unknown>[] = [];
// jsdom has neither.
Element.prototype.scrollIntoView ??= () => {};
globalThis.CSS ??= { escape: (text: string) => text } as typeof CSS;
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
afterEach(async () => {
  for (const component of mounted.splice(0)) await unmount(component);
  menu.set(null);
  document.body.innerHTML = "";
});

/** Missing folders, so that nothing is watched, unless the tabs are to run. */
async function shown({ collapsed = false, missing = true } = {}) {
  const project = (id: string, projectGroupId: string | null = null) =>
    makeProject(id, [makeTab(`t${id}`, { profileId: "claude" })], { projectGroupId, missing });
  const backend = new FakeBackend([project("a"), project("b", "G"), project("c", "G"), project("d")]);
  backend.snapshot.projectGroups = [
    makeGroup("G", { name: "Garden", color: "#6c95e0", collapsed }),
    makeGroup("E", { name: "Empty" }),
  ];
  const app = new AppController(backend, (_, events, size) => new FakeView(events, size), new FakeFiles());
  await app.boot();
  for (const Component of [Sidebar, Menu]) {
    mounted.push(mount(Component, { target: document.body, props: { app } }));
  }
  await flush();
  return { app, backend, state: () => get(app.state) };
}

const rows = () => [...document.querySelectorAll<HTMLElement>(".tree [role='treeitem']:not(.tab)")];
const name = (element: Element) => element.querySelector(".name")!.textContent;
const row = (text: string) => rows().find((r) => name(r) === text)!;
const outline = () => rows().map((r) => `${r.getAttribute("aria-level")} ${name(r)}`);
const press = async (element: HTMLElement, key: string, extra: KeyboardEventInit = {}) => {
  element.focus();
  element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...extra }));
  await flush();
};
const context = async (element: Element) => {
  element.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  await flush();
};
const labels = () =>
  [...document.querySelectorAll("[role='menu'] button")].map((b) => b.textContent!.trim());
const choose = async (text: string) => {
  const items = [...document.querySelectorAll<HTMLButtonElement>("[role='menu'] button")];
  items.find((b) => b.textContent!.trim() === text)!.click();
  await flush();
};

describe("project groups in the tree", () => {
  it("gives the drag of a project row something to measure its indent by", async () => {
    await shown();
    for (const row of document.querySelectorAll(".tree [data-row^='project:']")) {
      expect(row.querySelector("[data-indent]")).not.toBeNull();
    }
    expect(document.querySelector(".tree [data-row^='projectGroup'] [data-indent]")).toBeNull();
  });

  it("lists the groups with their projects, and the empty ones last", async () => {
    await shown();
    expect(outline()).toEqual(["1 a", "1 Garden", "2 b", "2 c", "1 d", "1 Empty"]);
  });

  it("collapses with the arrows, keeping the active project, which stays after activating another", async () => {
    const { app } = await shown();
    await app.activateProject("c");
    await press(row("Garden"), "ArrowLeft");
    expect(outline()).toEqual(["1 a", "1 Garden", "2 c", "1 d", "1 Empty"]);
    await app.activateProject("b");
    await flush();
    expect(outline()).toEqual(["1 a", "1 Garden", "2 b", "1 d", "1 Empty"]);
    expect(row("Garden").getAttribute("aria-expanded")).toBe("false");
  });

  it("counts for Ctrl+digits only what is on screen", async () => {
    const { app, state } = await shown({ collapsed: true });
    await app.run({ type: "project", index: 1 });
    expect(state().snapshot!.activeProjectId).toBe("d");
  });

  it("adds up the marks of its projects, also when collapsed", async () => {
    const { app, backend } = await shown({ collapsed: true, missing: false });
    // The area of the terminals, without which none of them starts.
    mounted.push(mount(MainArea, { target: document.body, props: { app } }));
    for (const id of ["b", "c"]) await app.activateProject(id);
    await flush();
    for (const id of ["tb", "tc"]) {
      backend.emitStatus({ tabId: id, state: "working", attention: false, background: false, since: 0 });
    }
    await flush();
    expect(row("Garden").querySelector(".marks")?.getAttribute("aria-label")).toMatch(/^2 /);
    expect(row("a").querySelector(".marks")).toBeNull();
  });

  it("moves a project by the keyboard into and out of a group, and the group itself", async () => {
    await shown();
    const keys = { ctrlKey: true, shiftKey: true };
    await press(row("a"), "ArrowDown", keys);
    expect(outline()).toEqual(["1 Garden", "2 a", "2 b", "2 c", "1 d", "1 Empty"]);
    await press(row("a"), "ArrowUp", keys);
    expect(outline()[0]).toBe("1 a");
    await press(row("Garden"), "ArrowDown", keys);
    expect(outline()).toEqual(["1 a", "1 d", "1 Garden", "2 b", "2 c", "1 Empty"]);
  });

  it("moves a project from its menu", async () => {
    await shown();
    await context(row("a"));
    expect(labels()).toContain("New project group");
    await choose("Move to project group...");
    expect(labels()).toEqual(["Garden", "Empty", "No project group", "New project group"]);
    await choose("Empty");
    expect(outline()).toEqual(["1 Garden", "2 b", "2 c", "1 d", "1 Empty", "2 a"]);
    await context(row("b"));
    await choose("Move to project group...");
    await choose("No project group");
    expect(outline()).toEqual(["1 Garden", "2 c", "1 b", "1 d", "1 Empty", "2 a"]);
  });

  it("makes a group from the section and from its empty space, and names it at once", async () => {
    const { state } = await shown();
    await context(document.querySelector("[data-section='projects'] [data-section-head]")!);
    await choose("New project group");
    const input = () => document.querySelector<HTMLInputElement>("input[aria-label='Project group name']")!;
    input().value = "Harbour";
    await press(input(), "Enter");
    expect(state().snapshot!.projectGroups.map((g) => g.name)).toContain("Harbour");
    await context(document.querySelector("[data-section='projects'] .add")!);
    await choose("New project group");
    expect(state().snapshot!.projectGroups).toHaveLength(4);
    expect(input()).not.toBeNull();
  });

  it("deletes a group with the Delete key, closing nothing", async () => {
    const { state } = await shown();
    await press(row("Garden"), "Delete");
    expect(outline()).toEqual(["1 a", "1 b", "1 c", "1 d", "1 Empty"]);
    expect(state().snapshot!.projects.flatMap((p) => p.tabs)).toHaveLength(4);
  });

  it("takes a folder dropped on a group, and on the heading of the collapsed section", async () => {
    const { app, backend, state } = await shown();
    const offer = app.dropOffer("projects", 1, false, { projectGroup: "G", kinds: ["dir"] })!;
    expect(offer).toMatchObject({ action: "addProject", groupId: "G", label: "Add project to Garden" });
    backend.kinds["C:\\work\\new"] = "dir";
    await app.dropFiles(offer, ["C:\\work\\new"]);
    expect(state().dialog).toMatchObject({ type: "addProjects", groupId: "G" });
    await app.confirmDialog();
    await flush();
    expect(backend.calls.filter((c) => c[0] === "projectAdd")).toEqual([["projectAdd", "C:\\work\\new", "G"]]);
    expect(document.querySelector("h2[data-drop-zone]")).toBeNull();
    app.toggleSection("projects");
    await flush();
    expect(document.querySelector("h2[data-drop-zone='projects']")).not.toBeNull();
  });
});

describe("the Sessions view", () => {
  async function view(groups: boolean) {
    const { app, backend } = await shown();
    if (!groups) {
      await backend.projectGroupDelete("G");
      app.apply(await backend.projectGroupDelete("E"));
    }
    mounted.push(mount(SessionsView, { target: document.body, props: { app } }));
    await flush();
    return app;
  }
  const names = () =>
    [...document.querySelectorAll("tbody tr")].map((r) =>
      r.classList.contains("heading") ? r.textContent!.trim() : r.querySelector(".project")!.textContent!.trim(),
    );

  it("offers nothing about project groups while there is none", async () => {
    await view(false);
    expect(document.querySelector(".sessions select")).toBeNull();
  });

  it("filters and groups by project group", async () => {
    await view(true);
    const select = document.querySelector<HTMLSelectElement>(".sessions select")!;
    select.value = "G";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await flush();
    expect(names()).toEqual(["b", "c"]);
    select.value = "";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    document.querySelector<HTMLInputElement>(".by-group input[type='checkbox']")!.click();
    await flush();
    expect(names()).toEqual(["Garden", "b", "c", "No project group", "a", "d"]);
  });

  it("counts for Close idle the sessions of all projects, also those outside the chosen group", async () => {
    const { app, backend } = await shown({ missing: false });
    // The area of the terminals, without which none of them starts.
    mounted.push(mount(MainArea, { target: document.body, props: { app } }));
    mounted.push(mount(SessionsView, { target: document.body, props: { app } }));
    await app.activateProject("a");
    await flush();
    const since = Date.now() - 5 * 3_600_000;
    backend.emitStatus({ tabId: "ta", state: "waiting", attention: false, background: false, since });
    await flush();
    const select = document.querySelector<HTMLSelectElement>(".sessions select")!;
    select.value = "G";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await flush();
    expect(names()).toEqual(["b", "c"]);
    const button = [...document.querySelectorAll<HTMLButtonElement>(".sessions button")].find((b) =>
      b.textContent!.trim().startsWith("Close idle"),
    )!;
    expect(button.textContent!.trim()).toBe("Close idle (1)");
    expect(button.disabled).toBe(false);
  });
});

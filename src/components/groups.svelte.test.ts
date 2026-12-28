// The tree and the tab bar: two views of one snapshot.
import { flushSync, mount, unmount } from "svelte";
import { get } from "svelte/store";
import { afterEach, describe, expect, it } from "vitest";
import { AppController } from "../lib/state/controller";
import { FakeBackend, makeGroup, makeProject, makeTab } from "../lib/testing/fakeBackend";
import { FakeView } from "../lib/testing/fakeView";
import { menu } from "./menu";
import Menu from "./Menu.svelte";
import TabBar from "./TabBar.svelte";
import Tree from "./Tree.svelte";
import { FakeFiles } from "../lib/testing/fakeFiles";

const flush = async () => {
  for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0));
  flushSync();
};
const mounted: Record<string, unknown>[] = [];
// jsdom has neither.
Element.prototype.scrollIntoView ??= () => {};
afterEach(async () => {
  for (const component of mounted.splice(0)) await unmount(component);
  menu.set(null);
  document.body.innerHTML = "";
});

async function shown() {
  const member = (id: string) => makeTab(id, { groupId: "g", title: `member ${id}` });
  const backend = new FakeBackend([
    makeProject("web", [makeTab("a", { title: "alpha" }), member("b"), member("c")], {
      groups: [makeGroup("g", { name: "Checkout", color: "#6c95e0" }), makeGroup("e", { name: "Empty" })],
    }),
    makeProject("api", [makeTab("d", { title: "delta" })]),
  ]);
  const app = new AppController(backend, (_, events, size) => new FakeView(events, size), new FakeFiles());
  await app.boot();
  for (const Component of [Tree, TabBar, Menu]) {
    mounted.push(mount(Component, { target: document.body, props: { app } }));
  }
  await flush();
  return { app, backend, state: () => get(app.state) };
}

const rows = () => [...document.querySelectorAll<HTMLElement>("[role='treeitem']")];
const row = (name: string) => rows().find((r) => r.querySelector(".name")!.textContent === name)!;
const outline = () =>
  rows().map((r) => `${r.getAttribute("aria-level")} ${r.querySelector(".name")!.textContent}`);
const bar = () => [...document.querySelectorAll(".bar [data-nav]")].map((e) => e.querySelector("span")!.textContent);
const label = () => document.querySelector<HTMLElement>(".bar .label button")!;
const press = async (element: HTMLElement, key: string, extra: KeyboardEventInit = {}) => {
  element.focus();
  element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...extra }));
  await flush();
};
const menuItem = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("[role='menu'] button")].find(
    (b) => b.textContent!.trim() === text,
  )!;

describe("the tree and the bar", () => {
  it("show the same groups and tabs, other projects folded", async () => {
    await shown();
    expect(document.querySelector("[role='tree']")).not.toBeNull();
    expect(outline()).toEqual([
      "1 web",
      "2 alpha",
      "2 Checkout",
      "3 member b",
      "3 member c",
      "2 Empty",
      "1 api",
    ]);
    expect(bar()).toEqual(["alpha", "Checkout", "member b", "member c", "Empty"]);
    expect(row("api").getAttribute("aria-expanded")).toBe("false");
    expect(row("alpha").getAttribute("aria-selected")).toBe("true");
    expect(rows().filter((r) => r.tabIndex === 0)).toEqual([row("alpha")]);
  });

  it("collapse a group together, keeping the tab on screen in sight", async () => {
    const { app } = await shown();
    label().click();
    await flush();
    expect(outline()).not.toContain("3 member b");
    expect(bar()).toEqual(["alpha", "Checkout", "Empty"]);
    expect(row("Checkout").getAttribute("aria-expanded")).toBe("false");
    expect(label().getAttribute("aria-expanded")).toBe("false");

    await app.activateTab("c");
    await flush();
    expect(outline()).toContain("3 member c");
    expect(bar()).toEqual(["alpha", "Checkout", "member c", "Empty"]);
  });

  it("carry the state of a collapsed group on its label and row", async () => {
    const { app, backend } = await shown();
    await app.setGroupCollapsed("g", true);
    backend.snapshot.projects[0].tabs.forEach((t) => (t.profileId = "claude"));
    backend.emitSnapshot({ ...structuredClone(backend.snapshot), revision: 99 });
    backend.emitStatus({ tabId: "b", state: "waiting", attention: true, background: false, since: Date.now() });
    await flush();
    const mark = (root: Element) => root.querySelector("[role='img']")?.getAttribute("aria-label");
    const said = "1 waiting for you (1 needs your answer)";
    expect(mark(label())).toBe(said);
    expect(mark(row("Checkout"))).toBe(said);
    expect(mark(row("web"))).toBe(said);
  });
});

describe("the keyboard in the tree", () => {
  it("walks the rows, folds with left and right", async () => {
    await shown();
    await press(row("alpha"), "ArrowDown");
    expect(document.activeElement).toBe(row("Checkout"));
    await press(row("Checkout"), "ArrowRight");
    expect(document.activeElement).toBe(row("member b"));
    await press(row("member b"), "ArrowLeft");
    expect(document.activeElement).toBe(row("Checkout"));
    await press(row("Checkout"), "ArrowLeft");
    expect(row("Checkout").getAttribute("aria-expanded")).toBe("false");
    await press(row("Checkout"), "ArrowLeft");
    expect(document.activeElement).toBe(row("web"));
    await press(row("web"), "End");
    expect(document.activeElement).toBe(row("api"));
    await press(row("api"), "ArrowRight");
    expect(row("api").getAttribute("aria-expanded")).toBe("true");
    expect(outline()).toContain("2 delta");
  });

  it("moves a row and keeps the focus on it", async () => {
    await shown();
    await press(row("alpha"), "ArrowDown", { ctrlKey: true, shiftKey: true });
    expect(outline().slice(1, 3)).toEqual(["2 Checkout", "3 alpha"]);
    expect(document.activeElement).toBe(row("alpha"));
  });

  it("renames a group with F2 in both views", async () => {
    await shown();
    await press(row("Checkout"), "F2");
    const input = document.querySelector("input")!;
    input.value = "Payments";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await flush();
    expect(row("Payments")).toBeDefined();
    expect(bar()).toContain("Payments");
  });
});

describe("the menus", () => {
  it("colour a group from the row of swatches", async () => {
    const { state } = await shown();
    label().dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 5, clientY: 5 }));
    await flush();
    const swatches = [...document.querySelectorAll<HTMLElement>("[role='menuitemradio']")];
    expect(swatches.filter((s) => s.getAttribute("aria-checked") === "true")).toHaveLength(1);
    swatches.find((s) => s.getAttribute("aria-label") === "No colour")!.click();
    await flush();
    expect(state().snapshot!.projects[0].groups[0].color).toBeNull();
  });

  it("put a tab in a new group and start naming it", async () => {
    const { state } = await shown();
    row("alpha").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 5, clientY: 5 }));
    await flush();
    menuItem("New group with this tab").click();
    await flush();
    const groups = state().snapshot!.projects[0].groups;
    expect(groups).toHaveLength(3);
    expect(state().snapshot!.projects[0].tabs[0].groupId).toBe(groups[2].id);
    expect(document.querySelector<HTMLInputElement>("input")!.value).toBe("Group 3");
  });

  it("offer the profiles for a new tab in a group", async () => {
    const { backend } = await shown();
    label().dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 5, clientY: 5 }));
    await flush();
    menuItem("New tab in group...").click();
    await flush();
    menuItem("Claude").click();
    await flush();
    expect(backend.calls.find((c) => c[0] === "tabCreate")).toEqual(["tabCreate", "web", "claude", "g"]);
  });
});

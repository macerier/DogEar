// Where "Close all tabs" and the closing of the others are offered, and how the question reads.
import { flushSync, mount, unmount } from "svelte";
import { get } from "svelte/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Snapshot } from "../lib/contract";
import { AppController } from "../lib/state/controller";
import { FakeBackend, makeGroup, makeProject, makeTab } from "../lib/testing/fakeBackend";
import { FakeFiles } from "../lib/testing/fakeFiles";
import { FakeView } from "../lib/testing/fakeView";
import Dialogs from "./Dialogs.svelte";
import { menu } from "./menu";
import Menu from "./Menu.svelte";
import TabBar from "./TabBar.svelte";
import Tree from "./Tree.svelte";

const flush = async () => {
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
  flushSync();
};
const mounted: Record<string, unknown>[] = [];
// jsdom has none of these.
Element.prototype.scrollIntoView ??= () => {};
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.open = true;
};
afterEach(async () => {
  for (const component of mounted.splice(0)) await unmount(component);
  menu.set(null);
  document.body.innerHTML = "";
});

async function shown(active = "b") {
  const member = (id: string) => makeTab(id, { groupId: "g", title: `member ${id}` });
  const backend = new FakeBackend([
    makeProject("web", [makeTab("a", { title: "alpha" }), member("b"), member("c"), makeTab("d", { title: "delta" })], {
      groups: [makeGroup("g", { name: "Checkout" }), makeGroup("e", { name: "Empty" })],
      activeTabId: active,
    }),
    makeProject("api", [makeTab("x", { title: "xray" })]),
    makeProject("bare", []),
  ]);
  const app = new AppController(backend, (_, events, size) => new FakeView(events, size), new FakeFiles());
  await app.boot();
  for (const Component of [Tree, TabBar, Menu, Dialogs]) {
    mounted.push(mount(Component, { target: document.body, props: { app } }));
  }
  await flush();
  const ids = (name = "web") => (get(app.state).snapshot as Snapshot).projects.find((p) => p.id === name)!.tabs.map((t) => t.id);
  return { app, backend, ids };
}

const row = (name: string) =>
  [...document.querySelectorAll<HTMLElement>("[role='treeitem']")]
    .find((r) => r.querySelector(".name")!.textContent === name)!
    .closest<HTMLElement>("li")!;
const button = (scope: ParentNode, label: string) => scope.querySelector<HTMLElement>(`[aria-label="${label}"]`);
const menuButtons = () => [...document.querySelectorAll<HTMLButtonElement>("[role='menu'] button")];
const item = (text: string) => menuButtons().find((b) => b.textContent!.trim() === text)!;
const context = async (element: Element) => {
  element.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  await flush();
};
const dialogText = () => document.querySelector("dialog")?.textContent?.replace(/\s+/g, " ");

describe("the button on the rows", () => {
  it("is on rows with tabs, and stays on the selected ones", async () => {
    await shown();
    expect(button(row("web"), "Close all tabs of web")).not.toBeNull();
    expect(button(row("Checkout"), "Close all tabs of Checkout")).not.toBeNull();
    expect(button(row("Empty"), "Close all tabs of Empty")).toBeNull();
    expect(button(row("bare"), "Close all tabs of bare")).toBeNull();
    const pinned = [...document.querySelectorAll("li.pinned .name")].map((e) => e.textContent);
    expect(pinned).toEqual(["web", "Checkout"]);
  });

  it("is not kept on a group that does not hold the active tab", async () => {
    await shown("a");
    const pinned = [...document.querySelectorAll("li.pinned .name")].map((e) => e.textContent);
    expect(pinned).toEqual(["web"]);
  });

  it("closes the tabs of a project that is not on screen, and removes nothing", async () => {
    const all = await shown();
    button(row("api"), "Close all tabs of api")!.click();
    await flush();
    expect(all.ids("api")).toEqual([]);
    expect(get(all.app.state).snapshot!.activeProjectId).toBe("web");
  });

  it("leaves the label itself to collapsing and renaming", async () => {
    const all = await shown();
    const name = () => document.querySelector<HTMLElement>(".bar .label [data-nav]")!;
    expect(name().textContent).toContain("Checkout");
    expect(name().querySelector("button")).toBeNull();
    name().click();
    await flush();
    name().dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await flush();
    expect(document.querySelector(".bar .label input")).not.toBeNull();
    expect(document.querySelector(".bar .label .close-all")).toBeNull();
    expect(all.ids()).toHaveLength(4);
  });

  it("closes the group from its row and from its label in the bar", async () => {
    const all = await shown();
    const label = document.querySelector<HTMLElement>(".bar .label")!;
    button(label, "Close all tabs of Checkout")!.click();
    await flush();
    expect(all.ids()).toEqual(["a", "d"]);
    expect(document.querySelector(".bar button[aria-label='Close all tabs of Empty']")).toBeNull();
  });
});

describe("the name in a row", () => {
  it("is measured anew when the sidebar changes its width", async () => {
    const { app } = await shown();
    // jsdom lays nothing out: the name ends where the row does, under the buttons at its end.
    let width = 240;
    const real = Element.prototype.getBoundingClientRect;
    const spy = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      if (this.matches(".row .name")) return new DOMRect(0, 0, width - 20, 20);
      if (this.matches(".actions")) return new DOMRect(width - 60, 0, 60, 20);
      return real.call(this);
    });
    try {
      row("alpha").querySelector<HTMLElement>("[role='treeitem']")!.focus();
      const name = row("alpha").querySelector<HTMLElement>(".name")!;
      expect(name.style.getPropertyValue("--width")).toBe("220px");
      width = 400;
      app.resizeSidebar(width);
      await flush();
      expect(name.style.getPropertyValue("--width")).toBe("380px");
    } finally {
      spy.mockRestore();
    }
  });
});

describe("the menus", () => {
  it("of a group says Close all tabs where Close group was", async () => {
    await shown();
    await context(document.querySelector(".bar .label button")!);
    expect(menuButtons().at(-1)!.textContent!.trim()).toBe("Close all tabs");
    expect(item("Close group")).toBeUndefined();
  });

  it("of a project has it apart from removing, disabled without tabs", async () => {
    await shown();
    await context(row("web").querySelector("[role='treeitem']")!);
    expect(item("Close all tabs").disabled).toBe(false);
    expect(item("Remove")).toBeDefined();
    item("Close all tabs").click();
    await flush();
    expect(dialogText()).toContain("web: 4 tabs will be closed.");
    menu.set(null);
  });

  it("of an empty project has it disabled", async () => {
    await shown();
    await context(row("bare").querySelector("[role='treeitem']")!);
    expect(item("Close all tabs").disabled).toBe(true);
  });

  it.each([
    [".bar [data-row='tab:a'] [role='tab']", "Close tabs to the right", false],
    [".bar [data-row='tab:d'] [role='tab']", "Close tabs to the right", true],
    [".tree [data-key='tab:a']", "Close tabs below", false],
    [".tree [data-key='tab:d']", "Close tabs below", true],
  ])("of a tab (%s) has %s after Close", async (selector, label, disabled) => {
    await shown("a");
    await context(document.querySelector(selector)!);
    const names = menuButtons().map((b) => b.textContent!.trim());
    expect(names.slice(-3)).toEqual(["Close", "Close other tabs", label]);
    expect(item(label).disabled).toBe(disabled);
    expect(item("Close other tabs").disabled).toBe(false);
  });

  it("of the only tab has both disabled", async () => {
    const all = await shown();
    await all.app.activateProject("api");
    await flush();
    await context(document.querySelector(".bar [role='tab']")!);
    expect(item("Close other tabs").disabled).toBe(true);
    expect(item("Close tabs to the right").disabled).toBe(true);
  });
});

describe("the question", () => {
  it("says how many, lists by kind, and Enter closes them", async () => {
    const all = await shown();
    all.backend.busy = { a: ["node.exe"], c: ["git.exe"] };
    await all.app.closeOtherTabs("d");
    await flush();
    const text = dialogText()!;
    expect(text).toContain("Close these tabs?");
    expect(text).toContain("3 tabs will be closed.");
    expect(text).toContain("These processes are still running and will be stopped:");
    expect(text).toContain("node.exe");
    expect(text).not.toContain("Past sessions");
    expect(document.activeElement!.textContent!.trim()).toBe("Close 3 tabs");
    expect(document.querySelector("dialog .primary")!.textContent).toBe("Close 3 tabs");
  });

  it("says that Claude sessions stay in Past sessions", async () => {
    const all = await shown();
    all.app.state.update((s) => ({
      ...s,
      dialog: { type: "closeTabs", tabs: 1, claude: true, kinds: [] },
    }));
    await flush();
    expect(dialogText()).toContain("Close this tab?");
    expect(dialogText()).toContain("The Claude conversations stay in Past sessions.");
  });
});

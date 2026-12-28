// The Sessions view: what it lists, how it is driven and what it closes.
import { flushSync, mount, tick, unmount } from "svelte";
import { get } from "svelte/store";
import { afterEach, describe, expect, it } from "vitest";
import type { TabStatus } from "../lib/contract";
import { AppController } from "../lib/state/controller";
import { handleKey } from "../lib/state/keyboard";
import { FakeBackend, makeGroup, makeProject, makeTab } from "../lib/testing/fakeBackend";
import { FakeView } from "../lib/testing/fakeView";
import Dialogs from "./Dialogs.svelte";
import Sidebar from "./Sidebar.svelte";
import TabBar from "./TabBar.svelte";
import TerminalArea from "./TerminalArea.svelte";
import { FakeFiles } from "../lib/testing/fakeFiles";

const flush = async () => {
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
  await tick();
  flushSync();
};
const mounted: Record<string, unknown>[] = [];
// jsdom has none of these.
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.open = true;
};
Element.prototype.scrollIntoView ??= () => {};
globalThis.CSS ??= { escape: (text: string) => text } as typeof CSS;
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
let onKey: ((event: KeyboardEvent) => void) | null = null;
afterEach(async () => {
  for (const component of mounted.splice(0)) await unmount(component);
  if (onKey) window.removeEventListener("keydown", onKey, true);
  document.body.innerHTML = "";
});

const HOUR = 3_600_000;
const status = (tabId: string, hoursAgo: number, extra: Partial<TabStatus> = {}): TabStatus => ({
  tabId,
  state: "waiting",
  attention: false,
  background: false,
  // The page's clock lags by up to its tick, and the times are rounded down.
  since: Date.now() - hoursAgo * HOUR - 30_000,
  ...extra,
});

/** `web` is on screen with four sessions and a shell; `api` has not been shown. */
async function shown() {
  const claude = (id: string, extra = {}) =>
    makeTab(id, { profileId: "claude", title: `${id} title`, ...extra });
  const backend = new FakeBackend([
    makeProject("web", [claude("old", { groupId: "g" }), claude("fresh"), claude("asks"), claude("busy"), makeTab("sh")], {
      groups: [makeGroup("g", { name: "Checkout" })],
    }),
    makeProject("api", [claude("later")]),
  ]);
  const views: Record<string, FakeView> = {};
  const app = new AppController(backend, (id, events, size) => (views[id] = new FakeView(events, size)), new FakeFiles());
  await app.boot();
  onKey = (event) => handleKey(event, app, () => {});
  window.addEventListener("keydown", onKey, true);
  for (const Component of [Sidebar, TerminalArea, Dialogs]) {
    mounted.push(mount(Component as typeof Sidebar, { target: document.body, props: { app } }));
  }
  await flush();
  for (const each of [
    status("old", 5),
    status("fresh", 0.2),
    status("asks", 0.1, { attention: true }),
    status("busy", 1, { state: "working" }),
  ]) {
    backend.emitStatus(each);
    backend.busy[each.tabId] = ["claude.exe"];
  }
  await flush();
  return { app, backend, views, state: () => get(app.state) };
}

const toggle = () => document.querySelector<HTMLButtonElement>(".sidebar button.sessions")!;
const view = () => document.querySelector<HTMLElement>("section.sessions");
const rows = () => [...view()!.querySelectorAll<HTMLElement>("tbody tr")];
const order = () => rows().map((r) => r.dataset.id);
const row = (id: string) => view()!.querySelector<HTMLElement>(`tr[data-id="${id}"]`)!;
const box = (id: string) => row(id).querySelector<HTMLInputElement>("input")!;
const checked = () => rows().filter((r) => r.getAttribute("aria-selected") === "true").map((r) => r.dataset.id);
/** In the view or a dialog unless told otherwise: the tree has close buttons of the same names. */
const button = (label: RegExp, within: ParentNode = document.querySelector("dialog") ?? view()!) =>
  [...within.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
    label.test(b.getAttribute("aria-label") ?? b.textContent!.replace(/\s+/g, " ").trim()),
  )!;
const click = async (element: Element, init: MouseEventInit = {}) => {
  element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init }));
  await flush();
};
const press = async (element: Element, key: string, init: KeyboardEventInit = {}) => {
  element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
  await flush();
};
/** The whole list; the button at the head of the sidebar may lead elsewhere. */
const open = async () =>
  press(document.body, "a", { code: "KeyA", ctrlKey: true, shiftKey: true });
const mark = (root: Element) => root.querySelector("[role='img']:not(.status)")?.getAttribute("aria-label") ?? null;
const treeRow = (name: string) =>
  [...document.querySelectorAll<HTMLElement>(".sidebar [role='treeitem']")].find(
    (r) => r.querySelector(".name")!.textContent === name,
  )!;
const filterButton = (label: string) => button(new RegExp(`^${label} \\d+$`), view()!);
const calls = (backend: FakeBackend, name: string) => backend.calls.filter((c) => c[0] === name);

describe("the Sessions button", () => {
  it("says how many wait and work, without the idle one, and opens those that wait", async () => {
    const { state } = await shown();
    expect(mark(toggle())).toBe("1 working, 2 waiting for you (1 needs your answer)");
    expect(view()).toBeNull();
    await click(toggle());
    expect(toggle().getAttribute("aria-pressed")).toBe("true");
    expect(state().sessionsFilter).toBe("waiting");
    expect(order()).toEqual(["asks", "fresh"]);
    await click(toggle());
    expect(view()).toBeNull();
  });

  it("goes straight to the only one that waits", async () => {
    const { backend, state } = await shown();
    backend.emitStatus(status("asks", 0, { state: "working" }));
    await flush();
    await click(toggle());
    expect(view()).toBeNull();
    expect(state().snapshot!.projects[0].activeTabId).toBe("fresh");
    // Already there, so the next click lists it.
    expect(toggle().title).toBe("Show the sessions that wait for you\nAll Claude sessions: Ctrl+Shift+A");
  });

  it("closes with Esc and with Ctrl+Shift+A, which also opens", async () => {
    const { state } = await shown();
    await press(document.body, "a", { code: "KeyA", ctrlKey: true, shiftKey: true });
    expect(state().sessionsOpen).toBe(true);
    await press(document.activeElement!, "Escape", { code: "Escape" });
    expect(state().sessionsOpen).toBe(false);
    await open();
    await press(document.activeElement!, "a", { code: "KeyA", ctrlKey: true, shiftKey: true });
    expect(state().sessionsOpen).toBe(false);
  });

  it("leaves the terminals running and takes the keyboard from them", async () => {
    const { backend, views, state } = await shown();
    const before = { starts: calls(backend, "ptyStart").length, resizes: calls(backend, "ptyResize").length };
    const focused = views.old.focused;
    await open();
    expect(document.querySelector<HTMLElement>(".area .host")!.inert).toBe(true);
    expect(document.activeElement).toBe(row("asks"));
    await press(row("asks"), "v", { code: "KeyV", ctrlKey: true, shiftKey: true });
    await press(row("asks"), "Enter", { code: "Enter", shiftKey: true });
    await press(row("asks"), "w", { code: "KeyW", ctrlKey: true, shiftKey: true });
    expect(views.old.focused).toBe(focused);
    expect(backend.writes).toEqual([]);
    expect(state().dialog).toBeNull();
    expect({ starts: calls(backend, "ptyStart").length, resizes: calls(backend, "ptyResize").length }).toEqual(before);
  });
});

describe("the marks in the tree", () => {
  it("count what waits and works on each group and project, folded or open", async () => {
    const { app, backend } = await shown();
    // The one of the group is idle: it says so on its own row only.
    expect(mark(treeRow("web"))).toBe("1 working, 2 waiting for you (1 needs your answer)");
    expect(mark(treeRow("Checkout"))).toBeNull();
    backend.emitStatus(status("old", 0));
    await flush();
    expect(mark(treeRow("Checkout"))).toBe("1 waiting for you");
    expect(treeRow("Checkout").title).toBe("Checkout\n1 terminal\n1 waiting for you");
    app.setProjectOpen("web", false);
    await flush();
    expect(mark(treeRow("web"))).toBe("1 working, 3 waiting for you (1 needs your answer)");
    expect(mark(treeRow("api"))).toBeNull();
  });

  it("stay on a project that is not the active one", async () => {
    const { app, backend } = await shown();
    await app.activateProject("api");
    await flush();
    backend.emitStatus(status("later", 0, { state: "working" }));
    await app.activateProject("web");
    await flush();
    expect(mark(treeRow("api"))).toBe("1 working");
  });
});

describe("the filter", () => {
  it("says how many each choice lists, and is left by All", async () => {
    await shown();
    await click(toggle());
    const counts = ["All", "Waiting", "Working"].map((l) => filterButton(l).textContent!.replace(/\s+/g, " ").trim());
    expect(counts).toEqual(["All 5", "Waiting 2", "Working 1"]);
    expect(filterButton("Waiting").getAttribute("aria-pressed")).toBe("true");
    await click(filterButton("Working"));
    expect(order()).toEqual(["busy"]);
    await click(filterButton("All"));
    expect(order()).toEqual(["asks", "old", "fresh", "busy", "later"]);
  });

  it("selects only what it lists", async () => {
    await shown();
    await open();
    await click(box("busy"));
    await click(box("fresh"));
    await click(filterButton("Waiting"));
    expect(button(/^Close selected/).textContent!.trim()).toBe("Close selected (1)");
  });

  it("keeps a row under the pointer that no longer matches", async () => {
    const { backend } = await shown();
    await click(toggle());
    const body = view()!.querySelector("tbody")!;
    body.dispatchEvent(new Event("pointerenter"));
    flushSync();
    backend.emitStatus(status("asks", 0, { state: "working" }));
    await flush();
    expect(order()).toEqual(["asks", "fresh"]);
    body.dispatchEvent(new Event("pointerleave"));
    await flush();
    expect(order()).toEqual(["fresh"]);
  });

  it("says so when nothing matches, and offers the whole list", async () => {
    const { backend } = await shown();
    await click(toggle());
    for (const id of ["asks", "fresh"]) backend.emitStatus(status(id, 0, { state: "working" }));
    await flush();
    expect(view()!.textContent).toContain("No session is waiting for you.");
    expect(view()!.querySelector<HTMLInputElement>("thead input")!.checked).toBe(false);
    await click(button(/^Show all$/));
    expect(order()).toHaveLength(5);
  });
});

describe("the list", () => {
  it("has every Claude tab, what needs an answer first, the unshown project as not started", async () => {
    await shown();
    await open();
    expect(order()).toEqual(["asks", "old", "fresh", "busy", "later"]);
    const cells = (id: string) =>
      [...row(id).querySelectorAll("td")].slice(1, -1).map((c) => c.textContent!.replace(/\s+/g, " ").trim());
    expect(cells("old")).toEqual(["Idle", "old title", "web", "Checkout", "5h"]);
    expect(cells("later")).toEqual(["Not started", "later title", "api", "", "—"]);
  });

  it("sorts by idle time and back by state", async () => {
    await shown();
    await open();
    const header = (label: RegExp) => button(label, view()!.querySelector("thead")!);
    await click(header(/^For/));
    expect(order()).toEqual(["old", "fresh", "asks", "busy", "later"]);
    expect(header(/^For/).closest("th")!.getAttribute("aria-sort")).toBe("descending");
    await click(header(/^For/));
    expect(order()).toEqual(["asks", "fresh", "old", "busy", "later"]);
    await click(header(/^Status/));
    expect(order()).toEqual(["asks", "old", "fresh", "busy", "later"]);
  });

  it("does not move under the pointer", async () => {
    const { backend } = await shown();
    await open();
    const body = view()!.querySelector("tbody")!;
    body.dispatchEvent(new Event("pointerenter"));
    flushSync();
    backend.emitStatus(status("busy", 0, { attention: true }));
    await flush();
    expect(order()).toEqual(["asks", "old", "fresh", "busy", "later"]);
    expect(row("busy").textContent).toContain("Needs your answer");
    body.dispatchEvent(new Event("pointerleave"));
    await flush();
    expect(order()).toEqual(["asks", "busy", "old", "fresh", "later"]);
  });

  it("keeps the focus and the selection when it sorts again", async () => {
    const { backend } = await shown();
    await open();
    await click(box("old"));
    row("old").focus();
    backend.emitStatus(status("old", 0, { state: "working" }));
    await flush();
    expect(order()).toEqual(["asks", "fresh", "busy", "old", "later"]);
    expect(document.activeElement).toBe(row("old"));
    expect(checked()).toEqual(["old"]);
  });

  it("says so when there is no session", async () => {
    const backend = new FakeBackend([makeProject("web", [makeTab("sh")])]);
    const app = new AppController(backend, (_, events, size) => new FakeView(events, size), new FakeFiles());
    await app.boot();
    mounted.push(mount(TerminalArea, { target: document.body, props: { app } }));
    app.showSessions();
    await flush();
    expect(view()!.textContent).toContain("No Claude sessions");
    expect(view()!.querySelector("table")).toBeNull();
    expect(document.activeElement).toBe(view());
  });
});

describe("jumping and closing", () => {
  it("jumps to a tab of another project on click and on Enter", async () => {
    const { state } = await shown();
    await open();
    await click(row("later"));
    expect(state().sessionsOpen).toBe(false);
    expect(state().snapshot!.activeProjectId).toBe("api");

    await open();
    await press(row("asks"), "Enter");
    expect(state().sessionsOpen).toBe(false);
    expect(state().snapshot!.activeProjectId).toBe("web");
    expect(state().snapshot!.projects[0].activeTabId).toBe("asks");
  });

  it("closes a session that only waits without a question", async () => {
    const { backend, state } = await shown();
    await open();
    await click(button(/^Close fresh title$/, row("fresh")));
    expect(state().dialog).toBeNull();
    expect(order()).toEqual(["asks", "old", "busy", "later"]);
    expect(state().sessionsOpen).toBe(true);
    expect(calls(backend, "tabClose")).toEqual([["tabClose", "fresh"]]);
    // The row that was closed hands the keyboard to the one in its place.
    expect(view()!.contains(document.activeElement)).toBe(true);
  });

  it("closes a session of a project that has not started at once", async () => {
    const { state } = await shown();
    await open();
    await click(button(/^Close later title$/));
    expect(state().dialog).toBeNull();
    expect(order()).toEqual(["asks", "old", "fresh", "busy"]);
  });

  it.each([
    ["works", "busy", ["claude.exe"]],
    ["asks", "asks", ["claude.exe"]],
    ["works and shows no process", "busy", null],
    ["waits over a command it left running", "old", ["claude.exe", "bash.exe"]],
  ])("asks first when the session %s", async (_, id, processes) => {
    const { backend, state } = await shown();
    if (processes) backend.busy[id] = processes;
    else delete backend.busy[id];
    await open();
    await click(button(new RegExp(`^Close ${id} title$`)));
    expect(state().dialog?.type).toBe("closeTab");
    expect(calls(backend, "tabClose")).toEqual([]);
  });

  it("asks when it cannot tell what runs", async () => {
    const { backend, state } = await shown();
    backend.failing.add("ptyBusy");
    await open();
    await click(button(/^Close fresh title$/));
    expect(state().dialog?.type).toBe("closeTab");
  });

  it("does not take the second click of a double click for the next row", async () => {
    const { backend } = await shown();
    await open();
    await click(button(/^Close fresh title$/), { detail: 2 });
    expect(calls(backend, "tabClose")).toEqual([]);
  });
});

describe("closing several", () => {
  const dialogRows = () =>
    [...document.querySelectorAll("dialog li")].map((li) => li.textContent!.replace(/\s+/g, " ").trim());
  const confirm = () => click(document.querySelector("dialog .primary")!);

  it("selects with checkboxes, ranges and all, and asks once listing each", async () => {
    const { backend, state } = await shown();
    await open();
    expect(button(/^Close selected/).disabled).toBe(true);
    await click(box("old"));
    await click(box("busy"), { shiftKey: true });
    expect(checked()).toEqual(["old", "fresh", "busy"]);
    await click(box("fresh"));
    expect(checked()).toEqual(["old", "busy"]);
    const all = view()!.querySelector<HTMLInputElement>("thead input")!;
    expect(all.indeterminate).toBe(true);
    await click(all);
    expect(checked()).toEqual(["asks", "old", "fresh", "busy", "later"]);
    await click(all);
    expect(checked()).toEqual([]);

    await click(box("old"));
    await click(row("busy"), { shiftKey: true });
    await click(button(/^Close selected \(3\)$/));
    expect(state().dialog?.type).toBe("closeSessions");
    expect(dialogRows()).toEqual(["old title web idle 5h", "fresh title web idle 12m", "busy title web Working"]);
    expect(document.querySelector("dialog")!.textContent).toContain("still working");
    await confirm();
    expect(calls(backend, "tabsClose")).toEqual([["tabsClose", ["old", "fresh", "busy"]]]);
    expect(order()).toEqual(["asks", "later"]);
  });

  it("closes what has been idle long enough", async () => {
    const { backend, state } = await shown();
    await open();
    const hours = view()!.querySelector<HTMLInputElement>("input[type=number]")!;
    const type = async (value: string) => {
      hours.value = value;
      hours.dispatchEvent(new Event("input", { bubbles: true }));
      await flush();
    };
    await type("8");
    expect(button(/^Close idle/).disabled).toBe(true);
    await type("");
    expect(button(/^Close idle/).disabled).toBe(true);
    await type("4");
    await click(button(/^Close idle \(1\)$/));
    expect(state().dialog).toMatchObject({ type: "closeSessions", hours: 4 });
    expect(dialogRows()).toEqual(["old title web idle 5h"]);
    expect(document.querySelector("dialog")!.textContent).not.toContain("still working");
    await confirm();
    expect(calls(backend, "tabsClose")).toEqual([["tabsClose", ["old"]]]);
  });

  it("leaves what changed while the dialog was open, and says which", async () => {
    const { backend, state } = await shown();
    await open();
    await click(box("old"));
    await click(box("fresh"));
    await click(button(/^Close selected/));
    backend.emitStatus(status("old", 0, { state: "working" }));
    await flush();
    await confirm();
    expect(calls(backend, "tabsClose")).toEqual([["tabsClose", ["fresh"]]]);
    expect(order()).toContain("old");
    expect(view()!.querySelector("[role=status]")!.textContent).toContain(
      "Closed 1 session. Left open, changed while you were asked: old title in web (Working).",
    );
    expect(state().dialog).toBeNull();
  });

  it("closes nothing when cancelled", async () => {
    const { backend } = await shown();
    await open();
    await click(box("old"));
    await click(button(/^Close selected/));
    await click(button(/^Cancel$/));
    expect(calls(backend, "tabsClose")).toEqual([]);
    expect(checked()).toEqual(["old"]);
    expect(view()!.contains(document.activeElement)).toBe(true);
  });
});

describe("a command left running in the background", () => {
  it("is told and marked on the tab, in the tree and in the Sessions view", async () => {
    const { app, backend } = await shown();
    mounted.push(mount(TabBar, { target: document.body, props: { app } }));
    backend.emitStatus(status("old", 5, { commandSince: Date.now() - 2 * HOUR - 30_000 }));
    await flush();
    const said = "Idle for 5h. A background command is still running, started 2h ago";
    const marks = (root: ParentNode) => [...root.querySelectorAll(".status:has(.command)")];
    // The tree's row and the tab, without hovering.
    expect(marks(document).map((m) => m.getAttribute("aria-label"))).toEqual([said, said]);
    expect([...document.querySelectorAll("[title]")].filter((e) => e.getAttribute("title")!.includes(said)).length)
      .toBeGreaterThanOrEqual(2);
    await open();
    expect(marks(row("old"))).toHaveLength(1);
    expect(row("old").querySelector("td.state")!.getAttribute("title")).toBe(said);
    expect(marks(row("fresh"))).toEqual([]);
    backend.emitStatus(status("old", 5));
    await flush();
    expect(marks(document)).toEqual([]);
  });
});

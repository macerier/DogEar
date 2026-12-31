// The list of past sessions: its menu, picking several and deleting.
import { flushSync, mount, unmount } from "svelte";
import { get } from "svelte/store";
import { afterEach, describe, expect, it } from "vitest";
import { AppController } from "../lib/state/controller";
import { FakeBackend, makeProject, makeSettings } from "../lib/testing/fakeBackend";
import { FakeView } from "../lib/testing/fakeView";
import Dialogs from "./Dialogs.svelte";
import Menu from "./Menu.svelte";
import { menu } from "./menu";
import PastSessions from "./PastSessions.svelte";
import { FakeFiles } from "../lib/testing/fakeFiles";

const flush = async () => {
  for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0));
  flushSync();
};
const mounted: Record<string, unknown>[] = [];
// jsdom has neither.
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.open = true;
};
afterEach(async () => {
  for (const component of mounted.splice(0)) await unmount(component);
  document.body.innerHTML = "";
  menu.set(null);
});

const session = (id: string) => ({ id, title: `Session ${id}`, lastActivity: "2026-01-02T10:00:00Z", tabId: null });

async function shown() {
  const settings = makeSettings();
  settings.profiles.push({ ...settings.profiles[1], id: "beta", name: "Beta" });
  const backend = new FakeBackend([makeProject("p1"), makeProject("p2")], settings);
  backend.sessions.p1 = ["a", "b", "c", "d"].map(session);
  const app = new AppController(backend, (_, events, size) => new FakeView(events, size), new FakeFiles());
  await app.boot();
  for (const component of [PastSessions, Menu, Dialogs]) {
    mounted.push(mount(component, { target: document.body, props: { app } }));
  }
  app.toggleSection("past");
  await flush();
  return { app, backend };
}

const rows = () => [...document.querySelectorAll<HTMLButtonElement>("section li button")];
const titles = () => rows().map((r) => r.querySelector(".title")!.textContent);
const selected = (app: AppController) => get(app.past.state).selected;
const click = async (element: Element, more: MouseEventInit = {}) => {
  element.dispatchEvent(new MouseEvent("click", { bubbles: true, ...more }));
  await flush();
};
const key = async (element: Element, name: string, more: KeyboardEventInit = {}) => {
  element.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...more }));
  await flush();
};
const context = async (row: Element) => {
  row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  await flush();
};
const items = () => [...document.querySelectorAll<HTMLButtonElement>("[role='menu'] button")];
const item = (label: string) => items().find((b) => b.textContent!.trim() === label)!;
const dialog = () => document.querySelector("dialog");
const inDialog = (label: string) =>
  [...dialog()!.querySelectorAll("button")].find((b) => b.textContent!.trim() === label)!;
const asked = (backend: FakeBackend, name: string) => backend.calls.filter((c) => c[0] === name).map((c) => c.slice(1));

describe("Past sessions", () => {
  it("offers its menu, with the deletion disabled and a way to the tab for a running one", async () => {
    const { app, backend } = await shown();
    await context(rows()[0]);
    expect(items().map((b) => b.textContent!.trim())).toEqual([
      "Open",
      "Open with profile…",
      "Copy session ID",
      "Reveal transcript in Explorer",
      "Delete session…",
    ]);
    await click(item("Reveal transcript in Explorer"));
    expect(asked(backend, "sessionReveal")).toEqual([["a"]]);

    backend.deletePlans.b = { blocked: "It is running in a tab.", tabId: "t1" };
    await context(rows()[1]);
    expect(item("Delete session…").disabled).toBe(true);
    expect(document.querySelector("[role='menu']")!.textContent).toContain("It is running in a tab.");
    await click(item("Go to its tab"));
    expect(asked(backend, "tabActivate")).toEqual([["t1"]]);
    expect(app).toBeDefined();
  });

  it("opens with the profile picked in the menu", async () => {
    const { backend } = await shown();
    await context(rows()[2]);
    await click(item("Open with profile…"));
    await click(item("Beta"));
    expect(asked(backend, "sessionOpen")).toEqual([["p1", "beta", "c"]]);
  });

  it("picks several with Ctrl and Shift, and a plain click still opens", async () => {
    const { app, backend } = await shown();
    await click(rows()[0], { ctrlKey: true });
    await click(rows()[2], { shiftKey: true });
    expect(selected(app)).toEqual(["a", "b", "c"]);
    await click(rows()[1], { ctrlKey: true });
    expect(selected(app)).toEqual(["a", "c"]);
    expect(asked(backend, "sessionOpen")).toEqual([]);
    await context(rows()[0]);
    expect(items().map((b) => b.textContent!.trim())).toEqual(["Delete 2 sessions…"]);
    await key(rows()[0], "Escape");
    expect(selected(app)).toEqual([]);
    await click(rows()[3]);
    expect(asked(backend, "sessionOpen")).toEqual([["p1", "claude", "d"]]);
  });

  it("picks by keyboard and drops the selection when the project changes", async () => {
    const { app } = await shown();
    rows()[1].focus();
    await key(rows()[1], "ArrowDown", { shiftKey: true });
    expect(selected(app)).toEqual(["b", "c"]);
    expect(document.activeElement).toBe(rows()[2]);
    await key(rows()[2], " ", { ctrlKey: true });
    expect(selected(app)).toEqual(["b"]);
    app.past.setProject("p2");
    expect(selected(app)).toEqual([]);
  });

  it("asks with Cancel focused, then deletes, refreshes and keeps the keyboard in the list", async () => {
    const { app, backend } = await shown();
    backend.deletePlans.c = { blocked: "A running Claude Code has it open (process 7)." };
    backend.deletePlans.b = { heldByTab: true };
    await click(rows()[1], { ctrlKey: true });
    await click(rows()[2], { ctrlKey: true });
    await key(rows()[2], "Delete");
    expect(dialog()!.querySelector("h1")!.textContent!.trim()).toBe("Delete this session?");
    expect(dialog()!.textContent).toContain("Recycle Bin");
    expect(dialog()!.textContent).toContain("b.jsonl");
    expect(dialog()!.textContent).toContain("process 7");
    expect(dialog()!.textContent).toContain("A tab still holds it.");
    expect(document.activeElement).toBe(inDialog("Cancel"));
    await click(inDialog("Cancel"));
    await flush();
    expect(asked(backend, "sessionsDelete")).toEqual([]);
    expect(document.activeElement).toBe(rows()[1]);

    await key(rows()[1], "Delete");
    await click(inDialog("Delete session"));
    await flush();
    expect(asked(backend, "sessionsDelete")).toEqual([[["b"]]]);
    expect(titles()).toEqual(["Session a", "Session c", "Session d"]);
    expect(selected(app)).toEqual([]);
    expect(document.activeElement).toBe(rows()[1]);
  });

  it("says which deletion failed, and offers none when all are blocked", async () => {
    const { app, backend } = await shown();
    backend.deleteErrors.a = "Nothing was deleted.";
    await key(rows()[0], "Delete");
    await click(inDialog("Delete session"));
    await flush();
    expect(get(app.state).notices.map((n) => n.message)).toContain(
      'Could not delete "Session a": Nothing was deleted.',
    );
    backend.deletePlans.a = { blocked: "It is running in a tab." };
    await key(rows()[0], "Delete");
    expect([...dialog()!.querySelectorAll("button")].map((b) => b.textContent!.trim())).toEqual(["Close"]);
  });
});

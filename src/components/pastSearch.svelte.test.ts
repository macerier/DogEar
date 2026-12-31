// The search field of "Past sessions": the results take the place of the list and act as it does.
import { flushSync, mount, unmount } from "svelte";
import { get } from "svelte/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppController } from "../lib/state/controller";
import { FakeBackend, makeProject, makeSettings } from "../lib/testing/fakeBackend";
import { FakeFiles } from "../lib/testing/fakeFiles";
import { FakeView } from "../lib/testing/fakeView";
import Dialogs from "./Dialogs.svelte";
import Menu from "./Menu.svelte";
import { menu } from "./menu";
import PastSessions from "./PastSessions.svelte";

const flush = async () => {
  for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0));
  flushSync();
};
const mounted: Record<string, unknown>[] = [];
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
  const projects = [makeProject("p1"), makeProject("p2", [], { lastClaudeProfileId: "beta" })];
  const backend = new FakeBackend(projects, settings);
  backend.sessions.p1 = ["a", "b"].map(session);
  backend.sessions.p2 = ["c"].map(session);
  backend.said = { a: "the pond is deep", c: "a pond elsewhere" };
  const app = new AppController(backend, (_, events, size) => new FakeView(events, size), new FakeFiles());
  await app.boot();
  for (const component of [PastSessions, Menu, Dialogs]) {
    mounted.push(mount(component, { target: document.body, props: { app } }));
  }
  app.toggleSection("past");
  await flush();
  return { app, backend };
}

const field = () => document.querySelector<HTMLInputElement>("[aria-label='Search past sessions']")!;
const rows = () => [...document.querySelectorAll<HTMLButtonElement>("section li button")];
const titles = () => rows().map((r) => r.querySelector(".title")!.textContent!.trim());
const status = () => document.querySelector("section [role='status']")!.textContent!.trim();
const type = async (text: string) => {
  field().value = text;
  field().dispatchEvent(new Event("input", { bubbles: true }));
  await flush();
};
const results = async (text: string, expected: number) => {
  await type(text);
  await vi.waitFor(() => expect(rows()).toHaveLength(expected));
  await flush();
};
const send = async (element: Element, event: Event) => {
  element.dispatchEvent(event);
  await flush();
};
const click = (element: Element, more: MouseEventInit = {}) =>
  send(element, new MouseEvent("click", { bubbles: true, ...more }));
const key = (element: Element, name: string) =>
  send(element, new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
const everywhere = async () => {
  const where = document.querySelector("select[aria-label='Where to search']") as HTMLSelectElement;
  where.value = "all";
  await send(where, new Event("change", { bubbles: true }));
};
const items = () => [...document.querySelectorAll<HTMLButtonElement>("[role='menu'] button")];
const item = (label: string) => items().find((b) => b.textContent!.trim() === label)!;
const asked = (backend: FakeBackend, name: string) => backend.calls.filter((c) => c[0] === name).map((c) => c.slice(1));

describe("search in Past sessions", () => {
  it("shows the switches only with text, and the list again without it", async () => {
    const { backend } = await shown();
    expect(document.querySelector(".choices")).toBeNull();
    await type("p");
    expect(status()).toBe("Type at least 2 characters.");
    expect(titles()).toEqual(["Session a", "Session b"]);
    await results("pond", 1);
    expect(status()).toBe("1 session");
    expect(rows()[0].querySelector("mark")!.textContent).toBe("pond");
    await key(field(), "Escape");
    expect([field().value, titles()]).toEqual(["", ["Session a", "Session b"]]);
    expect(document.querySelector(".choices")).toBeNull();
    expect(asked(backend, "sessionsSearch")).toHaveLength(1);
  });

  it("names the other project of a result, and opens it there with that project's profile", async () => {
    const { backend } = await shown();
    await results("pond", 1);
    await everywhere();
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    await flush();
    expect(titles()).toEqual(["Session a", "Session c"]);
    expect(rows().map((r) => r.querySelector(".project")?.textContent)).toEqual([undefined, "p2"]);
    await click(rows()[1]);
    expect(asked(backend, "sessionOpen")).toEqual([["p2", "beta", "c"]]);
    // Within the scope still: what was found stays.
    expect([field().value, titles()]).toEqual(["pond", ["Session a", "Session c"]]);
  });

  it("picks, deletes and offers its menu on results as the list does", async () => {
    const { app, backend } = await shown();
    await results("pond", 1);
    await everywhere();
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    await flush();
    await send(rows()[1], new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    expect(items().map((b) => b.textContent!.trim())).toContain("Delete session…");
    await click(item("Reveal transcript in Explorer"));
    expect(asked(backend, "sessionReveal")).toEqual([["c"]]);

    await click(rows()[0], { ctrlKey: true });
    await click(rows()[1], { shiftKey: true });
    expect(get(app.past.state).selected).toEqual(["a", "c"]);
    await key(rows()[1], "Delete");
    const dialog = document.querySelector("dialog")!;
    await click([...dialog.querySelectorAll("button")].find((b) => b.textContent!.trim().startsWith("Delete"))!);
    await vi.waitFor(() => expect(rows()).toHaveLength(0));
    expect(asked(backend, "sessionsDelete")).toEqual([[["a", "c"]]]);
    expect(status()).toBe("Nothing found");
    expect(asked(backend, "sessionsSearch")).toHaveLength(2);
  });

  it("draws a page of results at first, keeps their rows, and counts them all", async () => {
    const { app, backend } = await shown();
    backend.searchesHeld = true;
    await type("pond");
    await vi.waitFor(() => expect(backend.searches).toHaveLength(1));
    const { id, send: give } = backend.searches[0];
    const found = (n: number) =>
      give({
        kind: "found",
        id,
        result: { ...session(`s${n}`), project: "p1", session: `s${n}`, titleSpans: [], snippets: [], matches: 1 },
      });
    for (let n = 0; n < 450; n++) found(n);
    await vi.waitFor(() => expect(rows()).toHaveLength(200));
    const first = rows()[0].querySelector(".title")!.firstChild;
    give({ kind: "done", id, unreadable: 0, unreadableFolders: 1, longLines: 0 });
    await flush();
    expect(status()).toBe("450 sessions. Some folders could not be read.");
    expect(rows()[0].querySelector(".title")!.firstChild).toBe(first);
    expect(app.past.rows()).toHaveLength(200);
    const more = () =>
      [...document.querySelectorAll<HTMLButtonElement>("section button")].find(
        (b) => b.textContent!.trim() === "Show more",
      );
    await click(more()!);
    expect([rows().length, app.past.rows().length]).toEqual([400, 400]);
    expect(document.activeElement).toBe(rows()[200]);
    await click(more()!);
    expect([rows().length, more()]).toEqual([450, undefined]);
  });

  it("opens with Enter only a result of the text in the field", async () => {
    const { backend } = await shown();
    await results("pond", 1);
    field().focus();
    await type("elsewhere");
    await key(field(), "Enter");
    // A row still of the earlier text takes no Enter either.
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    await send(rows()[0], enter);
    expect(enter.defaultPrevented).toBe(true);
    expect(asked(backend, "sessionOpen")).toEqual([]);
    await everywhere();
    await vi.waitFor(() => expect(titles()).toEqual(["Session c"]));
    await key(field(), "Enter");
    expect(asked(backend, "sessionOpen")).toEqual([["p2", "beta", "c"]]);
  });

  it("drops the search with the section", async () => {
    const { app, backend } = await shown();
    backend.searchesHeld = true;
    await type("pond");
    await vi.waitFor(() => expect(backend.searches).toHaveLength(1));
    app.toggleSection("past");
    await flush();
    expect(asked(backend, "sessionsSearchCancel")).toEqual([[backend.searches[0].id]]);
    expect(get(app.search.state)).toMatchObject({ text: "", results: [] });
    app.toggleSection("past");
    await flush();
    expect(field().value).toBe("");
  });
});

// A tab's question about its background session, the choice of the closing dialogs and the mark.
import { flushSync, mount, unmount } from "svelte";
import { get } from "svelte/store";
import { afterEach, describe, expect, it } from "vitest";
import type { BackgroundListed } from "../lib/contract";
import { AppController } from "../lib/state/controller";
import { FakeBackend, makeProject, makeTab } from "../lib/testing/fakeBackend";
import { FakeFiles } from "../lib/testing/fakeFiles";
import { FakeView } from "../lib/testing/fakeView";
import BackgroundQuestion from "./BackgroundQuestion.svelte";
import Dialogs from "./Dialogs.svelte";
import TabBar from "./TabBar.svelte";
import Tree from "./Tree.svelte";

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  flushSync();
};
const mounted: Record<string, unknown>[] = [];
// jsdom has neither.
Element.prototype.scrollIntoView ??= () => {};
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.open = true;
};
afterEach(async () => {
  for (const component of mounted.splice(0)) await unmount(component);
  document.body.innerHTML = "";
});

async function shown() {
  const backend = new FakeBackend([
    makeProject("web", ["a", "b", "c"].map((id) => makeTab(id, { profileId: "claude", title: `tab ${id}` }))),
  ]);
  const app = new AppController(backend, (_, events, size) => new FakeView(events, size), new FakeFiles());
  await app.boot();
  for (const Component of [BackgroundQuestion, Dialogs, TabBar, Tree]) {
    mounted.push(mount(Component, { target: document.body, props: { app } }));
  }
  await flush();
  return { app, backend, state: () => get(app.state) };
}

const listed = (tabId: string, activity: BackgroundListed["activity"] = "working"): BackgroundListed => ({
  tabId,
  job: `job-${tabId}`,
  activity,
  attached: false,
  window: [],
});
const question = () => document.querySelector(".question")?.textContent!.replace(/\s+/g, " ") ?? "";
const button = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent!.trim() === text)!;
const radio = (text: string) =>
  [...document.querySelectorAll("fieldset label")]
    .find((l) => l.textContent!.trim().startsWith(text))!
    .querySelector("input")!;
const starts = (backend: FakeBackend, tabId: string) => backend.calls.filter(([n]) => n === "ptyStart").length;
const called = (backend: FakeBackend, name: string) => backend.calls.filter(([n]) => n === name).map(([, a]) => a);

async function ask(backend: FakeBackend, tabId = "a") {
  const { job, activity, attached } = listed(tabId);
  backend.emitBackground({ tabId, background: { job, activity, attached }, ask: "claude" });
  await flush();
}

describe("the question in a tab", () => {
  it("shows only in its tab, says the costs and marks the tab", async () => {
    const { app, backend } = await shown();
    await ask(backend, "b");
    expect(question()).toBe("");
    await app.activateTab("b");
    await flush();
    expect(question()).toContain("tab b: its Claude session runs as a background session and is working now");
    expect(question()).toContain("claude attach job-b.");
    expect(question()).toContain("is lost");
    expect(document.querySelectorAll(".tabs .behind")).toHaveLength(1);
    expect(document.querySelector("[role='tree'] .behind")!.getAttribute("title")).toBe("Background session, working");
  });

  it("attaches on a new start of the terminal", async () => {
    const { backend, state } = await shown();
    await ask(backend);
    const before = starts(backend, "a");
    button("Open it").click();
    await flush();
    expect(called(backend, "backgroundAttach")).toEqual(["a"]);
    expect(starts(backend, "a")).toBe(before + 1);
    expect(state().asked.a).toBeUndefined();
  });

  it("stops first, and stays when that fails", async () => {
    const { backend, state } = await shown();
    await ask(backend);
    backend.stopFails.a = "`claude stop job-a` failed: no";
    const before = starts(backend, "a");
    button("Stop it and resume here").click();
    await flush();
    expect(starts(backend, "a")).toBe(before);
    expect(state().asked.a.answered).toBeNull();
    expect(state().notices.some((n) => n.code === "resume_stop_failed" && n.message.includes("failed: no"))).toBe(true);
    expect(state().notices.at(-1)?.message).toContain("Likely causes");
    delete backend.stopFails.a;
    button("Stop it and resume here").click();
    await flush();
    expect(starts(backend, "a")).toBe(before + 1);
    expect(state().asked.a).toBeUndefined();
  });

  it("does not replace a shell that runs something", async () => {
    const { backend, state } = await shown();
    await ask(backend);
    backend.busy = { a: ["ping.exe"] };
    button("Open it").click();
    await flush();
    expect(called(backend, "backgroundAttach")).toEqual([]);
    expect(state().asked.a).toBeDefined();
  });

  it("acts once, however often it is clicked", async () => {
    const { app, backend } = await shown();
    await ask(backend);
    const before = starts(backend, "a");
    await Promise.all([app.openBackground("a"), app.openBackground("a")]);
    await flush();
    expect(called(backend, "backgroundAttach")).toEqual(["a"]);
    expect(starts(backend, "a")).toBe(before + 1);
    await ask(backend);
    await Promise.all([app.stopAndResume("a"), app.stopAndResume("a"), app.openBackground("a")]);
    await flush();
    expect(called(backend, "backgroundStop")).toEqual([["a"]]);
    expect(starts(backend, "a")).toBe(before + 2);
  });

  it("does not end what was started in the shell while the session stopped", async () => {
    const { backend, state } = await shown();
    await ask(backend);
    backend.backgroundStop = async () => {
      backend.busy = { a: ["node.exe"] };
      return [];
    };
    const before = starts(backend, "a");
    button("Stop it and resume here").click();
    await flush();
    expect(starts(backend, "a")).toBe(before);
    expect(question()).toContain("has ended");
    expect(state().notices.some((n) => n.message.includes("was left to run"))).toBe(true);
  });

  it("says what each choice does beside it, and that it is stopping", async () => {
    const { backend } = await shown();
    await ask(backend);
    expect(document.querySelectorAll(".question .choices span")).toHaveLength(2);
    expect(question()).toContain("closing the tab does not stop it");
    expect(question()).toContain("the conversation is kept");
    backend.backgroundStop = () => new Promise(() => {});
    button("Stop it and resume here").click();
    await flush();
    expect(question()).toContain("up to 15 seconds");
    expect(button("Stopping…").disabled).toBe(true);
    expect(button("Open it").disabled).toBe(true);
  });

  it("offers the resume when the session has ended", async () => {
    const { backend } = await shown();
    await ask(backend);
    backend.emitBackground({ tabId: "a", background: null });
    await flush();
    expect(question()).toContain("has ended");
    const before = starts(backend, "a");
    button("Resume").click();
    await flush();
    expect(starts(backend, "a")).toBe(before + 1);
    expect(question()).toBe("");
  });
});

describe("closing", () => {
  it("asks about a session at work and leaves it by default", async () => {
    const { app, backend, state } = await shown();
    backend.behind = [listed("a")];
    void app.closeTab("a");
    await flush();
    expect(state().dialog).toMatchObject({ type: "closeTab", items: [], behind: { stop: false } });
    expect(radio("Leave it running").checked).toBe(true);
    await app.confirmDialog();
    await flush();
    expect(called(backend, "backgroundStop")).toEqual([]);
    expect(called(backend, "tabClose")).toEqual(["a"]);
  });

  it("stops it before the tab closes when told to", async () => {
    const { app, backend } = await shown();
    backend.behind = [listed("a")];
    void app.closeTab("a");
    await flush();
    radio("Stop it").click();
    await app.confirmDialog();
    await flush();
    const order = backend.calls.map(([n]) => n).filter((n) => n === "backgroundStop" || n === "tabClose");
    expect(order).toEqual(["backgroundStop", "tabClose"]);
  });

  it("closes nothing when the stop fails", async () => {
    const { app, backend, state } = await shown();
    backend.behind = [listed("a")];
    backend.stopFails.a = "no";
    void app.closeTab("a");
    await flush();
    radio("Stop it").click();
    await app.confirmDialog();
    await flush();
    expect(called(backend, "tabClose")).toEqual([]);
    expect(state().notices.map((n) => n.code)).toContain("stop_failed");
    expect(state().notices.at(-1)?.message).toContain("Likely causes");
  });

  it("names no likely causes when the reason is another one", async () => {
    const { app, backend, state } = await shown();
    await ask(backend);
    backend.stopFails.a = "The files could not be read.";
    backend.stopCommandFails = false;
    button("Stop it and resume here").click();
    await flush();
    backend.behind = [listed("a")];
    void app.closeTab("a");
    await flush();
    radio("Stop it").click();
    await app.confirmDialog();
    await flush();
    const said = state().notices.filter((n) => n.code?.endsWith("stop_failed"));
    expect(said.map((n) => n.code).sort()).toEqual(["resume_stop_failed", "stop_failed"]);
    for (const { message } of said) expect(message).toMatch(/could not be read\.$/);
  });

  it("shows that it is stopping, and closes nothing once the user stops waiting", async () => {
    const { app, backend, state } = await shown();
    backend.behind = [listed("a")];
    let done: (failed: []) => void = () => {};
    backend.backgroundStop = () => new Promise((r) => (done = r));
    void app.closeTab("a");
    await flush();
    radio("Stop it").click();
    void app.confirmDialog();
    await flush();
    expect(document.querySelector("dialog")!.textContent).toContain("up to 15 seconds");
    button("Don't close").click();
    done([]);
    await flush();
    expect(state().dialog).toBeNull();
    expect(called(backend, "tabClose")).toEqual([]);
  });

  it("asks again about a session that began to work while another one stopped", async () => {
    const { app, backend, state } = await shown();
    const status = (tabId: string, state: "waiting" | "working") =>
      backend.emitStatus({ tabId, state, attention: false, background: false, since: 1 });
    status("b", "waiting");
    status("c", "waiting");
    backend.behind = [listed("a", "waiting")];
    let done: (failed: []) => void = () => {};
    backend.backgroundStop = () => new Promise((r) => (done = r));
    await app.closeSelected(["a", "b", "c"]);
    await flush();
    radio("Stop it").click();
    void app.confirmDialog();
    await flush();
    status("b", "working");
    done([]);
    await flush();
    expect(called(backend, "tabsClose")).toEqual([["a", "c"]]);
    expect(state().dialog).toMatchObject({ type: "closeSessions", items: [{ id: "b" }] });
  });

  it("says of a failed stop only what is known", async () => {
    const { app, backend, state } = await shown();
    await ask(backend);
    backend.stopFails.a = "Why.";
    backend.stopCommandFails = false;
    button("Stop it and resume here").click();
    await flush();
    backend.behind = [listed("a")];
    void app.closeTab("a");
    await flush();
    radio("Stop it").click();
    await app.confirmDialog();
    await flush();
    const said = state().notices.filter((n) => n.code?.endsWith("stop_failed")).map((n) => n.message);
    expect(said.map((m) => m.slice(m.indexOf(": ") + 2)).sort()).toEqual([
      "nothing was closed. Why.",
      "the session was not resumed here. Why.",
    ]);
  });

  it("asks for one that waits on a dialog, and calls it waiting for you", async () => {
    const { app, state, backend } = await shown();
    backend.behind = [listed("a", "asking")];
    void app.closeTab("a");
    await flush();
    expect(state().dialog?.type).toBe("closeTab");
    expect(document.querySelector("[aria-label='Background sessions']")!.textContent).toContain("waiting for you");
  });

  it("says that a session at work goes on when `exit` closes its tab", async () => {
    const { backend, state } = await shown();
    backend.behind = [listed("a")];
    backend.emitExit("a", 0);
    await flush();
    expect(called(backend, "tabClose")).toEqual(["a"]);
    expect(state().notices.map((n) => n.message).join()).toContain("goes on as a background session");
  });

  it("stops the session of two tabs when the one that stays listed it first", async () => {
    const { app, backend, state } = await shown();
    backend.behind = [listed("a"), { ...listed("b"), job: "job-a" }];
    void app.removeProject("web");
    await flush();
    expect(state().dialog).toMatchObject({ behind: { items: [{ tabIds: ["a", "b"] }] } });
    radio("Stop it").click();
    await app.confirmDialog();
    await flush();
    expect(called(backend, "backgroundStop")).toEqual([["a", "b"]]);
  });

  it("does not ask for one that waits, and lists it when a question is there anyway", async () => {
    const { app, backend, state } = await shown();
    backend.behind = [listed("a", "waiting")];
    await app.closeTab("a");
    await flush();
    expect(state().dialog).toBeNull();
    backend.behind = [listed("b", "waiting"), listed("c")];
    void app.removeProject("web");
    await flush();
    expect(document.querySelectorAll("[aria-label='Background sessions'] li")).toHaveLength(2);
    expect(radio("Leave them running").checked).toBe(true);
  });

  it("asks once when the application closes, also for tabs that have nothing running", async () => {
    const { backend, state } = await shown();
    backend.busy = { b: ["ping.exe"] };
    backend.emitClose({ busy: [{ tabId: "b", processes: ["ping.exe"] }], behind: [listed("a"), listed("c")] });
    await flush();
    expect(state().dialog).toMatchObject({ type: "closeApp", behind: { items: [{ tabIds: ["a"] }, { tabIds: ["c"] }] } });
    expect(called(backend, "backgroundStop")).toEqual([]);
    button("Close").click();
    await flush();
    expect(called(backend, "backgroundStop")).toEqual([]);
    expect(backend.calls.map(([n]) => n)).toContain("closeConfirm");
  });
});

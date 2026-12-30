// Closing with background sessions, several windows and changes while the question is open.
import { describe, expect, it } from "vitest";
import { get } from "svelte/store";
import type { BackgroundListed, Project, NotStopped, TabStatus } from "../contract";
import { FakeBackend, makeGroup, makeProject, makeTab } from "../testing/fakeBackend";
import { FakeFiles } from "../testing/fakeFiles";
import { FakeView } from "../testing/fakeView";
import type { Kind } from "./closing";
import { AppController, type Dialog } from "./controller";
import { MAIN } from "./surface";

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};
const bounds = { x: 0, y: 0, width: 900, height: 600, maximized: false };
const claude = (id: string, groupId: string | null = "g") => makeTab(id, { profileId: "claude", groupId });

/** A group with a session of each kind: `behind` runs in the background, the others do not. */
const mixed = () =>
  makeProject("p", [makeTab("a"), claude("behind"), claude("works"), claude("waits")], {
    groups: [makeGroup("g", { name: "Task" })],
  });

async function setup(windows: Record<string, string[]> = {}, ...projects: Project[]) {
  const backend = new FakeBackend(projects.length ? projects : [mixed()]);
  backend.snapshot.windows = Object.entries(windows).map(([id, tabs]) => ({
    ...{ id, bounds, tabs, activeTabId: tabs[0], panes: null },
  }));
  const app = new AppController(backend, (_, events, size) => new FakeView(events, size), new FakeFiles());
  await app.boot();
  await flush();
  for (const id of Object.keys(windows)) app.addStage(id);
  const state = () => get(app.state);
  const status = (tabId: string, now: TabStatus["state"], since = 1) =>
    backend.emitStatus({ tabId, state: now, attention: false, background: false, since });
  const listed = (tabId: string, activity: BackgroundListed["activity"] = "working"): BackgroundListed => ({
    ...{ tabId, job: `job-${tabId}`, activity, attached: true, window: ["claude.exe"] },
  });
  /** `behind` is at work in the background, with a window on it in the tab. */
  const begin = () => {
    backend.behind = [listed("behind")];
    backend.busy = { behind: ["claude.exe"], works: ["claude.exe"], waits: ["claude.exe"] };
    for (const id of ["behind", "works"]) status(id, "working");
    status("waits", "waiting");
    const { job, activity, attached } = listed("behind");
    backend.emitBackground({ tabId: "behind", background: { job, activity, attached } });
  };
  /** The stop lasts until `done` is called. */
  const slowStop = () => {
    let done: (failed: NotStopped[]) => void = () => {};
    backend.backgroundStop = async (ids: string[]) => {
      backend.calls.push(["backgroundStop", ids]);
      const failed = await new Promise<NotStopped[]>((r) => (done = r));
      if (!failed.length) backend.behind = backend.behind.filter((b) => !ids.includes(b.tabId));
      return failed;
    };
    return (failed: NotStopped[] = []) => done(failed);
  };
  const dialog = () => state().dialog as Extract<Dialog, { type: "closeGroup" | "closeTabs" }> | null;
  const kinds = () => Object.fromEntries((dialog()?.kinds ?? []).map((k: Kind) => [k.kind, k.rows.map((r) => r.id)]));
  const named = (...names: string[]) => backend.calls.filter(([n]) => names.includes(n));
  const closes = () => named("tabsClose", "tabClose", "groupClose", "projectRemove", "closeConfirm");
  const stops = () => named("backgroundStop").map(([, ids]) => ids);
  const ids = () => backend.snapshot.projects.flatMap((p) => p.tabs.map((t) => t.id));
  return { app, backend, state, status, listed, begin, slowStop, dialog, kinds, closes, stops, ids, named };
}

describe("a group with a session in the background, one at work and one that waits", () => {
  it("lists each once: the background one apart, with its choice", async () => {
    const all = await setup();
    all.begin();
    await all.app.closeGroup("g");
    expect(all.kinds()).toEqual({ claude: ["works"], waiting: ["waits"] });
    expect(all.dialog()!.behind).toMatchObject({ stop: false, items: [{ tabIds: ["behind"], activity: "working" }] });
    await all.app.confirmDialog();
    expect(all.stops()).toEqual([]);
    expect(all.closes()).toEqual([["groupClose", "g", ["behind", "works", "waits"]]]);
  });

  it("is asked about for the background one alone, and not when that one waits", async () => {
    const all = await setup();
    all.backend.behind = [all.listed("behind")];
    await all.app.closeGroup("g");
    expect(all.dialog()).toMatchObject({ type: "closeGroup", kinds: [], behind: { stop: false } });
    all.app.cancelDialog();
    all.backend.behind = [all.listed("behind", "waiting")];
    await all.app.closeGroup("g");
    expect(all.dialog()).toBeNull();
    expect(all.ids()).toEqual(["a"]);
  });

  it("names what else runs in the tab of the background one", async () => {
    const all = await setup();
    all.begin();
    all.backend.busy.behind = ["claude.exe", "node.exe"];
    await all.app.closeGroup("g");
    expect(all.dialog()!.kinds.find((k) => k.kind === "processes")!.rows).toMatchObject([
      { id: "behind", detail: "node.exe" },
    ]);
  });

  it("closes nothing when the stop fails", async () => {
    const all = await setup();
    all.begin();
    all.backend.stopFails.behind = "no";
    await all.app.closeGroup("g");
    all.app.setStopBehind(true);
    await all.app.confirmDialog();
    expect(all.stops()).toEqual([["behind"]]);
    expect(all.closes()).toEqual([]);
    expect(all.state().notices.map((n) => n.code)).toContain("stop_failed");
    expect(all.dialog()).toBeNull();
  });

  it("asks again, and stops nothing, when a session began to work during the question", async () => {
    const all = await setup();
    all.begin();
    await all.app.closeGroup("g");
    all.app.setStopBehind(true);
    all.status("waits", "working", 2);
    await all.app.confirmDialog();
    expect([all.stops(), all.closes()]).toEqual([[], []]);
    expect(all.dialog()).toMatchObject({ changed: true, behind: { stop: false } });
    expect(all.kinds()).toEqual({ claude: ["works", "waits"] });
    await all.app.confirmDialog();
    expect(all.ids()).toEqual(["a"]);
  });

  it("asks again when a session began to work during the stop", async () => {
    const all = await setup();
    all.begin();
    const done = all.slowStop();
    await all.app.closeGroup("g");
    all.app.setStopBehind(true);
    const confirmed = all.app.confirmDialog();
    await flush();
    expect(all.state().dialog).toEqual({ type: "stopping", count: 1 });
    all.status("waits", "working", 2);
    done();
    await confirmed;
    expect(all.closes()).toEqual([]);
    expect(all.dialog()).toMatchObject({ type: "closeGroup", changed: true });
    expect(all.dialog()!.behind).toBeUndefined();
    expect(all.kinds().claude).toContain("waits");
  });

  it("asks again for a file that was deleted during the question", async () => {
    const all = await setup();
    all.begin();
    await all.app.closeGroup("g");
    all.app.workspace.deletedOnly = async (ids: string[]) => ids.filter((id) => id === "waits");
    await all.app.confirmDialog();
    expect(all.closes()).toEqual([]);
    expect(all.kinds().gone).toEqual(["waits"]);
  });

  it("closes nothing once the user stops waiting", async () => {
    const all = await setup();
    all.begin();
    const done = all.slowStop();
    await all.app.closeGroup("g");
    all.app.setStopBehind(true);
    const confirmed = all.app.confirmDialog();
    await flush();
    all.app.cancelDialog();
    done();
    await confirmed;
    expect(all.closes()).toEqual([]);
    expect(all.dialog()).toBeNull();
  });
});

describe("all tabs of a project", () => {
  it("leaves open, and does not stop, what changed; stops the rest and closes it", async () => {
    const all = await setup();
    all.begin();
    const done = all.slowStop();
    await all.app.closeProjectTabs("p");
    expect(all.kinds()).toEqual({ claude: ["works"], waiting: ["waits"] });
    all.app.setStopBehind(true);
    const confirmed = all.app.confirmDialog();
    await flush();
    all.status("waits", "working", 2);
    done();
    await confirmed;
    expect(all.closes()).toEqual([["tabsClose", ["a", "behind", "works"]]]);
    expect(all.state().notices.at(-1)!.message).toMatch(/^Left open, changed while you were asked: p: /);
  });

  it("does not stop the background session of a tab that stays open", async () => {
    const all = await setup();
    all.begin();
    await all.app.closeProjectTabs("p");
    all.app.setStopBehind(true);
    all.backend.busy.behind = ["claude.exe", "node.exe"];
    await all.app.confirmDialog();
    expect(all.stops()).toEqual([]);
    expect(all.ids()).toEqual(["behind"]);
  });

  it("closes nothing when the stop fails", async () => {
    const all = await setup();
    all.begin();
    all.backend.stopFails.behind = "no";
    await all.app.closeProjectTabs("p");
    all.app.setStopBehind(true);
    await all.app.confirmDialog();
    expect(all.closes()).toEqual([]);
    expect(all.ids()).toHaveLength(4);
  });
});

describe("one session, from the Sessions view", () => {
  it("in the background is not listed as something that is stopped", async () => {
    const all = await setup();
    all.begin();
    await all.app.closeSession("behind");
    expect(all.state().dialog).toMatchObject({ type: "closeTab", items: [], behind: { stop: false } });
  });
});

describe("with two windows", () => {
  const shell = (...tabs: string[]) => tabs.map((id) => makeTab(id));
  const two = () =>
    setup({ w: ["c", "x", "d"] }, makeProject("p", shell("a", "b", "c", "d")), makeProject("q", shell("x", "y")));

  it("covers the tabs of a project in every window", async () => {
    const all = await two();
    await all.app.closeProjectTabs("p");
    expect(all.dialog()).toMatchObject({ tabs: 4 });
    await all.app.confirmDialog();
    expect(all.ids()).toEqual(["x", "y"]);
    expect(all.backend.snapshot.windows).toMatchObject([{ tabs: ["x"] }]);
  });

  it("closes the others, and those to the right, of what the bar of the window shows", async () => {
    const all = await two();
    const stage = all.app.addStage("w");
    await all.app.closeTabsAfter("x", stage);
    expect(all.ids()).toEqual(["a", "b", "c", "x", "y"]);
    await all.app.closeOtherTabs("x", stage);
    expect(all.ids()).toEqual(["a", "b", "x", "y"]);
  });

  it("asks in the window where it was asked for, however late the question is", async () => {
    const all = await two();
    const stage = all.app.addStage("w");
    all.app.setFocused(true, stage);
    all.backend.behind = [all.listed("c")];
    const closing = all.app.closeTab("c");
    all.app.setFocused(false, stage);
    all.app.setFocused(true);
    await closing;
    expect(all.state()).toMatchObject({ dialog: { type: "closeTab" }, dialogIn: "w" });
  });

  it("shows that it stops a session in that window too, or in the main one when it is gone", async () => {
    const all = await two();
    const stage = all.app.addStage("w");
    all.app.setFocused(true, stage);
    all.backend.behind = [all.listed("c")];
    const done = all.slowStop();
    await all.app.closeTab("c");
    all.app.setStopBehind(true);
    const confirmed = all.app.confirmDialog();
    await flush();
    expect(all.state()).toMatchObject({ dialog: { type: "stopping" }, dialogIn: "w" });
    all.app.removeStage(stage);
    expect(all.state().dialogIn).toBe(MAIN);
    done();
    await confirmed;
    expect(all.ids()).not.toContain("c");
  });

  it("asks once for the application, in the main window, which comes to the front", async () => {
    const all = await two();
    const stage = all.app.addStage("w");
    all.app.setFocused(true, stage);
    all.backend.busy = { b: ["git.exe"] };
    await all.app.closeTab("b");
    expect(all.state().dialogIn).toBe("w");
    const before = structuredClone(all.backend.snapshot.windows);
    const busy = [{ tabId: "a", processes: ["node.exe"] }, { tabId: "c", processes: ["git.exe"] }];
    all.backend.emitClose({ busy, behind: [all.listed("d")] });
    await flush();
    expect(all.state().dialogIn).toBe(MAIN);
    expect(all.state().dialog).toMatchObject({
      ...{ type: "closeApp", behind: { items: [{ tabIds: ["d"] }] } },
      items: [{ processes: ["node.exe"] }, { processes: ["git.exe"] }],
    });
    expect(all.named("windowFocus").at(-1)).toEqual(["windowFocus", null]);
    // Told no: everything as it was, the question of the other window included.
    all.app.cancelDialog();
    expect(all.named("closeCancel")).toHaveLength(1);
    expect(all.state()).toMatchObject({ dialog: { type: "closeTab" }, dialogIn: "w" });
    expect(all.backend.snapshot.windows).toEqual(before);
    expect(all.closes()).toEqual([]);
  });

  it("stops the background session of a window before the application closes", async () => {
    const all = await two();
    const done = all.slowStop();
    all.backend.emitClose({ busy: [], behind: [all.listed("d")] });
    await flush();
    all.app.setStopBehind(true);
    const confirmed = all.app.confirmDialog();
    await flush();
    expect(all.state().dialog).toEqual({ type: "stopping", count: 1 });
    expect(all.closes()).toEqual([]);
    done();
    await confirmed;
    expect(all.closes()).toEqual([["closeConfirm"]]);
    expect(all.backend.snapshot.windows).toHaveLength(1);
  });
});

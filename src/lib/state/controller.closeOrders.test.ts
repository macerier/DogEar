// Requests to close and answers in every order, and what the question about closing names.
import { describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import type { BackgroundListed, NotStopped, Project, TabStatus } from "../contract";
import { FakeBackend, makeFileTab, makeGroup, makeProject, makeTab } from "../testing/fakeBackend";
import { FakeFiles } from "../testing/fakeFiles";
import { FakeView } from "../testing/fakeView";
import { AppController, type Dialog } from "./controller";
import { MAIN } from "./surface";

const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
};
const F = "00000000-0000-4000-8000-00000000000f";
const FILE = "C:\\work\\one.txt";
const bounds = { x: 0, y: 0, width: 900, height: 600, maximized: false };
const claude = (id: string, groupId: string | null = null) => makeTab(id, { profileId: "claude", groupId });
/** A session in the background and one that is not. */
const sessions = () => makeProject("p", [claude("behind"), claude("works")]);
const withFile = () => makeProject("p", [makeTab("t"), makeFileTab(F, FILE)]);

async function setup(project: Project, windows: Record<string, string[]> = {}) {
  const backend = new FakeBackend([project]);
  backend.snapshot.windows = Object.entries(windows).map(([id, tabs]) => ({
    ...{ id, bounds, tabs, activeTabId: tabs[0], panes: null },
  }));
  const files = new FakeFiles({ [FILE]: "one\n" });
  const app = new AppController(backend, (_, events, size) => new FakeView(events, size), files);
  await app.boot();
  await flush();
  for (const id of Object.keys(windows)) app.addStage(id);
  const state = () => get(app.state);
  const asked = () => state().dialog as Extract<Dialog, { type: "closeApp" }> | null;
  const listed = (tabId: string): BackgroundListed => ({
    ...{ tabId, job: `job-${tabId}`, activity: "working", attached: true, window: ["claude.exe"] },
  });
  const named = (...names: string[]) => backend.calls.filter(([n]) => names.includes(n));
  const answers = () => backend.closeAnswers.filter(([n]) => n !== "ack");
  const status = (tabId: string, now: TabStatus["state"], since = 1) =>
    backend.emitStatus({ tabId, state: now, attention: false, background: false, since });
  /** Each stop lasts until it is ended. */
  const slowStop = () => {
    const waiting: (() => void)[] = [];
    backend.backgroundStop = async (ids: string[]) => {
      backend.calls.push(["backgroundStop", ids]);
      await new Promise<void>((done) => waiting.push(done));
      backend.behind = backend.behind.filter((b) => !ids.includes(b.tabId));
      return [] as NotStopped[];
    };
    return async () => {
      for (const done of waiting.splice(0)) done();
      await flush();
    };
  };
  const close = async (busy: { tabId: string; processes: string[] }[] = []) => {
    backend.emitClose({ busy, behind: backend.behind });
    await flush();
  };
  /** "Close", with the background sessions stopped or left. Not waited for: it may take long. */
  const confirm = async (stop = false) => {
    app.setStopBehind(stop);
    void app.confirmDialog();
    await flush();
  };
  const edit = async () => {
    await app.activateTab(F);
    await flush();
    const doc = app.workspace.document(F)!;
    doc.buffer!.apply([{ from: 0, to: doc.text().length, insert: "edited\n" }], []);
    doc.edited();
    await app.workspace.flush();
  };
  /** Saving waits until it is let go, and then works or not. */
  const slowSave = () => {
    let go: (works: boolean) => void = () => {};
    const real = files.fileSave.bind(files);
    files.fileSave = async (...args: Parameters<typeof real>) => {
      if (!(await new Promise<boolean>((done) => (go = done)))) throw new Error("no network");
      return real(...args);
    };
    return async (works = true) => {
      go(works);
      await flush();
    };
  };
  const remove = async () => {
    await app.activateTab(F);
    await flush();
    files.remove(FILE);
    await app.workspace.document(F)!.check();
    await flush();
  };
  return {
    ...{ app, backend, files, state, asked, listed, named, answers, status, slowStop, close, confirm },
    ...{ edit, slowSave, remove },
  };
}

async function stopping() {
  const all = await setup(sessions());
  all.backend.behind = [all.listed("behind")];
  const end = all.slowStop();
  await all.close();
  await all.confirm(true);
  expect(all.state().dialog?.type).toBe("stopping");
  return { ...all, end };
}

const cargo = [{ tabId: "works", processes: ["cargo.exe"] }];

describe("requests to close and their answers", () => {
  it("names the question it answers", async () => {
    const all = await setup(sessions());
    await all.close(cargo);
    all.app.cancelDialog();
    await all.close(cargo);
    await all.confirm();
    expect(all.answers()).toEqual([["cancel", 1], ["confirm", 2]]);
  });

  it("a request during a stop: the new question stays", async () => {
    const all = await stopping();
    await all.close(cargo);
    await all.end();
    expect(all.asked()!.items.map((i) => i.processes)).toEqual([["cargo.exe"]]);
    expect(all.answers()).toEqual([]);
    await all.confirm();
    expect(all.answers()).toEqual([["confirm", 2]]);
  });

  it("a second question answered before the stop ends closes once", async () => {
    const all = await stopping();
    await all.close(cargo);
    await all.confirm();
    await all.end();
    expect(all.answers()).toEqual([["confirm", 2]]);
  });

  it("'Cancel' and a third request: the first answer does not close", async () => {
    const all = await stopping();
    await all.close();
    all.app.cancelDialog();
    await all.close(cargo);
    await all.end();
    expect(all.asked()?.type).toBe("closeApp");
    expect(all.answers()).toEqual([["cancel", 2]]);
  });

  it("'Cancel' of the second question: the stop ends and nothing closes", async () => {
    const all = await stopping();
    await all.close();
    all.app.cancelDialog();
    // The first stop is still under way, and says so.
    expect(all.state().dialog?.type).toBe("stopping");
    await all.end();
    expect(all.state().dialog).toBeNull();
    expect(all.answers()).toEqual([["cancel", 2]]);
  });

  it("'Don't close' left over from the first question cancels no later one", async () => {
    const all = await stopping();
    await all.close();
    all.app.cancelDialog();
    all.app.cancelDialog();
    await all.end();
    expect(all.answers()).toEqual([["cancel", 2]]);
  });

  it("'Don't close' with no other request cancels", async () => {
    const all = await stopping();
    all.app.cancelDialog();
    await all.end();
    expect(all.answers()).toEqual([["cancel", 1]]);
  });

  it("an answer while a second request is still being looked into does nothing", async () => {
    // With a file open, a request takes a look at the deleted ones before it asks.
    const all = await setup(makeProject("p", [claude("behind"), claude("works"), makeFileTab(F, FILE)]));
    all.backend.behind = [all.listed("behind")];
    await all.close();
    let look: () => void = () => {};
    const persisted = all.app.workspace.deletedOnly.bind(all.app.workspace);
    all.app.workspace.deletedOnly = async (ids) => {
      await new Promise<void>((done) => (look = done));
      return persisted(ids);
    };
    await all.close(cargo);
    await all.confirm(true);
    expect(all.named("backgroundStop")).toEqual([]);
    expect(all.answers()).toEqual([]);
    look();
    await flush();
    expect(all.asked()!.items.map((i) => i.processes)).toEqual([["cargo.exe"]]);
  });

  it("a request looked into after a later one does not replace its question", async () => {
    const all = await setup(makeProject("p", [makeTab("works"), makeFileTab(F, FILE)]));
    const held: (() => void)[] = [];
    const real = all.app.workspace.deletedOnly.bind(all.app.workspace);
    all.app.workspace.deletedOnly = async (ids) => {
      await new Promise<void>((done) => held.push(done));
      return real(ids);
    };
    await all.close([{ tabId: "works", processes: ["old.exe"] }]);
    await all.close(cargo);
    held[1]();
    await flush();
    held[0]();
    await flush();
    expect(all.asked()!.items.map((i) => i.processes)).toEqual([["cargo.exe"]]);
  });

  it.each([true, false])("a slow save that ends after a second request (saved: %s)", async (works) => {
    const all = await setup(withFile());
    await all.edit();
    const save = all.slowSave();
    await all.close();
    await all.confirm();
    await all.close([{ tabId: "t", processes: ["cargo.exe"] }]);
    await save(works);
    expect(all.asked()!.items.map((i) => i.processes)).toEqual([["cargo.exe"]]);
    expect(all.answers()).toEqual([]);
  });

  it("a draft that fails late does not bring back the older question", async () => {
    const all = await setup(withFile());
    await all.edit();
    await all.close();
    let bad: () => void = () => {};
    let first = true;
    all.files.draftSave = async () => {
      if (first) await new Promise<void>((done) => ((first = false), (bad = done)));
      throw new Error("full");
    };
    const doc = all.app.workspace.document(F)!;
    doc.buffer!.apply([{ from: 0, to: 0, insert: "more " }], []);
    doc.edited();
    void all.app.discardDialog();
    await flush();
    await all.close([{ tabId: "t", processes: ["cargo.exe"] }]);
    bad();
    await flush();
    expect(all.asked()!.items.map((i) => i.processes)).toEqual([["cargo.exe"]]);
    expect(all.answers()).toEqual([]);
  });

  it("a second request with nothing to ask closes under its own number", async () => {
    const all = await stopping();
    all.backend.behind = [];
    await all.close();
    await all.end();
    expect(all.answers()).toEqual([["confirm", 2]]);
  });
});

describe("what the question about closing names", () => {
  it("is every program again when asked again", async () => {
    const all = await setup(makeProject("p", [claude("behind"), makeFileTab(F, FILE)]));
    await all.edit();
    all.backend.behind = [{ ...all.listed("behind"), activity: "waiting", window: ["cmd.exe", "node.exe"] }];
    await all.close([{ tabId: "behind", processes: ["cmd.exe", "node.exe", "node.exe"] }]);
    expect(all.asked()!.items).toMatchObject([{ processes: ["node.exe"] }]);
    all.backend.failing.add("statePersist");
    await all.app.discardDialog();
    await flush();
    expect(all.asked()).toMatchObject({ keep: "failed", items: [{ processes: ["node.exe"] }] });
  });

  it.each(["draft", "state", "off"])("is the text of a deleted file that would be lost (%s)", async (what) => {
    const all = await setup(withFile());
    if (what === "draft") all.files.failing.add("draftSave");
    else all.backend.failing.add("statePersist");
    if (what === "off") all.backend.emitNotice({ code: "state_saving_disabled" } as never);
    await all.remove();
    await all.close();
    expect(all.asked()).toMatchObject({ gone: [expect.stringContaining("one.txt")] });
    expect(all.answers()).toEqual([]);
    all.app.cancelDialog();
    expect(all.answers()).toEqual([["cancel", 1]]);
    await all.close();
    await all.confirm();
    expect(all.answers().at(-1)).toEqual(["confirm", 2]);
  });

  it("is not a deleted file whose text is kept", async () => {
    const all = await setup(withFile());
    await all.remove();
    await all.close();
    expect(all.asked()).toBeNull();
    expect(all.answers()).toEqual([["confirm", 1]]);
  });

  it("is a file on a share that does not answer, and the question comes all the same", async () => {
    const before = await setup(withFile());
    await before.remove();
    await before.app.workspace.flush();
    // The next start: the tab with the draft has not been shown.
    before.files.fileOpen = before.files.fileStamp = () => new Promise<never>(() => {});
    // Its own backend: the first application still listens to the other one.
    const backend = new FakeBackend([withFile()]);
    const app = new AppController(backend, (_, events, size) => new FakeView(events, size), before.files);
    await app.boot();
    await flush();
    const asked = () => get(app.state).dialog;
    const answers = () => backend.closeAnswers.filter(([n]) => n !== "ack");
    vi.useFakeTimers();
    try {
      backend.emitClose({ busy: [], behind: [] });
      await vi.advanceTimersByTimeAsync(2000);
      expect(asked()).toMatchObject({ type: "closeApp", gone: [expect.stringContaining("one.txt")] });
      expect(answers()).toEqual([]);
      void app.confirmDialog();
      await vi.advanceTimersByTimeAsync(2000);
      expect(answers()).toEqual([["confirm", 1]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("is a file deleted while the question was open, when its draft fails", async () => {
    const all = await setup(withFile());
    await all.close([{ tabId: "t", processes: ["cargo.exe"] }]);
    all.files.failing.add("draftSave");
    await all.remove();
    await all.confirm();
    expect(all.asked()).toMatchObject({ keep: "lost", gone: [expect.stringContaining("one.txt")] });
    expect(all.answers()).toEqual([]);
    await all.confirm();
    expect(all.answers()).toEqual([["confirm", 1]]);
  });
});

describe("a second question behind another one", () => {
  const group = () =>
    makeProject("p", [makeTab("a"), claude("behind", "g"), claude("works", "g")], {
      groups: [makeGroup("g", { name: "Task" })],
    });

  it("waits its turn for a group", async () => {
    const all = await setup(group());
    all.backend.behind = [all.listed("behind")];
    all.status("works", "waiting");
    const end = all.slowStop();
    await all.app.closeGroup("g");
    await all.confirm(true);
    all.status("works", "working", 2);
    await all.close([{ tabId: "a", processes: ["x.exe"] }]);
    await end();
    expect(all.asked()?.type).toBe("closeApp");
    all.app.cancelDialog();
    await flush();
    expect(all.state().dialog).toMatchObject({ type: "closeGroup", changed: true });
  });

  it("waits its turn in the Sessions view", async () => {
    const all = await setup(sessions());
    all.backend.behind = [all.listed("behind")];
    all.status("behind", "working");
    all.status("works", "waiting");
    const end = all.slowStop();
    await all.app.closeSelected(["behind", "works"]);
    await all.confirm(true);
    all.status("works", "working", 2);
    await all.close(cargo);
    await end();
    all.app.cancelDialog();
    await flush();
    expect(all.state().dialog).toMatchObject({ type: "closeSessions", items: [{ id: "works" }] });
  });

  it("brings its window to the front after 'Cancel' of the one about closing", async () => {
    const all = await setup(makeProject("p", [makeTab("a"), makeTab("c")]), { w: ["c"] });
    const stage = all.app.addStage("w");
    all.app.setFocused(true, stage);
    all.backend.behind = [all.listed("c")];
    await all.app.closeTab("c");
    expect(all.state().dialogIn).toBe("w");
    all.app.setFocused(false, stage);
    all.app.setFocused(true);
    await all.close(cargo);
    expect(all.state().dialogIn).toBe(MAIN);
    all.backend.calls.length = 0;
    all.app.cancelDialog();
    expect(all.state().dialogIn).toBe("w");
    expect(all.named("windowFocus")).toEqual([["windowFocus", "w"]]);
  });
});

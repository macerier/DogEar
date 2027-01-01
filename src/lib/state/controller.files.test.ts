import { afterEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { FakeBackend, makeFileTab, makeGroup, makeProject, makeTab } from "../testing/fakeBackend";
import { FakeFiles, makeFormat } from "../testing/fakeFiles";
import { FakeView } from "../testing/fakeView";
import { AppController } from "./controller";
import { defaultButton } from "./dialogDefault";

const flush = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => {
  for (let i = 0; i < 5; i++) await flush();
};

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const root = "C:\\work\\p1";
const one = `${root}\\one.ts`;
const two = `${root}\\src\\two.ts`;
const other = "C:\\work\\p2\\notes.md";

function disk() {
  return new FakeFiles({ [one]: "1\n", [two]: "2\n", [other]: "n\n" });
}

/** A draft that makes the tab dirty as soon as it is restored. */
async function drafted(files: FakeFiles, id: string, path: string, text = "mine\n") {
  const stamp = await files.fileStamp(path);
  const { readOnly: _, ...base } = stamp!;
  files.drafts.set(id, { path, text, format: makeFormat(), base });
}

function backendWith(tabs = [makeTab("t"), makeFileTab(A, one), makeFileTab(B, two)]) {
  return new FakeBackend([makeProject("p1", tabs), makeProject("p2", [makeFileTab(C, other)])]);
}

async function setup(backend = backendWith(), files = disk()) {
  const views = new Map<string, FakeView>();
  const app = new AppController(
    backend,
    (tabId, events, size) => {
      const view = new FakeView(events, size);
      views.set(tabId, view);
      return view;
    },
    files,
  );
  const editorFocus = vi.fn();
  app.main.editorFocus = editorFocus;
  await app.boot();
  await settle();
  const state = () => get(app.state);
  const tabs = (project = 0) => state().snapshot!.projects[project].tabs.map((t) => t.id);
  const active = () => state().snapshot!.projects[0].activeTabId;
  const file = (id: string) => get(app.workspace.state).files[id];
  const called = (name: string) => backend.calls.filter((c) => c[0] === name);
  return { app, backend, files, views, editorFocus, state, tabs, active, file, called };
}

/** Types into an open file. */
async function edit(all: Awaited<ReturnType<typeof setup>>, id: string, text = "edited\n") {
  await all.app.activateTab(id);
  await settle();
  const doc = all.app.workspace.document(id)!;
  doc.buffer!.apply([{ from: 0, to: doc.text().length, insert: text }], []);
  doc.edited();
}

afterEach(() => vi.useRealTimers());

describe("file tabs", () => {
  it("never become terminals", async () => {
    const { app, backend, views, state } = await setup();
    await app.activateTab(A);
    await app.activateProject("p2");
    await settle();
    expect([...views.keys()]).toEqual(["t"]);
    expect(backend.ptys.map((p) => p.tabId)).toEqual(["t"]);
    expect(state().runtime[A]).toBeUndefined();
  });

  it("restores drafts at start and reads a file only when it is shown", async () => {
    const files = disk();
    await drafted(files, B, two);
    await drafted(files, C, other);
    files.calls = [];
    const { file } = await setup(backendWith(), files);
    expect(file(B).dirty).toBe(true);
    expect(file(C).dirty).toBe(true);
    expect(file(A).dirty).toBe(false);
    expect(files.calls.filter((c) => c[0] === "fileOpen")).toEqual([]);
  });

  it("reads the file of the tab that is activated and focuses the editor", async () => {
    const { app, file, views, editorFocus } = await setup();
    const focused = views.get("t")!.focused;
    await app.activateTab(A);
    await settle();
    expect(file(A).status).toBe("text");
    expect(views.get("t")!.visible).toBe(false);
    expect(editorFocus).toHaveBeenCalled();
    expect(views.get("t")!.focused).toBe(focused);
    await app.activateTab("t");
    await settle();
    expect(views.get("t")!.visible).toBe(true);
    expect(views.get("t")!.focused).toBeGreaterThan(focused);
  });

  it("opens a file in the active project, at a line", async () => {
    const files = disk();
    const { app, called, active, file } = await setup(backendWith([makeTab("t")]), files);
    await app.openFile(one, { line: 3, column: 2 });
    await settle();
    const [, projectId, path, groupId, id] = called("fileTabOpen")[0];
    expect([projectId, path, groupId]).toEqual(["p1", one, null]);
    expect(active()).toBe(id);
    expect(file(id as string)).toMatchObject({ status: "text", reveal: 1 });
    expect(app.workspace.takeReveal(id as string)).toEqual({ line: 3, column: 2 });
  });

  it("goes to the tab that has the file, in whatever project", async () => {
    const { app, called, state } = await setup();
    await app.openFile(other.toUpperCase(), { line: 1 });
    await settle();
    expect(called("fileTabOpen")).toEqual([]);
    expect(state().snapshot!.activeProjectId).toBe("p2");
    expect(app.workspace.takeReveal(C)).toEqual({ line: 1, column: 1 });
  });

  it("forgets the file when the backend could not make the tab", async () => {
    const backend = backendWith([makeTab("t")]);
    backend.failing.add("fileTabOpen");
    const { app, state } = await setup(backend);
    await app.openFile(one);
    await settle();
    expect(app.workspace.paths()).toEqual([other]);
    expect(state().notices[0].message).toContain("fileTabOpen failed");
  });

  it("keeps where the cursor is with the tab", async () => {
    const files = disk();
    const backend = backendWith([
      makeTab("t"),
      makeFileTab(A, one, { file: { path: one, line: 4, column: 3, topLine: 2 } }),
    ]);
    const { app, called } = await setup(backend, files);
    expect(app.workspace.viewState(A)).toEqual({ line: 4, column: 3, topLine: 2 });
    vi.useFakeTimers();
    await app.activateTab(A);
    await vi.advanceTimersByTimeAsync(10);
    const doc = app.workspace.document(A)!;
    doc.buffer!.viewState = () => ({ line: 9, column: 1, topLine: 5 });
    doc.onMoved();
    await vi.advanceTimersByTimeAsync(1000);
    expect(called("fileTabView")).toEqual([["fileTabView", A, 9, 1, 5]]);
  });

  it("watches the folder of the active project and every open file", async () => {
    const { app, files } = await setup();
    expect(files.watched).toEqual({ root, files: [one, two, other], shown: [root] });
    await app.tree.expand(`${root}\\src`);
    expect(files.watched.shown).toEqual([root, `${root}\\src`]);
    await app.activateProject("p2");
    await settle();
    expect(files.watched).toEqual({ root: "C:\\work\\p2", files: [one, two, other], shown: ["C:\\work\\p2"] });
  });

  it("follows a rename from the tree", async () => {
    const { app, files, called, file } = await setup();
    await files.pathRename(`${root}\\src`, "lib");
    await app.renamed(`${root}\\src`, `${root}\\lib`);
    await settle();
    expect(called("fileTabsRenamed")).toEqual([["fileTabsRenamed", `${root}\\src`, `${root}\\lib`]]);
    expect(file(B).path).toBe(`${root}\\lib\\two.ts`);
  });

  it("marks a deleted file and keeps its tab", async () => {
    const { app, files, file, tabs } = await setup();
    await app.activateTab(A);
    await settle();
    await files.pathRecycle(one);
    app.removed(one);
    await settle();
    expect(file(A).deleted).toBe(true);
    expect(tabs()).toContain(A);
  });

  it("closes the tab whose file turned out to be open already", async () => {
    const { app, tabs } = await setup();
    await app.activateTab(A);
    await settle();
    // Another spelling of the same file.
    await app.openFile(`${root}\\src\\..\\one.ts`);
    await settle();
    expect(tabs()).toEqual(["t", A, B]);
    expect(app.workspace.paths()).toEqual([one, two, other]);
  });

  it("zooms the editor with the terminals", async () => {
    const { app, state } = await setup();
    await app.activateTab(A);
    app.zoom("in");
    expect(state().fontSize).toBe(15);
    app.zoom("reset");
    expect(state().fontSize).toBe(14);
  });
});

describe("closing file tabs", () => {
  it("closes a saved file at once and drops it", async () => {
    const { app, state, tabs, files } = await setup();
    await app.closeTab(A);
    await settle();
    expect(state().dialog).toBeNull();
    expect(tabs()).toEqual(["t", B]);
    expect(app.workspace.paths()).toEqual([two, other]);
    expect(files.drafts.size).toBe(0);
  });

  it("asks about unsaved text, and cancelling keeps everything", async () => {
    const all = await setup();
    await edit(all, A);
    await all.app.closeTab(A);
    expect(all.state().dialog).toMatchObject({ type: "closeTab", items: [], files: ["p1: one.ts"] });
    all.app.cancelDialog();
    expect(all.tabs()).toContain(A);
    expect(all.file(A).dirty).toBe(true);
    expect(all.files.text(one)).toBe("1\n");
  });

  it("saves and closes", async () => {
    const all = await setup();
    await edit(all, A);
    await all.app.closeTab(A);
    await all.app.confirmDialog();
    await settle();
    expect(all.files.text(one)).toBe("edited\n");
    expect(all.tabs()).toEqual(["t", B]);
  });

  it("closes without saving, and the draft goes", async () => {
    const all = await setup();
    await edit(all, A);
    await all.app.workspace.flush();
    expect(all.files.drafts.has(A)).toBe(true);
    await all.app.closeTab(A);
    await all.app.discardDialog();
    await settle();
    expect(all.files.text(one)).toBe("1\n");
    expect(all.tabs()).toEqual(["t", B]);
    expect(all.files.drafts.has(A)).toBe(false);
  });

  it("asks about a restored tab that was never shown, and saves its draft", async () => {
    const files = disk();
    await drafted(files, B, two);
    const all = await setup(backendWith(), files);
    await all.app.closeTab(B);
    expect(all.state().dialog).toMatchObject({ files: ["p1: two.ts"] });
    await all.app.confirmDialog();
    await settle();
    expect(files.text(two)).toBe("mine\n");
    expect(all.tabs()).toEqual(["t", A]);
  });

  it.each(["failed", "changed"])("keeps the tab and shows it when the save %s", async (how) => {
    const all = await setup();
    await edit(all, A);
    await all.app.activateTab("t");
    await all.app.closeTab(A);
    if (how === "failed") all.files.fail("fileSave");
    else all.files.write(one, "theirs\n");
    await all.app.confirmDialog();
    await settle();
    expect(all.tabs()).toContain(A);
    expect(all.active()).toBe(A);
    expect(all.file(A).dirty).toBe(true);
    expect(all.app.workspace.document(A)!.text()).toBe("edited\n");
    expect(all.state().notices.map((n) => n.message).join()).toContain("one.ts");
  });

  it("lists every unsaved file of a group, with the busy processes", async () => {
    const backend = new FakeBackend([
      makeProject(
        "p1",
        [makeTab("t", { groupId: "g" }), makeFileTab(A, one, { groupId: "g" }), makeFileTab(B, two, { groupId: "g" })],
        { groups: [makeGroup("g")] },
      ),
    ]);
    const all = await setup(backend);
    backend.busy.t = ["node.exe"];
    await edit(all, A);
    await edit(all, B);
    await all.app.closeGroup("g");
    expect(all.state().dialog).toMatchObject({
      type: "closeGroup",
      mixed: true,
      kinds: [{ kind: "unsaved" }, { kind: "processes", rows: [{ detail: "node.exe" }] }],
      files: ["p1: one.ts", "p1: two.ts"],
    });
    await all.app.confirmDialog();
    await settle();
    expect(all.files.text(one)).toBe("edited\n");
    expect(all.files.text(two)).toBe("edited\n");
    expect(all.tabs()).toEqual([]);
  });

  it("asks before a project with unsaved files is removed", async () => {
    const all = await setup();
    await edit(all, B);
    await all.app.removeProject("p1");
    expect(all.state().dialog).toMatchObject({ type: "removeProject", files: ["p1: two.ts"] });
    await all.app.discardDialog();
    await settle();
    expect(all.state().snapshot!.projects.map((p) => p.id)).toEqual(["p2"]);
    expect(all.app.workspace.paths()).toEqual([other]);
  });
});

describe("closing the application", () => {
  const names = (b: FakeBackend) => b.calls.map((c) => c[0]).filter((n) => n.startsWith("close"));

  it("goes on at once with nothing busy and nothing unsaved", async () => {
    const { backend, state } = await setup();
    backend.emitClose({ busy: [] });
    await settle();
    expect(state().dialog).toBeNull();
    expect(names(backend)).toEqual(["closeAck", "closeConfirm"]);
  });

  it("lists unsaved files with the busy processes", async () => {
    const all = await setup();
    await edit(all, A);
    all.backend.emitClose({ busy: [{ tabId: "t", processes: ["node.exe"] }] });
    await settle();
    expect(all.state().dialog).toMatchObject({
      type: "closeApp",
      items: [{ processes: ["node.exe"] }],
      files: ["p1: one.ts"],
    });
    all.app.cancelDialog();
    await settle();
    expect(names(all.backend)).toEqual(["closeAck", "closeCancel"]);
  });

  it("saves all, then closes", async () => {
    const all = await setup();
    await edit(all, A);
    all.backend.emitClose({ busy: [] });
    await settle();
    await all.app.confirmDialog();
    await settle();
    expect(all.files.text(one)).toBe("edited\n");
    expect(all.files.drafts.size).toBe(0);
    expect(names(all.backend)).toEqual(["closeAck", "closeConfirm"]);
  });

  it("keeps the text for next time, written before the close", async () => {
    const all = await setup();
    await edit(all, A);
    all.backend.emitClose({ busy: [] });
    await settle();
    const confirm = vi.spyOn(all.backend, "closeConfirm").mockImplementation(async () => {
      expect(all.files.drafts.get(A)?.text).toBe("edited\n");
    });
    await all.app.discardDialog();
    expect(confirm).toHaveBeenCalled();
    expect(all.files.text(one)).toBe("1\n");
  });

  it("asks again, saying the text is lost, when a draft cannot be written after all", async () => {
    const all = await setup();
    await edit(all, A);
    await all.app.activateTab("t");
    all.backend.emitClose({ busy: [] });
    await settle();
    all.files.failing.add("draftSave");
    await all.app.discardDialog();
    await settle();
    expect(names(all.backend)).toEqual(["closeAck"]);
    expect(all.state().dialog).toMatchObject({ type: "closeApp", keep: "lost", files: ["p1: one.ts"] });
    await all.app.discardDialog();
    await settle();
    expect(names(all.backend)).toEqual(["closeAck", "closeConfirm"]);
  });

  it.each([
    ["the state is written", false, false, "lost"],
    ["the state fails too", true, false, "lost"],
    ["the state is not saved", true, true, "off"],
  ])("can always close without saving when drafts fail and %s", async (_, state, off, keep) => {
    const all = await setup();
    await edit(all, A);
    all.files.failing.add("draftSave");
    if (off) all.backend.emitNotice({ code: "state_saving_disabled", detail: "" });
    if (state) all.backend.failing.add("statePersist");
    all.backend.emitClose({ busy: [] });
    await settle();
    expect(all.state().dialog).toMatchObject({ type: "closeApp", keep });
    await all.app.discardDialog();
    await settle();
    expect(names(all.backend)).toEqual(["closeAck", "closeConfirm"]);
  });

  it("asks about a deleted file with nothing unsaved whose draft cannot be written", async () => {
    const all = await setup();
    await all.app.activateTab(A);
    await settle();
    all.files.failing.add("draftSave");
    all.files.remove(one);
    await settle();
    all.backend.emitClose({ busy: [] });
    await settle();
    expect(all.state().dialog).toMatchObject({ type: "closeApp", keep: "lost", gone: [expect.any(String)] });
    await all.app.confirmDialog();
    await settle();
    expect(names(all.backend)).toEqual(["closeAck", "closeConfirm"]);
  });

  it("does not wait for ever for a draft write that hangs", async () => {
    const all = await setup();
    await edit(all, A);
    all.files.draftSave = () => new Promise<void>(() => {});
    vi.useFakeTimers();
    all.backend.emitClose({ busy: [] });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(all.state().dialog).toMatchObject({ type: "closeApp", keep: "lost" });
    await all.app.discardDialog();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(names(all.backend)).toEqual(["closeAck", "closeConfirm"]);
  });

  it("stays open when a file cannot be saved", async () => {
    const all = await setup();
    await edit(all, A);
    await all.app.activateTab("t");
    all.backend.emitClose({ busy: [] });
    await settle();
    all.files.write(one, "theirs\n");
    await all.app.confirmDialog();
    await settle();
    expect(names(all.backend)).toEqual(["closeAck", "closeCancel"]);
    expect(all.active()).toBe(A);
    expect(all.file(A).conflict).toBe(true);
  });

  it("writes the drafts before it says the histories are saved", async () => {
    const all = await setup();
    await edit(all, A);
    all.backend.emitHistoryFlush();
    await settle();
    expect(all.files.drafts.get(A)?.text).toBe("edited\n");
    expect(all.backend.flushed).toBe(1);
  });
});

describe("terminals behind a file", () => {
  const terminals = () => [makeTab("t1"), makeTab("t2"), makeFileTab(A, one)];
  const size = (backend: FakeBackend, id: string) => backend.pty(id);

  it("start at start with the size they will be shown at, without being shown", async () => {
    const backend = new FakeBackend([makeProject("p1", terminals(), { activeTabId: A })]);
    const { views } = await setup(backend);
    for (const id of ["t1", "t2"]) {
      expect(size(backend, id)).toMatchObject({ cols: 120, rows: 40 });
      expect(views.get(id)!.visible).toBe(false);
    }
  });

  it("start with that size when their project is switched to", async () => {
    const backend = new FakeBackend([
      makeProject("p1", [makeFileTab(B, two)]),
      makeProject("p2", terminals(), { activeTabId: A }),
    ]);
    const all = await setup(backend);
    expect(backend.ptys).toEqual([]);
    await all.app.activateProject("p2");
    await settle();
    expect(size(backend, "t1")).toMatchObject({ cols: 120, rows: 40 });
    expect(size(backend, "t2")).toMatchObject({ cols: 120, rows: 40 });
  });

  it("are measured again for a tab made later, after the window changed", async () => {
    const backend = new FakeBackend([makeProject("p1", terminals(), { activeTabId: "t1" })]);
    const all = await setup(backend);
    await all.app.activateTab(A);
    await settle();
    const fresh = makeTab("t3");
    const snapshot = structuredClone(all.state().snapshot!);
    snapshot.revision += 1000;
    snapshot.projects[0].tabs.push(fresh);
    const fit = vi.spyOn(FakeView.prototype, "fit").mockImplementation(function (this: FakeView) {
      this.cols = 90;
      this.rows = 30;
    });
    all.app.apply(snapshot);
    await settle();
    fit.mockRestore();
    expect(size(backend, "t3")).toMatchObject({ cols: 90, rows: 30 });
    expect(all.views.get("t3")!.visible).toBe(false);
  });
});

describe("a deleted file that was not edited", () => {
  it("is closed, and the application too, without a question", async () => {
    const all = await setup();
    await all.app.activateTab(A);
    await settle();
    all.files.remove(one);
    await settle();
    expect(all.file(A)).toMatchObject({ deleted: true, dirty: false });
    all.backend.emitClose({ busy: [] });
    await settle();
    expect(all.state().dialog).toBeNull();
    expect(all.called("closeConfirm")).toHaveLength(1);
    expect(all.files.text(one)).toBeNull();
    await all.app.closeTab(A);
    expect(all.state().dialog).toBeNull();
    expect(all.tabs()).not.toContain(A);
  });
});

describe("text typed while a save runs", () => {
  /** Holds every save until `release`. */
  function slow(files: FakeFiles) {
    const save = files.fileSave.bind(files);
    let release = () => {};
    const gate = new Promise<void>((done) => (release = done));
    files.fileSave = async (...args) => {
      await gate;
      return save(...args);
    };
    return () => release();
  }

  function type(all: Awaited<ReturnType<typeof setup>>, id: string) {
    const doc = all.app.workspace.document(id)!;
    doc.buffer!.apply([{ from: 0, to: doc.text().length, insert: "late\n" }], []);
    doc.edited();
  }

  it("in another file of the project is asked about before anything closes", async () => {
    const all = await setup();
    await all.app.activateTab(A);
    await edit(all, B);
    await all.app.removeProject("p1");
    const release = slow(all.files);
    const done = all.app.confirmDialog();
    type(all, A);
    release();
    await done;
    await settle();
    expect(all.tabs()).toContain(A);
    expect(all.state().dialog).toMatchObject({ type: "removeProject", files: ["p1: one.ts"] });
  });

  it("in the file being saved is asked about, not reported as a failure", async () => {
    const all = await setup();
    await edit(all, A);
    await all.app.closeTab(A);
    const release = slow(all.files);
    const done = all.app.confirmDialog();
    await flush();
    type(all, A);
    release();
    await done;
    await settle();
    expect(all.tabs()).toContain(A);
    expect(all.state().dialog).toMatchObject({ type: "closeTab", files: ["p1: one.ts"] });
    expect(all.state().notices).toEqual([]);
  });

  it("is asked about before the application closes", async () => {
    const all = await setup();
    await all.app.activateTab(A);
    await edit(all, B);
    all.backend.emitClose({ busy: [] });
    await settle();
    const release = slow(all.files);
    const done = all.app.confirmDialog();
    type(all, A);
    release();
    await done;
    await settle();
    expect(all.called("closeConfirm")).toHaveLength(0);
    expect(all.state().dialog).toMatchObject({ type: "closeApp", files: ["p1: one.ts"] });
  });
});

describe("keeping for next time", () => {
  async function closing() {
    const all = await setup();
    await edit(all, A);
    return all;
  }
  async function ask(all: Awaited<ReturnType<typeof closing>>) {
    all.backend.emitClose({ busy: [] });
    await settle();
  }

  it("is offered once the state is known to be on disk", async () => {
    const all = await closing();
    all.backend.emitNotice({ code: "state_save_failed", detail: "" });
    await ask(all);
    expect(all.called("statePersist")).toHaveLength(1);
    expect((all.state().dialog as { keep?: string }).keep).toBeUndefined();
    await all.app.discardDialog();
    await settle();
    expect(all.called("statePersist")).toHaveLength(2);
    expect(all.called("closeConfirm")).toHaveLength(1);
  });

  it.each([
    ["off", "state_saving_disabled"],
    ["failed", null],
  ])("is not promised when saving is %s", async (keep, code) => {
    const all = await closing();
    if (code) all.backend.emitNotice({ code, detail: "" });
    all.backend.failing.add("statePersist");
    await ask(all);
    expect(all.state().dialog).toMatchObject({ type: "closeApp", keep });
    // Told of it, the user may still close.
    await all.app.discardDialog();
    await settle();
    expect(all.called("closeConfirm")).toHaveLength(1);
  });

  it("asks again when the write fails after it was offered", async () => {
    const all = await closing();
    await ask(all);
    all.backend.failing.add("statePersist");
    await all.app.discardDialog();
    await settle();
    expect(all.called("closeConfirm")).toHaveLength(0);
    expect(all.state().dialog).toMatchObject({ type: "closeApp", keep: "failed" });
  });
});

describe("watching", () => {
  it("asks once for everything that changes at a start", async () => {
    const all = await setup();
    expect(all.files.calls.filter((c) => c[0] === "filesWatch")).toHaveLength(1);
    expect(all.files.watched.root).toBe(root);
    expect(all.files.watched.files).toEqual([one, two, other]);
  });

  it("does not hold up the tree while a watch hangs", async () => {
    vi.useFakeTimers();
    const files = disk();
    const watch = files.filesWatch.bind(files);
    let release = () => {};
    const gate = new Promise<void>((done) => (release = done));
    files.filesWatch = async (...args) => {
      await gate;
      return watch(...args);
    };
    const app = new AppController(backendWith(), (_, events, at) => new FakeView(events, at), files);
    await app.boot();
    await vi.advanceTimersByTimeAsync(2000);
    expect(get(app.tree).rows.map((r) => r.name)).toContain("one.ts");
    files.write(`${root}\\new.ts`, "n\n");
    release();
    await vi.advanceTimersByTimeAsync(100);
    expect(get(app.tree).rows.map((r) => r.name)).toContain("new.ts");
  });
});

describe("another spelling of an open path", () => {
  const short = `${root}\\ONE~1.TS`;

  it.each([
    ["the tab is made first", 0, 0],
    ["the file is read late", 20, 0],
    ["the file is read before the tab is made", 0, 20],
  ])("ends on its tab without a notice: %s", async (_, read, made) => {
    const all = await setup();
    await all.app.activateTab(A);
    await settle();
    await all.app.activateTab("t");
    const wait = (ms: number) => ms && new Promise((r) => setTimeout(r, ms));
    const open = all.files.fileOpen.bind(all.files);
    all.files.fileOpen = async (path) => {
      await wait(read);
      return open(path === short ? one : path);
    };
    const make = all.backend.fileTabOpen.bind(all.backend);
    all.backend.fileTabOpen = async (...args) => {
      await wait(made);
      return make(...args);
    };
    // As Rust does.
    const close = all.backend.tabClose.bind(all.backend);
    all.backend.tabClose = async (id) => {
      const known = all.backend.snapshot.projects.some((p) => p.tabs.some((t) => t.id === id));
      if (!known) throw new Error("unknown tab");
      return close(id);
    };
    for (let time = 0; time < 2; time++) {
      await all.app.openFile(short);
      await new Promise((r) => setTimeout(r, read + made + 10));
      await settle();
      expect(all.tabs()).toEqual(["t", A, B]);
      expect(all.active()).toBe(A);
      expect(all.app.workspace.paths()).toEqual([one, two, other]);
      expect(all.state().notices).toEqual([]);
    }
  });
});

describe("the last flush", () => {
  it("saves the terminal history without waiting for the drafts", async () => {
    const all = await setup();
    await edit(all, A);
    all.files.draftSave = () => new Promise<void>(() => {});
    const history = vi.spyOn(all.app.terminals!, "saveHistory");
    all.backend.emitHistoryFlush();
    await settle();
    expect(history).toHaveBeenCalledWith(true);
  });
});

describe("notices of the file commands", () => {
  it("says where the text of an unreadable draft was put", async () => {
    const all = await setup();
    all.backend.emitNotice({ code: "draft_unreadable", detail: "C:\\state\\drafts\\x.corrupt" });
    expect(all.state().notices[0]).toMatchObject({
      message: expect.stringContaining("could not be read"),
      detail: "C:\\state\\drafts\\x.corrupt",
    });
  });

  it("does not open a tab on a name Windows would change", async () => {
    const all = await setup();
    await all.app.openFile(`${root}\\one.ts.`);
    await settle();
    expect(all.tabs()).toEqual(["t", A, B]);
  });
});

/** Holds every save until the returned function is called. */
function held(files: FakeFiles) {
  const save = files.fileSave.bind(files);
  let release = () => {};
  const gate = new Promise<void>((done) => (release = done));
  files.fileSave = async (...args) => {
    await gate;
    return save(...args);
  };
  return () => release();
}

describe("the only copy of a deleted file", () => {
  const grouped = () =>
    new FakeBackend([
      makeProject("p1", [makeFileTab(A, one, { groupId: "g" }), makeFileTab(B, two, { groupId: "g" })], {
        groups: [makeGroup("g")],
      }),
    ]);

  async function gone(backend = grouped()) {
    const all = await setup(backend);
    await all.app.activateTab(A);
    await settle();
    all.files.remove(one);
    await settle();
    return all;
  }

  it.each([
    ["closeGroup", (app: AppController) => app.closeGroup("g")],
    ["removeProject", (app: AppController) => app.removeProject("p1")],
  ])("is listed by %s, and cancelling keeps it", async (type, close) => {
    const all = await gone();
    await close(all.app);
    const goneRows = { gone: ["p1: one.ts"] };
    const goneKind = { kinds: [{ kind: "gone", rows: [{ label: "p1: one.ts" }] }] };
    expect(all.state().dialog).toMatchObject({ type, ...(type === "closeGroup" ? goneKind : goneRows) });
    expect((all.state().dialog as { files?: string[] }).files).toBeUndefined();
    all.app.cancelDialog();
    expect(all.app.workspace.document(A)!.text()).toBe("1\n");
    await close(all.app);
    await all.app.confirmDialog();
    await settle();
    expect(all.app.workspace.document(A)).toBeUndefined();
    expect(all.files.text(one)).toBeNull();
  });

  it("is listed with unsaved files, and Save does not make it again", async () => {
    const all = await gone();
    await edit(all, B);
    await all.app.closeGroup("g");
    const kinds = [{ kind: "unsaved" }, { kind: "gone", rows: [{ label: "p1: one.ts" }] }];
    expect(all.state().dialog).toMatchObject({ files: ["p1: two.ts"], kinds });
    await all.app.confirmDialog();
    await settle();
    expect(all.files.text(two)).toBe("edited\n");
    expect(all.files.text(one)).toBeNull();
    expect(all.tabs()).toEqual([]);
  });

  it("is found for a tab of the last run that was never shown", async () => {
    const files = disk();
    const first = await gone_(files);
    files.calls = [];
    const all = await setup(grouped(), first);
    await all.app.closeGroup("g");
    expect(all.state().dialog).toMatchObject({ kinds: [{ kind: "gone", rows: [{ label: "p1: one.ts" }] }] });
  });

  /** The disk after a run that left the draft of a deleted, unedited file. */
  async function gone_(files: FakeFiles) {
    const run = await setup(grouped(), files);
    await run.app.activateTab(A);
    await settle();
    files.remove(one);
    await settle();
    await run.app.workspace.flush();
    return files;
  }

  describe("is never what Enter gives up", () => {
    const button = (all: Awaited<ReturnType<typeof gone>>) => defaultButton(all.state().dialog!);

    it.each([
      ["closing a group", (app: AppController) => app.closeGroup("g")],
      ["closing several tabs", (app: AppController) => app.closeOtherTabs(B)],
      ["removing a project", (app: AppController) => app.removeProject("p1")],
      ["closing the app with the state not saved", null],
    ])("%s", async (_, close) => {
      const all = await gone();
      if (close) await close(all.app);
      else {
        all.backend.failing.add("statePersist");
        all.backend.emitClose({ busy: [] });
      }
      await settle();
      expect(button(all)).toBe("cancel");
    });

    it.each([
      ["closing a group", (app: AppController) => app.closeGroup("g")],
      ["removing a project", (app: AppController) => app.removeProject("p1")],
    ])("also when %s has unsaved files to save", async (_, close) => {
      const all = await gone();
      await edit(all, B);
      await close(all.app);
      expect(button(all)).toBe("cancel");
    });

    it("is Save for its tab alone once edited, which writes the file back", async () => {
      const all = await gone();
      await edit(all, A);
      await all.app.closeTab(A);
      expect(button(all)).toBe("confirm");
      await all.app.confirmDialog();
      await settle();
      expect(all.files.text(one)).toBe("edited\n");
      expect(all.tabs()).toEqual([B]);
    });

    it("stays in its tab when that Save fails", async () => {
      const all = await gone();
      await edit(all, A);
      await all.app.closeTab(A);
      all.files.fail("fileSave", new Error("access denied"));
      await all.app.confirmDialog();
      await settle();
      expect(all.tabs()).toEqual([A, B]);
      expect(all.app.workspace.document(A)!.text()).toBe("edited\n");
    });
  });

  it("is not lost by removing its project when it was deleted while the question was up", async () => {
    const all = await setup(backendWith([makeTab("t"), makeFileTab(A, one)]));
    all.backend.busy.t = ["node.exe"];
    await all.app.activateTab(A);
    await settle();
    await all.app.removeProject("p1");
    expect(all.state().dialog).toMatchObject({ type: "removeProject" });
    expect(defaultButton(all.state().dialog!)).toBe("confirm");
    all.files.remove(one);
    await settle();
    await all.app.confirmDialog();
    await settle();
    expect(all.called("projectRemove")).toEqual([]);
    expect(all.app.workspace.document(A)!.text()).toBe("1\n");
    expect(all.state().dialog).toMatchObject({ type: "removeProject", gone: ["p1: one.ts"] });
    expect(defaultButton(all.state().dialog!)).toBe("cancel");
    await all.app.confirmDialog();
    await settle();
    expect(all.called("projectRemove")).toHaveLength(1);
  });

  it("goes without a question when its tab alone is closed", async () => {
    const all = await gone();
    await all.app.closeTab(A);
    expect(all.state().dialog).toBeNull();
    expect(all.tabs()).toEqual([B]);
  });
});

describe("while a save runs", () => {
  it("a file opened in a project that is being removed is asked about", async () => {
    const all = await setup(backendWith([makeFileTab(A, one)]));
    await edit(all, A);
    await all.app.removeProject("p1");
    const release = held(all.files);
    const done = all.app.confirmDialog();
    await flush();
    await all.app.openFile(two);
    await settle();
    const id = all.active()!;
    const doc = all.app.workspace.document(id)!;
    doc.buffer!.apply([{ from: 0, to: 0, insert: "typed " }], []);
    doc.edited();
    release();
    await done;
    await settle();
    expect(all.tabs()).toContain(id);
    expect(all.state().dialog).toMatchObject({ type: "removeProject", files: ["p1: two.ts"] });
  });

  it("closing the same tab again asks nothing more", async () => {
    const all = await setup();
    await edit(all, A);
    await all.app.closeTab(A);
    const release = held(all.files);
    const done = all.app.confirmDialog();
    await flush();
    await all.app.closeTab(A);
    expect(all.state().dialog).toBeNull();
    release();
    await done;
    await settle();
    expect(all.tabs()).not.toContain(A);
    expect(all.state().notices).toEqual([]);
  });

  it("a second close of the window keeps its buttons working when the save fails", async () => {
    const all = await setup();
    await edit(all, A);
    all.backend.emitClose({ busy: [] });
    await settle();
    const release = held(all.files);
    all.files.fail("fileSave");
    const done = all.app.confirmDialog();
    await flush();
    all.backend.emitClose({ busy: [] });
    await settle();
    release();
    await done;
    await settle();
    // Cancelling the first question now would leave these buttons dead.
    expect(all.called("closeCancel")).toHaveLength(0);
    expect(all.state().dialog).toMatchObject({ type: "closeApp" });
    await all.app.discardDialog();
    await settle();
    expect(all.called("closeConfirm")).toHaveLength(1);
  });
});

describe("a question waiting under the close dialog", () => {
  it("is answered no, not left hanging, when the close is refused", async () => {
    const all = await setup();
    await edit(all, A);
    let answer: boolean | undefined;
    void all.app.confirmDelete(two, "file").then((a) => (answer = a));
    await settle();
    all.backend.emitClose({ busy: [] });
    await settle();
    all.files.fail("fileSave");
    await all.app.confirmDialog();
    await settle();
    expect(answer).toBe(false);
  });
});

describe("another spelling of a tab not shown yet", () => {
  it("ends on that tab", async () => {
    const short = `${root}\\ONE~1.TS`;
    const files = disk();
    const open = files.fileOpen.bind(files);
    files.fileOpen = async (path) => open(path === short ? one : path);
    const all = await setup(backendWith([makeTab("t"), makeFileTab(A, one)]), files);
    await all.app.openFile(short);
    await settle();
    expect(all.tabs()).toEqual(["t", A]);
    expect(all.active()).toBe(A);
    expect(all.app.workspace.paths()).toEqual([one, other]);
  });
});

describe("terminals behind a file at a maximised start", () => {
  const terminals = () => [makeTab("t1"), makeTab("t2"), makeFileTab(A, one)];
  const window = () => {
    const host = { cols: 120, rows: 40 };
    vi.spyOn(FakeView.prototype, "fit").mockImplementation(function (this: FakeView) {
      if (this.cols === host.cols && this.rows === host.rows) return;
      this.cols = host.cols;
      this.rows = host.rows;
      this.events.resize(host.cols, host.rows);
    });
    return host;
  };
  const start = () => {
    const backend = new FakeBackend([makeProject("p1", terminals(), { activeTabId: A })]);
    backend.maximized = true;
    return backend;
  };
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  afterEach(() => vi.restoreAllMocks());

  it("start once the window has its size, with no resize after", async () => {
    const host = window();
    const backend = start();
    const all = await setup(backend);
    expect(backend.ptys).toEqual([]);
    host.cols = 200;
    all.app.resized();
    await wait(250);
    for (const id of ["t1", "t2"]) expect(backend.pty(id)).toMatchObject({ cols: 200, rows: 40 });
    expect(all.called("ptyResize")).toEqual([]);
  });

  it("start after a while when the window does not change", async () => {
    window();
    const backend = start();
    await setup(backend);
    await wait(1800);
    expect(backend.ptys.map((p) => p.tabId)).toEqual(["t1", "t2"]);
  });

  it("are corrected when the size comes later, while never shown", async () => {
    const host = window();
    const backend = start();
    const all = await setup(backend);
    await wait(1800);
    host.cols = 200;
    all.app.resized();
    await wait(100);
    const told = all.called("ptyResize").map(([, pty, cols, rows]) => [(pty as { tabId: string }).tabId, cols, rows]);
    expect(told).toEqual([["t1", 200, 40], ["t2", 200, 40]]);
  });
});

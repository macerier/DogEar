import { get } from "svelte/store";
import { describe, expect, it, vi } from "vitest";
import { FakeBackend, makeFileTab, makeProject, makeTab } from "../testing/fakeBackend";
import { FakeFiles } from "../testing/fakeFiles";
import { FakeView } from "../testing/fakeView";
import { AppController, type Environment } from "./controller";
import { sectionOf, sectionOpen } from "./sections";

const settle = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
};

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const root = "C:\\work\\p1";
const one = `${root}\\one.ts`;
const two = `${root}\\src\\two.ts`;
const outside = "C:\\elsewhere\\notes";

async function setup() {
  const files = new FakeFiles({ [one]: "1\n", [two]: "2\n", [`${outside}\\n.md`]: "n\n" });
  const backend = new FakeBackend([
    makeProject("p1", [makeTab("t", { cwd: root }), makeFileTab(A, one), makeFileTab(B, two)]),
  ]);
  const environments = new Map<string, Environment>();
  const app = new AppController(
    backend,
    (tabId, events, size, env) => {
      environments.set(tabId, env);
      return new FakeView(events, size);
    },
    files,
  );
  app.main.editorFocus = () => {};
  await app.boot();
  await settle();
  const state = () => get(app.state);
  const called = (name: string) => backend.calls.filter((c) => c[0] === name);
  return { app, backend, files, state, called, environments };
}

describe("open terminal here", () => {
  it("starts the built-in shell in the folder, whatever the default profile is", async () => {
    const { app, called, state } = await setup();
    await app.saveSettings({ ...state().settings!, defaultProfileId: "claude" });
    await app.openTerminalAt(`${root}\src`);
    expect(called("tabCreate").at(-1)).toEqual(["tabCreate", "p1", "shell", null, `${root}\src`]);
  });
});

describe("delete from the file tree", () => {
  it("asks with the path and the number of unsaved files inside", async () => {
    const { app, state } = await setup();
    await app.activateTab(B);
    await settle();
    const doc = app.workspace.document(B)!;
    doc.buffer!.apply([{ from: 0, to: 1, insert: "x" }], []);
    doc.edited();
    const answer = app.confirmDelete(`${root}\\src`, "dir");
    expect(state().dialog).toEqual({ type: "deletePath", path: `${root}\\src`, kind: "dir", unsaved: 1 });
    app.cancelDialog();
    expect(await answer).toBe(false);
    const again = app.confirmDelete(one, "file");
    expect(state().dialog).toMatchObject({ unsaved: 0 });
    await app.confirmDialog();
    expect(await again).toBe(true);
  });
});

describe("quick open", () => {
  it("lists the files of the project that were opened, the latest first", async () => {
    const { app, state } = await setup();
    await app.activateTab(A);
    await app.activateTab(B);
    await app.activateTab("t");
    app.openQuickOpen();
    expect(state().quickOpen).toMatchObject({ root, recent: [two, one] });
    await app.renamed(`${root}\\src`, `${root}\\lib`);
    app.closeQuickOpen();
    app.openQuickOpen();
    expect(state().quickOpen!.recent).toEqual([`${root}\\lib\\two.ts`, one]);
    app.removed(`${root}\\lib`);
    app.closeQuickOpen();
    app.openQuickOpen();
    expect(state().quickOpen!.recent).toEqual([one]);
  });
  it("opens without files for a project whose folder is gone, when there is somewhere to go", async () => {
    const gone = { ...makeProject("p1", [makeTab("t")]), missing: true };
    for (const [projects, opens] of [[[gone], false], [[gone, makeProject("p2", [makeTab("u")])], true]] as const) {
      const app = new AppController(new FakeBackend([...projects]), (_id, events, size) => new FakeView(events, size), new FakeFiles({}));
      await app.boot();
      await settle();
      expect(app.openQuickOpen()).toBe(opens);
      if (opens) expect(get(app.state).quickOpen).toMatchObject({ root: null, projectId: "p1" });
    }
  });
});

describe("paths in a terminal", () => {
  it("are resolved from the folder of the tab and opened at their line", async () => {
    const { app, files, environments, called, state } = await setup();
    const env = environments.get("t")!;
    const found = await env.resolvePaths(["src/two.ts", "nothing.ts"]);
    expect(found).toEqual([{ path: two, kind: "file" }, null]);
    expect(files.calls.at(-1)).toEqual(["pathsResolve", root, ["src/two.ts", "nothing.ts"]]);
    const open = vi.spyOn(app, "openFile");
    env.openPath({ path: two, kind: "file", line: 3, column: null });
    expect(open).toHaveBeenCalledWith(two, { line: 3, column: undefined }, undefined, app.main);
    await settle();
    expect(called("tabActivate").at(-1)).toEqual(["tabActivate", B]);
    expect(sectionOpen(state().sections, "files")).toBe(true);
  });

  it("reveals a folder in the tree, opening the section, or in Explorer when outside", async () => {
    const { app, files, environments, state } = await setup();
    app.toggleSection("files");
    app.setSectionHidden("files", true);
    expect(sectionOpen(state().sections, "files")).toBe(false);
    environments.get("t")!.openPath({ path: `${root}\\src`, kind: "dir", line: null, column: null });
    await settle();
    expect(sectionOpen(state().sections, "files")).toBe(true);
    expect(get(app.tree).selected).toBe(`${root}\\src`);
    environments.get("t")!.openPath({ path: outside, kind: "dir", line: null, column: null });
    await settle();
    expect(files.calls.at(-1)).toEqual(["pathReveal", outside]);
  });
});

describe("the program Windows has for a file", () => {
  it("is never reached by a link in a terminal, whatever the file is", async () => {
    const { app, files, environments, state } = await setup();
    const script = `${root}\\run.cmd`;
    await files.fileCreate(root, "run.cmd");
    const open = vi.spyOn(app, "openInDefaultApp");
    for (const path of [script, two, `${outside}\\n.md`]) {
      environments.get("t")!.openPath({ path, kind: "file", line: null, column: null });
      await settle();
    }
    environments.get("t")!.openPath({ path: outside, kind: "dir", line: null, column: null });
    await settle();
    expect(open).not.toHaveBeenCalled();
    expect(files.calls.filter((c) => c[0] === "pathOpenDefault")).toEqual([]);
    expect(state().dialog).toBeNull();
  });

  it("gets a file at once, and one that would run only after a yes", async () => {
    const { app, files, state } = await setup();
    const script = `${root}\\run.cmd`;
    await files.fileCreate(root, "run.cmd");
    await app.openInDefaultApp(one);
    expect(files.openedDefault).toEqual([one]);
    expect(state().dialog).toBeNull();
    expect(state().notices).toEqual([]);

    await app.openInDefaultApp(script);
    expect(state().dialog).toEqual({ type: "runFile", path: script });
    app.cancelDialog();
    await settle();
    expect(files.openedDefault).toEqual([one]);

    await app.openInDefaultApp(script);
    await app.confirmDialog();
    await settle();
    expect(files.openedDefault).toEqual([one, script]);
  });

  it("asks about the path that will be opened, and opens that one", async () => {
    const { app, files, state } = await setup();
    const script = `${root}\\a-long-name.cmd`;
    await files.fileCreate(root, "a-long-name.cmd");
    vi.spyOn(files, "pathOpenDefault").mockResolvedValueOnce({ kind: "runs", path: script });
    await app.openInDefaultApp(`${root}\\A-LONG~1.CMD`);
    expect(state().dialog).toEqual({ type: "runFile", path: script });
    await app.confirmDialog();
    await settle();
    expect(files.openedDefault).toEqual([script]);
  });

  it("says that the file on disk is opened when its tab has unsaved text", async () => {
    const { app, files, state } = await setup();
    await app.openFile(one);
    await settle();
    const doc = app.workspace.document(app.workspace.find(one)!)!;
    doc.buffer!.apply([{ from: 0, to: 0, insert: "new " }], []);
    doc.edited();
    await app.openInDefaultApp(one);
    expect(state().notices.map((n) => n.message)).toEqual([
      expect.stringMatching(/ has unsaved changes: what is opened is the file on disk\.$/),
    ]);
    expect(files.openedDefault).toEqual([one]);
  });

  it("says when the file is gone or no app is set for it", async () => {
    const { app, files, state } = await setup();
    const said = () => state().notices.map((n) => n.message);
    await app.openInDefaultApp(`${root}\\gone.txt`);
    expect(said()).toContain("gone.txt does not exist anymore.");
    files.noApp.add("ts");
    await app.openInDefaultApp(one);
    expect(said()).toContain("No app is set for this type of file.");
    expect(files.openedDefault).toEqual([]);
  });
});

describe("the file tree", () => {
  it("selects the file of the active tab only where its folders are expanded", async () => {
    const { app } = await setup();
    await app.activateTab(A);
    await settle();
    expect(get(app.tree).selected).toBe(one);
    await app.activateTab(B);
    await settle();
    expect(get(app.tree).selected).toBe(one);
    expect(get(app.tree).rows.some((r) => r.path === two)).toBe(false);
    await app.tree.expand(`${root}\\src`);
    await app.activateTab(A);
    await app.activateTab(B);
    await settle();
    expect(get(app.tree).selected).toBe(two);
  });

  it("keeps the height it was dragged to with the panel sizes", async () => {
    vi.useFakeTimers();
    const files = new FakeFiles({ [one]: "" });
    const backend = new FakeBackend([makeProject("p1", [makeTab("t")])]);
    const app = new AppController(backend, (_, events, size) => new FakeView(events, size), files);
    const booted = app.boot();
    await vi.advanceTimersByTimeAsync(10);
    await booted;
    expect(sectionOf(get(app.state).sections, "files").height).toBe(220);
    app.resizeSection("files", 5);
    app.resizeSection("files", 333);
    app.resizeSidebar(300);
    await vi.advanceTimersByTimeAsync(1000);
    const sent = backend.calls.filter((c) => c[0] === "panelsSet");
    expect(sent).toHaveLength(1);
    expect(sent[0][1]).toMatchObject({ filesHeight: 333, sidebarWidth: 300 });
    vi.useRealTimers();
  });
});

import { describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { FakeBackend, makeFileTab, makeProject, makeSettings, makeTab } from "../testing/fakeBackend";
import { FakeFiles } from "../testing/fakeFiles";
import { FakeView } from "../testing/fakeView";
import { AppController } from "./controller";
import type { ZoneKind } from "./fileDrop";
import type { CopyReport } from "../contract";

const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
};

const root = "C:\\work\\p1";
const note = `${root}\\note.txt`;
const spaced = "C:\\Temp\\a b\\pic.png";
// A tab id as the drafts take them.
const FILE = "00000000-0000-4000-8000-00000000000f";

async function setup(shell: string | null = null) {
  const settings = makeSettings({ shell });
  settings.profiles.push({ ...settings.profiles[0], id: "claude", name: "Claude", kind: "claude" });
  const tabs = [
    makeTab("a", { cwd: root }),
    makeTab("c", { cwd: root, profileId: "claude" }),
    makeFileTab(FILE, note),
  ];
  const backend = new FakeBackend([makeProject("p1", tabs), makeProject("p2", [])], settings);
  backend.kinds = { [note]: "file", [spaced]: "file", [root]: "dir" };
  const views = new Map<string, FakeView>();
  const app = new AppController(
    backend,
    (tabId, events, size) => {
      const view = new FakeView(events, size);
      views.set(tabId, view);
      return view;
    },
    new FakeFiles({ [note]: "1\n" }),
  );
  app.main.editorFocus = () => {};
  await app.boot();
  await settle();
  const state = () => get(app.state);
  const offer = (zone: ZoneKind = "content", count = 1) => app.dropOffer(zone, count, false);
  const drop = async (paths: string[], zone: ZoneKind = "content") => {
    const refusal = await app.dropFiles(offer(zone, paths.length)!, paths);
    await settle();
    return refusal;
  };
  const called = (name: string) => backend.calls.filter((c) => c[0] === name);
  return { app, backend, views, state, offer, drop, called };
}

describe("files dropped on the window", () => {
  it("pastes the paths into the terminal on screen, without a question or an Enter", async () => {
    const { views, state, drop, called } = await setup();
    await drop([note, spaced]);
    expect(views.get("a")!.pasted).toEqual([`${note} "${spaced}"`]);
    expect(state().dialog).toBeNull();
    // Nothing is read from disk for a terminal.
    expect(called("pathKinds")).toHaveLength(0);
  });

  it("translates for a WSL shell, but never for Claude", async () => {
    const { app, views, drop } = await setup("C:\\Windows\\System32\\wsl.exe");
    await drop([spaced]);
    expect(views.get("a")!.pasted).toEqual(["'/mnt/c/Temp/a b/pic.png'"]);
    await app.activateTab("c");
    await settle();
    await drop([spaced]);
    expect(views.get("c")!.pasted).toEqual([`"${spaced}"`]);
  });

  it("writes a path of the tab's folder relative to it when the drag is its own", async () => {
    const { app, views, offer } = await setup();
    await app.dragOut([note, spaced], "tree");
    expect(app.ownDragOf([note, spaced])).toBe("tree");
    await app.dropFiles(offer()!, [note, spaced], "tree");
    expect(views.get("a")!.pasted).toEqual([`note.txt "${spaced}"`]);
  });

  it("refuses a terminal whose program ended or did not start", async () => {
    const { app, backend, views, offer } = await setup();
    backend.emitExit("a", 1);
    await settle();
    expect(offer()?.action ?? null).toBeNull();
    expect(views.get("a")!.pasted).toEqual([]);
    app.openSettings();
    expect(offer()).toBeNull();
  });

  it("opens files from the tab bar and says why a folder is not opened", async () => {
    const { state, drop } = await setup();
    expect(await drop([root], "tabs")).toBe("Only files can be opened");
    expect(await drop([root, spaced], "tabs")).toBeNull();
    const project = state().snapshot!.projects[0];
    expect(project.tabs.find((t) => t.id === project.activeTabId)!.file?.path).toBe(spaced);
  });

  it("adds a dropped folder after a question, and leaves the project on screen", async () => {
    const { app, backend, state, drop, called } = await setup();
    expect(await drop([note], "projects")).toBe("Only folders can be added");
    expect(state().dialog).toBeNull();
    const added = "C:\\work\\new";
    backend.kinds[added] = "dir";
    await drop([added, note], "projects");
    expect(state().dialog).toEqual({ type: "addProjects", paths: [added] });
    expect(called("projectAdd")).toHaveLength(0);
    await app.confirmDialog();
    await settle();
    expect(called("projectAdd")).toEqual([["projectAdd", added]]);
    expect(state().snapshot!.activeProjectId).toBe("p1");
  });
});

describe("files dragged out of the window", () => {
  it("knows its own drag while it runs and for a moment after, by the paths", async () => {
    const { app, backend, offer } = await setup();
    let end!: (taken: boolean) => void;
    backend.dragging = new Promise((done) => (end = done));
    const dragged = app.dragOut([note], "tab");
    expect(app.ownDragOf([note.toUpperCase()])).toBe("tab");
    expect(app.ownDragOf([spaced])).toBeNull();
    // One at a time.
    await app.dragOut([spaced], "tree");
    expect(app.ownDragOf([spaced])).toBeNull();
    end(false);
    await dragged;
    expect(app.ownDragOf([note])).toBe("tab");
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 60_000);
    expect(app.ownDragOf([note])).toBeNull();
    vi.restoreAllMocks();
    expect(offer("tree")).toBeNull();
  });

  it("says why a drag that failed did, and takes the next one", async () => {
    const { app, backend, state, called } = await setup();
    backend.dragging = Promise.reject("no longer on disk");
    await app.dragOut([note], "tree");
    expect(state().notices.map((n) => n.message)).toContain("Cannot drag: no longer on disk");
    backend.dragging = null;
    await app.dragOut([note], "tree");
    expect(called("dragOut")).toHaveLength(2);
  });

  it("drags the file of a file tab, and nothing of a terminal tab", async () => {
    const { app, state, called } = await setup();
    expect(app.dragTabOut("a")).toBeNull();
    expect(app.dragTabOut(FILE)).toBe(true);
    await settle();
    expect(called("dragOut")).toEqual([["dragOut", [note]]]);
    expect(state().notices).toEqual([]);
  });
});

describe("files dropped on the tree", () => {
  const dir = `${root}\\src`;
  const copyOffer = { zone: "tree" as const, action: "copy" as const, dir, label: "Copy to src" };

  it("copies without a question where no name is taken", async () => {
    const { app, state, called } = await setup();
    await app.dropFiles(copyOffer, [spaced]);
    await settle();
    expect(state().dialog).toBeNull();
    expect(called("copyInto")).toEqual([["copyInto", dir, [spaced], "skip", []]]);
  });

  it("asks once about taken names: replace, skip or neither", async () => {
    const { app, backend, state, called } = await setup();
    backend.checked = { ...backend.checked, conflicts: [`${dir}\\pic.png`] };
    for (const [answer, choice] of [
      [() => app.confirmDialog(), "replace"],
      [() => app.confirmDialog(true), "skip"],
    ] as const) {
      await app.dropFiles(copyOffer, [spaced]);
      await settle();
      expect(state().dialog).toMatchObject({ type: "copyInto", name: "src" });
      await answer();
      await settle();
      const agreed = [`${dir}\\pic.png`];
      expect(called("copyInto").at(-1)).toEqual(["copyInto", dir, [spaced], choice, agreed]);
    }
    await app.dropFiles(copyOffer, [spaced]);
    await settle();
    app.cancelDialog();
    await settle();
    expect(called("copyInto")).toHaveLength(2);
    // Given up, so the next one starts.
    await app.dropFiles(copyOffer, [spaced]);
    await settle();
    expect(called("copyCheck")).toHaveLength(4);
  });

  it("never says replace after a question about folders alone", async () => {
    const { app, backend, state, called } = await setup();
    backend.checked = { ...backend.checked, merged: [`${dir}\\t`] };
    await app.dropFiles(copyOffer, [spaced]);
    await settle();
    expect(state().dialog).toMatchObject({ type: "copyInto", conflicts: [] });
    await app.confirmDialog();
    await settle();
    expect(called("copyInto")).toEqual([["copyInto", dir, [spaced], "skip", []]]);
  });

  it("names the files to be replaced that have unsaved text", async () => {
    const { app, backend, state } = await setup();
    app.workspace.dirtyFiles = () => [{ tabId: FILE, path: note }];
    const other = `${dir}\\pic.png`;
    backend.checked = { ...backend.checked, conflicts: [other, note.toUpperCase()] };
    await app.dropFiles(copyOffer, [spaced]);
    await settle();
    expect(state().dialog).toMatchObject({ dirty: [note.toUpperCase()] });
  });

  it("names what was not copied", async () => {
    const { app, backend, state } = await setup();
    const failed = [{ path: `${dir}\\locked.txt`, message: "the file is read-only" }];
    const source = { from: spaced, to: `${dir}\\pic.png`, files: 0, replaced: [], skipped: [], links: [] };
    backend.copied = { sources: [{ ...source, failed }], cancelled: false };
    await app.dropFiles(copyOffer, [spaced]);
    await settle();
    expect(state().notices.map((n) => n.message)).toContain("Not copied: locked.txt (the file is read-only).");
  });

  it("shows a copy that lasts, with its count, and can cancel it", async () => {
    const { app, backend, state, offer, called } = await setup();
    let end!: (report: CopyReport) => void;
    backend.copied = new Promise((done) => (end = done));
    backend.written = 3;
    await app.dropFiles(copyOffer, [spaced]);
    expect(state().copying).toBeNull();
    await vi.waitFor(() => expect(state().copying).toEqual({ name: "src", files: 3 }), { timeout: 3000 });
    expect(offer("tree")).toBeNull();
    expect(app.dropOffer("tree", 1, false, { folder: dir })?.action).toBeNull();
    app.cancelCopy();
    expect(called("copyCancel")).toHaveLength(1);
    end({ sources: [], cancelled: true });
    await settle();
    expect(state().copying).toBeNull();
  });
});

describe("a file tab dragged out with a problem", () => {
  it("says that unsaved text stays behind, and refuses a deleted file", async () => {
    const { app, state, called } = await setup();
    const document = app.workspace.document(FILE)!;
    const messages = () => state().notices.map((n) => n.message);
    vi.spyOn(document, "dirty", "get").mockReturnValue(true);
    expect(app.dragTabOut(FILE)).toBe(true);
    expect(messages()).toContain("note.txt has unsaved changes: what is dragged is the file on disk.");
    await settle();
    vi.spyOn(document, "deleted", "get").mockReturnValue(true);
    expect(app.dragTabOut(FILE)).toBe(false);
    expect(messages()).toContain("note.txt was deleted from disk, so there is nothing to drag.");
    expect(called("dragOut")).toHaveLength(1);
    vi.restoreAllMocks();
  });
});

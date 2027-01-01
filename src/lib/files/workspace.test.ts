import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeFiles } from "../testing/fakeFiles";
import type { Buffer } from "./document";
import { createWorkspace, type Workspace } from "./workspace";

const A = "C:\\work\\a.txt";
const B = "C:\\work\\sub\\b.txt";
/** Tab ids are UUIDs, as the drafts want them. */
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const [T1, T2, T3] = [id(1), id(2), id(3)];

let files: FakeFiles;
let ws: Workspace;

beforeEach(async () => {
  vi.useFakeTimers();
  files = new FakeFiles({ [A]: "alpha\n", [B]: "beta\n" });
  await files.filesWatch("C:\\work", [A, B], []);
  ws = createWorkspace(files);
});
afterEach(() => vi.useRealTimers());

const settle = () => vi.advanceTimersByTimeAsync(0);
const info = (id: string) => get(ws.state).files[id];
const calls = (name: string) => files.calls.filter(([n]) => n === name);

function type(id: string, text: string) {
  const doc = ws.document(id)!;
  doc.buffer!.apply([{ from: 0, to: doc.text().length, insert: text }], []);
  doc.edited();
}

async function opened(path = A, id = T1) {
  ws.open(path, { tabId: id });
  await settle();
  return id;
}

describe("open", () => {
  it("opens a file under the tab id given", async () => {
    await opened();
    expect(info(T1)).toMatchObject({ name: "a.txt", status: "text", dirty: false });
    expect(get(ws.state).active).toBe(T1);
  });

  it("activates the tab that has the path, in any case of letters", async () => {
    await opened();
    await opened(B, T2);
    expect(ws.open("c:/WORK/A.TXT", { tabId: T3, line: 2, column: 3 })).toBe(T1);
    expect(get(ws.state).active).toBe(T1);
    expect(Object.keys(get(ws.state).files)).toEqual([T1, T2]);
    expect(ws.takeReveal(T1)).toEqual({ line: 2, column: 3 });
    expect(ws.takeReveal(T1)).toBeNull();
  });

  it("makes an id of its own when none is given", async () => {
    const id = ws.open(A);
    expect(ws.find(A)).toBe(id);
  });
});

describe("the open paths", () => {
  it("are told when a file is opened or closed, not while typing", async () => {
    const seen: string[][] = [];
    ws.onPathsChanged((paths) => seen.push(paths));
    await opened();
    type(T1, "x");
    await opened(B, T2);
    await ws.discard(T1);
    expect(seen).toEqual([[A], [A, B], [B]]);
  });
});

describe("disk changes", () => {
  it("checks the file that changed, or under a folder that did", async () => {
    await opened();
    await opened(B, T2);
    await ws.start();
    files.write(B, "changed\n");
    await settle();
    expect(ws.document(T2)!.text()).toBe("changed\n");
    expect(calls("fileStamp")).toHaveLength(1);
    ws.filesChanged({ paths: ["C:\\work\\sub"], rescan: false });
    await settle();
    expect(calls("fileStamp")).toHaveLength(2);
    ws.filesChanged({ paths: [], rescan: true });
    await settle();
    expect(calls("fileStamp")).toHaveLength(4);
  });

  it("checks on activation", async () => {
    await opened();
    await opened(B, T2);
    files.write(A, "new\n");
    ws.activate(T1);
    await settle();
    expect(ws.document(T1)!.text()).toBe("new\n");
  });
});

describe("drafts", () => {
  it("writes unsaved text about a second after the typing starts", async () => {
    await opened();
    type(T1, "x");
    await vi.advanceTimersByTimeAsync(600);
    type(T1, "xy");
    expect(calls("draftSave")).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(500);
    expect(calls("draftSave")).toHaveLength(1);
    expect(await files.draftLoad(T1)).toMatchObject({ path: A, text: "xy" });
  });

  it("writes at once when flushed", async () => {
    await opened();
    type(T1, "now");
    await ws.flush();
    expect(await files.draftLoad(T1)).toMatchObject({ text: "now" });
  });

  it("deletes the draft after a save", async () => {
    await opened();
    type(T1, "x");
    await ws.flush();
    expect(await ws.save(T1)).toBe("saved");
    await ws.flush();
    expect(await files.draftLoad(T1)).toBeNull();
  });

  it("deletes the draft when the tab is discarded", async () => {
    await opened();
    type(T1, "x");
    await ws.flush();
    await ws.discard(T1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await files.draftLoad(T1)).toBeNull();
    expect(info(T1)).toBeUndefined();
  });

  it("restores the text, the place and the conflict", async () => {
    await opened();
    type(T1, "mine\nmore\n");
    await ws.flush();
    files.write(A, "theirs\n");
    ws = createWorkspace(files);
    ws.restore(T1, A, { line: 2, column: 1, topLine: 1 });
    ws.activate(T1);
    await settle();
    expect(ws.document(T1)!.text()).toBe("mine\nmore\n");
    expect(info(T1)).toMatchObject({ dirty: true, conflict: true });
    expect(ws.viewState(T1)).toEqual({ line: 2, column: 1, topLine: 1 });
    await ws.flush();
    expect(await files.draftLoad(T1)).toMatchObject({ text: "mine\nmore\n" });
  });

  it("keeps a draft that is still loading", async () => {
    await opened();
    type(T1, "mine");
    await ws.flush();
    ws = createWorkspace(files);
    ws.restore(T1, A);
    await ws.flush();
    await settle();
    expect(await files.draftLoad(T1)).toMatchObject({ text: "mine" });
  });
});

describe("closing", () => {
  it("lists the files with unsaved text", async () => {
    await opened();
    await opened(B, T2);
    type(T2, "x");
    expect(ws.dirtyFiles()).toEqual([{ tabId: T2, path: B }]);
    expect(ws.paths()).toEqual([A, B]);
  });
});

/** A workspace of the next run, over a draft of `mine` in the first tab. */
async function nextRun(change: () => void = () => {}) {
  await opened();
  type(T1, "mine\n");
  await ws.flush();
  ws.dispose();
  change();
  files.calls = [];
  ws = createWorkspace(files);
}

async function show(tabId = T1) {
  ws.activate(tabId);
  await settle();
}

describe("a restored tab", () => {
  it("reads its file only when first shown, and is dirty before", async () => {
    await nextRun();
    await ws.restore(T1, A);
    await ws.restore(T2, B);
    expect(calls("fileOpen")).toHaveLength(0);
    expect(info(T1)).toMatchObject({ status: "loading", dirty: true });
    expect(info(T2)).toMatchObject({ status: "loading", dirty: false });
    expect(ws.dirtyFiles()).toEqual([{ tabId: T1, path: A }]);
    ws.filesChanged({ paths: [], rescan: true });
    await ws.flush();
    expect(calls("fileOpen")).toHaveLength(0);
    expect(calls("draftSave")).toHaveLength(0);
    await show();
    expect(calls("fileOpen")).toHaveLength(1);
    expect(info(T1)).toMatchObject({ status: "text", dirty: true });
  });

  it("keeps a restored conflict through activations", async () => {
    await nextRun(() => files.write(A, "theirs\n"));
    ws.restore(T1, A);
    await show();
    await show();
    expect(info(T1).conflict).toBe(true);
    expect(await ws.save(T1)).toBe("conflict");
    expect(files.text(A)).toBe("theirs\n");
  });

  it("keeps the draft of a file that cannot be read", async () => {
    await nextRun(() => files.failing.add("fileOpen"));
    ws.restore(T1, A);
    await show();
    await show();
    await vi.advanceTimersByTimeAsync(3000);
    expect(info(T1)).toMatchObject({ status: "text", dirty: true });
    expect(ws.document(T1)!.text()).toBe("mine\n");
    expect(await files.draftLoad(T1)).toMatchObject({ text: "mine\n" });
  });

  it("tries again to read a draft, and never treats it as none", async () => {
    await nextRun(() => files.failing.add("draftLoad"));
    ws.restore(T1, A);
    await show();
    expect(info(T1)).toMatchObject({ status: "draftUnread", dirty: true, problem: { kind: "error" } });
    expect(await ws.close(T1)).toBe(false);
    await ws.flush();
    expect(calls("draftSave").length + calls("draftDelete").length).toBe(0);
    files.failing.clear();
    await vi.advanceTimersByTimeAsync(3000);
    expect(info(T1)).toMatchObject({ status: "text", dirty: true });
    expect(ws.document(T1)!.text()).toBe("mine\n");
  });
});

describe("flush", () => {
  it("tells which drafts were not written", async () => {
    await opened();
    await opened(B, T2);
    type(T1, "x");
    files.fail("draftSave");
    expect(await ws.flush()).toEqual([T1]);
    expect(await ws.flush()).toEqual([]);
  });
});

describe("closing a tab", () => {
  it("is refused while the text is not saved", async () => {
    await opened();
    type(T1, "x");
    await ws.flush();
    expect(await ws.close(T1)).toBe(false);
    expect(info(T1)).toBeDefined();
    expect(await files.draftLoad(T1)).not.toBeNull();
  });

  it("happens after a save that saved", async () => {
    await opened();
    type(T1, "x");
    await ws.flush();
    files.fail("fileSave");
    expect(await ws.saveAndClose(T1)).toBe("failed");
    expect(info(T1)).toBeDefined();
    expect(await ws.saveAndClose(T1)).toBe("saved");
    expect(info(T1)).toBeUndefined();
    expect(files.text(A)).toBe("x");
    expect(await files.draftLoad(T1)).toBeNull();
  });
});

describe("the cursor and the scroll", () => {
  it("are told a moment after they move", async () => {
    await opened();
    const seen: unknown[] = [];
    ws.onViewChanged((tabId, view) => seen.push([tabId, view]));
    const doc = ws.document(T1)!;
    let view = { line: 1, column: 1, topLine: 1 };
    const buffer = Object.assign(doc.buffer!, { viewState: () => view }) as Buffer;
    doc.attach(buffer);
    view = { line: 2, column: 1, topLine: 1 };
    buffer.onMoved!();
    view = { line: 3, column: 1, topLine: 2 };
    buffer.onMoved!();
    expect(seen).toEqual([]);
    await vi.advanceTimersByTimeAsync(600);
    expect(seen).toEqual([[T1, view]]);
  });
});

describe("two spellings of one file", () => {
  it("end in the tab that had it", async () => {
    await opened();
    const open = files.fileOpen.bind(files);
    files.fileOpen = async (path) => open(path === "C:\\WORK~1\\a.txt" ? A : path);
    const replaced: unknown[] = [];
    ws.onReplaced((gone, kept) => replaced.push([gone, kept]));
    ws.open(B, { tabId: T2 });
    ws.open("C:\\WORK~1\\a.txt", { tabId: T3, line: 1 });
    await settle();
    expect(replaced).toEqual([[T3, T1]]);
    expect(info(T3)).toBeUndefined();
    expect(get(ws.state).active).toBe(T1);
    expect(ws.takeReveal(T1)).toEqual({ line: 1, column: 1 });
  });
});

describe("renamed and removed", () => {
  it("moves open files under a renamed folder, with their draft", async () => {
    await opened(B, T2);
    type(T2, "mine");
    await ws.flush();
    files.rename("C:\\work\\sub", "C:\\work\\other");
    ws.renamed("C:\\work\\sub", "C:\\work\\other");
    await vi.advanceTimersByTimeAsync(1100);
    expect(info(T2)).toMatchObject({ path: "C:\\work\\other\\b.txt", dirty: true, deleted: false });
    expect(await files.draftLoad(T2)).toMatchObject({ path: "C:\\work\\other\\b.txt", text: "mine" });
  });

  it("moves a restored tab that was not shown yet", async () => {
    await nextRun();
    await ws.restore(T1, A);
    ws.renamed(A, "C:\\work\\z.txt");
    await ws.flush();
    expect(info(T1)).toMatchObject({ name: "z.txt", dirty: true });
    expect(await files.draftLoad(T1)).toMatchObject({ path: "C:\\work\\z.txt", text: "mine\n" });
  });

  it("marks what was removed, keeping its text", async () => {
    await opened(B, T2);
    files.remove("C:\\work\\sub");
    expect(ws.removed("C:\\work\\sub")).toEqual([T2]);
    await settle();
    expect(info(T2)).toMatchObject({ deleted: true, dirty: false });
    expect(ws.document(T2)!.text()).toBe("beta\n");
  });
});

describe("a draft that cannot be written", () => {
  it("is tried again, further apart, and told of once while it lasts", async () => {
    const trouble: (string | null)[] = [];
    ws.onDraftTrouble((path) => trouble.push(path));
    await opened();
    files.failing.add("draftSave");
    type(T1, "mine");
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls("draftSave")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls("draftSave")).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1999);
    expect(calls("draftSave")).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls("draftSave").length).toBeLessThan(10);
    expect(trouble).toEqual([A]);
    files.failing.delete("draftSave");
    await vi.advanceTimersByTimeAsync(20_000);
    expect(files.drafts.get(T1)?.text).toBe("mine");
    expect(trouble).toEqual([A, null]);
  });

  it("names one that still fails when another recovers", async () => {
    const trouble: (string | null)[] = [];
    ws.onDraftTrouble((path) => trouble.push(path));
    await opened();
    await opened(B, T2);
    const save = files.draftSave.bind(files);
    const bad = new Set([T1, T2]);
    files.draftSave = async (id, draft) => {
      if (bad.has(id)) throw new Error("no");
      return save(id, draft);
    };
    type(T1, "mine");
    type(T2, "mine");
    await vi.advanceTimersByTimeAsync(1000);
    expect(trouble).toEqual([A, B]);
    bad.delete(T1);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(trouble.at(-1)).toBe(B);
  });
});

describe("the draft of a large file", () => {
  it("is written less often", async () => {
    await opened();
    type(T1, "x".repeat(2 * 1024 * 1024));
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls("draftSave")).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(4000);
    expect(calls("draftSave")).toHaveLength(1);
  });
});

describe("a deleted file that was not edited", () => {
  it("is not unsaved, and keeps its text for the next run", async () => {
    await opened();
    files.remove(A);
    ws.removed(A);
    await settle();
    expect(info(T1)).toMatchObject({ deleted: true, dirty: false });
    expect(ws.dirtyFiles()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(files.drafts.get(T1)?.text).toBe("alpha\n");

    const next = createWorkspace(files);
    await next.restore(T1, A);
    expect(next.dirtyFiles()).toEqual([]);
    next.activate(T1);
    await settle();
    expect(get(next.state).files[T1]).toMatchObject({ deleted: true, dirty: false, status: "text" });
    expect(next.document(T1)!.text()).toBe("alpha\n");
    expect(await next.close(T1)).toBe(true);
    expect(files.drafts.size).toBe(0);
  });

  it("takes the file that is there again at the next run", async () => {
    await opened();
    files.remove(A);
    ws.removed(A);
    await vi.advanceTimersByTimeAsync(1000);
    files.write(A, "from git\n");
    const next = createWorkspace(files);
    await next.restore(T1, A);
    next.activate(T1);
    await settle();
    expect(next.document(T1)!.text()).toBe("from git\n");
    expect(get(next.state).files[T1]).toMatchObject({ deleted: false, dirty: false, conflict: false });
  });
});

describe("a picture", () => {
  it("is a tab with no draft, that tells of each new version and closes without a question", async () => {
    files.write(A, "40x30", { image: "image/png" });
    await opened();
    expect(info(T1)).toMatchObject({ status: "image", dirty: false, image: { mime: "image/png" } });
    const was = info(T1).image!.modified;
    await ws.start();
    files.write(A, "80x60");
    await settle();
    expect(info(T1).image!.modified).toBeGreaterThan(was);
    expect(await ws.flush()).toEqual([]);
    expect(calls("draftSave")).toEqual([]);
    expect(await ws.close(T1)).toBe(true);
  });
});

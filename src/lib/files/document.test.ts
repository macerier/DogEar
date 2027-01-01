import { describe, expect, it, vi } from "vitest";
import { FakeFiles, makeFormat } from "../testing/fakeFiles";
import { FileDocument, IMAGE_SETTLE_MS } from "./document";
import { EDIT_LIMIT, OPEN_LIMIT } from "./contract";

const PATH = "C:\\work\\a.txt";

async function open(text = "one\ntwo\n", extra = {}) {
  const files = new FakeFiles({ [PATH]: { text, ...extra } });
  const doc = new FileDocument(files, PATH);
  await doc.load();
  return { files, doc };
}

/** Types into the string buffer the document starts with. */
function type(doc: FileDocument, text: string) {
  doc.buffer!.apply([{ from: 0, to: doc.text().length, insert: text }], doc.buffer!.oddBreaks());
  doc.edited();
}

describe("loading", () => {
  it("takes a text file", async () => {
    const { doc } = await open();
    expect(doc).toMatchObject({ status: "text", dirty: false, readOnly: null });
    expect(doc.text()).toBe("one\ntwo\n");
  });

  it.each([
    ["binary", { binary: true }, "binary"],
    ["too large", { size: OPEN_LIMIT + 1 }, "tooLarge"],
  ])("shows %s", async (_, extra, status) => {
    const { doc } = await open("x", extra);
    expect(doc.status).toBe(status);
    expect(await doc.save()).toBe("unavailable");
  });

  it("shows a missing file, and takes it once it is there", async () => {
    const files = new FakeFiles();
    const doc = new FileDocument(files, PATH);
    await doc.load();
    expect(doc.status).toBe("missing");
    files.write(PATH, "late");
    await doc.check();
    expect(doc.status).toBe("text");
    expect(doc.text()).toBe("late");
  });

  it("opens a large file read-only", async () => {
    const { doc } = await open("x", { size: EDIT_LIMIT + 1 });
    expect(doc.readOnly).toBe("large");
    expect(await doc.save()).toBe("readOnly");
  });
});

describe("saving", () => {
  it("is dirty after an edit and clean again when undone", async () => {
    const { doc } = await open();
    type(doc, "changed");
    expect(doc.dirty).toBe(true);
    type(doc, "one\ntwo\n");
    expect(doc.dirty).toBe(false);
  });

  it("writes the text as it was read", async () => {
    const format = makeFormat({ encoding: "utf-8-bom", eol: "crlf", oddBreaks: [[0, "lf"]] });
    const { files, doc } = await open("one\ntwo\n", { format });
    type(doc, "one\n2\n");
    expect(await doc.save()).toBe("saved");
    expect([...files.calls].reverse().find(([name]) => name === "fileSave")![3]).toEqual(format);
    expect(files.text(PATH)).toBe("one\n2\n");
    expect(doc.dirty).toBe(false);
  });

  it("writes nothing when there is nothing to write", async () => {
    const { files, doc } = await open();
    expect(await doc.save()).toBe("clean");
    expect(files.calls.some(([name]) => name === "fileSave")).toBe(false);
  });

  it("keeps an edit made during a save dirty, and saves one after the other", async () => {
    const { files, doc } = await open();
    type(doc, "first");
    const one = doc.save();
    await Promise.resolve();
    await Promise.resolve();
    type(doc, "second");
    const two = doc.save();
    expect(await one).toBe("saved");
    expect(await two).toBe("saved");
    expect(files.text(PATH)).toBe("second");
    expect(doc.dirty).toBe(false);
  });

  it("does not take its own save for a change on disk", async () => {
    const { doc } = await open();
    type(doc, "mine");
    const saving = doc.save();
    const checking = doc.check();
    await Promise.all([saving, checking]);
    expect(doc).toMatchObject({ dirty: false, conflict: null });
  });

  it("reports a character the encoding lacks, and saves as UTF-8 when asked", async () => {
    const { files, doc } = await open("a", { format: makeFormat({ encoding: "windows-1252" }) });
    type(doc, "a \u0219");
    expect(await doc.save()).toBe("unencodable");
    expect(doc.problem).toEqual({ kind: "unencodable", character: "\u0219" });
    expect(await doc.save({ encoding: "utf-8" })).toBe("saved");
    expect(doc.format!.encoding).toBe("utf-8");
    expect(doc.problem).toBeNull();
    expect(files.text(PATH)).toBe("a \u0219");
  });

  it("keeps the text when saving fails", async () => {
    const { files, doc } = await open();
    type(doc, "mine");
    files.fail("fileSave", new Error("disk full"));
    expect(await doc.save()).toBe("failed");
    expect(doc.problem).toEqual({ kind: "error", message: "disk full" });
    expect(doc.dirty).toBe(true);
  });

  it("does not overwrite a change it was not told of", async () => {
    const { files, doc } = await open();
    type(doc, "mine");
    files.write(PATH, "theirs");
    expect(await doc.save()).toBe("changed");
    expect(files.text(PATH)).toBe("theirs");
    expect(doc.conflict).not.toBeNull();
    expect(await doc.save()).toBe("conflict");
  });
});

describe("changes on disk", () => {
  it("reloads a clean file", async () => {
    const { files, doc } = await open();
    files.write(PATH, "one\nTWO\n");
    await doc.check();
    expect(doc.text()).toBe("one\nTWO\n");
    expect(doc).toMatchObject({ dirty: false, conflict: null });
  });

  it("does nothing for a touched file with the same content", async () => {
    const { files, doc } = await open();
    type(doc, "mine");
    files.write(PATH, "one\ntwo\n");
    await doc.check();
    expect(doc).toMatchObject({ dirty: true, conflict: null });
    expect(await doc.save()).toBe("saved");
  });

  it("is clean when the disk gets the very text of the editor", async () => {
    const { files, doc } = await open();
    type(doc, "same");
    files.write(PATH, "same");
    await doc.check();
    expect(doc).toMatchObject({ dirty: false, conflict: null });
  });

  it("asks when there are unsaved edits; keeping mine lets the next save write them", async () => {
    const { files, doc } = await open();
    type(doc, "mine");
    files.write(PATH, "theirs");
    await doc.check();
    expect(doc.conflict?.disk).toMatchObject({ kind: "text", text: "theirs" });
    doc.keepMine();
    expect(doc).toMatchObject({ dirty: true, conflict: null });
    expect(await doc.save()).toBe("saved");
    expect(files.text(PATH)).toBe("mine");
  });

  it("or takes the text of the disk", async () => {
    const { files, doc } = await open();
    type(doc, "mine");
    files.write(PATH, "theirs");
    await doc.check();
    await doc.reload();
    expect(doc.text()).toBe("theirs");
    expect(doc).toMatchObject({ dirty: false, conflict: null });
  });

  it("marks a deleted file, keeps its text and saves it again", async () => {
    const { files, doc } = await open();
    files.remove(PATH);
    await doc.check();
    expect(doc).toMatchObject({ deleted: true, dirty: false, status: "text" });
    expect(doc.text()).toBe("one\ntwo\n");
    expect(await doc.save()).toBe("saved");
    expect(files.text(PATH)).toBe("one\ntwo\n");
    expect(doc).toMatchObject({ deleted: false, dirty: false });
  });

  it("does not write over a file that came back unnoticed", async () => {
    const { files, doc } = await open();
    type(doc, "mine");
    files.remove(PATH);
    await doc.check();
    files.write(PATH, "back");
    expect(await doc.save()).toBe("conflict");
    expect(files.text(PATH)).toBe("back");
  });
});

describe("drafts", () => {
  const draftOf = async (change?: (files: FakeFiles) => void) => {
    const { files, doc } = await open();
    type(doc, "unsaved");
    const draft = doc.draft()!;
    change?.(files);
    const restored = new FileDocument(files, PATH);
    await restored.load(draft);
    return { files, restored };
  };

  it("comes back over the same file", async () => {
    const { restored } = await draftOf();
    expect(restored.text()).toBe("unsaved");
    expect(restored).toMatchObject({ dirty: true, conflict: null });
  });

  it("comes back as a conflict when the file changed meanwhile", async () => {
    const { restored } = await draftOf((files) => files.write(PATH, "theirs"));
    expect(restored.text()).toBe("unsaved");
    expect(restored.conflict).not.toBeNull();
    expect(restored.draft()!.text).toBe("unsaved");
  });

  it("comes back marked when the file is gone", async () => {
    const { files, restored } = await draftOf((f) => f.remove(PATH));
    expect(restored).toMatchObject({ deleted: true, dirty: true });
    expect(restored.draft()!.base).toBeNull();
    files.write(PATH, "other");
    await restored.check();
    expect(restored.text()).toBe("unsaved");
    expect(restored.conflict).not.toBeNull();
  });

  it("is nothing for a clean file", async () => {
    const { doc } = await open();
    expect(doc.draft()).toBeNull();
  });
});

describe("a conflict", () => {
  const restored = async () => {
    const { files, doc } = await open();
    type(doc, "mine");
    const draft = doc.draft()!;
    files.write(PATH, "theirs");
    const again = new FileDocument(files, PATH);
    await again.load(draft);
    return { files, doc: again, base: draft.base };
  };

  it("restored from a draft outlives a check", async () => {
    const { files, doc, base } = await restored();
    await doc.check();
    await doc.check();
    expect(doc.conflict?.disk).toMatchObject({ text: "theirs" });
    expect(doc.draft()).toMatchObject({ text: "mine", base });
    expect(await doc.save()).toBe("conflict");
    expect(files.text(PATH)).toBe("theirs");
  });

  it("stays when the disk goes back to the base, and nothing counts as saved", async () => {
    const { files, doc } = await restored();
    files.write(PATH, "one\ntwo\n");
    await doc.check();
    expect(doc.conflict?.disk).toMatchObject({ text: "one\ntwo\n" });
    type(doc, "theirs");
    expect(doc.dirty).toBe(true);
    expect(await doc.save()).toBe("conflict");
    expect(files.text(PATH)).toBe("one\ntwo\n");
  });

  it.each([
    ["the disk goes back", (files: FakeFiles) => files.write(PATH, "one\ntwo\n")],
    ["the file is deleted", (files: FakeFiles) => files.remove(PATH)],
    ["the disk gets the same text", (files: FakeFiles) => files.write(PATH, "mine")],
    ["the disk cannot be read", (files: FakeFiles) => files.failing.add("fileOpen").add("fileStamp")],
  ])("is not resolved by a check when %s", async (_, change) => {
    const { files, doc } = await open();
    type(doc, "mine");
    files.write(PATH, "theirs");
    await doc.check();
    change(files);
    await doc.check();
    expect(doc.conflict).not.toBeNull();
    expect(doc.draft()!.text).toBe("mine");
  });

  it("ends with a reload of a file that has gone, which can then be created again", async () => {
    const { files, doc } = await open();
    type(doc, "mine");
    files.write(PATH, "theirs");
    await doc.check();
    files.remove(PATH);
    await doc.reload();
    expect(doc).toMatchObject({ deleted: true, conflict: null });
    expect(await doc.save()).toBe("saved");
    expect(files.text(PATH)).toBe("mine");
  });
});

describe("a draft over a file that cannot be read", () => {
  const unreadable = async (method: "fileOpen" | "fileStamp", change?: (files: FakeFiles) => void) => {
    const { files, doc } = await open();
    type(doc, "unsaved");
    const draft = doc.draft()!;
    change?.(files);
    files.failing.add(method);
    const again = new FileDocument(files, PATH);
    await again.load(draft);
    return { files, doc: again, draft };
  };

  it("shows the text of the draft, stays dirty and keeps it", async () => {
    const { doc, draft } = await unreadable("fileOpen");
    await doc.check();
    expect(doc).toMatchObject({ status: "text", dirty: true, problem: { kind: "error" } });
    expect(doc.text()).toBe("unsaved");
    expect(doc.draft()).toEqual(draft);
    expect(await doc.save()).toBe("failed");
  });

  it("goes on as a restore once the file can be read", async () => {
    const { files, doc } = await unreadable("fileOpen");
    files.failing.clear();
    await doc.check();
    expect(doc).toMatchObject({ dirty: true, conflict: null, problem: null });
    expect(await doc.save()).toBe("saved");
    expect(files.text(PATH)).toBe("unsaved");
  });

  it("finds the conflict once the file can be read", async () => {
    const { files, doc } = await unreadable("fileStamp", (f) => f.write(PATH, "x", { binary: true }));
    files.failing.clear();
    await doc.check();
    expect(doc.conflict).not.toBeNull();
    expect(doc.text()).toBe("unsaved");
  });
});

describe("a draft that cannot be read", () => {
  it("is a state of its own until it can", async () => {
    const { files } = await open();
    const doc = new FileDocument(files, PATH);
    let fails = true;
    const source = async () => {
      if (fails) throw new Error("held");
      return { path: PATH, text: "unsaved", format: makeFormat(), base: null };
    };
    await doc.load(source);
    expect(doc).toMatchObject({ status: "draftUnread", dirty: true, problem: { kind: "error" } });
    expect(doc.draft()).toBeNull();
    expect(await doc.save()).toBe("unavailable");
    fails = false;
    await doc.load();
    expect(doc.status).toBe("text");
    expect(doc.text()).toBe("unsaved");
    expect(doc.conflict).not.toBeNull();
  });
});

describe("a file that changes what can be done with it", () => {
  it.each([
    ["grows over the limit", { size: EDIT_LIMIT + 1 }, "large"],
    ["is made read-only", { locked: true }, "attribute"],
  ])("says so and keeps the text when it %s", async (_, extra, readOnly) => {
    const { files, doc } = await open("a");
    type(doc, "mine");
    files.write(PATH, readOnly === "large" ? "bigger" : "a", extra);
    if (readOnly === "attribute") expect(await doc.save()).toBe("failed");
    else await doc.check();
    expect(doc).toMatchObject({ readOnly, dirty: true });
    expect(doc.text()).toBe("mine");
    expect(await doc.save()).toBe("readOnly");
    expect(doc.problem).toEqual({ kind: "readOnly" });
  });

  it.each([
    ["clean", false],
    ["with unsaved text", true],
  ])("notices at the next check that a file %s was made read-only", async (_, dirty) => {
    const { files, doc } = await open("a");
    if (dirty) type(doc, "mine");
    files.write(PATH, "a", { locked: true });
    files.calls.length = 0;
    await doc.check();
    expect(doc).toMatchObject({ readOnly: "attribute", dirty });
    // The stamp says it; the text is not read again.
    expect(files.calls.map(([name]) => name)).toEqual(["fileStamp"]);
  });

  it("can be edited again once the flag is cleared", async () => {
    const { files, doc } = await open("a", { locked: true });
    files.write(PATH, "a", { locked: false });
    await doc.check();
    expect(doc.readOnly).toBeNull();
  });
});

describe("a change of the way a file is written", () => {
  it.each([
    ["line ending", makeFormat({ eol: "crlf" })],
    ["encoding", makeFormat({ encoding: "utf-8-bom" })],
  ])("of the %s does not stop a save", async (_, format) => {
    const { files, doc } = await open("a\nb\n");
    type(doc, "a\nb2\n");
    files.write(PATH, "a\nb\n", { format });
    expect(await doc.save()).toBe("saved");
    expect(files.text(PATH)).toBe("a\nb2\n");
    expect(doc.format).toMatchObject({ eol: format.eol, encoding: format.encoding });
  });

  it("keeps the odd breaks of the disk, moved along with the unsaved edits", async () => {
    const { files, doc } = await open("a\nb\nc\n");
    type(doc, "new\na\nb\nc\n");
    files.write(PATH, "a\nb\nc\n", { format: makeFormat({ eol: "crlf", oddBreaks: [[1, "lf"]] }) });
    await doc.check();
    expect(doc.buffer!.oddBreaks()).toEqual([[2, "lf"]]);
  });
});

describe("a rename", () => {
  it("keeps text and dirty state, and saves to the new path", async () => {
    const { files, doc } = await open();
    type(doc, "mine");
    const to = "C:\\work\\b.md";
    files.rename(PATH, to);
    await doc.check();
    await doc.rename(to);
    expect(doc).toMatchObject({ path: to, dirty: true, deleted: false, conflict: null });
    expect(doc.draft()!.path).toBe(to);
    expect(await doc.save()).toBe("saved");
    expect(files.text(to)).toBe("mine");
    expect(files.text(PATH)).toBeNull();
  });
});

describe("a deleted file that comes back as it is saved", () => {
  /** The file is written by someone else after the save has looked. */
  async function race(theirs: string, mine?: string) {
    const { files, doc } = await open();
    if (mine) type(doc, mine);
    files.remove(PATH);
    await doc.check();
    const stamp = files.fileStamp.bind(files);
    files.fileStamp = async (path) => {
      files.fileStamp = stamp;
      const found = await stamp(path);
      files.write(PATH, theirs);
      return found;
    };
    return { files, doc, outcome: await doc.save() };
  }

  it.each([["edited", "mine\n"], ["never edited", undefined]])("is a conflict when %s", async (_, mine) => {
    const { files, doc, outcome } = await race("from git\n", mine);
    expect(outcome).toBe("changed");
    expect(files.text(PATH)).toBe("from git\n");
    expect(doc.conflict).not.toBeNull();
    expect(doc).toMatchObject({ dirty: true, deleted: false });
  });

  it("is nothing to ask about when it holds the same text", async () => {
    const { doc } = await race("one\ntwo\n");
    expect(doc).toMatchObject({ dirty: false, deleted: false, conflict: null });
  });
});

describe("pictures", () => {
  const picture = { image: "image/png" };

  it("takes one, which is never dirty and has nothing to save", async () => {
    const { doc } = await open("40x30", picture);
    expect(doc).toMatchObject({ status: "image", size: 5, image: { mime: "image/png" }, dirty: false });
    expect(await doc.save()).toBe("unavailable");
    expect([doc.draft(), doc.keeps, doc.draftKnown]).toEqual([null, false, true]);
  });

  it("learns of a new version, and not of one that was only looked at", async () => {
    const { files, doc } = await open("40x30", picture);
    const was = doc.image;
    await doc.check();
    expect(doc.image).toEqual(was);
    files.write(PATH, "80x60");
    await doc.check();
    expect(doc.image!.modified).toBeGreaterThan(was!.modified);
  });

  it("is kept while the file looks partly written, and given up when that lasts", async () => {
    vi.useFakeTimers();
    try {
      const { files, doc } = await open("40x30", picture);
      for (const extra of [{ text: "" }, { text: "half", binary: true }]) {
        files.write(PATH, extra.text, { ...extra, image: null });
        await doc.check();
        expect(doc.status).toBe("image");
        files.write(PATH, "40x30", { image: "image/png", binary: false });
        await doc.check();
      }
      files.remove(PATH);
      await doc.check();
      expect(doc.status).toBe("image");
      await vi.advanceTimersByTimeAsync(IMAGE_SETTLE_MS + 100);
      expect(doc.status).toBe("missing");
    } finally {
      vi.useRealTimers();
    }
  });

  it("is not looked at again once its tab is gone", async () => {
    vi.useFakeTimers();
    try {
      const { files, doc } = await open("40x30", picture);
      files.remove(PATH);
      await doc.check();
      doc.dispose();
      files.calls = [];
      await vi.advanceTimersByTimeAsync(IMAGE_SETTLE_MS + 100);
      expect(files.calls).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("follows a text that takes its place, and the other way", async () => {
    const { files, doc } = await open("40x30", picture);
    files.write(PATH, "words", { image: null });
    await doc.check();
    expect(doc).toMatchObject({ status: "text", image: null, dirty: false });
    expect(doc.text()).toBe("words");
    files.write(PATH, "9x9", picture);
    await doc.check();
    expect(doc.status).toBe("image");
    expect(doc.buffer).toBeNull();
  });

  it("does not take the place of unsaved text", async () => {
    const { files, doc } = await open();
    type(doc, "mine");
    files.write(PATH, "9x9", picture);
    await doc.check();
    expect(doc).toMatchObject({ status: "text", dirty: true });
    expect(doc.conflict?.disk.kind).toBe("image");
  });
});

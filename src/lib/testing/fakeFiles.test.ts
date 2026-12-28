import { describe, expect, it } from "vitest";
import type { FilesChanged } from "../files/contract";
import { FakeFiles, makeFormat } from "./fakeFiles";

const ROOT = "C:\\work";
const A = "C:\\work\\a.txt";
const DEEP = "C:\\work\\sub\\deep\\c.txt";
const ID = "11111111-2222-4333-8444-555555555555";

const fake = () => new FakeFiles({ [A]: "a\nb\n", [DEEP]: "c" });

async function watched(files: FakeFiles, open: string[] = [], shown: string[] = []) {
  const seen: FilesChanged[] = [];
  await files.onFilesChanged((change) => seen.push(change));
  await files.filesWatch(ROOT, open, shown);
  return seen;
}

describe("stamps", () => {
  it.each([
    ["line ending", makeFormat({ eol: "crlf" })],
    ["one odd break", makeFormat({ oddBreaks: [[0, "crlf"]] })],
    ["encoding", makeFormat({ encoding: "utf-8-bom" })],
  ])("another %s is another hash", async (_, format) => {
    const files = fake();
    const before = await files.fileStamp(A);
    files.write(A, "a\nb\n", { format });
    expect((await files.fileStamp(A))!.hash).not.toBe(before!.hash);
  });
});

describe("the watch", () => {
  it("tells only of what is shown, open, or above either", async () => {
    const files = fake();
    const seen = await watched(files, [A]);
    files.write(DEEP, "x");
    files.write("C:\\work\\new.txt", "x");
    expect(seen).toEqual([]);
    files.write(A, "x");
    expect(seen.map((change) => change.paths)).toEqual([[A]]);
    await files.filesWatch(ROOT, [], [ROOT]);
    files.write("C:\\work\\other.txt", "x");
    files.write(DEEP, "y");
    expect(seen.map((change) => change.paths).slice(1)).toEqual([["C:\\work\\other.txt"]]);
    files.remove("C:\\work\\sub");
    expect(seen.at(-1)!.paths).toEqual(["C:\\work\\sub"]);
  });

  it("fails on a folder that is not there", async () => {
    const files = fake();
    await expect(files.filesWatch("C:\\gone", [], [])).rejects.toThrow();
    await expect(files.quickOpenStart("C:\\gone")).rejects.toThrow();
  });
});

describe("refusals", () => {
  it("takes drafts only under a UUID", async () => {
    const files = fake();
    await expect(files.draftLoad("t1")).rejects.toThrow();
    await expect(files.draftDelete("t1")).rejects.toThrow();
    await expect(files.draftSave("t1", { path: A, text: "", format: makeFormat(), base: null })).rejects.toThrow();
    expect(await files.draftLoad(ID)).toBeNull();
  });

  it.each(["CON", "nul.txt", "com1", "a.", "a ", "sub/aux/x"])("refuses to create %j", async (name) => {
    await expect(fake().fileCreate(ROOT, name)).rejects.toThrow();
  });

  it.each(["PRN", "a.", "a "])("refuses to rename to %j", async (name) => {
    await expect(fake().pathRename(A, name)).rejects.toThrow();
  });

  it("matches each word of a query anywhere", async () => {
    const files = fake();
    await files.quickOpenStart(ROOT);
    expect((await files.quickOpenQuery("c.txt sub", 5)).map((match) => match.path)).toEqual([DEEP]);
  });

  it("resolves nothing from a network folder or to a device", async () => {
    const files = fake();
    expect(await files.pathsResolve("\\\\host\\share", ["a.txt"])).toEqual([null]);
    expect(await files.pathsResolve(ROOT, ["CON", "a.txt"])).toEqual([null, { path: A, kind: "file" }]);
  });
});

describe("a watched folder that goes away", () => {
  it("is told of, then silent, and watched again once it is back", async () => {
    const files = fake();
    const seen = await watched(files, [], [ROOT]);
    files.remove(ROOT);
    expect(seen.at(-1)).toEqual({ paths: [ROOT], rescan: true });
    seen.length = 0;
    files.write(A, "back");
    expect(seen[0]).toEqual({ paths: [ROOT], rescan: true });
    files.write(A, "again");
    expect(seen.at(-1)).toEqual({ paths: [A], rescan: false });
  });
});

describe("saving with nothing expected", () => {
  it("writes only where no file is", async () => {
    const files = new FakeFiles({ "C:\\w\\a.txt": "theirs" });
    expect(await files.fileSave("C:\\w\\a.txt", "mine", makeFormat(), null)).toEqual({ kind: "changed" });
    expect(files.text("C:\\w\\a.txt")).toBe("theirs");
  });
});

describe("what Rust refuses", () => {
  it("refuses a name ending in a dot or a space, anywhere in the path", async () => {
    const files = new FakeFiles({ "C:\\w\\a.txt": "a" });
    files.write("C:\\w\\a.txt.", "other");
    const odd = "C:\\w\\a.txt.";
    const calls = [
      () => files.fileOpen(odd),
      () => files.fileStamp(odd),
      () => files.fileSave(odd, "x", makeFormat(), null),
      () => files.pathRename(odd, "b.txt"),
      () => files.fileCreate("C:\\w \\", "b.txt"),
      () => files.dirList("C:\\w", "C:\\w\\dir "),
      () => files.pathRecycle(odd),
    ];
    for (const call of calls) await expect(call()).rejects.toThrow("a dot or a space");
    expect(files.text("C:\\w\\a.txt")).toBe("a");
  });

  it("does not recycle the project folder", async () => {
    const files = new FakeFiles({ "C:\\w\\a.txt": "a" });
    await files.filesWatch("C:\\w", [], []);
    await expect(files.pathRecycle("C:\\w")).rejects.toThrow();
    expect(files.exists("C:\\w\\a.txt")).toBe(true);
  });
});

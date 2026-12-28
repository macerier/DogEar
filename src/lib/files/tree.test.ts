import { get } from "svelte/store";
import { describe, expect, it } from "vitest";
import { FakeFiles } from "../testing/fakeFiles";
import { createFileTree, type FileTreeStore } from "./tree";

const ROOT = "C:\\work\\app";
const at = (relative: string) => `${ROOT}\\${relative.replaceAll("/", "\\")}`;
const settle = () => new Promise((done) => setTimeout(done, 5));

function fake() {
  const files = new FakeFiles({
    [at("src/lib/a.ts")]: "a",
    [at("src/main.ts")]: "m",
    [at("README.md")]: "r",
    [at("node_modules/x/index.js")]: "x",
    "C:\\work\\other\\b.txt": "b",
  });
  files.ignore(at("node_modules"));
  return files;
}

async function open(files = fake()) {
  const tree = createFileTree(files);
  tree.onShownChanged((folders) => files.filesWatch(ROOT, [], folders));
  await tree.setRoot(ROOT);
  return { files, tree };
}

const shown = (tree: FileTreeStore) => get(tree).rows.map((row) => `${"  ".repeat(row.level - 1)}${row.name}`);
const selected = (tree: FileTreeStore) => get(tree).selected;
const listed = (files: FakeFiles) => files.calls.filter(([name]) => name === "dirList").map(([, , dir]) => dir);

describe("file tree", () => {
  it("reads the root, and a folder only when expanded", async () => {
    const { files, tree } = await open();
    expect(shown(tree)).toEqual(["node_modules", "src", "README.md"]);
    expect(listed(files)).toEqual([ROOT]);
    await tree.expand(at("src"));
    expect(shown(tree)).toEqual(["node_modules", "src", "  lib", "  main.ts", "README.md"]);
    expect(listed(files)).toEqual([ROOT, at("src")]);
    expect(get(tree).rows[1]).toMatchObject({ expanded: true, at: 2, of: 3, level: 1 });
  });

  it("marks ignored entries and hides them on request", async () => {
    const { tree } = await open();
    expect(get(tree).rows[0].ignored).toBe(true);
    tree.setShowIgnored(false);
    expect(shown(tree)).toEqual(["src", "README.md"]);
    expect(get(tree).rows[0]).toMatchObject({ at: 1, of: 2 });
  });

  it("reads again only the expanded folders a change touches", async () => {
    const { files, tree } = await open();
    await tree.expand(at("src"));
    await tree.expand(at("src/lib"));
    tree.select(at("src/main.ts"));
    tree.scrollTop = 40;
    files.calls = [];
    files.write(at("src/lib/b.ts"), "");
    await settle();
    expect(listed(files)).toEqual([at("src/lib")]);
    expect(shown(tree)).toContain("    b.ts");
    expect(selected(tree)).toBe(at("src/main.ts"));
    expect(tree.scrollTop).toBe(40);
  });

  it("does not read a collapsed folder on a change, but on its next expansion", async () => {
    const { files, tree } = await open();
    await tree.expand(at("src"));
    tree.collapse(at("src"));
    files.calls = [];
    files.write(at("src/new.ts"), "");
    await settle();
    expect(listed(files)).toEqual([]);
    await tree.expand(at("src"));
    expect(shown(tree)).toContain("  new.ts");
  });

  it("reads all expanded folders after a rescan", async () => {
    const { files, tree } = await open();
    await tree.expand(at("src"));
    files.calls = [];
    files.emit([], true);
    await settle();
    expect(listed(files).sort()).toEqual([ROOT, at("src")]);
  });

  it("reads the folders under a changed .gitignore again", async () => {
    const { files, tree } = await open();
    await tree.expand(at("src"));
    files.ignore(at("src/main.ts"));
    files.write(at(".gitignore"), "main.ts");
    await settle();
    expect(get(tree).rows.find((row) => row.name === "main.ts")!.ignored).toBe(true);
  });

  it("moves the selection on and forgets the folder when they are removed", async () => {
    const { files, tree } = await open();
    await tree.expand(at("src"));
    await tree.expand(at("src/lib"));
    tree.select(at("src/lib"));
    files.remove(at("src/lib"));
    await settle();
    expect(selected(tree)).toBe(at("src/main.ts"));
    files.write(at("src/lib/c.ts"), "");
    await settle();
    expect(get(tree).rows.find((row) => row.name === "lib")!.expanded).toBe(false);
  });

  it("keeps expansion, selection and scroll per project", async () => {
    const { tree } = await open();
    await tree.expand(at("src"));
    tree.select(at("src/main.ts"));
    tree.scrollTop = 30;
    await tree.setRoot("C:\\work\\other");
    expect(shown(tree)).toEqual(["b.txt"]);
    expect(selected(tree)).toBeNull();
    expect(tree.scrollTop).toBe(0);
    await tree.setRoot(ROOT);
    expect(shown(tree)).toContain("  main.ts");
    expect(selected(tree)).toBe(at("src/main.ts"));
    expect(tree.scrollTop).toBe(30);
  });

  it("drops the answer for a project switched away from", async () => {
    const files = fake();
    const real = files.dirList.bind(files);
    const held: (() => void)[] = [];
    files.dirList = async (root, dir) => {
      const entries = await real(root, dir);
      if (root === ROOT) await new Promise<void>((done) => held.push(done));
      return entries;
    };
    const tree = createFileTree(files);
    const first = tree.setRoot(ROOT);
    await tree.setRoot("C:\\work\\other");
    held.forEach((done) => done());
    await first;
    expect(get(tree).root).toBe("C:\\work\\other");
    expect(shown(tree)).toEqual(["b.txt"]);
  });

  it("reveals a path, showing ignored entries when it is one", async () => {
    const { tree } = await open();
    tree.setShowIgnored(false);
    expect(await tree.reveal(at("node_modules/x/index.js").toLowerCase())).toBe(true);
    expect(get(tree).showIgnored).toBe(true);
    expect(selected(tree)).toBe(at("node_modules/x/index.js"));
    expect(shown(tree)).toContain("    index.js");
    expect(await tree.reveal(at("nothing.txt"))).toBe(false);
    expect(await tree.reveal("C:\\work\\other\\b.txt")).toBe(false);
  });

  it("creates a file from a placeholder row in the folder", async () => {
    const { tree, files } = await open();
    await tree.startNew(at("src"));
    expect(get(tree).rows[2]).toMatchObject({ kind: "new", level: 2 });
    const made = await tree.commit("deep/c.ts");
    expect(made).toMatchObject({ kind: "new", path: at("src/deep/c.ts") });
    expect(files.text(at("src/deep/c.ts"))).toBe("");
    expect(get(tree).edit).toBeNull();
    expect(selected(tree)).toBe(at("src/deep/c.ts"));
  });

  it("keeps the edit with the error, and gives up when the same name comes again", async () => {
    const { tree } = await open();
    tree.startRename(at("README.md"));
    expect(await tree.commit("src")).toBeNull();
    expect(get(tree).edit).toMatchObject({ error: "src already exists.", value: "src" });
    await tree.commit("src");
    expect(get(tree).edit).toBeNull();
  });

  it("renames a folder and keeps it expanded", async () => {
    const { tree } = await open();
    await tree.expand(at("src"));
    await tree.expand(at("src/lib"));
    tree.startRename(at("src"));
    const done = await tree.commit("source");
    expect(done).toMatchObject({ kind: "rename", from: at("src"), path: at("source") });
    expect(shown(tree)).toEqual(["node_modules", "source", "  lib", "    a.ts", "  main.ts", "README.md"]);
    expect(selected(tree)).toBe(at("source"));
  });

  it("recycles, and tells why when it cannot", async () => {
    const { tree, files } = await open();
    files.fail("pathRecycle", "In use.");
    expect(await tree.recycle(at("README.md"))).toBe(false);
    expect(get(tree).error).toBe("In use.");
    expect(await tree.recycle(at("README.md"))).toBe(true);
    expect(files.recycled).toEqual([at("README.md")]);
    expect(shown(tree)).not.toContain("README.md");
  });

  it("says so when the root cannot be read", async () => {
    const tree = createFileTree(fake());
    await tree.setRoot("C:\\gone");
    expect(get(tree).rows).toEqual([]);
    expect(get(tree).error).toContain("not there");
  });

  it("stops listening when disposed", async () => {
    const { tree, files } = await open();
    tree.dispose();
    await settle();
    files.calls = [];
    files.write(at("z.txt"), "");
    await settle();
    expect(listed(files)).toEqual([]);
  });
});

describe("the folders shown", () => {
  it("are told, and waited for, before one is listed", async () => {
    const files = fake();
    const tree = createFileTree(files);
    const told: string[][] = [];
    let go = () => {};
    tree.onShownChanged((folders) => {
      told.push(folders);
      return new Promise<void>((done) => (go = done));
    });
    const rooted = tree.setRoot(ROOT);
    await settle();
    expect(told).toEqual([[ROOT]]);
    expect(listed(files)).toEqual([]);
    go();
    await rooted;
    const expanded = tree.expand(at("src"));
    await settle();
    expect(told.at(-1)).toEqual([ROOT, at("src")]);
    expect(tree.shownFolders()).toEqual([ROOT, at("src")]);
    expect(listed(files)).toEqual([ROOT]);
    go();
    await expanded;
    expect(listed(files)).toEqual([ROOT, at("src")]);
    tree.collapse(at("src"));
    expect(told.at(-1)).toEqual([ROOT]);
  });

  it("are none once a project is dropped, which forgets its listings", async () => {
    const { tree } = await open();
    await tree.expand(at("src"));
    tree.dropRoot(ROOT);
    expect(get(tree)).toMatchObject({ root: null, rows: [] });
    expect(tree.shownFolders()).toEqual([]);
  });
});

import { Unicode11Addon } from "@xterm/addon-unicode11";
import { Terminal, type ILink, type ILinkProvider } from "@xterm/xterm";
import { describe, expect, it, vi } from "vitest";
import type { ResolvedPath } from "../files/contract";
import { filePathLinks, findPaths, type FileTarget } from "./filePaths";

vi.hoisted(() => (HTMLCanvasElement.prototype.getContext = () => null));

/** The first reading of each place in the text. */
const read = (text: string) => findPaths(text).map(({ path, line, column }) => [path, line, column]);
const paths = (text: string) => findPaths(text).map((found) => found.path);

describe("findPaths", () => {
  it.each([
    ["see F:\\x\\y.php now", "F:\\x\\y.php"],
    ["see F:/x/y.php now", "F:/x/y.php"],
    ["at /c/work/a.ts", "/c/work/a.ts"],
    ["in ~/notes/a.md", "~/notes/a.md"],
    ["edit src/app.ts", "src/app.ts"],
    ["run .\\a\\b.ts", ".\\a\\b.ts"],
    ["run ../x", "../x"],
    ["read README.md", "README.md"],
    ["a .gitignore file", ".gitignore"],
  ])("finds the path in %j", (text, path) => {
    expect(paths(text)).toContain(path);
  });

  it.each([
    ["src/a.ts:12", "src/a.ts", 12, null],
    ["src/a.ts:12:7", "src/a.ts", 12, 7],
    ["src/a.ts(12,7): error TS2304", "src/a.ts", 12, 7],
    ["src/a.ts(12)", "src/a.ts", 12, null],
    ["src/a.ts:12:const x = 1;", "src/a.ts", 12, null],
    ["  --> src/main.rs:3:5", "src/main.rs", 3, 5],
    ["Warning in F:\\www\\file.php on line 42", "F:\\www\\file.php", 42, null],
    ['  File "x.py", line 3, in <module>', "x.py", 3, null],
    ["    at run (F:\\app\\x.js:10:5)", "F:\\app\\x.js", 10, 5],
    ["   in F:\\app\\x.cs:line 9", "F:\\app\\x.cs", 9, null],
  ])("reads the position in %j", (text, path, line, column) => {
    expect(read(text)).toContainEqual([path, line, column]);
  });

  it.each([
    ["Look at src/a.ts.", "src/a.ts"],
    ["(src/a.ts)", "src/a.ts"],
    ["[src/a.ts],", "src/a.ts"],
    ["**src/a.ts**", "src/a.ts"],
    ["`src/a.ts`:", "src/a.ts"],
    ["'src/a.ts';", "src/a.ts"],
    ["_README.md_", "README.md"],
    ["[docs](docs/GUIDE.md)", "docs/GUIDE.md"],
    ["--config=src/a.ts", "src/a.ts"],
    ["routes/(app)/[id].svelte", "routes/(app)/[id].svelte"],
    ["│ src/a.ts │", "src/a.ts"],
  ])("leaves the marks around the path out of %j", (text, path) => {
    expect(paths(text)).toContain(path);
  });

  it("reads a quoted path with spaces", () => {
    expect(paths('open "C:\\My Files\\a b.txt" now')).toContain("C:\\My Files\\a b.txt");
  });

  it("offers longer readings of an unquoted path with spaces", () => {
    expect(paths("open C:\\My Files\\a b.txt now")).toContain("C:\\My Files\\a b.txt");
  });

  it.each([
    "go to https://example.com/a/b.html",
    "file:///C:/a/b.txt",
    "\\\\server\\share\\a.txt",
    "//server/share/a.txt",
    "version 1.2.3, about 4.5",
    "just words",
  ])("finds nothing in %j", (text) => {
    expect(paths(text)).toEqual([]);
  });
});

const CWD = "C:\\app";

async function screen(data: string, existing: Record<string, "file" | "dir">, cols = 40) {
  const terminal = new Terminal({ cols, rows: 10, allowProposedApi: true });
  // As the application sets it up, so that emoji take two cells.
  terminal.loadAddon(new Unicode11Addon());
  terminal.unicode.activeVersion = "11";
  await new Promise<void>((done) => terminal.write(data, done));
  let provider!: ILinkProvider;
  vi.spyOn(terminal, "registerLinkProvider").mockImplementation((given) => {
    provider = given;
    return { dispose() {} };
  });
  const resolve = vi.fn(async (candidates: string[]) =>
    candidates.map((path): ResolvedPath | null =>
      existing[path] ? { path: `${CWD}\\${path}`, kind: existing[path] } : null,
    ),
  );
  const open = vi.fn<(target: FileTarget) => void>();
  let time = 0;
  filePathLinks({ terminal, element: document.createElement("div"), resolve, open, now: () => time });
  const links = (row: number) =>
    new Promise<ILink[]>((done) => provider.provideLinks(row, (found) => done(found ?? [])));
  const spans = async (row: number) =>
    (await links(row)).map(({ text, range: { start, end } }) => [text, start.x, start.y, end.x, end.y]);
  return { links, spans, resolve, open, later: (ms: number) => (time += ms) };
}

describe("filePathLinks", () => {
  it("links only what exists", async () => {
    const { spans } = await screen("src/a.ts and src/b.ts", { "src/a.ts": "file" });
    expect(await spans(1)).toEqual([["src/a.ts", 1, 1, 8, 1]]);
  });

  it("opens on Ctrl+click only, with the resolved path and position", async () => {
    const { links, open } = await screen("src/a.ts:3:9", { "src/a.ts": "file" });
    const [link] = await links(1);
    link.activate(new MouseEvent("mouseup", { button: 0 }), link.text);
    expect(open).not.toHaveBeenCalled();
    link.activate(new MouseEvent("mouseup", { button: 0, ctrlKey: true }), link.text);
    expect(open).toHaveBeenCalledWith({ path: "C:\\app\\src/a.ts", kind: "file", line: 3, column: 9 });
  });

  it("counts cells, not characters, before the path", async () => {
    const { spans } = await screen("漢字 😀 src/a.ts", { "src/a.ts": "file" });
    expect(await spans(1)).toEqual([["src/a.ts", 9, 1, 16, 1]]);
  });

  it("takes the longest reading that exists", async () => {
    const existing = { "a/My": "dir", "a/My Dir/x y.txt": "file" } as const;
    const { spans } = await screen("see a/My Dir/x y.txt end", existing);
    expect((await spans(1)).map(([text]) => text)).toEqual(["a/My Dir/x y.txt"]);
  });

  it("follows a path the terminal wrapped, from either row", async () => {
    const { spans } = await screen("see the file src/components/App.svelte", { "src/components/App.svelte": "file" }, 20);
    const whole = [["src/components/App.svelte", 14, 1, 18, 2]];
    expect(await spans(1)).toEqual(whole);
    expect(await spans(2)).toEqual(whole);
  });

  it("joins a path that was cut at the right edge and indented on the next row", async () => {
    const existing = { "src/components/App.svelte": "file" } as const;
    const { spans } = await screen("  see src/componen\r\n  ts/App.svelte:4 ok", existing, 20);
    const whole = [["src/components/App.svelte:4", 7, 1, 17, 2]];
    expect(await spans(1)).toEqual(whole);
    expect(await spans(2)).toEqual(whole);
  });

  it("joins across the borders of a box and three rows", async () => {
    const existing = { "src/components/settings/App.svelte": "file" } as const;
    const data = "│ src/componen │\r\n│ ts/settings/ │\r\n│ App.svelte   │";
    const { spans } = await screen(data, existing, 16);
    expect((await spans(2)).map(([text]) => text)).toEqual(["src/components/settings/App.svelte"]);
  });

  it("does not join rows that end before the edge", async () => {
    const { spans, resolve } = await screen("src/a\r\n.ts", { "src/a.ts": "file" }, 20);
    expect(await spans(1)).toEqual([]);
    expect(resolve.mock.calls.flatMap(([asked]) => asked)).not.toContain("src/a.ts");
  });

  it("asks once for a while, then again", async () => {
    const { links, resolve, later } = await screen("src/a.ts", { "src/a.ts": "file" });
    await links(1);
    await links(1);
    expect(resolve).toHaveBeenCalledTimes(1);
    later(10_000);
    await links(1);
    expect(resolve).toHaveBeenCalledTimes(2);
  });

  it("asks for few candidates, Git Bash paths as Windows ones", async () => {
    const { links, resolve } = await screen(`/c/w/a.ts ${"a/b ".repeat(60)}`, {}, 80);
    await links(1);
    const asked = resolve.mock.calls[0][0];
    expect(asked).toContain("C:\\w\\a.ts");
    expect(asked.length).toBeLessThanOrEqual(32);
  });

  it("gives no links when the lookup fails", async () => {
    const { links, resolve } = await screen("src/a.ts", {});
    resolve.mockRejectedValueOnce(new Error("no"));
    expect(await links(1)).toEqual([]);
  });
});

/** A terminal holding one line wrapped over as many rows as it takes; faster than the real one. */
function wrapped(text: string, cols = 120) {
  const rows: string[] = [];
  for (let i = 0; i < text.length; i += cols) rows.push(text.slice(i, i + cols).padEnd(cols));
  const getLine = (y: number) =>
    rows[y] === undefined
      ? undefined
      : {
          isWrapped: y > 0,
          length: cols,
          getCell: (x: number) => ({ getWidth: () => 1, getChars: () => (rows[y][x] === " " ? "" : rows[y][x]) }),
        };
  let provider!: ILinkProvider;
  filePathLinks({
    terminal: {
      cols,
      buffer: { active: { length: rows.length, getLine } },
      registerLinkProvider: (given: ILinkProvider) => ((provider = given), { dispose() {} }),
    } as unknown as Terminal,
    element: document.createElement("div"),
    resolve: async (candidates) => candidates.map((path) => ({ path, kind: "file" as const })),
    open() {},
  });
  const at = (row: number) => new Promise<ILink[]>((done) => provider.provideLinks(row + 1, (links) => done(links ?? [])));
  return { rows: rows.length, at };
}

describe("a very long line", () => {
  it("has its links on every row", async () => {
    const terminal = wrapped(Array.from({ length: 800 }, (_, i) => `src/file${i}.ts`).join(" "));
    for (const row of [0, 24, 30, 60, terminal.rows - 2]) {
      expect((await terminal.at(row)).length).toBeGreaterThan(3);
    }
  });

  const n = 24_000;
  it.each([
    ["closing brackets", "a/" + ")".repeat(n)],
    ["mixed brackets", "(=a/" + "])".repeat(n / 2)],
    ["opening brackets", "(1".repeat(n / 2)],
    ["brackets and colons", "a/" + "(:".repeat(n / 2)],
    ["quotes", '"a'.repeat(n / 2)],
    ["slashes", "/".repeat(n)],
    ["short paths", "a/ ".repeat(n / 3)],
    ["spaces", " ".repeat(n) + "x"],
  ])("of %s is hovered in under 5 ms", async (name, text) => {
    const terminal = wrapped(text);
    const times: number[] = [];
    for (let row = 0; row < terminal.rows; row += 7) {
      const start = performance.now();
      await terminal.at(row);
      times.push(performance.now() - start);
    }
    // The median of the rows: one pause of the collector says nothing.
    const median = times.sort((a, b) => a - b)[times.length >> 1];
    console.log(`hover over ${name}: ${median.toFixed(2)} ms, worst row ${times.at(-1)!.toFixed(1)} ms`);
    expect(median).toBeLessThan(5);
  });
});

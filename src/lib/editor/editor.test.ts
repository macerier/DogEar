import { undo } from "@codemirror/commands";
import { CompletionContext } from "@codemirror/autocomplete";
import { EditorState, Text } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import schemes from "../../../src-tauri/crates/dogear-core/src/schemes.rs?raw";
import type { ColorScheme } from "../contract";
import { FakeFiles, makeFormat } from "../testing/fakeFiles";
import { FileDocument } from "../files/document";
import { contrast } from "../terminal/appearance";
import { joinPath, keywordSource, pathAt, pathSource, wordsNear, wordSource } from "./complete";
import { detectIndent } from "./indent";
import { languageOf, loadLanguage, type LanguageId } from "./languages";
import { createEditor, createSession, type EditorSession } from "./setup";
import { palette } from "./theme";

const session = (path: string, text: string, extra: Partial<Parameters<typeof createSession>[0]> = {}) =>
  createSession({ path, text, oddBreaks: [], readOnly: null, root: () => null, dirList: async () => [], ...extra });

describe("languageOf", () => {
  it.each<[string, LanguageId, string?]>([
    ["a.php", "php"], ["views/a.blade.php", "php"], ["a.phtml", "php"], ["a.mjs", "js"], ["a.cts", "ts"],
    ["a.TSX", "tsx"], ["a.vue", "vue"], ["a.svelte", "svelte"], ["a.scss", "scss"], ["a.json", "json"],
    ["tsconfig.app.json", "jsonc"], ["C:\\p\\.vscode\\settings.json", "jsonc"], ["a.code-workspace", "jsonc"],
    [".env.local", "ini"], [".bashrc", "shell"], ["Dockerfile", "dockerfile"], [".gitignore", "gitignore"],
    ["a.csproj", "xml"], ["a.svg", "xml"], ["notes", "text"], ["run", "python", "#!/usr/bin/env python3"],
    ["run", "shell", "#!/bin/bash"], ["run", "js", "#!/usr/bin/env -S node"], ["constructor", "text"],
  ])("%s is %s", (path, id, firstLine) => {
    expect(languageOf(path, firstLine)).toBe(id);
  });

  it("loads every language", async () => {
    const all: LanguageId[] = ["php", "js", "jsx", "ts", "tsx", "html", "vue", "svelte", "css", "scss", "sass",
      "less", "json", "jsonc", "markdown", "sql", "yaml", "rust", "python", "shell", "powershell", "toml",
      "xml", "ini", "gitignore", "dockerfile", "text"];
    await Promise.all(all.map((id) => loadLanguage(id)));
  });
});

describe("detectIndent", () => {
  it.each([
    [["a {", "  b {", "    c", "  }", "}"], { tabs: false, size: 2 }],
    [["a", "    b", "        c"], { tabs: false, size: 4 }],
    [["a", "\tb", "\t\tc"], { tabs: true, size: 4 }],
    [["a", "b"], { tabs: false, size: 8 }],
  ])("%j", (lines, indent) => {
    expect(detectIndent(lines, 8)).toEqual(indent);
  });
});

describe("theme", () => {
  const fields = ["background", "foreground", "cursor", "selection", "black", "red", "green", "yellow", "blue",
    "purple", "cyan", "white", "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue",
    "brightPurple", "brightCyan", "brightWhite"];
  const all = [...schemes.matchAll(/\(\s*"([^"]+)",\s*\[([^\]]+)\]/g)].map(([, name, list]) => {
    const colors = list.match(/#[0-9a-f]{6}/gi)!;
    return Object.fromEntries([["name", name], ...fields.map((f, i) => [f, colors[i]])]) as unknown as ColorScheme;
  });

  it.each(all.map((s) => [s.name, s] as const))("is readable in %s", (_, scheme) => {
    const c = palette(scheme);
    for (const role of ["text", "keyword", "string", "number", "func", "type", "property", "variable", "tag",
      "attribute", "operator", "punctuation", "heading", "link", "meta", "invalid"] as const) {
      expect(contrast(c[role], c.background), role).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast(c.comment, c.background)).toBeGreaterThanOrEqual(3);
  });

  it("found the schemes", () => {
    expect(all.length).toBeGreaterThan(15);
  });
});

describe("completion", () => {
  const complete = async (s: EditorSession, source: (c: CompletionContext) => unknown, pos = s.state.doc.length) =>
    (await source(new CompletionContext(s.state, pos, false))) as { from: number; options: { label: string }[] } | null;
  const labels = (result: { options: { label: string }[] } | null) => result?.options.map((o) => o.label) ?? [];

  it("offers the words of the file, the nearest first", async () => {
    const s = session("a.txt", "alpine alpha\n\n\n\nalmond alp");
    expect(labels(await complete(s, wordSource("text")))).toEqual(["almond", "alpha", "alpine"]);
  });

  it("offers PHP variables after a $", async () => {
    const s = session("a.php", "<?php $price = 1; $printer = 2; $pr");
    await s.ready;
    expect(labels(await complete(s, wordSource("php")))).toEqual(["$printer", "$price"]);
    expect(await complete(s, keywordSource("php"))).toBeNull();
  });

  it("offers keywords, but not after a dot", async () => {
    expect(labels(await complete(session("a.rs", "ma"), keywordSource("rust")))).toContain("match");
    expect(await complete(session("a.rs", "x.ma"), keywordSource("rust"))).toBeNull();
  });

  it("says nothing in a comment", async () => {
    const s = session("a.js", "const value = 1; // val");
    await s.ready;
    expect(await complete(s, wordSource("js"))).toBeNull();
  });

  it.each([
    ['require "./', { folder: "./", typed: 0 }],
    ["include(__DIR__ . '/views/he", { folder: "/views/", typed: 2 }],
    ['import x from "../lib/st', { folder: "../lib/", typed: 2 }],
    ['<img src="img/a', { folder: "img/", typed: 1 }],
    ['const a = "plain', null],
    ['done("./a"); a / b', null],
    ['"https://example.com/a', null],
    ["// ./x", null],
  ])("reads the path in %j", (line, found) => {
    expect(pathAt(line)).toEqual(found);
  });

  it("joins paths", () => {
    expect(joinPath("C:\\a\\b", "../c/")).toBe("C:\\a\\c");
    expect(joinPath("C:\\a", "./")).toBe("C:\\a");
    expect(joinPath("C:\\a", "/x/")).toBe("C:\\a\\x");
  });

  it("offers the files of the folder written in a string", async () => {
    const files = new FakeFiles({ "C:\\p\\src\\a.js": "", "C:\\p\\src\\lib\\util.js": "" });
    const s = session("C:\\p\\src\\a.js", 'import "./lib/ut');
    const source = pathSource({
      language: "js",
      path: "C:\\p\\src\\a.js",
      root: () => "C:\\p",
      dirList: (root, dir) => files.dirList(root, dir),
    });
    const result = await complete(s, source);
    expect(labels(result)).toEqual(["util.js"]);
    expect(result!.from).toBe(s.state.doc.length - 2);
  });

  it("stays quick in a file of 5 MB", () => {
    const line = "const value = compute(alpha, beta, gamma); // some words here\n";
    const doc = Text.of(line.repeat(Math.ceil((5 * 1024 * 1024) / line.length)).split("\n"));
    const middle = Math.floor(doc.length / 2);
    for (const first of ["v", "q"]) {
      const times = Array.from({ length: 5 }, () => {
        const start = performance.now();
        wordsNear(doc, middle, middle, first, "[\\p{L}\\p{N}_$]");
        return performance.now() - start;
      }).sort((a, b) => a - b);
      console.log(`words starting with "${first}" in 5 MB: ${times[2].toFixed(1)} ms`);
      expect(times[2]).toBeLessThan(200);
    }
  });
});

describe("a session", () => {
  const insert = (s: EditorSession, from: number, text: string, to = from) =>
    s.dispatch({ changes: { from, to, insert: text }, userEvent: "input.type" });
  const runUndo = (s: EditorSession) =>
    undo({ state: s.state, dispatch: (tr) => (s.state = tr.state) });

  it("follows the odd line breaks through edits, and back through undo", () => {
    const s = session("a.txt", "one\ntwo\nthree\n", { oddBreaks: [[1, "cr"]] });
    insert(s, 0, "zero\n");
    expect(s.oddBreaks()).toEqual([[2, "cr"]]);
    insert(s, s.state.doc.line(3).to, "!");
    expect(s.oddBreaks()).toEqual([[2, "cr"]]);
    insert(s, s.state.doc.line(3).to, "", s.state.doc.line(4).from);
    expect(s.oddBreaks()).toEqual([]);
    runUndo(s);
    expect(s.oddBreaks()).toEqual([[2, "cr"]]);
  });

  it("takes a change from the disk as a small edit that can be undone", async () => {
    const files = new FakeFiles({ "C:\\a.txt": { text: "one\ntwo\nthree\n" } });
    const doc = new FileDocument(files, "C:\\a.txt");
    await doc.load();
    const s = session("C:\\a.txt", doc.text());
    doc.attach(s);
    s.dispatch({ selection: { anchor: s.state.doc.line(3).from + 2 } });
    files.write("C:\\a.txt", "one\nTWO and more\nthree\n", { format: makeFormat({ oddBreaks: [[0, "crlf"]] }) });
    await doc.check();
    expect(doc.dirty).toBe(false);
    expect(s.status()).toMatchObject({ line: 3, column: 3 });
    expect(s.oddBreaks()).toEqual([[0, "crlf"]]);
    runUndo(s);
    doc.edited();
    expect(doc.text()).toBe("one\ntwo\nthree\n");
    expect(s.oddBreaks()).toEqual([]);
    expect(doc.dirty).toBe(true);
  });

  it("opens a large file plain and read-only", () => {
    const s = session("a.js", "x", { readOnly: "large" });
    expect(s).toMatchObject({ plain: true, language: "text" });
    expect(s.state.facet(EditorState.readOnly)).toBe(true);
  });
});

describe("a session whose file changes around it", () => {
  const colors = Object.fromEntries(
    ["background", "foreground", "cursor", "selection", "black", "red", "green", "yellow", "blue", "purple", "cyan",
      "white", "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightPurple", "brightCyan",
      "brightWhite"].map((name) => [name, name === "background" ? "#101010" : "#d0d0d0"]),
  ) as unknown as ColorScheme;
  const look = { scheme: colors, fontFamily: "Consolas", fontSize: 13, fontWeight: "normal" };

  it("turns read-only and back", () => {
    const s = session("a.js", "x");
    s.setReadOnly(true);
    expect(s.state.facet(EditorState.readOnly)).toBe(true);
    s.setReadOnly(false);
    expect(s.state.facet(EditorState.readOnly)).toBe(false);
  });

  it("takes the language of a new name, keeping text and history", async () => {
    const s = session("C:\\a.txt", "const a = 1;");
    s.dispatch({ changes: { from: 0, insert: "// " }, userEvent: "input.type" });
    s.setPath("C:\\a.ts");
    await s.ready;
    expect(s.language).toBe("ts");
    undo({ state: s.state, dispatch: (tr) => (s.state = tr.state) });
    expect(s.state.doc.toString()).toBe("const a = 1;");
  });

  it("says when the cursor or the scroll moved", () => {
    let moved = 0;
    const s = session("a.txt", "one\ntwo");
    s.onMoved = () => moved++;
    // jsdom lays nothing out.
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect();
    const host = document.body.appendChild(document.createElement("div"));
    const editor = createEditor(host, { look, onStatus() {}, onSave() {} });
    editor.show(s);
    moved = 0;
    s.view!.dispatch({ selection: { anchor: 4 } });
    s.view!.scrollDOM.dispatchEvent(new Event("scroll"));
    expect(moved).toBe(2);
    editor.show(null);
    expect(host.textContent).not.toContain("two");
    editor.destroy();
    host.remove();
  });
});

describe("a path in a very long line", () => {
  const n = 20_000;
  it.each([
    ["=a/", '"' + "=a/".repeat(n / 3) + ":"],
    ["(a/", '"' + "(a/".repeat(n / 3) + "}"],
    ["slashes", '"' + "/".repeat(n)],
    ["quotes", '"a'.repeat(n / 2) + '"'],
  ])("of %s is looked at in under 5 ms", (_, line) => {
    const times = Array.from({ length: 5 }, () => {
      const start = performance.now();
      pathAt(line);
      return performance.now() - start;
    }).sort((a, b) => a - b);
    console.log(`pathAt: ${times[2].toFixed(2)} ms`);
    expect(times[2]).toBeLessThan(5);
  });

  it("is still found at its end", () => {
    expect(pathAt(`"${"x ".repeat(500)}./lib/ut`)).toEqual({ folder: "./lib/", typed: 2 });
    expect(pathAt(`"${"a/".repeat(400)}ut`)).toBeNull();
  });
});

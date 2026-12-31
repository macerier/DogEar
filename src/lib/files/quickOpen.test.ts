import { get } from "svelte/store";
import { describe, expect, it } from "vitest";
import { FakeFiles } from "../testing/fakeFiles";
import type { Place } from "../state/quickPlaces";
import { createQuickOpen, parseQuery } from "./quickOpen";

const ROOT = "C:\\work\\app";
const at = (relative: string) => `${ROOT}\\${relative.replaceAll("/", "\\")}`;
const settle = () => new Promise((done) => setTimeout(done, 5));

const fake = () =>
  new FakeFiles({
    [at("src/lib/view.ts")]: "",
    [at("src/view/index.ts")]: "",
    [at("src/main.ts")]: "",
    [at("README.md")]: "",
  });

const names = (files: FakeFiles) => files.calls.map(([name]) => name);

describe("parseQuery", () => {
  it.each([
    ["view", "view", null, null],
    ["view.ts:42", "view.ts", 42, null],
    ["view.ts:42:7", "view.ts", 42, 7],
    ["view.ts:", "view.ts", null, null],
    [":12", "", 12, null],
    ["a:b", "a:b", null, null],
  ])("reads %s", (typed, query, line, column) => {
    expect(parseQuery(typed)).toEqual({ query, line, column });
  });
});

describe("quick open", () => {
  it("starts the list, then answers as the query is typed", async () => {
    const files = fake();
    const quick = createQuickOpen(files, ROOT, []);
    await quick.ready;
    expect(names(files)).toEqual(["quickOpenStart", "quickOpenQuery"]);
    expect(get(quick).items.map((item) => item.name)).toEqual(["index.ts", "main.ts", "README.md", "view.ts"]);
    await quick.setQuery("view");
    expect(get(quick).items[0]).toMatchObject({
      name: "view.ts",
      folder: "src/lib",
      nameMatches: [0, 1, 2, 3],
      folderMatches: [],
    });
    expect(get(quick).items[1]).toMatchObject({ name: "index.ts", folderMatches: [4, 5, 6, 7] });
  });

  it("puts the recently opened files first while nothing is typed", async () => {
    const quick = createQuickOpen(fake(), ROOT, [at("src/main.ts"), at("README.md")]);
    await quick.ready;
    expect(get(quick).items.map((item) => [item.name, item.recent])).toEqual([
      ["main.ts", true],
      ["README.md", true],
      ["index.ts", false],
      ["view.ts", false],
    ]);
  });

  it("drops a late answer", async () => {
    const files = fake();
    const real = files.quickOpenQuery.bind(files);
    let release = () => {};
    files.quickOpenQuery = async (query, limit) => {
      const found = await real(query, limit);
      if (query === "v") await new Promise<void>((done) => (release = done));
      return found;
    };
    const quick = createQuickOpen(files, ROOT, []);
    await quick.ready;
    const slow = quick.setQuery("v");
    await settle();
    await quick.setQuery("main");
    release();
    await slow;
    expect(get(quick).items.map((item) => item.name)).toEqual(["main.ts"]);
  });

  it("moves through the results and accepts the one for what was typed, with its line", async () => {
    const quick = createQuickOpen(fake(), ROOT, []);
    await quick.ready;
    quick.move(1);
    expect(get(quick).active).toBe(1);
    quick.move(-1);
    quick.move(-1);
    expect(get(quick).active).toBe(3);
    quick.move(10, false);
    expect(get(quick).active).toBe(3);
    quick.move(-10, false);
    expect(get(quick).active).toBe(0);
    void quick.setQuery("main:3:9");
    expect(await quick.accept()).toEqual({ path: at("src/main.ts"), line: 3, column: 9 });
  });

  it("has nothing to accept without a result", async () => {
    const quick = createQuickOpen(fake(), ROOT, []);
    await quick.setQuery("zzz");
    expect(await quick.accept()).toBeNull();
  });

  it("notes a list that was cut short", async () => {
    const files = fake();
    files.listLimit = 2;
    const quick = createQuickOpen(files, ROOT, []);
    await quick.ready;
    expect(get(quick)).toMatchObject({ truncated: true, count: 2 });
  });

  it("ends the list even when closed before it was made", async () => {
    const files = fake();
    const quick = createQuickOpen(files, ROOT, []);
    await quick.close();
    expect(names(files)).toEqual(["quickOpenStart", "quickOpenEnd"]);
    await quick.close();
    expect(names(files)).toHaveLength(2);
  });

  it("starts the next list only after the last one has ended", async () => {
    const files = fake();
    const first = createQuickOpen(files, ROOT, []);
    void first.close();
    const second = createQuickOpen(files, ROOT, []);
    await second.ready;
    expect(names(files)).toEqual(["quickOpenStart", "quickOpenEnd", "quickOpenStart", "quickOpenQuery"]);
  });

  it("says why there is no list", async () => {
    const files = fake();
    files.fail("quickOpenStart", "Access is denied.");
    const quick = createQuickOpen(files, ROOT, []);
    await quick.ready;
    expect(get(quick)).toMatchObject({ error: "Access is denied.", loading: false, items: [] });
    await quick.close();
  });
});

describe("closing while the list is made", () => {
  it("ends it at once, so that the next box does not wait", async () => {
    const files = fake();
    const start = files.quickOpenStart.bind(files);
    let held = true;
    files.quickOpenStart = (root) => (held ? ((held = false), new Promise(() => {})) : start(root));
    void createQuickOpen(files, ROOT, []).close();
    expect(names(files)).toEqual(["quickOpenEnd"]);
    const next = createQuickOpen(files, ROOT, []);
    await next.ready;
    expect(get(next).items).toHaveLength(4);
  });
});

describe("quick open with projects and tabs", () => {
  const place = (kind: Place["kind"], name: string, ...details: string[]): Place => ({
    kind,
    key: `${kind}:${name}`,
    name,
    details,
    projectId: name,
  });
  const places = [
    ...["view shop", "blog", "docs", "notes"].map((name) => place("project", name, `C:\\work\\${name}`)),
    place("tab", "view server", "view shop"),
    place("tab", "build", "view shop"),
  ];
  const keys = (quick: { places: Place[] }) => quick.places.map((p) => p.key);

  it("shows only the files with nothing typed", async () => {
    const quick = createQuickOpen(fake(), ROOT, [], places);
    await quick.ready;
    expect(get(quick).places).toEqual([]);
    expect(get(quick).items.length).toBe(4);
  });

  it("adds a short list under the files, and keeps the best file chosen", async () => {
    const quick = createQuickOpen(fake(), ROOT, [], places);
    await quick.setQuery("view");
    // "build" is of the project that matches, but not by its own name.
    expect(keys(get(quick))).toEqual(["project:view shop", "tab:view server"]);
    expect(get(quick).items[0].name).toBe("view.ts");
    expect(get(quick).active).toBe(0);
    expect(await quick.accept()).toEqual({ path: at("src/lib/view.ts"), line: null, column: null });
  });

  it("leaves out projects and tabs when a line is asked for", async () => {
    const quick = createQuickOpen(fake(), ROOT, [], places);
    await quick.setQuery("view:4");
    expect(get(quick).places).toEqual([]);
    await quick.setQuery("view");
    expect(get(quick).places.length).toBe(2);
  });

  it("reaches them by jumping or going round, and takes three of each", async () => {
    const many = Array.from({ length: 6 }, (_, i) => place("project", `view ${i}`));
    const quick = createQuickOpen(fake(), ROOT, [], [...many, ...places]);
    await quick.setQuery("view");
    const { items, places: found } = get(quick);
    expect(found.map((p) => p.kind)).toEqual(["project", "project", "project", "tab"]);
    quick.jump();
    expect(get(quick).active).toBe(items.length);
    expect(await quick.accept()).toMatchObject({ key: "project:view 0" });
    quick.jump();
    expect(get(quick).active).toBe(0);
    quick.move(-1);
    expect(get(quick).active).toBe(items.length + found.length - 1);
  });

  it("chooses a project when no file matches, and keeps what the user went to when the files arrive", async () => {
    const quick = createQuickOpen(fake(), ROOT, [], places);
    await quick.setQuery("blog");
    expect(await quick.accept()).toMatchObject({ key: "project:blog" });
    const typing = quick.setQuery("view");
    quick.setActive(get(quick).items.length + 1);
    await typing;
    expect(await quick.accept()).toMatchObject({ key: "tab:view server" });
  });

  it("follows the places as they change", async () => {
    const quick = createQuickOpen(fake(), ROOT, [], places);
    await quick.setQuery("blog");
    quick.setPlaces(places.filter((p) => p.name !== "blog"));
    expect(get(quick).places).toEqual([]);
    expect(await quick.accept()).toBeNull();
  });

  it("has only places without a folder, all of them at once", async () => {
    const files = fake();
    const quick = createQuickOpen(files, null, [], places);
    expect(get(quick).places.length).toBe(6);
    expect(get(quick).loading).toBe(false);
    await quick.setQuery("docs:3");
    expect(await quick.accept()).toMatchObject({ key: "project:docs" });
    await quick.close();
    expect(files.calls).toEqual([]);
  });
});

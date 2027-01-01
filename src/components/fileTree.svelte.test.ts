import { mount, tick, unmount } from "svelte";
import { get } from "svelte/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFileTree } from "../lib/files/tree";
import { FakeFiles } from "../lib/testing/fakeFiles";
import FileTree from "./FileTree.svelte";
import { menu } from "./menu";

const ROOT = "C:\\work\\app";
const settle = async () => {
  await new Promise((done) => setTimeout(done, 5));
  await tick();
};

let mounted: ReturnType<typeof mount> | null = null;
afterEach(() => {
  if (mounted) unmount(mounted);
  mounted = null;
  menu.set(null);
  document.body.innerHTML = "";
});

async function show(files: Record<string, string>, confirm = true) {
  const fake = new FakeFiles(files);
  const tree = createFileTree(fake);
  await tree.setRoot(ROOT);
  const props = {
    tree,
    onopen: vi.fn(),
    confirmDelete: vi.fn(() => confirm),
    copy: vi.fn(),
    onterminal: vi.fn(),
    onopendefault: vi.fn(),
    onrenamed: vi.fn(),
    ondeleted: vi.fn(),
  };
  mounted = mount(FileTree, { target: document.body, props });
  await settle();
  const view = document.querySelector<HTMLElement>("[role=tree]")!;
  const press = async (key: string, more: KeyboardEventInit = {}) => {
    view.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...more }));
    await settle();
  };
  const items = () => [...document.querySelectorAll<HTMLElement>("[role=treeitem]")];
  return { fake, tree, props, view, press, items };
}

const two = { [`${ROOT}\\src\\a.ts`]: "a", [`${ROOT}\\b.md`]: "b" };

describe("FileTree", () => {
  it("is an ARIA tree driven by the keyboard", async () => {
    const { press, items, props, view } = await show(two);
    await press("ArrowDown");
    expect(view.getAttribute("aria-activedescendant")).toBe(items()[0].id);
    await press("ArrowRight");
    expect(items().map((item) => item.getAttribute("aria-level"))).toEqual(["1", "2", "1"]);
    expect(items()[0].getAttribute("aria-expanded")).toBe("true");
    await press("ArrowRight");
    await press("Enter");
    expect(props.onopen).toHaveBeenCalledWith(`${ROOT}\\src\\a.ts`);
    await press("ArrowLeft");
    await press("ArrowLeft");
    expect(items()).toHaveLength(2);
  });

  it("asks before deleting", async () => {
    const no = await show(two, false);
    await no.press("End");
    await no.press("Delete");
    expect(no.props.confirmDelete).toHaveBeenCalledWith(`${ROOT}\\b.md`, "file");
    expect(no.fake.recycled).toEqual([]);
  });

  it("renames in place and tells the caller", async () => {
    const { press, props } = await show(two);
    await press("End");
    await press("F2");
    const input = document.querySelector("input")!;
    input.focus();
    input.value = "c.md";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await settle();
    expect(props.onrenamed).toHaveBeenCalledWith(`${ROOT}\\b.md`, `${ROOT}\\c.md`);
    expect(document.querySelector("input")).toBeNull();
    expect(document.activeElement?.getAttribute("role")).toBe("tree");
  });

  it("offers the file actions in the context menu", async () => {
    const { items, props } = await show(two);
    items()[1].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 5, clientY: 5 }));
    const offered = get(menu)!.items;
    expect(offered.map((item) => item.label)).toEqual([
      "Open",
      "New file…",
      "Rename…",
      "Delete",
      "Open in default app",
      "Reveal in Explorer",
      "Copy path",
      "Copy relative path",
      "Open terminal here",
    ]);
    offered.find((item) => item.label === "Open in default app")!.run!();
    expect(props.onopendefault).toHaveBeenCalledWith(`${ROOT}\\b.md`);
    offered.find((item) => item.label === "Copy relative path")!.run!();
    offered.find((item) => item.label === "Open terminal here")!.run!();
    expect(props.copy).toHaveBeenCalledWith("b.md");
    expect(props.onterminal).toHaveBeenCalledWith(ROOT);
  });

  it("draws only part of a large folder, the selected row always", async () => {
    const many = Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`${ROOT}\\f${1000 + i}.txt`, ""]));
    const { press, items, view } = await show(many);
    expect(items().length).toBeLessThan(80);
    await press("End");
    const selected = items().find((item) => item.getAttribute("aria-selected") === "true")!;
    expect(selected.getAttribute("aria-posinset")).toBe("5000");
    expect(view.getAttribute("aria-activedescendant")).toBe(selected.id);
    expect(items().length).toBeLessThan(80);
  });
});

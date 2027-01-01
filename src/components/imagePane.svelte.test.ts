import { undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { get } from "svelte/store";
import { flushSync, mount, unmount } from "svelte";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createWorkspace } from "../lib/files/workspace";
import { FakeFiles } from "../lib/testing/fakeFiles";
import { focusOf } from "../lib/state/keyboard";
import EditorPane from "./EditorPane.svelte";

const PNG = "C:\\work\\a.png";
const OTHER = "C:\\work\\b.png";
const SVG = "C:\\work\\c.svg";
const TXT = "C:\\work\\d.txt";
const tab = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const [A, B, C, D] = [1, 2, 3, 4].map(tab);
const DRAWING = '<svg xmlns="http://www.w3.org/2000/svg"><script>window.ran = true</script></svg>';
const picture = (text: string) => ({ text, image: "image/png" });

const scheme = Object.fromEntries(
  ["background", "foreground", "cursor", "selection", "red", "green", "yellow", "blue", "purple", "cyan",
    "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightPurple", "brightCyan"].map((name) => [
    name,
    name === "background" ? "#101010" : "#d0d0d0",
  ]),
) as never;

/** What is held under an object URL. jsdom has neither these nor the loading of an image. */
const held = new Map<string, Blob>();
const made: string[] = [];
const sizes = new WeakMap<HTMLImageElement, [number, number]>();
const proto = HTMLImageElement.prototype;
const originals = ["src", "naturalWidth", "naturalHeight"].map(
  (name) => [name, Object.getOwnPropertyDescriptor(proto, name)!] as const,
);
const read = (blob: Blob) =>
  new Promise<string>((done) => {
    const reader = new FileReader();
    reader.onload = () => done(reader.result as string);
    reader.readAsText(blob);
  });

beforeAll(() => {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  let next = 0;
  URL.createObjectURL = (blob) => {
    const url = `blob:${++next}`;
    held.set(url, blob as Blob);
    made.push(url);
    return url;
  };
  URL.revokeObjectURL = (url) => void held.delete(url);
  // A "picture" says its size in its bytes: "40x30". An SVG loads when it ends as one.
  Object.defineProperty(proto, "src", {
    configurable: true,
    get(this: HTMLImageElement) {
      return this.getAttribute("src") ?? "";
    },
    set(this: HTMLImageElement, url: string) {
      this.setAttribute("src", url);
      const blob = held.get(url);
      if (!blob) return;
      void read(blob).then((text) => {
        const size = /^(\d+)x(\d+)$/.exec(text);
        const svg = blob.type === "image/svg+xml" && text.endsWith("</svg>");
        if (!size && !svg) return this.onerror?.(new Event("error"));
        sizes.set(this, size ? [Number(size[1]), Number(size[2])] : [0, 0]);
        this.onload?.(new Event("load"));
      });
    },
  });
  for (const [name, at] of [["naturalWidth", 0], ["naturalHeight", 1]] as const) {
    Object.defineProperty(proto, name, {
      configurable: true,
      get(this: HTMLImageElement) {
        return sizes.get(this)?.[at] ?? 0;
      },
    });
  }
});
afterAll(() => {
  for (const [name, descriptor] of originals) Object.defineProperty(proto, name, descriptor);
});

let component: ReturnType<typeof mount> | undefined;
afterEach(async () => {
  if (component) await unmount(component);
  component = undefined;
  expect([...held.keys()]).toEqual([]);
  document.body.innerHTML = "";
  made.length = 0;
});

const img = () => document.querySelector<HTMLImageElement>(".picture img");
const surface = () => document.querySelector<HTMLElement>("[data-image]")!;
const says = () => document.body.textContent!.replace(/\s+/g, " ");
const button = (label: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent!.trim() === label)!;
const drawn = (url?: string) =>
  vi.waitFor(() => {
    expect(img()).not.toBeNull();
    if (url) expect(img()!.getAttribute("src")).toBe(url);
  }, 4000);

async function pane(tabId = A) {
  const files = new FakeFiles({
    [PNG]: picture("40x30"),
    [OTHER]: picture("10x10"),
    [SVG]: DRAWING,
    [TXT]: "plain\n",
  });
  await files.filesWatch("C:\\work", [PNG, OTHER, SVG, TXT], []);
  const workspace = createWorkspace(files);
  await workspace.start();
  for (const [id, path] of [[D, TXT], [C, SVG], [B, OTHER], [A, PNG]]) workspace.open(path, { tabId: id });
  const openDefault = vi.fn();
  const props = $state({
    workspace,
    tabId,
    shown: true,
    openDefault,
    look: { scheme, fontFamily: "Consolas", fontSize: 13, fontWeight: "normal" },
  });
  component = mount(EditorPane, { target: document.body, props });
  const show = (id: string) => {
    props.tabId = id;
    flushSync();
  };
  return { files, workspace, props, show, openDefault };
}

describe("a picture", () => {
  it("is drawn with its size, its bytes, its zoom and the two buttons", async () => {
    const { files, openDefault } = await pane();
    await drawn();
    expect(says()).toContain("40 × 30 px");
    expect(says()).toContain("5 B");
    expect(says()).toContain("100%");
    expect(held.get(img()!.getAttribute("src")!)!.type).toBe("image/png");
    button("Open in default app").click();
    button("Reveal in Explorer").click();
    expect(openDefault).toHaveBeenCalledWith(PNG);
    expect(files.revealed).toEqual([PNG]);
  });

  it("takes the keyboard, and is where the shortcuts of an editor work", async () => {
    await pane();
    await drawn();
    (component as unknown as { focus(): void }).focus();
    expect(document.activeElement).toBe(surface());
    expect(focusOf(surface())).toBe("editor");
    expect(surface().getAttribute("aria-label")).toBe("Image a.png");
  });

  it("zooms with keys and Ctrl+wheel, keeps the wheel to itself and remembers it for the tab", async () => {
    const { show, workspace } = await pane();
    await drawn();
    const outside = vi.fn();
    document.body.addEventListener("wheel", outside);
    const wheel = new WheelEvent("wheel", { ctrlKey: true, deltaY: -100, bubbles: true, cancelable: true });
    surface().dispatchEvent(wheel);
    expect(wheel.defaultPrevented).toBe(true);
    expect(outside).not.toHaveBeenCalled();
    expect(img()!.style.width).toBe("50px");
    surface().dispatchEvent(new KeyboardEvent("keydown", { key: "+", bubbles: true }));
    expect(img()!.style.width).toBe("62.5px");
    show(B);
    await vi.waitFor(() => expect(says()).toContain("10 × 10 px"));
    expect(img()!.style.width).toBe("10px");
    show(A);
    await vi.waitFor(() => expect(img()?.style.width).toBe("62.5px"));
    expect(workspace.document(A)!.pictureLook.zoom).toBeCloseTo(1.5625);
    // Enter goes back to fitted, and a held one does nothing.
    surface().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(workspace.document(A)!.pictureLook.zoom).toBeNull();
    surface().dispatchEvent(new KeyboardEvent("keydown", { key: " ", repeat: true, bubbles: true }));
    expect(workspace.document(A)!.pictureLook.zoom).toBeNull();
    surface().click();
    expect(workspace.document(A)!.pictureLook.zoom).toBe(1);
  });

  it("is never dirty and has nothing to save", async () => {
    const { workspace, files } = await pane();
    await drawn();
    expect(await workspace.save(A)).toBe("unavailable");
    expect(workspace.document(A)!.draft()).toBeNull();
    expect(workspace.dirtyFiles()).toEqual([]);
    expect(files.calls.some(([name]) => name === "fileSave" || name === "draftSave")).toBe(false);
  });

  it("lets the old bytes go for a new version, another tab, off screen and a closed tab", async () => {
    const { files, workspace, props, show } = await pane();
    await drawn();
    const first = img()!.getAttribute("src")!;
    files.write(PNG, "80x60");
    await vi.waitFor(() => expect(says()).toContain("80 × 60 px"));
    expect(held.has(first)).toBe(false);
    expect(held.size).toBe(1);
    show(B);
    await vi.waitFor(() => expect(says()).toContain("10 × 10 px"));
    expect(held.size).toBe(1);
    show(D);
    expect(held.size).toBe(0);
    show(A);
    await drawn();
    props.shown = false;
    flushSync();
    expect(held.size).toBe(0);
    expect(img()).toBeNull();
    props.shown = true;
    flushSync();
    await drawn();
    await workspace.close(A);
    flushSync();
    expect(held.size).toBe(0);
  });

  it("keeps the old picture while the file is half written, and follows the next change", async () => {
    const { files } = await pane();
    await drawn();
    const first = img()!.getAttribute("src")!;
    files.write(PNG, "half");
    await vi.waitFor(() => expect(made.length).toBe(2));
    expect(img()!.getAttribute("src")).toBe(first);
    files.write(PNG, "50x20");
    await vi.waitFor(() => expect(says()).toContain("50 × 20 px"));
    expect(says()).not.toContain("cannot be shown");
    expect(held.size).toBe(1);
  });

  it("says that it cannot be shown once it stays broken, and draws it when it is whole", async () => {
    const { files, openDefault } = await pane();
    await drawn();
    files.write(PNG, "broken");
    await vi.waitFor(() => expect(says()).toContain("its data could not be read"), 4000);
    expect(held.size).toBe(0);
    button("Open in default app").click();
    expect(openDefault).toHaveBeenCalledWith(PNG);
    files.write(PNG, "7x7");
    await vi.waitFor(() => expect(says()).toContain("7 × 7 px"));
    expect(says()).not.toContain("cannot be shown");
  });

  it("is not decoded when it has too many pixels", async () => {
    const { files } = await pane();
    await drawn();
    files.write(PNG, "20000x20000");
    await vi.waitFor(() => expect(says()).toContain("too many pixels to show (20000 × 20000)"));
    expect(img()).toBeNull();
    expect(held.size).toBe(0);
  });

  it("follows a file that turns into a text and back, without a screen between for an empty one", async () => {
    const { files, workspace } = await pane();
    await drawn();
    (component as unknown as { focus(): void }).focus();
    files.write(PNG, "", { image: null });
    await new Promise((done) => setTimeout(done, 20));
    expect(workspace.document(A)!.status).toBe("image");
    files.write(PNG, "now a text", { image: null });
    await vi.waitFor(() => expect(workspace.document(A)!.status).toBe("text"));
    await vi.waitFor(() => expect(document.querySelector(".cm-content")?.textContent).toBe("now a text"), 5000);
    expect(held.size).toBe(0);
    await vi.waitFor(() => expect(document.activeElement!.closest(".cm-editor")).not.toBeNull());
    files.write(PNG, "3x3", { image: "image/png" });
    await vi.waitFor(() => expect(says()).toContain("3 × 3 px"));
    await vi.waitFor(() => expect(document.activeElement).toBe(surface()));
  });

  it.each([
    ["a binary file", { binary: true }],
    ["a file that is too large", { size: 60 * 1024 * 1024 }],
  ])("has both buttons on the screen of %s", async (_, extra) => {
    const { files, openDefault } = await pane(D);
    files.write(TXT, "x", extra);
    await vi.waitFor(() => expect(button("Open in default app")).toBeDefined());
    button("Open in default app").click();
    expect(openDefault).toHaveBeenCalledWith(TXT);
    expect(button("Reveal in Explorer")).toBeDefined();
  });
});

describe("a picture that comes back", () => {
  it("takes the keyboard again only if it has not gone elsewhere", async () => {
    const { files, props } = await pane(A);
    const gone = async () => {
      files.remove(PNG);
      await vi.waitFor(() => expect(says()).toContain("This file does not exist."), 4000);
    };
    const back = async () => {
      files.write(PNG, "40x30", { image: "image/png" });
      await drawn();
    };
    await drawn();
    surface().focus();
    await gone();
    await back();
    await vi.waitFor(() => expect(document.activeElement).toBe(surface()));
    await gone();
    const field = document.body.appendChild(document.createElement("input"));
    field.focus();
    await back();
    flushSync();
    expect(document.activeElement).toBe(field);
    expect(props.tabId).toBe(A);
  });

  it("is not shown from a file the element draws and no bitmap can be made of", async () => {
    const half = vi.fn().mockRejectedValue(new Error("The source image could not be decoded."));
    window.createImageBitmap = half;
    try {
      await pane(A);
      await vi.waitFor(() => expect(says()).toContain("its data could not be read"), 4000);
      expect(img()).toBeNull();
      expect(half).toHaveBeenCalled();
    } finally {
      delete (window as Partial<Window>).createImageBitmap;
    }
  });

  it("is not opened by the second click of a double click", async () => {
    const { files, openDefault } = await pane(A);
    files.remove(PNG);
    files.write(PNG, "BM", { image: null, binary: true } as never);
    await vi.waitFor(() => expect(button("Open in default app")).toBeDefined(), 4000);
    const click = (detail: number) =>
      button("Open in default app").dispatchEvent(new MouseEvent("click", { bubbles: true, detail }));
    click(2);
    expect(openDefault).not.toHaveBeenCalled();
    click(1);
    expect(openDefault).toHaveBeenCalledTimes(1);
  });
});

describe("the preview of an SVG", () => {
  const view = () => EditorView.findFromDOM(document.querySelector<HTMLElement>(".cm-editor")!)!;

  async function source() {
    const made = await pane(C);
    await vi.waitFor(() => expect(view().state.doc.toString()).toContain("svg"), 5000);
    return made;
  }

  it("draws the unsaved text as an inert picture and keeps the editor as it was", async () => {
    const { workspace } = await source();
    view().dispatch({ changes: { from: 0, insert: "<!--a-->" }, selection: { anchor: 8 } });
    const toggle = button("Preview");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    toggle.click();
    await drawn();
    const blob = held.get(img()!.getAttribute("src")!)!;
    expect(blob.type).toBe("image/svg+xml");
    expect(await read(blob)).toBe(`<!--a-->${DRAWING}`);
    // Only ever as the source of an image.
    expect(document.querySelector(".pane svg, .pane script")).toBeNull();
    expect(button("Preview").getAttribute("aria-pressed")).toBe("true");
    await vi.waitFor(() => expect(document.activeElement).toBe(surface()));
    button("Preview").click();
    await vi.waitFor(() => expect(document.activeElement!.closest(".cm-editor")).not.toBeNull());
    expect(held.size).toBe(0);
    expect(view().state.selection.main.head).toBe(8);
    undo(view());
    expect(get(workspace.state).files[C].dirty).toBe(false);
  });

  it("is remembered for the tab, follows a reload and says when the drawing is broken", async () => {
    const { files, show } = await source();
    button("Preview").click();
    await drawn();
    const first = img()!.getAttribute("src")!;
    show(D);
    expect(held.size).toBe(0);
    show(C);
    await drawn();
    files.write(SVG, "<svg><broken");
    await vi.waitFor(() => expect(says()).toContain("This SVG cannot be drawn."), 4000);
    expect(held.size).toBe(0);
    files.write(SVG, "<svg></svg>");
    await drawn();
    expect(img()!.getAttribute("src")).not.toBe(first);
    button("Preview").click();
    await vi.waitFor(() => expect(view().state.doc.toString()).toBe("<svg></svg>"));
  });

  it("is not offered for another text", async () => {
    await pane(D);
    await vi.waitFor(() => expect(document.querySelector("footer")).not.toBeNull());
    expect(button("Preview")).toBeUndefined();
  });
});

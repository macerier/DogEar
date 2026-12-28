import { currentCompletions, startCompletion } from "@codemirror/autocomplete";
import { undo } from "@codemirror/commands";
import { EditorView, runScopeHandlers } from "@codemirror/view";
import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createWorkspace } from "../lib/files/workspace";
import { FakeFiles } from "../lib/testing/fakeFiles";
import type { EditorSession } from "../lib/editor";
import EditorPane from "./EditorPane.svelte";

const A = "C:\\work\\a.js";
const B = "C:\\work\\b.txt";
const TAB_A = "00000000-0000-4000-8000-00000000000a";
const TAB_B = "00000000-0000-4000-8000-00000000000b";
const scheme = Object.fromEntries(
  ["background", "foreground", "cursor", "selection", "red", "green", "yellow", "blue", "purple", "cyan",
    "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightPurple", "brightCyan"].map((name) => [
    name,
    name === "background" ? "#101010" : "#d0d0d0",
  ]),
) as never;

let component: ReturnType<typeof mount> | undefined;

beforeAll(() => {
  // jsdom lays nothing out.
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
});
afterEach(() => {
  if (component) void unmount(component);
  document.body.innerHTML = "";
});

async function pane() {
  const files = new FakeFiles({ [A]: "const alphabet = 1;\n", [B]: "plain\n" });
  const workspace = createWorkspace(files);
  workspace.open(B, { tabId: TAB_B });
  workspace.open(A, { tabId: TAB_A });
  const props = $state({
    workspace,
    tabId: TAB_A,
    look: { scheme, fontFamily: "Consolas", fontSize: 13, fontWeight: "normal" },
  });
  component = mount(EditorPane, { target: document.body, props });
  const view = () => EditorView.findFromDOM(document.querySelector<HTMLElement>(".cm-editor")!)!;
  await vi.waitFor(() => expect(view().state.doc.toString()).toContain("alphabet"), { timeout: 5000 });
  await (workspace.document(TAB_A)!.buffer as EditorSession).ready;
  const press = (key: string, extra: KeyboardEventInit = {}) =>
    runScopeHandlers(view(), new KeyboardEvent("keydown", { key, ...extra }), "editor");
  const type = (text: string) => {
    const at = view().state.selection.main.head;
    view().dispatch({ changes: { from: at, insert: text }, selection: { anchor: at + text.length }, userEvent: "input.type" });
  };
  const show = async (tabId: string, contains: string) => {
    props.tabId = tabId;
    flushSync();
    await vi.waitFor(() => expect(view().state.doc.toString()).toContain(contains));
  };
  const resize = (fontSize: number) => {
    props.look = { ...props.look, fontSize };
    flushSync();
  };
  return { files, workspace, view, press, type, show, resize };
}

describe("EditorPane", () => {
  it("keeps text, cursor and history of each file across tabs", async () => {
    const { workspace, view, type, show } = await pane();
    type("// ");
    await show(TAB_B, "plain");
    expect(workspace.viewState(TAB_A)).toMatchObject({ line: 1, column: 4 });
    await show(TAB_A, "alphabet");
    expect(view().state.doc.toString()).toBe("// const alphabet = 1;\n");
    expect(view().state.selection.main.head).toBe(3);
    undo(view());
    expect(workspace.document(TAB_A)!.dirty).toBe(false);
  });

  it("applies another font to open files without losing their state", async () => {
    const { view, type, show, resize } = await pane();
    const css = () => [...document.querySelectorAll("style")].map((s) => s.textContent).join() +
      document.adoptedStyleSheets?.flatMap((s) => [...s.cssRules].map((r) => r.cssText)).join();
    type("// ");
    await show(TAB_B, "plain");
    resize(21);
    expect(css()).toContain("21px");
    await show(TAB_A, "alphabet");
    expect(view().state.doc.toString()).toBe("// const alphabet = 1;\n");
    expect(view().state.selection.main.head).toBe(3);
  });

  it("saves with Ctrl+S and shows the place of the cursor", async () => {
    const { files, type, press } = await pane();
    type("// ");
    expect(press("s", { ctrlKey: true })).toBe(true);
    await vi.waitFor(() => expect(files.text(A)).toBe("// const alphabet = 1;\n"));
    flushSync();
    expect(document.querySelector("footer")!.textContent).toContain("Ln 1, Col 4");
    expect(document.querySelector("footer")!.textContent).toContain("JavaScript");
  });

  it("opens find, replace and go to line, and toggles wrap, from the keyboard", async () => {
    const { press } = await pane();
    expect(press("h", { ctrlKey: true })).toBe(true);
    expect(document.activeElement?.getAttribute("name")).toBe("replace");
    expect(press("g", { ctrlKey: true })).toBe(true);
    expect(document.querySelector(".cm-dialog, .cm-gotoLine")).not.toBeNull();
    expect(press("z", { altKey: true })).toBe(true);
    flushSync();
    expect(document.querySelector("footer")!.textContent).toContain("Wrap: on");
  });

  it("adds cursors with Ctrl+Alt+Down and comments with Ctrl+/", async () => {
    const { view, press } = await pane();
    press("ArrowDown", { ctrlKey: true, altKey: true });
    expect(view().state.selection.ranges).toHaveLength(2);
    view().dispatch({ selection: { anchor: 0 } });
    press("/", { ctrlKey: true });
    expect(view().state.doc.line(1).text).toBe("// const alphabet = 1;");
  });

  it("completes while typing and takes the word with Enter", async () => {
    const { view, type, press } = await pane();
    view().focus();
    view().dispatch({ selection: { anchor: view().state.doc.length } });
    type("alp");
    startCompletion(view());
    await vi.waitFor(() => expect(currentCompletions(view().state).map((c) => c.label)).toContain("alphabet"));
    // Accepting is not allowed in the first moment.
    await new Promise((done) => setTimeout(done, 120));
    press("Enter");
    expect(view().state.doc.line(2).text).toBe("alphabet");
  });

  it("shows the conflict bar and reloads from it", async () => {
    const { files, workspace, view, type } = await pane();
    type("// ");
    files.write(A, "other\n");
    await workspace.document(TAB_A)!.check();
    flushSync();
    const button = [...document.querySelectorAll("button")].find((b) => b.textContent === "Reload from disk")!;
    button.click();
    await vi.waitFor(() => expect(view().state.doc.toString()).toBe("other\n"));
    flushSync();
    expect(document.querySelector("[role=alert]")).toBeNull();
  });
});

describe("EditorPane over a file that changes", () => {
  const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === label);
  const bars = () => [...document.querySelectorAll(".bar")].map((bar) => bar.textContent!.trim()).join(" | ");

  it("locks the editor and offers the text when the file is made read-only", async () => {
    const { files, workspace, view, type } = await pane();
    const copied: string[] = [];
    navigator.clipboard ?? Object.defineProperty(navigator, "clipboard", { value: {}, configurable: true });
    navigator.clipboard.writeText = async (text) => void copied.push(text);
    type("// ");
    files.write(A, "const alphabet = 1;\n", { locked: true });
    expect(await workspace.save(TAB_A)).toBe("failed");
    flushSync();
    expect(view().state.readOnly).toBe(true);
    expect(bars()).toContain("read-only");
    expect(document.querySelectorAll(".bar")).toHaveLength(1);
    button("Copy text")!.click();
    expect(copied).toEqual(["// const alphabet = 1;\n"]);
    files.write(A, "const alphabet = 1;\n", { locked: false });
    await workspace.document(TAB_A)!.check();
    flushSync();
    expect(view().state.readOnly).toBe(false);
  });

  it("follows a rename", async () => {
    const { files, workspace, view } = await pane();
    files.rename(A, "C:\\work\\a.py");
    workspace.renamed(A, "C:\\work\\a.py");
    await vi.waitFor(() => expect(document.querySelector("footer")!.textContent).toContain("Python"));
    expect(view().state.doc.toString()).toContain("alphabet");
  });

  it("offers to keep the text of a conflict whose file is then deleted", async () => {
    const { files, workspace, type } = await pane();
    type("// ");
    files.write(A, "other\n");
    await workspace.document(TAB_A)!.check();
    files.remove(A);
    await workspace.document(TAB_A)!.check();
    flushSync();
    expect(button("Reload from disk")).toBeUndefined();
    button("Keep mine")!.click();
    flushSync();
    button("Save to create it again")!.click();
    await vi.waitFor(() => expect(files.text(A)).toBe("// const alphabet = 1;\n"));
  });
});

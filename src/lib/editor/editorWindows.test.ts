// An editor, or only its text, in another document.
import { undo } from "@codemirror/commands";
import { EditorSelection } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeScheme } from "../testing/fakeBackend";
import { createEditor, createSession } from "./setup";

const look = { scheme: makeScheme("DogEar"), fontFamily: "monospace", fontSize: 14, fontWeight: "normal" as const };
const text = Array.from({ length: 400 }, (_, i) => `line ${i + 1}`).join("\n");
const frame = () => new Promise((r) => setTimeout(r, 60));
const session = () =>
  createSession({ path: "a.txt", text, oddBreaks: [], readOnly: null, root: () => null, dirList: async () => [] });

let page: Document;
let host: HTMLElement;
beforeEach(() => {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  host = document.body.appendChild(document.createElement("div"));
  page = document.body.appendChild(document.createElement("iframe")).contentDocument!;
  // As browsers do: what leaves the page is at the top when it is back.
  const scrolls = new WeakMap<Element, { top: number; page: Document }>();
  vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(function (this: Element) {
    const kept = scrolls.get(this);
    return this.isConnected && kept?.page === this.ownerDocument ? kept.top : 0;
  });
  vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(function (this: Element, top: number) {
    scrolls.set(this, { top, page: this.ownerDocument });
  });
});
afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

function open(parent: HTMLElement) {
  const editor = createEditor(parent, { look, onStatus() {}, onSave() {} });
  const view = () => EditorView.findFromDOM(parent.ownerDocument.querySelector<HTMLElement>(".cm-editor")!)!;
  return { editor, view };
}
async function scroll(view: EditorView, top: number) {
  view.scrollDOM.scrollTop = top;
  view.scrollDOM.dispatchEvent(new Event("scroll"));
  await frame();
}

describe("an editor that goes to another document", () => {
  it("keeps its text, undo, cursor and scroll in the editor made there", async () => {
    const here = open(host);
    const file = session();
    here.editor.show(file);
    await frame();
    const old = here.view();
    old.dispatch({ changes: { from: 0, insert: "new " }, selection: EditorSelection.cursor(9), userEvent: "input" });
    await scroll(old, 2500);
    const before = file.viewState();
    expect(before.topLine).toBeGreaterThan(50);

    const there = open(page.body);
    there.editor.show(file);
    // The first one goes with its window.
    here.editor.destroy();
    const one = there.view();
    expect([one.root, one.dom.ownerDocument]).toEqual([page, page]);
    // As far as jsdom goes, which scrolls nothing by itself.
    expect(file.viewState()).toEqual(before);
    await frame();
    expect(one.state.selection.main.head).toBe(9);
    expect(page.querySelector("style") !== null || page.adoptedStyleSheets?.length > 0).toBe(true);
    undo(one);
    expect(file.content().toString().startsWith("line 1\n")).toBe(true);
    there.editor.destroy();
  });

  it("gives its file to the editor of the other one, and hears no more of it", async () => {
    const [here, there] = [open(host), open(page.body)];
    const file = session();
    here.editor.show(file);
    await frame();
    const old = here.view();
    await scroll(old, 2500);
    const { topLine } = file.viewState();
    there.editor.show(file);
    expect(old.state.doc.length).toBe(0);
    // The component of the first one goes only after that.
    here.editor.destroy();
    expect(file.viewState().topLine).toBe(topLine);
    await frame();
    there.view().dispatch({ changes: { from: 0, insert: "x" } });
    file.toggleWrap();
    expect(file.content().toString().startsWith("xline 1")).toBe(true);
    expect(there.view().contentDOM.classList.contains("cm-lineWrapping")).toBe(true);
    there.editor.destroy();
  });
});

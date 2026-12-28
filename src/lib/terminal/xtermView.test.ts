import { Terminal, type ILink, type ILinkProvider } from "@xterm/xterm";
import { describe, expect, it, vi } from "vitest";
import { makeScheme, makeSettings } from "../testing/fakeBackend";
import { createXtermView } from "./xtermView";

vi.hoisted(() => (HTMLCanvasElement.prototype.getContext = () => null));

describe("createXtermView", () => {
  it("makes links of the paths that exist, opened by Ctrl+click only", async () => {
    const register = vi.spyOn(Terminal.prototype, "registerLinkProvider");
    const openPath = vi.fn();
    const view = createXtermView(
      { data: () => {}, resize: () => {}, paste: () => {} },
      { cols: 80, rows: 24 },
      {
        host: document.body,
        settings: makeSettings(),
        windowsBuild: 26100,
        schemes: [makeScheme("DogEar", "#101014", "#d6d7db")],
        claudeTab: () => false,
        openUrl: () => {},
        copy: () => {},
        pasteClipboard: () => {},
        zoom: () => {},
        resolvePaths: async (asked) => asked.map((path) => ({ path: `C:\\app\\${path}`, kind: "file" })),
        openPath,
      },
    );
    await new Promise<void>((done) => view.write("see src/a.ts:12", done));
    // The one of the URLs comes first and wins where both would take the text.
    const paths: ILinkProvider = register.mock.calls.at(-1)![0];
    const links = await new Promise<ILink[] | undefined>((done) => paths.provideLinks(1, done));
    links![0].activate(new MouseEvent("mouseup", { button: 0 }), "");
    expect(openPath).not.toHaveBeenCalled();
    links![0].activate(new MouseEvent("mouseup", { button: 0, ctrlKey: true }), "");
    expect(openPath).toHaveBeenCalledWith({ path: "C:\\app\\src/a.ts", kind: "file", line: 12, column: null });
    expect(register.mock.calls.length).toBeGreaterThan(1);
    view.dispose();
  });
});

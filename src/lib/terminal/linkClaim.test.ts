// What the program is sent when a link is clicked while it has the mouse.
import { Terminal } from "@xterm/xterm";
import { afterAll, describe, expect, it, vi } from "vitest";
import { makeScheme, makeSettings } from "../testing/fakeBackend";
import { createXtermView } from "./xtermView";

vi.hoisted(() => {
  HTMLCanvasElement.prototype.getContext = () => null;
  window.matchMedia ??= () => ({ matches: false, addEventListener() {}, addListener() {}, removeListener() {} }) as never;
});

/** The page has no layout: a cell is ten by twenty pixels. */
const cell = (e: MouseEvent) => ({ col: Math.floor(e.clientX / 10), row: Math.floor(e.clientY / 20) });

const openUrl = vi.fn();
const openPath = vi.fn();
let sent = "";
let terminal: Terminal;
const open = Terminal.prototype.open;
vi.spyOn(Terminal.prototype, "open").mockImplementation(function (this: Terminal, parent) {
  terminal = this;
  open.call(this, parent);
  const mouse = (this as never as { _core: { _mouseService: Record<string, unknown> } })._core._mouseService;
  mouse.getCoords = (e: MouseEvent) => [cell(e).col + 1, cell(e).row + 1];
  mouse.getMouseReportCoords = (e: MouseEvent) => ({ ...cell(e), x: e.clientX, y: e.clientY });
});

const view = createXtermView(
  {
    data: (data) => (sent += typeof data === "string" ? data : String.fromCharCode(...data)),
    resize: () => {},
    paste: () => {},
  },
  { cols: 80, rows: 24 },
  {
    host: document.body,
    settings: makeSettings(),
    windowsBuild: 26100,
    schemes: [makeScheme("DogEar", "#101014", "#d6d7db")],
    claudeTab: () => true,
    openUrl,
    copy: () => {},
    pasteClipboard: () => {},
    zoom: () => {},
    resolvePaths: async (asked) =>
      asked.map((path) => (path === "src/a.ts" ? { path: "C:\\app\\src\\a.ts", kind: "file" } : null)),
    openPath,
  },
);
afterAll(() => view.dispose());

const osc8 = (url: string, text: string) => `\x1b]8;;${url}\x1b\\${text}\x1b]8;;\x1b\\`;
const settle = () => new Promise((done) => setTimeout(done, 30));

async function click(row: number, init: MouseEventInit) {
  const target = document.querySelector(".xterm-screen")!;
  const at = { bubbles: true, clientX: 35, clientY: row * 20 + 5, ...init };
  target.dispatchEvent(new MouseEvent("mousemove", { ...at, button: 0 }));
  await settle();
  sent = "";
  openUrl.mockClear();
  openPath.mockClear();
  target.dispatchEvent(new MouseEvent("mousedown", { ...at, buttons: 1 }));
  target.dispatchEvent(new MouseEvent("mouseup", at));
  return sent;
}

/** SGR press and release at column 4 of a row, with the modifiers of the report. */
const report = (row: number, code = 0) => `\x1b[<${code};4;${row + 1}M\x1b[<${code};4;${row + 1}m`;

describe("a click on a link while the program has the mouse", () => {
  const rows = [
    "http://example.com/plain",
    osc8("https://example.com/osc", "OSC-WEB"),
    "src/a.ts:12",
    osc8("file:///C:/x.exe", "OSC-FILE"),
    "no link here",
  ];

  it("is DogEar's alone with Ctrl on a link it opens, and the program's otherwise", async () => {
    view.show();
    await new Promise<void>((done) => view.write(`\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h${rows.join("\r\n")}`, done));
    expect(terminal.modes.mouseTrackingMode).toBe("any");

    for (const row of [0, 1, 2]) {
      expect(await click(row, { ctrlKey: true }), `Ctrl on row ${row}`).toBe("");
      expect(openUrl.mock.calls.length + openPath.mock.calls.length, `row ${row}`).toBe(1);
      // A plain click is the program's.
      expect(await click(row, {})).toBe(report(row));
      expect(openUrl.mock.calls.length + openPath.mock.calls.length).toBe(0);
    }
    // Links DogEar does not open, and no link at all.
    for (const row of [3, 4]) {
      expect(await click(row, { ctrlKey: true }), `Ctrl on row ${row}`).toBe(report(row, 16));
      expect(openUrl.mock.calls.length + openPath.mock.calls.length).toBe(0);
    }
    // Other buttons on a link.
    expect(await click(0, { ctrlKey: true, button: 1 })).toBe(report(0, 17));
  });
});

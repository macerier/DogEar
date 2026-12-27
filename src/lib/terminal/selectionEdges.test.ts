// Where a selection lies in its lines, read from a real xterm buffer.
import { Terminal } from "@xterm/xterm";
import { describe, expect, it, vi } from "vitest";
import { selectionEdges } from "./selection";

// jsdom has no canvas and says so loudly; xterm only probes it.
vi.hoisted(() => (HTMLCanvasElement.prototype.getContext = () => null));

describe("selectionEdges", () => {
  const terminal = new Terminal({ cols: 20, rows: 10 });
  // Row 0 as Claude indents it, by moving the cursor; rows 1 and 2 are one wrapped line.
  const screen = `\x1b[2C! git status\r\n${"x".repeat(25)} end\r\n* text   `;
  const ready = new Promise<void>((done) => terminal.write(screen, done));
  const edges = async (from: [number, number], to: [number, number]) => {
    await ready;
    const range = { start: { x: from[0], y: from[1] }, end: { x: to[0], y: to[1] } };
    return selectionEdges(terminal.buffer.active, range, terminal.cols);
  };

  it("does not take the margin for text", async () => {
    expect(await edges([0, 0], [14, 0])).toEqual({ column: 0, textBefore: false, textAfter: false });
    expect(await edges([2, 0], [14, 0])).toEqual({ column: 2, textBefore: false, textAfter: false });
  });

  it("sees the text on both sides", async () => {
    expect(await edges([4, 0], [7, 0])).toEqual({ column: 4, textBefore: true, textAfter: true });
    expect(await edges([2, 3], [9, 3])).toEqual({ column: 2, textBefore: true, textAfter: false });
  });

  it("follows a wrapped line", async () => {
    expect(await edges([0, 1], [20, 1])).toEqual({ column: 0, textBefore: false, textAfter: true });
    expect(await edges([3, 2], [9, 2])).toEqual({ column: 23, textBefore: true, textAfter: false });
  });
});

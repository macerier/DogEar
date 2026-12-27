// @vitest-environment jsdom
import { Terminal } from "@xterm/xterm";
import { describe, expect, it } from "vitest";
import { inert, joinRows, markCleared, restored, serializeRow, sessionDate } from "./history";

function terminal(cols = 20, rows = 6) {
  return new Terminal({ cols, rows, allowProposedApi: true, scrollback: 100 });
}
const write = (t: Terminal, data: string) => new Promise<void>((done) => t.write(data, done));

function saved(t: Terminal, max?: number): string {
  const buffer = t.buffer.normal;
  const cell = buffer.getNullCell();
  return joinRows(
    Array.from({ length: buffer.length }, (_, y) => serializeRow(buffer, y, t.cols, cell)),
    max,
  );
}

/** What a terminal shows: each row's text and, per cell, its look. */
function shown(t: Terminal) {
  const buffer = t.buffer.normal;
  return Array.from({ length: buffer.length }, (_, y) => {
    const line = buffer.getLine(y)!;
    const cells = Array.from({ length: t.cols }, (_, x) => {
      const c = line.getCell(x)!;
      return [c.getChars() || " ", c.getFgColorMode(), c.getFgColor(), c.getBgColorMode(), c.getBgColor(),
        c.isBold(), c.isItalic(), c.isUnderline(), c.isInverse()].join();
    });
    return cells.join(";");
  }).join("\n");
}
const textOf = (t: Terminal) =>
  Array.from({ length: t.buffer.normal.length }, (_, y) => t.buffer.normal.getLine(y)!.translateToString(true))
    .join("\n")
    .trimEnd();

async function replay(text: string, cols = 20, rows = 6) {
  const t = terminal(cols, rows);
  await write(t, text);
  return t;
}

describe("serialized history", () => {
  it("keeps text, colours and styles", async () => {
    const t = terminal();
    await write(t, "plain \x1b[31mred\x1b[0m \x1b[1;92;44mbright\x1b[0m\r\n\x1b[38;5;200mpalette\x1b[38;2;1;2;3mrgb\x1b[0m\r\n");
    await write(t, "\x1b[3;4;7mstyled\x1b[0m\r\n\x1b[42m bar \x1b[0m\r\nlast");
    expect(shown(await replay(saved(t)))).toBe(shown(t));
  });

  it("keeps a row longer than the parts it is put together from", async () => {
    const t = terminal(600, 2);
    const cells = Array.from({ length: 600 }, (_, i) => `\x1b[38;2;200;100;${i % 256};48;2;1;2;3m${i % 10}`);
    await write(t, cells.join(""));
    const text = saved(t);
    expect(text.length).toBeGreaterThan(16_384);
    expect(shown(await replay(text, 600, 2))).toBe(shown(t));
  });

  it("holds nothing but text, colours and line breaks, whatever was written", async () => {
    const t = terminal(40);
    await write(t, "\x1b]0;title\x07\x1b[?2004h\x1b[?1000h\x1b[6n\x1b[c\x1b]8;;https://example.com\x07link\x1b]8;;\x07\x1b[5;5Hx\x1b[?25l");
    const text = saved(t);
    expect(text.replace(/\x1b\[[0-9;]*m|\x1b\[K|\r\n/g, "")).not.toMatch(/[\x00-\x1f]/);
    expect(text).toContain("link");
    expect(text).not.toContain("example.com");
  });

  it("leaves the alternate screen out", async () => {
    const t = terminal();
    await write(t, "before\r\n\x1b[?1049h\x1b[2J\x1b[Hfull screen");
    expect(saved(t)).toBe("before");
  });

  it("wraps a long line anew at another width", async () => {
    const t = terminal(20);
    const long = "0123456789".repeat(5);
    await write(t, `${long}\r\nnext`);
    const narrow = await replay(saved(t), 12);
    const wide = await replay(saved(t), 80);
    expect(textOf(wide)).toBe(`${long}\nnext`);
    expect(textOf(narrow).replace(/\n/g, "")).toBe(`${long}next`);
  });

  it("keeps a wide character that did not fit the row in one line", async () => {
    const t = terminal(5);
    await write(t, "abcd\u{4e16}z");
    expect(textOf(await replay(saved(t), 20))).toBe("abcd\u{4e16}z");
  });

  it("drops the blank rows at the end and the oldest beyond the limit", async () => {
    const t = terminal();
    await write(t, "one\r\ntwo\r\nthree\r\n\r\n\r\n");
    expect(saved(t)).toBe("one\r\ntwo\r\nthree");
    expect(saved(t, 12)).toBe("two\r\nthree");
  });
});

describe("replaying a file", () => {
  it("strips everything a terminal would act on", () => {
    const hostile = "a\x1b[6n\x1b[c\x1b]52;c;eA==\x07\x1b[?1049h\x1bP+q544e\x1b\\b\x1b[31mc\x9b6n\r\n\x05d\n";
    const clean = inert(hostile);
    expect(clean.replace(/\x1b\[[0-9;:]*m|\r\n/g, "")).not.toMatch(/[\x00-\x1f\x7f-\x9f]/);
    expect(clean).toContain("\x1b[31mc");
    expect(clean).toContain("\r\n");
  });

  it("never makes the terminal answer", async () => {
    const t = terminal();
    const answers: string[] = [];
    t.onData((d) => answers.push(d));
    await write(t, restored("\x1b[6n\x1b[c\x1b[>c\x1b]10;?\x07\x1b[?1004h\x05x", 0, t.rows));
    expect(answers).toEqual([]);
    expect(t.modes.sendFocusMode).toBe(false);
  });

  it("adds no rows before a text that fills the screen", async () => {
    const t = terminal(60, 4);
    await write(t, restored("1\r\n2\r\n3\r\n4", 0, t.rows));
    expect(textOf(t).startsWith("1\n2")).toBe(true);
  });

  it("leaves the cursor below the separator, for the shell to start there", async () => {
    const t = terminal(60, 6);
    const at = new Date(2026, 11, 27, 9, 5).getTime();
    await write(t, restored("old line", at, t.rows));
    const buffer = t.buffer.normal;
    const separator = "----- session ended 2026-12-27 09:05 -----";
    expect(textOf(t).trim()).toBe(`old line\n${separator}`);
    // At the bottom of a full screen, with the text above it.
    expect([buffer.cursorY, buffer.cursorX]).toEqual([t.rows - 1, 0]);
    expect(buffer.getLine(buffer.baseY + buffer.cursorY - 1)!.translateToString(true)).toBe(separator);
    // Saved again, the rows that filled the screen are gone.
    expect(saved(t).startsWith("old line")).toBe(true);
    expect(sessionDate(at)).toBe("2026-12-27 09:05");
  });
});

describe("after the history was cleared", () => {
  const LONG = `PS C:\\a-rather-long-folder> SECRET`;
  const secrets = (rows: number) => Array.from({ length: rows }, (_, i) => `SECRET ${i}\r\n`).join("");

  /** What would be saved: the rows from the mark on. */
  async function after(before: string, then: (t: Terminal) => Promise<void> | void) {
    const t = new Terminal({ cols: 20, rows: 10, allowProposedApi: true, scrollback: 100, reflowCursorLine: true });
    await write(t, before);
    const mark = markCleared(t);
    await then(t);
    await write(t, "\r\nnew output");
    const buffer = t.buffer.normal;
    return Array.from({ length: buffer.length - mark.firstRow() }, (_, i) =>
      buffer.getLine(mark.firstRow() + i)!.translateToString(true),
    ).join("\n");
  }
  const widen = (t: Terminal) => t.resize(80, 10);

  it.each([
    ["a wrapped prompt on a screen that never scrolled, widened", 2, widen],
    ["a wrapped prompt below a scrollback, widened", 50, widen],
    ["a short prompt, widened", -50, widen],
  ])("leaves the old text out: %s", async (_, rows, then) => {
    const prompt = rows < 0 ? "> " : LONG;
    const saved = await after(secrets(Math.abs(rows)) + prompt, then);
    expect(saved).not.toContain("SECRET");
    expect(saved).toContain("new output");
  });

  it("leaves the old text out when a region is drawn again", async () => {
    const region = "one\r\ntwo\r\nthree";
    const saved = await after(secrets(50) + region, (t) => write(t, "\x1b[2A\r\x1b[Jagain\r\nand again"));
    expect(saved).not.toContain("SECRET");
    expect(saved).toContain("again");
  });

  it("keeps what is written after the screen was cleared", async () => {
    const saved = await after(secrets(50), (t) => write(t, "\x1b[2J\x1b[Hfresh start"));
    expect(saved).not.toContain("SECRET");
    expect(saved).toContain("fresh start");
  });
});

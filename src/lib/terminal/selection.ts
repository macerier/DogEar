import type { IBuffer, IBufferRange } from "@xterm/xterm";

export interface SelectionEdges {
  /** Where the selection starts, counted from the start of its line, wrapped rows included. */
  column: number;
  /** Its first line has text to the left of it. */
  textBefore: boolean;
  /** Its last line has text to the right of it. */
  textAfter: boolean;
}

export interface CopyOptions {
  trimIndent: boolean;
}

export function selectionEdges(buffer: IBuffer, { start, end }: IBufferRange, cols: number): SelectionEdges {
  const text = (row: number, from: number, to?: number) =>
    buffer.getLine(row)?.translateToString(true, from, to).trim() ?? "";
  let first = start.y;
  while (first > 0 && buffer.getLine(first)?.isWrapped) first -= 1;
  return {
    column: (start.y - first) * cols + start.x,
    textBefore: first < start.y || text(start.y, 0, start.x) !== "",
    textAfter: !!buffer.getLine(end.y + 1)?.isWrapped || text(end.y, end.x) !== "",
  };
}

const BLANK = /^ *$/;
const leadingSpaces = (line: string) => line.length - line.replace(/^ +/, "").length;

/**
 * What goes to the clipboard for the text xterm gives for a selection (wrapped rows joined).
 *
 * Spaces at the end of a line are dropped, as Windows Terminal does; xterm keeps those a program
 * printed. With `trimIndent` the indentation that all lines share is dropped too: Claude Code
 * prints its answers two columns in, and a command copied with them no longer starts with its `!`.
 * What a line is indented more than the others stays.
 */
export function copiedText(
  selected: string,
  { column, textBefore, textAfter }: SelectionEdges,
  { trimIndent }: CopyOptions,
): string {
  const lines = selected.split(/\r?\n/);
  const last = lines.length - 1;
  const kept = lines.map((line, i) => (i === last && textAfter ? line : line.replace(/ +$/, "")));
  // Alone, a line that starts after other text has no indentation, only a space between words.
  if (trimIndent && (last > 0 || !textBefore)) {
    const from = (i: number) => (i === 0 ? column : 0);
    const starts = kept.flatMap((line, i) => (BLANK.test(line) ? [] : [from(i) + leadingSpaces(line)]));
    const shared = Math.min(...starts);
    return kept
      .map((line, i) => (BLANK.test(line) ? "" : line.slice(Math.max(0, shared - from(i)))))
      .join("\r\n");
  }
  return kept.join("\r\n");
}

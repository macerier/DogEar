import type { IBuffer, IBufferRange } from "@xterm/xterm";
import { cleanCharacters } from "./cleanText";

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
  /** The setting "Clean copied text", which covers `trimIndent`. */
  clean: boolean;
}

/** A block (Alt+drag) has all its rows start in the same column. */
export const BLOCK_EDGES: SelectionEdges = { column: 0, textBefore: false, textAfter: false };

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

/** The lines without the indentation they share; blank ones are emptied. */
function withoutSharedIndent(lines: string[], column: number): string[] {
  const from = (i: number) => (i === 0 ? column : 0);
  const starts = lines.flatMap((line, i) => (BLANK.test(line) ? [] : [from(i) + leadingSpaces(line)]));
  const shared = Math.min(...starts);
  return lines.map((line, i) => (BLANK.test(line) ? "" : line.slice(Math.max(0, shared - from(i)))));
}

/** Clean characters, no blank lines around, no trailing spaces, no shared indentation. */
function cleanedText(selected: string, column: number): string {
  const lines = cleanCharacters(selected)
    .split("\n")
    .map((line) => line.replace(/ +$/, ""));
  const shifted = withoutSharedIndent(lines, column);
  const first = shifted.findIndex((line) => line !== "");
  if (first < 0) return "";
  const last = shifted.reduce((found, line, i) => (line === "" ? found : i), first);
  const kept = shifted.slice(first, last + 1);
  // Alone, a line has no shape to keep.
  if (kept.length === 1) return kept[0].replace(/^ +/, "");
  return kept.join("\r\n");
}

/**
 * What goes to the clipboard for the text xterm gives for a selection (wrapped rows joined).
 *
 * Spaces at the end of a line are dropped, as Windows Terminal does; xterm keeps those a program
 * printed. With `trimIndent` the indentation that all lines share is dropped too: Claude Code
 * prints its answers two columns in, and a command copied with them no longer starts with its `!`.
 * What a line is indented more than the others stays.
 *
 * With `clean` it is `cleanedText`, and may be empty: then nothing is to be copied.
 */
export function copiedText(
  selected: string,
  { column, textBefore, textAfter }: SelectionEdges,
  { trimIndent, clean }: CopyOptions,
): string {
  if (clean) return cleanedText(selected, column);
  const lines = selected.split(/\r?\n/);
  const last = lines.length - 1;
  const kept = lines.map((line, i) => (i === last && textAfter ? line : line.replace(/ +$/, "")));
  // Alone, a line that starts after other text has no indentation, only a space between words.
  if (trimIndent && (last > 0 || !textBefore)) {
    return withoutSharedIndent(kept, column).join("\r\n");
  }
  return kept.join("\r\n");
}

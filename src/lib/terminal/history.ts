// The text of a terminal as it is kept between restarts: characters, colours and line breaks,
// and nothing that a terminal would act on.
import type { IBuffer, IBufferCell, IBufferLine, IMarker, Terminal } from "@xterm/xterm";

/** A file of this many characters is enough for the longest scrollback in ordinary use. */
export const HISTORY_MAX_CHARS = 8_000_000;

const RESET = "\x1b[0m";
/** Colors, erase to the end of the line, line breaks: all a replayed file may hold besides text. */
const ALLOWED = /(\x1b\[[0-9;:]*m|\x1b\[K|\r\n)|[\x00-\x1f\x7f-\x9f]/g;

/** Whatever was done to the file, replaying it asks nothing, sets nothing and sends nothing. */
export const inert = (text: string): string => text.replace(ALLOWED, (_, kept?: string) => kept ?? "");

/**
 * The row being written, reused for every row. A string grown cell by cell is a chain of pieces,
 * and every row stays until the text is joined: the chains of a long scrollback end up in the old
 * heap, which a page at rest does not collect for minutes.
 */
let units = new Uint16Array(4096);
let used = 0;

/** Appends `text` without control characters; `escape` is for the sequences made here. */
function put(text: string, escape = false): void {
  if (used + text.length > units.length) {
    const grown = new Uint16Array((used + text.length) * 2);
    grown.set(units);
    units = grown;
  }
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    // Control characters are never printed into a cell; this keeps it that way.
    if (escape || (unit >= 0x20 && (unit < 0x7f || unit > 0x9f))) units[used++] = unit;
  }
}

/** Bold to overline as bits: what of a cell's look is not a colour. */
const styles = (cell: IBufferCell) =>
  (cell.isBold() ? 1 : 0) |
  (cell.isDim() ? 2 : 0) |
  (cell.isItalic() ? 4 : 0) |
  (cell.isUnderline() ? 8 : 0) |
  (cell.isBlink() ? 16 : 0) |
  (cell.isInverse() ? 32 : 0) |
  (cell.isInvisible() ? 64 : 0) |
  (cell.isStrikethrough() ? 128 : 0) |
  (cell.isOverline() ? 256 : 0);

/** The SGR parameters of a cell; empty for the default look. */
function look(cell: IBufferCell): string {
  if (cell.isAttributeDefault()) return "";
  const codes: (string | number)[] = [];
  if (cell.isBold()) codes.push(1);
  if (cell.isDim()) codes.push(2);
  if (cell.isItalic()) codes.push(3);
  if (cell.isUnderline()) codes.push(4);
  if (cell.isBlink()) codes.push(5);
  if (cell.isInverse()) codes.push(7);
  if (cell.isInvisible()) codes.push(8);
  if (cell.isStrikethrough()) codes.push(9);
  if (cell.isOverline()) codes.push(53);
  const color = (base: number, value: number, rgb: boolean) => {
    if (rgb) codes.push(`${base + 8};2;${value >> 16};${(value >> 8) & 255};${value & 255}`);
    else if (value < 8) codes.push(base + value);
    else if (value < 16) codes.push(base + 60 + value - 8);
    else codes.push(`${base + 8};5;${value}`);
  };
  if (!cell.isFgDefault()) color(30, cell.getFgColor(), cell.isFgRGB());
  if (!cell.isBgDefault()) color(40, cell.getBgColor(), cell.isBgRGB());
  return codes.join(";");
}

/** An empty cell that would look like the rest of an erased line. */
const blank = (cell: IBufferCell) =>
  !cell.getChars() && cell.isBgDefault() && !cell.isInverse() && !cell.isUnderline();

/** Cells of `line` to write. A line that goes on in the next row is written to its last column. */
function lengthOf(line: IBufferLine, next: IBufferLine | undefined, cols: number, cell: IBufferCell): number {
  let length = Math.min(line.length, cols);
  if (next?.isWrapped) {
    // A wide character that did not fit left the last column empty.
    const gap = !line.getCell(length - 1, cell)!.getChars() && cell.getWidth() === 1;
    return gap && next.getCell(0, cell)?.getWidth() === 2 ? length - 1 : length;
  }
  while (length && blank(line.getCell(length - 1, cell)!)) length -= 1;
  return length;
}

/**
 * Row `y`, starting and ending with the default look. It ends in a line break unless the next row
 * continues it, so that another width wraps the text anew.
 */
export function serializeRow(buffer: IBuffer, y: number, cols: number, cell: IBufferCell): string {
  const line = buffer.getLine(y)!;
  const next = buffer.getLine(y + 1);
  const length = lengthOf(line, next, cols, cell);
  used = 0;
  let current = "";
  let background = false;
  // What `current` was made from; a new string only when it changes.
  let fg = 0;
  let bg = 0;
  let style = 0;
  for (let x = 0; x < length; x++) {
    line.getCell(x, cell);
    // The second half of a wide character.
    if (!cell.getWidth()) continue;
    const nextFg = cell.getFgColorMode() | cell.getFgColor();
    // Mode and colour in one number; -1 for the default colour.
    const nextBg = cell.getBgColorMode() | cell.getBgColor();
    const nextStyle = styles(cell);
    if (nextFg !== fg || nextBg !== bg || nextStyle !== style) {
      fg = nextFg;
      bg = nextBg;
      style = nextStyle;
      const wanted = look(cell);
      if (wanted !== current) {
        put(wanted ? `\x1b[0;${wanted}m` : RESET, true);
        current = wanted;
        background ||= !cell.isBgDefault() || !!cell.isInverse();
      }
    }
    put(cell.getChars() || " ");
  }
  if (current) put(RESET, true);
  // A row reached by wrapping is filled with the colour that wrapped it.
  if (line.isWrapped && background && length < cols) put(`${current ? "" : RESET}\x1b[K`, true);
  if (!next?.isWrapped) put("\r\n", true);
  return written();
}

/** What `put` collected. In parts: a call takes a limited number of arguments. */
function written(): string {
  let out = "";
  for (let at = 0; at < used; at += 8192) {
    const part = units.subarray(at, Math.min(used, at + 8192));
    out += String.fromCharCode.apply(null, part as unknown as number[]);
  }
  return out;
}

/** The rows joined, without blank ones at either end, the oldest dropped to stay below `max`. */
export function joinRows(rows: string[], max = HISTORY_MAX_CHARS): string {
  let end = rows.length;
  while (end && rows[end - 1] === "\r\n") end -= 1;
  // The rows a restore leaves above a short text must not add up.
  let first = 0;
  while (first < end && rows[first] === "\r\n") first += 1;
  let start = end;
  for (let size = 0; start > first; start--) {
    size += rows[start - 1].length;
    if (size > max) break;
  }
  const text = rows.slice(start, end).join("");
  return text.endsWith("\r\n") ? text.slice(0, -2) : text;
}

/**
 * Where the history starts after it was cleared: the cursor's line. Every row from the one above
 * the screen is marked, because that mark is lost when the screen is cleared, when a wider
 * terminal joins its row to the one before, and when a program erases it to draw again.
 */
export function markCleared(terminal: Terminal): { firstRow(): number; dispose(): void } {
  const buffer = terminal.buffer.active;
  const marks: IMarker[] = [];
  for (let offset = -buffer.cursorY - (buffer.baseY ? 1 : 0); offset <= 0; offset++) {
    marks.push(terminal.registerMarker(offset));
  }
  return {
    firstRow() {
      const cursor = marks.at(-1)!;
      if (!cursor.isDisposed) return cursor.line;
      // One below the lowest mark that is left; 0 when nothing of that time is.
      return marks.reduce((row, mark) => (mark.isDisposed ? row : Math.max(row, mark.line + 1)), 0);
    },
    dispose: () => marks.forEach((mark) => mark.dispose()),
  };
}

const two = (n: number) => String(n).padStart(2, "0");

export function sessionDate(ms: number): string {
  const d = new Date(ms);
  const day = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
  return `${day} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/**
 * What is written into a terminal of `rows` rows before its shell starts: the old text and the
 * separator. ConPTY asks where the cursor is and starts the shell there, so both stay on screen.
 *
 * ConPTY does not know the old rows, so a new width must not move the cursor when they wrap anew.
 * It does not where the screen is full above it: a short text gets blank rows before it.
 */
export function restored(text: string, savedAt: number, rows: number): string {
  const separator = `\x1b[90m----- session ended ${sessionDate(savedAt)} -----${RESET}`;
  const fill = text.split("\r\n").length < rows ? "\r\n".repeat(rows) : "";
  return `${fill}${inert(text)}${RESET}\r\n${separator}\r\n`;
}

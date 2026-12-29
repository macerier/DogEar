// File paths in the terminal become links, opened with Ctrl+click, when they exist.
import type { IBuffer, ILink, ILinkProvider, Terminal } from "@xterm/xterm";
import type { ResolvedPath } from "../files/contract";
import type { Disposable } from "./view";

export interface FileTarget {
  path: string;
  kind: "dir" | "file";
  line: number | null;
  column: number | null;
}

export interface FoundPath {
  path: string;
  line: number | null;
  column: number | null;
  /** Offsets in the text of what becomes the link, `end` excluded. */
  start: number;
  end: number;
}

export interface FileLinkContext {
  terminal: Terminal;
  element: HTMLElement;
  /** For each candidate what exists there, relative ones from the folder of the tab. */
  resolve(candidates: string[]): Promise<(ResolvedPath | null)[]>;
  open(target: FileTarget): void;
  /** The pointer came over a link of this provider, or left it. */
  hovered?(over: boolean): void;
  now?(): number;
}

/** What no path holds unquoted, with the frames and bullets that programs draw. */
const WORD = /[^\s<>"|*?`\u00a0\u2022\u2500-\u25ff\u23bf]+/g;
const QUOTED = /(["'`])((?:(?!\1)[^<>|*?\n]){1,260})\1/g;
/** Extra words an unquoted path with spaces may take. */
const SPACES = 4;
const PER_LINE = 32;
/** How far around the hovered row a wrapped line is read; more than any path takes. */
const MARGIN = 600;
/** Of a longer word only the start is read: it is no path, but may begin with one. */
const LONG = 600;
const CACHE_SIZE = 200;
/** Rows a path cut at the right edge may go on for. */
const JOINED = 3;
/** How far from the right edge a row may end and still count as cut. */
const EDGE = 4;

function looksLikePath(path: string): boolean {
  if (path.length < 2 || path.length > 260 || path.includes("://")) return false;
  // Network and device paths are never looked at.
  if (/^[\\/]{2}/.test(path) || !/[\p{L}\p{N}]/u.test(path)) return false;
  if (/^[a-z]:/i.test(path)) return /^[a-z]:[\\/]/i.test(path) && !path.includes(":", 2);
  if (path.includes(":")) return false;
  if (/^[\\/]/.test(path)) return /^\/[a-z]\//i.test(path);
  if (/[\\/]/.test(path)) return true;
  return /\.(?=[a-z0-9_]*[a-z])[a-z0-9_]{1,12}$/i.test(path);
}

/** `path:12:3`, `path(12,3)` and `path:line 12`, with what follows them. */
function position(text: string): { path: string; line: number | null; column: number | null; length: number } {
  const colon = /^(.{2,}?)(?::(\d+)(?::(\d+))?|:line (\d+))(?!\d)/.exec(text);
  const paren = /^(.+?)\((\d+)(?:,\s?(\d+))?\)/.exec(text);
  const found = colon && !(paren && paren[1].length < colon[1].length) ? colon : paren;
  if (!found) return { path: text, line: null, column: null, length: text.length };
  return {
    path: found[1],
    line: Number(found[2] ?? found[4]),
    column: found[3] ? Number(found[3]) : null,
    length: found[0].length,
  };
}

/** A line number said after the path, the way PHP and Python do. */
function saidAfter(text: string, end: number): number | null {
  const said = /^["'`]?(?:\s+on line|,\s*line)\s+(\d+)/.exec(text.slice(end, end + 30));
  return said ? Number(said[1]) : null;
}

/** The ways of reading `text.slice(start, end)`, with and without what may surround a path. */
function readings(text: string, start: number, end: number): FoundPath[] {
  const trimmed = (from: number, to: number): [number, number] => {
    // How many more of each bracket close than open, counted once.
    let extra: number[] | null = null;
    while (to > from) {
      const last = text[to - 1];
      if (/[.,;:!'’”»…]/.test(last)) to--;
      else if (/[)\]}]/.test(last)) {
        if (!extra) {
          extra = [0, 0, 0];
          for (let i = from; i < to; i++) {
            const open = "([{".indexOf(text[i]);
            if (open >= 0) extra[open]--;
            else if (")]}".includes(text[i])) extra[")]}".indexOf(text[i])]++;
          }
        }
        const pair = ")]}".indexOf(last);
        // A closing bracket belongs to the path when the path opened it.
        if (extra[pair] <= 0) break;
        extra[pair]--;
        to--;
      } else break;
    }
    return [from, to];
  };

  const spans: [number, number][] = [trimmed(start, end)];
  const lead = /^(?:[([{'‘“«]|~~|\p{Extended_Pictographic}️?)+/u.exec(text.slice(start, end));
  if (lead) spans.push(trimmed(start + lead[0].length, end));
  for (const [from, to] of [...spans]) {
    const part = text.slice(from, to);
    const wrapped = /^(_{1,2}|~~)(.+)\1$/.exec(part);
    if (wrapped) spans.push(trimmed(from + wrapped[1].length, to - wrapped[1].length));
    // `[text](path)` and `--name=path`.
    const after = /\]\(|=/.exec(part);
    if (after) spans.push(trimmed(from + after.index + after[0].length, to));
  }

  const found: FoundPath[] = [];
  for (const [from, to] of spans) {
    const at = position(text.slice(from, to));
    let path = at.path;
    let length = at.length;
    // The suffix could not be read, so what is left of one is punctuation.
    if (at.line === null) {
      while (path.endsWith("(") || path.endsWith(":")) path = path.slice(0, -1);
      length = path.length;
    }
    if (!looksLikePath(path)) continue;
    const line = at.line ?? saidAfter(text, from + length);
    found.push({ path, line, column: at.column, start: from, end: from + length });
  }
  return found;
}

/**
 * Every reading of every place that may be a path; which of them exist is asked afterwards.
 * Only those that touch `text.slice(from, to)`; `cut` says that the text starts in mid line.
 */
export function findPaths(text: string, from = 0, to = text.length, cut = false): FoundPath[] {
  const touches = (start: number, end: number) => end > from && start < to;
  const quoted: FoundPath[] = [];
  for (const match of text.matchAll(QUOTED)) {
    // An apostrophe in a word is not a quote.
    if (match[1] === "'" && /\p{L}/u.test(text[match.index - 1] ?? "")) continue;
    const start = match.index + 1;
    if (!touches(start, start + match[2].length)) continue;
    const at = position(match[2]);
    if (!looksLikePath(at.path)) continue;
    const line = at.line ?? saidAfter(text, start + match[2].length);
    quoted.push({ path: at.path, line, column: at.column, start, end: start + at.length });
  }

  const words = [...text.matchAll(WORD)]
    // The first word of a cut text is the tail of one too long to matter.
    .filter((m) => !(cut && m.index === 0))
    .map((m) => ({ start: m.index, end: m.index + m[0].length }));
  const read = (start: number, end: number) =>
    touches(start, end) ? readings(text, start, Math.min(end, start + LONG)) : [];
  const single = words.flatMap((word) => read(word.start, word.end));

  const spaced: FoundPath[] = [];
  words.forEach((first, i) => {
    // Only what already names a folder is worth carrying over spaces.
    if (!/[\\/]/.test(text.slice(first.start, Math.min(first.end, first.start + LONG)))) return;
    let last = first;
    for (const word of words.slice(i + 1, i + 1 + SPACES)) {
      if (text.slice(last.end, word.start) !== " ") break;
      last = word;
      spaced.push(...read(first.start, word.end));
    }
  });

  const seen = new Set<string>();
  return [...quoted, ...single, ...spaced].filter((found) => {
    const key = `${found.start} ${found.end} ${found.path}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

interface Cell {
  /** 0-based row in the buffer and column. */
  row: number;
  x: number;
  width: number;
}

/** Text with the cell each of its UTF-16 units is in. */
interface Line {
  text: string;
  cells: Cell[];
  first: number;
  last: number;
}

/** The row, with the rows around it that the terminal wrapped the same line over. */
function lineAt(buffer: IBuffer, row: number): Line {
  const reach = Math.ceil(MARGIN / Math.max(1, buffer.getLine(row)?.length ?? 1));
  let first = row;
  while (first > 0 && row - first < reach && buffer.getLine(first)?.isWrapped) first--;
  const line: Line = { text: "", cells: [], first, last: first };
  for (let y = first; y <= row + reach; y++) {
    const cells = buffer.getLine(y);
    if (!cells || (y > first && !cells.isWrapped)) break;
    const next = buffer.getLine(y + 1);
    line.last = y;
    for (let x = 0; x < cells.length; x++) {
      const cell = cells.getCell(x)!;
      const width = cell.getWidth();
      if (!width) continue;
      const chars = cell.getChars();
      // The blank left where a wide character did not fit.
      if (!chars && x === cells.length - 1 && next?.isWrapped && next.getCell(0)?.getWidth() === 2) continue;
      for (let i = 0; i < (chars || " ").length; i++) line.cells.push({ row: y, x, width });
      line.text += chars || " ";
    }
  }
  return line;
}

const BEFORE = /^[\s\u2502\u2503\u2551|]*/;
const BORDER = /[\s\u2502\u2503\u2551|]/;

/** Looked for from the end: a pattern anchored there is quadratic over runs of blanks. */
function contentEnd(line: Line): number {
  let end = line.text.length;
  while (end && BORDER.test(line.text[end - 1])) end--;
  return end;
}

/** The terminal cut the line before this row: the window is full, or the line goes on. */
const continues = (buffer: IBuffer, row: number) => !!buffer.getLine(row)?.isWrapped;

/** The row ends at the right edge, in a word. */
function isCut(line: Line, cols: number): boolean {
  const end = contentEnd(line);
  if (!end) return false;
  const cell = line.cells[end - 1];
  return cell.x + cell.width >= cols - EDGE;
}

/**
 * Programs such as Claude Code break long lines themselves. Glues the rows around `line` that may
 * carry one word on, without their indent and borders; `seams` are where they were glued.
 */
function glued(buffer: IBuffer, line: Line, cols: number): { line: Line; seams: number[] } {
  const rows = [line];
  for (let i = 0; i < JOINED && rows[0].first > 0 && !continues(buffer, rows[0].first); i++) {
    const above = lineAt(buffer, rows[0].first - 1);
    if (!isCut(above, cols)) break;
    rows.unshift(above);
  }
  for (let i = 0; i < JOINED && isCut(rows.at(-1)!, cols); i++) {
    const next = rows.at(-1)!.last + 1;
    if (next >= buffer.length || continues(buffer, next)) break;
    rows.push(lineAt(buffer, next));
  }
  const whole: Line = { text: "", cells: [], first: rows[0].first, last: rows.at(-1)!.last };
  const seams: number[] = [];
  rows.forEach((row, i) => {
    const from = i ? BEFORE.exec(row.text)![0].length : 0;
    const to = i < rows.length - 1 ? contentEnd(row) : row.text.length;
    if (i) seams.push(whole.text.length);
    whole.text += row.text.slice(from, to);
    whole.cells.push(...row.cells.slice(from, to));
  });
  return { line: whole, seams };
}

interface Placed extends Omit<FoundPath, "start" | "end"> {
  text: string;
  start: Cell;
  end: Cell;
}

/** The candidates that touch the row. */
function candidatesAt(terminal: Terminal, row: number): Placed[] {
  const buffer = terminal.buffer.active;
  if (!buffer.getLine(row)) return [];
  const line = lineAt(buffer, row);
  const { line: whole, seams } = glued(buffer, line, terminal.cols);
  const place = (from: Line, found: FoundPath): Placed => ({
    path: found.path,
    line: found.line,
    column: found.column,
    text: from.text.slice(found.start, found.end),
    start: from.cells[found.start],
    end: from.cells[found.end - 1],
  });
  const find = (from: Line) => {
    const start = from.cells.findIndex((cell) => cell.row === row);
    if (start < 0) return [];
    let end = start;
    while (end < from.cells.length && from.cells[end].row === row) end++;
    return findPaths(from.text, start, end, continues(buffer, from.first));
  };
  const own = find(line).map((found) => place(line, found));
  const across = find(whole)
    .filter((found) => seams.some((seam) => found.start < seam && found.end > seam))
    .map((found) => place(whole, found));
  return [...across, ...own].filter((c) => c.start.row <= row && c.end.row >= row);
}

/** Git Bash writes `C:\x` as `/c/x`. */
function toWindows(path: string): string {
  const posix = /^\/([a-z])\/(.*)$/i.exec(path);
  return posix ? `${posix[1].toUpperCase()}:\\${posix[2].replaceAll("/", "\\")}` : path;
}

const before = (a: Cell, b: Cell) => a.row < b.row || (a.row === b.row && a.x <= b.x);
const overlap = (a: Placed, b: Placed) => before(a.start, b.end) && before(b.start, a.end);
const span = (c: Placed, cols: number) => (c.end.row - c.start.row) * cols + c.end.x - c.start.x;

export function filePathLinks(context: FileLinkContext): Disposable {
  const { terminal, element, resolve, open, hovered, now = Date.now } = context;
  // Output is hovered again and again; what appears on disk shows up soon enough.
  const cache = new Map<string, { found: ResolvedPath | null; until: number }>();

  async function lookUp(candidates: string[]): Promise<Map<string, ResolvedPath | null>> {
    const time = now();
    const known = new Map<string, ResolvedPath | null>();
    const asked: string[] = [];
    for (const path of candidates) {
      const cached = cache.get(path);
      if (cached && cached.until > time) known.set(path, cached.found);
      else asked.push(path);
    }
    if (!asked.length) return known;
    const found = await resolve(asked);
    asked.forEach((path, i) => {
      known.set(path, found[i] ?? null);
      cache.delete(path);
      cache.set(path, { found: found[i] ?? null, until: time + 3000 });
    });
    for (const path of cache.keys()) {
      if (cache.size <= CACHE_SIZE) break;
      cache.delete(path);
    }
    return known;
  }

  async function linksAt(row: number): Promise<ILink[]> {
    const candidates = candidatesAt(terminal, row);
    const wanted = [...new Set(candidates.map((c) => toWindows(c.path)))].slice(0, PER_LINE);
    if (!wanted.length) return [];
    const known = await lookUp(wanted);
    const taken: Placed[] = [];
    const links: ILink[] = [];
    const longest = [...candidates].sort((a, b) => span(b, terminal.cols) - span(a, terminal.cols));
    for (const candidate of longest) {
      const found = known.get(toWindows(candidate.path));
      if (!found || taken.some((other) => overlap(candidate, other))) continue;
      taken.push(candidate);
      const { start, end, line, column } = candidate;
      links.push({
        text: candidate.text,
        range: {
          start: { x: start.x + 1, y: start.row + 1 },
          end: { x: end.x + end.width, y: end.row + 1 },
        },
        activate(event) {
          if (event.ctrlKey && event.button === 0) open({ path: found.path, kind: found.kind, line, column });
        },
        hover: () => {
          element.title = `Ctrl+click to open ${found.path}`;
          hovered?.(true);
        },
        leave: () => {
          element.removeAttribute("title");
          hovered?.(false);
        },
      });
    }
    return links;
  }

  const provider: ILinkProvider = {
    provideLinks(bufferLine, callback) {
      linksAt(bufferLine - 1).then(
        (links) => callback(links.length ? links : undefined),
        () => callback(undefined),
      );
    },
  };
  return terminal.registerLinkProvider(provider);
}

// The smallest reasonable edits from one text to another, by lines and then within them, so that
// a cursor and the history stay where the file did not change.
export interface TextChange {
  from: number;
  to: number;
  insert: string;
}

/** Ranges of lines that differ: `a[aFrom, aTo)` became `b[bFrom, bTo)`. */
type Hunk = [aFrom: number, aTo: number, bFrom: number, bTo: number];

function hunks(a: string[], b: string[], aFrom: number, aTo: number, bFrom: number, bTo: number, out: Hunk[]) {
  while (aFrom < aTo && bFrom < bTo && a[aFrom] === b[bFrom]) aFrom++, bFrom++;
  while (aFrom < aTo && bFrom < bTo && a[aTo - 1] === b[bTo - 1]) aTo--, bTo--;
  if (aFrom === aTo && bFrom === bTo) return;

  // The lines that are once on each side hold the two together.
  const once = new Map<string, { a: number; b: number; inA: number; inB: number }>();
  for (let i = aFrom; i < aTo; i++) {
    const seen = once.get(a[i]);
    if (seen) seen.inA++;
    else once.set(a[i], { a: i, b: -1, inA: 1, inB: 0 });
  }
  for (let i = bFrom; i < bTo; i++) {
    const seen = once.get(b[i]);
    if (seen) seen.inB++, (seen.b = i);
  }
  const pairs = [...once.values()].filter((p) => p.inA === 1 && p.inB === 1);

  // The longest run of them that is in order on both sides.
  const ends: number[] = [];
  const before: number[] = [];
  pairs.forEach((pair, i) => {
    let low = 0;
    let high = ends.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (pairs[ends[middle]].b < pair.b) low = middle + 1;
      else high = middle;
    }
    before[i] = low ? ends[low - 1] : -1;
    ends[low] = i;
  });
  if (!ends.length) {
    out.push([aFrom, aTo, bFrom, bTo]);
    return;
  }
  const anchors = [];
  for (let i = ends.at(-1)!; i >= 0; i = before[i]) anchors.push(pairs[i]);
  anchors.reverse();
  for (const anchor of anchors) {
    hunks(a, b, aFrom, anchor.a, bFrom, anchor.b, out);
    aFrom = anchor.a + 1;
    bFrom = anchor.b + 1;
  }
  hunks(a, b, aFrom, aTo, bFrom, bTo, out);
}

/** The pieces of a text, each line with its break. */
const split = (text: string) => text.match(/[^\n]*\n|[^\n]+/g) ?? [];

export function changesBetween(before: string, after: string): TextChange[] {
  if (before === after) return [];
  const a = split(before);
  const b = split(after);
  const found: Hunk[] = [];
  hunks(a, b, 0, a.length, 0, b.length, found);
  const changes: TextChange[] = [];
  let line = 0;
  let offset = 0;
  for (const [aFrom, aTo, bFrom, bTo] of found) {
    while (line < aFrom) offset += a[line++].length;
    const old = a.slice(aFrom, aTo).join("");
    const next = b.slice(bFrom, bTo).join("");
    let head = 0;
    while (head < old.length && head < next.length && old[head] === next[head]) head++;
    let tail = 0;
    while (tail < old.length - head && tail < next.length - head && old.at(-1 - tail) === next.at(-1 - tail)) tail++;
    changes.push({ from: offset + head, to: offset + old.length - tail, insert: next.slice(head, next.length - tail) });
  }
  return changes;
}

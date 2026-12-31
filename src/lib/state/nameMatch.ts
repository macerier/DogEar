// Approximate matching of what is typed against a name and the texts that go with it, such as a
// path or the name of a group. Without case and diacritics, ranked like `quick.rs`. Pure.

const MATCHED = 16;
const IN_NAME = 8;
const WORD_START = 24;
const CONSECUTIVE = 20;
const PREFIX = 100;
const NONE = -(2 ** 30);

const DIACRITICS = /[\u0300-\u036f]/g;
const SEPARATORS = new Set(["/", "\\", "_", "-", ".", " "]);

interface Folded {
  chars: string[];
  /** For each of `chars`, where it starts and ends in the original, in UTF-16 units. */
  from: number[];
  to: number[];
  starts: boolean[];
}

export interface Candidate {
  /** The name first. */
  texts: Folded[];
  /** Which characters occur, to pass over most candidates at once. */
  mask: number;
  length: number;
}

export interface NameMatch {
  score: number;
  /** UTF-16 offsets in the name. */
  name: number[];
  /** The same for each of the other texts. */
  others: number[][];
}

function fold(text: string): Folded {
  const out: Folded = { chars: [], from: [], to: [], starts: [] };
  let before = "/";
  let at = 0;
  for (const original of text) {
    const end = at + original.length;
    const bare = original.normalize("NFD").replace(DIACRITICS, "");
    if (!bare) {
      // A mark written on its own is part of the letter before it.
      if (out.to.length) out.to[out.to.length - 1] = end;
    } else {
      const upper = bare !== bare.toLowerCase();
      const start = SEPARATORS.has(before) || (upper && before !== before.toUpperCase());
      let first = true;
      for (const c of bare.toLowerCase()) {
        out.chars.push(c === "\\" ? "/" : c);
        out.from.push(at);
        out.to.push(end);
        out.starts.push(first && start);
        first = false;
      }
      before = bare;
    }
    at = end;
  }
  return out;
}

const bit = (c: string) => 1 << (c.codePointAt(0)! % 31);

export function prepare(name: string, others: string[] = []): Candidate {
  const texts = [name, ...others].map(fold);
  let mask = 0;
  let length = 0;
  for (const text of texts) for (const c of text.chars) mask |= bit(c);
  length = texts[0].chars.length;
  return { texts, mask, length };
}

/** Words; all of them must match, in any order. */
export function termsOf(query: string): string[][] {
  return query
    .split(/\s+/)
    .map((word) => fold(word).chars)
    .filter((chars) => chars.length);
}

let rows = new Int32Array(1024);

function occurs(text: Folded, term: string[]): boolean {
  let at = 0;
  for (const c of text.chars) if (c === term[at] && ++at === term.length) return true;
  return false;
}

/**
 * The best score of `term` as a subsequence of the text; its places go into `places` when given.
 * Outside the name a run may only be left for the start of a word: paths hold nearly any letters.
 */
function scoreIn(text: Folded, term: string[], isName: boolean, places?: number[]): number {
  if (!occurs(text, term)) return NONE;
  const { chars, starts } = text;
  const width = chars.length;
  const length = term.length;
  if (rows.length < width * length) rows = new Int32Array(width * length);
  rows.fill(NONE, 0, width * length);
  const worth = (j: number) => MATCHED + (isName ? IN_NAME : 0) + (starts[j] ? WORD_START : 0);
  for (let i = 0; i < length; i++) {
    let far = NONE;
    for (let j = i; j < width; j++) {
      const previous = (i - 1) * width;
      if (i > 0 && j >= 2) far = Math.max(far, rows[previous + j - 2]);
      if (chars[j] !== term[i]) continue;
      if (i === 0) {
        rows[j] = worth(j);
        continue;
      }
      const near = rows[previous + j - 1] + CONSECUTIVE;
      const best = Math.max(near, isName || starts[j] ? far : NONE);
      if (best > NONE / 2) rows[i * width + j] = best + worth(j);
    }
  }
  let at = 0;
  let best = NONE;
  for (let j = 0; j < width; j++) {
    const score = rows[(length - 1) * width + j];
    if (score > best) [at, best] = [j, score];
  }
  if (best <= NONE / 2) return NONE;
  const prefix = isName && term.every((c, i) => chars[i] === c);
  if (places) {
    for (let i = length - 1; i >= 0; i--) {
      const j = prefix ? i : at;
      for (let unit = text.from[j]; unit < text.to[j]; unit++) places.push(unit);
      if (prefix || i === 0) continue;
      const previous = (i - 1) * width;
      const want = rows[i * width + at] - worth(at);
      let to = at - 1;
      if (rows[previous + to] + CONSECUTIVE !== want) {
        // `want` came from further back.
        do to--;
        while (to > 0 && rows[previous + to] !== want);
      }
      at = to;
    }
  }
  return prefix ? best + PREFIX : best;
}

/** Null when a term matches nowhere, or, with `needName`, when none of them is found in the name. */
export function matchName(candidate: Candidate, terms: string[][], needName = false): NameMatch | null {
  for (const term of terms) for (const c of term) if (!(candidate.mask & bit(c))) return null;
  let score = 0;
  let named = false;
  const best: number[] = [];
  for (const term of terms) {
    let top = NONE;
    let where = 0;
    candidate.texts.forEach((text, i) => {
      const found = scoreIn(text, term, i === 0);
      if (found > top) [top, where] = [found, i];
    });
    if (top === NONE) return null;
    score += top;
    named ||= where === 0;
    best.push(where);
  }
  if (needName && terms.length && !named) return null;
  const places = candidate.texts.map((): number[] => []);
  terms.forEach((term, i) => scoreIn(candidate.texts[best[i]], term, best[i] === 0, places[best[i]]));
  const [name, ...others] = places.map((list) => [...new Set(list)].sort((a, b) => a - b));
  return { score, name, others };
}

/**
 * The best `limit` of the entries, then the shortest name, then as given. With nothing typed, the
 * first ones.
 */
export function rank<T>(
  entries: readonly { item: T; candidate: Candidate }[],
  query: string,
  limit: number,
  needName = false,
): (NameMatch & { item: T })[] {
  const terms = termsOf(query);
  const found: (NameMatch & { item: T; length: number })[] = [];
  for (const { item, candidate } of entries) {
    if (!terms.length && found.length === limit) break;
    const match = matchName(candidate, terms, needName);
    if (match) found.push({ ...match, item, length: terms.length ? candidate.length : 0 });
  }
  found.sort((a, b) => b.score - a.score || a.length - b.length);
  return found.slice(0, limit).map(({ length, ...match }) => match as NameMatch & { item: T });
}

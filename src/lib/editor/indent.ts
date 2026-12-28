export interface Indent {
  tabs: boolean;
  size: number;
}

/** What the file already does; `size` when it shows nothing. */
export function detectIndent(lines: Iterable<string>, size: number): Indent {
  let tabs = 0;
  let spaces = 0;
  let previous = 0;
  const steps = new Map<number, number>();
  let seen = 0;
  for (const line of lines) {
    if (++seen > 2000) break;
    if (!line.trim()) continue;
    if (line[0] === "\t") {
      tabs++;
      continue;
    }
    const width = line.length - line.trimStart().length;
    // The body of a block comment is one space off.
    if (line[width] === "*") continue;
    if (width) spaces++;
    const step = Math.abs(width - previous);
    if (step >= 2 && step <= 8) steps.set(step, (steps.get(step) ?? 0) + 1);
    previous = width;
  }
  if (tabs > spaces) return { tabs: true, size: 4 };
  const best = [...steps].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
  return { tabs: false, size: best?.[0] ?? size };
}

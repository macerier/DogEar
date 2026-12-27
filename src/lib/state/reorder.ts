export interface Span {
  start: number;
  size: number;
}

/** The index the dragged item ends up at: the number of other items whose middle lies before the pointer. */
export function dropIndex(spans: Span[], from: number, pointer: number): number {
  return spans.filter((s, i) => i !== from && s.start + s.size / 2 < pointer).length;
}

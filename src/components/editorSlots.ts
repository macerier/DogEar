// Which editor shows which file. An editor keeps its file for as long as that is in a pane, and one
// more stays, out of sight, with the last file: it keeps its scroll, and opens without a pause.

export interface Slot {
  readonly key: number;
  readonly tab: string;
}

/** `inPanes`: the files in panes, also those out of sight for a while; `open`: any open file. */
export function nextSlots(slots: Slot[], inPanes: string[], open: (tab: string) => boolean): Slot[] {
  const kept = slots.filter((s) => inPanes.includes(s.tab));
  const free = slots.filter((s) => !kept.includes(s));
  let key = Math.max(0, ...slots.map((s) => s.key));
  const taken = inPanes
    .filter((tab) => !kept.some((s) => s.tab === tab))
    .map((tab): Slot => ({ key: free.shift()?.key ?? ++key, tab }));
  const spare = free.find((s) => open(s.tab));
  // In a steady order, so that no editor is moved in the page.
  return [...kept, ...taken, ...(spare ? [spare] : [])].sort((a, b) => a.key - b.key);
}

/** The text in pieces, the matched ones apart; `matches` are UTF-16 offsets. */
export function pieces(text: string, matches: number[]): { text: string; hit: boolean }[] {
  const hits = new Set(matches);
  const out: { text: string; hit: boolean }[] = [];
  for (let i = 0; i < text.length; i++) {
    const hit = hits.has(i);
    if (out.at(-1)?.hit === hit) out.at(-1)!.text += text[i];
    else out.push({ text: text[i], hit });
  }
  return out;
}

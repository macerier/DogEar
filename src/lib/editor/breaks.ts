// The line breaks that differ from the rest of the file, kept as positions through edits.
import { invertedEffects } from "@codemirror/commands";
import { MapMode, StateEffect, StateField, type ChangeDesc, type Extension, type Text } from "@codemirror/state";
import type { Eol, TextFormat } from "../files/contract";

/** The offset of a `\n` and how it is written. */
export type Break = [pos: number, eol: Eol];

const mapped = (breaks: readonly Break[], changes: ChangeDesc): Break[] =>
  breaks.flatMap(([pos, eol]): Break[] => {
    const to = changes.mapPos(pos, 1, MapMode.TrackAfter);
    return to === null ? [] : [[to, eol]];
  });

/** Replaces all of them: the file was read again. */
export const setBreaks = StateEffect.define<Break[]>();
/** Brings back what an edit removed, when it is undone. */
const restoreBreaks = StateEffect.define<Break[]>({ map: mapped });

export const breaksField = StateField.define<Break[]>({
  create: () => [],
  update(value, tr) {
    let next = tr.docChanged && value.length ? mapped(value, tr.changes) : value;
    for (const effect of tr.effects) {
      if (effect.is(setBreaks)) next = effect.value;
      else if (effect.is(restoreBreaks)) {
        const all = new Map([...next, ...effect.value]);
        next = [...all].sort((a, b) => a[0] - b[0]);
      }
    }
    return next;
  },
});

const restoring = invertedEffects.of((tr) => {
  const before = tr.startState.field(breaksField);
  // A reload replaces the list: undoing it puts the old one back whole.
  if (tr.effects.some((e) => e.is(setBreaks))) return [setBreaks.of(before)];
  const lost = before.filter(([pos]) => tr.changes.mapPos(pos, 1, MapMode.TrackAfter) === null);
  return lost.length ? [restoreBreaks.of(lost)] : [];
});

export const breaks = (initial: Break[]): Extension => [breaksField.init(() => initial), restoring];

export const toPositions = (doc: Text, odd: TextFormat["oddBreaks"]): Break[] =>
  odd.flatMap(([line, eol]): Break[] => (line + 1 < doc.lines ? [[doc.line(line + 1).to, eol]] : []));

export const toLines = (doc: Text, positions: readonly Break[]): TextFormat["oddBreaks"] =>
  positions.map(([pos, eol]) => [doc.lineAt(pos).number - 1, eol]);

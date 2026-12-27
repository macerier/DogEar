export interface PasteInput {
  text: string;
  hasImage: boolean;
  confirmSetting: boolean;
  bracketed: boolean;
}

export type PasteDecision = "none" | "image" | "paste" | "confirm";

/** Alt+V: how Claude Code is asked to read an image from the clipboard. */
export const IMAGE_PASTE = "\x1bv";

/**
 * Without control characters a pasted `ESC[201~` cannot end bracketed paste and be read as typing.
 * Tab and line breaks stay.
 */
export function sanitizePaste(text: string): string {
  return text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "");
}

/**
 * What Windows Terminal does to a paste that is not bracketed (`trimPaste`): one line loses the
 * whitespace after it, line break included, so that it is not run before it is looked at.
 */
export function trimPaste(text: string, bracketed: boolean): string {
  if (bracketed) return text;
  const trimmed = text.replace(/[\t\n\v\f\r ]+$/, "");
  return /[\n\v\f\r]/.test(trimmed) ? text : trimmed;
}

export function decidePaste(input: PasteInput): PasteDecision {
  if (!input.text) return input.hasImage ? "image" : "none";
  const risky = /[\r\n]/.test(input.text) && input.confirmSetting && !input.bracketed;
  return risky ? "confirm" : "paste";
}

const PREVIEW_LINES = 6;

export function preview(text: string): { lines: number; shown: string; hidden: number } {
  const lines = text.split(/\r\n|\r|\n/);
  // A final line break ends the last line; it does not start another.
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  const shown = lines
    .slice(0, PREVIEW_LINES)
    .map((l) => (l.length > 120 ? `${l.slice(0, 120)}...` : l));
  return {
    lines: lines.length,
    shown: shown.join("\n"),
    hidden: Math.max(0, lines.length - PREVIEW_LINES),
  };
}

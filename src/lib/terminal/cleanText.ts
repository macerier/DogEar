// The characters of copied text that are not to reach the clipboard. No normalisation: what is
// not named here stays as it is.

const LINE_ENDS = /\r\n?|[\n\u2028\u2029]/g;
/** Zero width characters, the soft hyphen and the marks of text direction. */
const INVISIBLE = /[\u00ad\u061c\u180e\u200b\u200c\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/g;
/** C0, C1 and DEL, but not tab and line feed. */
const CONTROLS = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;
const SPACES = /\p{Zs}/gu;
/** Group 1 is a whole flag, the one place where tag characters mean something. */
const TAGS = /(\u{1f3f4}[\u{e0020}-\u{e007e}]+\u{e007f})|[\u{e0020}-\u{e007f}]/gu;
/** A zero width joiner that is neither after a combining mark (Indic scripts) nor inside an emoji. */
const STRAY_JOINER =
  /(?<!(?!\p{Variation_Selector})\p{M})(?!(?<=\p{Extended_Pictographic}[\ufe0f\p{Emoji_Modifier}]*)\u200d\p{Extended_Pictographic})\u200d/gu;
/** A variation selector with no visible character before it. */
const STRAY_SELECTOR = /(?<=^|[\s\u200d]|\p{Variation_Selector})\p{Variation_Selector}/gmu;

/** Line ends come out as `\n`, every kind of space as a plain one. */
export function cleanCharacters(text: string): string {
  return text
    .replace(LINE_ENDS, "\n")
    .replace(INVISIBLE, "")
    .replace(CONTROLS, "")
    .replace(SPACES, " ")
    .replace(TAGS, "$1")
    .replace(STRAY_JOINER, "")
    .replace(STRAY_SELECTOR, "");
}

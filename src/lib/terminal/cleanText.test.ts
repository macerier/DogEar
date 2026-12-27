import { describe, expect, it } from "vitest";
import { cleanCharacters } from "./cleanText";

const kept = (text: string) => expect(cleanCharacters(text)).toBe(text);
const range = (from: number, to: number) =>
  String.fromCodePoint(...Array.from({ length: to - from + 1 }, (_, i) => from + i));

describe("the characters of copied text", () => {
  it("lose zero width characters, the soft hyphen and the direction marks", () => {
    const invisible = [
      "\u200b\u200c\ufeff\u00ad\u180e\u200e\u200f\u061c",
      range(0x2060, 0x2064),
      range(0x202a, 0x202e),
      range(0x2066, 0x2069),
      range(0x206a, 0x206f),
    ].join("");
    for (const character of invisible) expect(cleanCharacters(`a${character}b`)).toBe("ab");
  });

  it("lose the controls, but not tabs and line ends", () => {
    const controls = range(0, 8) + range(0x0b, 0x0c) + range(0x0e, 0x1f) + range(0x7f, 0x9f);
    expect(cleanCharacters(`a${controls}b\tc`)).toBe("ab\tc");
    expect(cleanCharacters("a\r\nb\nc\rd\u2028e\u2029f")).toBe("a\nb\nc\nd\ne\nf");
  });

  it("have every space made a plain one", () => {
    const spaces = "\u00a0\u1680\u2000\u2007\u200a\u202f\u205f\u3000";
    expect(cleanCharacters(`a${spaces}b`)).toBe(`a${" ".repeat(spaces.length)}b`);
  });

  it("keep a joiner inside an emoji and after a combining mark, and no other", () => {
    kept("\u{1f468}\u200d\u{1f469}\u200d\u{1f467}");
    kept("\u{1f3f3}\ufe0f\u200d\u{1f308}");
    kept("\u{1f469}\u{1f3fd}\u200d\u{1f4bb}");
    // Devanagari, after the virama.
    kept("\u0915\u094d\u200d\u0937");
    expect(cleanCharacters("a\u200db")).toBe("ab");
    expect(cleanCharacters("\u200da\u200d")).toBe("a");
    expect(cleanCharacters("\u{1f468}\u200db")).toBe("\u{1f468}b");
    expect(cleanCharacters("\u2764\ufe0f\u200da")).toBe("\u2764\ufe0fa");
  });

  it("keep a variation selector after a visible character only", () => {
    kept("\u2764\ufe0f 1\ufe0f\u20e3 \u845b\u{e0100}");
    expect(cleanCharacters("\ufe0fa \ufe0e\ufe0fb\n\ufe0fc")).toBe("a b\nc");
    expect(cleanCharacters("\u2764\ufe0f\ufe0f")).toBe("\u2764\ufe0f");
  });

  it("keep tag characters in a flag only", () => {
    const tags = "\u{e0067}\u{e0062}\u{e0073}\u{e0063}\u{e0074}\u{e007f}";
    kept(`\u{1f3f4}${tags}`);
    expect(cleanCharacters(`a${tags}b`)).toBe("ab");
    expect(cleanCharacters("\u{1f3f4}\u{e0067}")).toBe("\u{1f3f4}");
  });

  it("keep combining marks as they are, without normalising", () => {
    kept("s\u0326 a\u0306 \u00e2 \ufb01");
  });
});

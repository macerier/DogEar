import { describe, expect, it } from "vitest";
import { decidePaste, preview, sanitizePaste, trimPaste, type PasteInput } from "./paste";

const base: PasteInput = {
  text: "a\nb",
  hasImage: false,
  confirmSetting: true,
  bracketed: false,
};

describe("decidePaste", () => {
  it("asks before a multi-line paste into a shell", () => {
    expect(decidePaste(base)).toBe("confirm");
    expect(decidePaste({ ...base, text: "a\r\n" })).toBe("confirm");
  });

  it("does not ask otherwise", () => {
    expect(decidePaste({ ...base, text: "one line" })).toBe("paste");
    expect(decidePaste({ ...base, confirmSetting: false })).toBe("paste");
    expect(decidePaste({ ...base, bracketed: true })).toBe("paste");
  });

  it("forwards an image without text", () => {
    expect(decidePaste({ ...base, text: "", hasImage: true })).toBe("image");
    expect(decidePaste({ ...base, text: "x", hasImage: true })).toBe("paste");
    expect(decidePaste({ ...base, text: "" })).toBe("none");
  });
});

describe("preview", () => {
  it("shortens long text", () => {
    const text = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\r\n");
    expect(preview(text)).toEqual({
      lines: 20,
      shown: "line 0\nline 1\nline 2\nline 3\nline 4\nline 5",
      hidden: 14,
    });
    expect(preview("x".repeat(500)).shown.length).toBeLessThan(130);
  });
});

describe("preview of a trailing line break", () => {
  it("does not count it as another line", () => {
    expect(preview("one\ntwo\n")).toEqual({ lines: 2, shown: "one\ntwo", hidden: 0 });
    expect(preview("one\r\n").lines).toBe(1);
  });
});

describe("sanitizePaste", () => {
  it("removes what could end bracketed paste or act as a key", () => {
    expect(sanitizePaste("x\x1b[201~\rcalc\r")).toBe("x[201~\rcalc\r");
    expect(sanitizePaste("a\x00b\x03c\x08d\x0be\x0cf\x1fg\x7fh\x9bi\x80")).toBe("abcdefghi");
  });

  it("leaves text, tabs, line breaks, diacritics and emoji alone", () => {
    const text = "\tşi țară\r\nîn\ncafé \u00a0 👩‍💻\r";
    expect(sanitizePaste(text)).toBe(text);
  });
});

describe("trimPaste", () => {
  it("drops the trailing whitespace of one line, as Windows Terminal does without brackets", () => {
    expect(trimPaste("git status\r\n", false)).toBe("git status");
    expect(trimPaste("cd x \t\n\n", false)).toBe("cd x");
    expect(trimPaste("  kept in front ", false)).toBe("  kept in front");
  });

  it("leaves several lines as they are", () => {
    expect(trimPaste("a\nb\n", false)).toBe("a\nb\n");
    expect(trimPaste("\nb", false)).toBe("\nb");
  });

  it("leaves nothing of whitespace alone", () => {
    expect(trimPaste(" \r\n", false)).toBe("");
  });

  it("changes nothing for a program that asked for bracketed paste", () => {
    expect(trimPaste("git status\r\n", true)).toBe("git status\r\n");
  });
});

import { describe, expect, it } from "vitest";
import { shownName } from "./shownName";

describe("a name as it is shown before running it", () => {
  it("writes out what turns the text around or cannot be seen", () => {
    expect(shownName("photo\u202Egpj.exe")).toBe("photo[U+202E]gpj.exe");
    expect(shownName("a\u200B\u2066b\u00A0\u3164\u2800.cmd")).toBe(
      "a[U+200B][U+2066]b[U+00A0][U+3164][U+2800].cmd",
    );
    expect(shownName("x\u{E0041}.bat")).toBe("x[U+E0041].bat");
  });

  it("leaves ordinary names as they are", () => {
    for (const name of ["a file (2).exe", "caf\u00e9.txt", "\u65e5\u672c.bat", "C:\\a\\b.ps1"]) {
      expect(shownName(name)).toBe(name);
    }
  });
});

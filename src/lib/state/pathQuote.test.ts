import { describe, expect, it } from "vitest";
import { claudeIn, quotePath, shellOf, type Shell } from "./pathQuote";

// Per shell: the path, then what is typed for it.
const tables: Record<Shell, [string, string][]> = {
  powershell: [
    [String.raw`C:\a\b.txt`, String.raw`C:\a\b.txt`],
    [String.raw`C:\a b\c`, String.raw`"C:\a b\c"`],
    [String.raw`C:\a&b`, String.raw`"C:\a&b"`],
    ["a;b", '"a;b"'],
    ["a(1)", '"a(1)"'],
    ["a,b", '"a,b"'],
    ["@a", '"@a"'],
    ["#a", '"#a"'],
    ["it's", `"it's"`],
    ["it\u2019s", '"it\u2019s"'],
    ["-echo", '"-echo"'],
    ["\u2013echo", '"\u2013echo"'],
    ["1kb", '"1kb"'],
    ["1.txt", "1.txt"],
    ["1.d", '"1.d"'],
    ["0x1f", '"0x1f"'],
    ["2024.log", "2024.log"],
    ["a\u0085b", '"a\u0085b"'],
    ["$(echo)", "'$(echo)'"],
    ["a`b", "'a`b'"],
    ["$it's\u2019", "'$it''s\u2019\u2019'"],
    ["a\u201db", "'a\u201db'"],
  ],
  cmd: [
    [String.raw`C:\a\it's$x.txt`, String.raw`C:\a\it's$x.txt`],
    ["a b", '"a b"'],
    ["a&b|c", '"a&b|c"'],
    ["a^(b);c,d=e", '"a^(b);c,d=e"'],
    ["100%", '"100%"'],
    ["a\u0085b", '"a\u0085b"'],
    ["%echo%", '^"^%^echo^%^"'],
    ["a & %b:c=d% !", '^"a ^& ^%^b:c=d^%^ ^!^"'],
    ["%&%", '^"^%^&^%^"'],
  ],
  posix: [
    ["src/a-b_1.txt", "src/a-b_1.txt"],
    [String.raw`C:\a\b`, String.raw`'C:\a\b'`],
    ["a b", "'a b'"],
    ["$(echo)`x`", "'$(echo)`x`'"],
    ["it's", String.raw`'it'\''s'`],
    ["~a", "'~a'"],
    ["{a,b}", "'{a,b}'"],
    ["a!b", "'a!b'"],
    ["é", "é"],
  ],
  fish: [
    ["src/a-b_1.txt", "src/a-b_1.txt"],
    [String.raw`C:\a\b`, String.raw`'C:\\a\\b'`],
    ["$(echo)`x`", "'$(echo)`x`'"],
    ["it's", String.raw`'it\'s'`],
    [String.raw`a\'b`, String.raw`'a\\\'b'`],
  ],
  tcsh: [
    ["src/a-b_1.txt", "src/a-b_1.txt"],
    [String.raw`C:\a\b`, String.raw`'C:\a\b'`],
    ["`echo` $x", "'`echo` $x'"],
    ["it's", String.raw`'it'\''s'`],
    ["a!b", String.raw`'a\!b'`],
  ],
  other: [
    [String.raw`C:\a\b`, String.raw`C:\a\b`],
    ["a b", '"a b"'],
    ["a&$b", '"a&$b"'],
    ["a[1]=~", '"a[1]=~"'],
  ],
};

describe("a path for a shell", () => {
  for (const [shell, rows] of Object.entries(tables)) {
    it(`is quoted by the rules of ${shell}`, () => {
      for (const [path, typed] of rows) expect(quotePath(path, shell as Shell, "no"), path).toBe(typed);
    });
  }

  it("has double quotes for Claude, in every shell", () => {
    for (const shell of Object.keys(tables) as Shell[]) {
      expect(quotePath(String.raw`C:\a\b.png`, shell, "running")).toBe(String.raw`C:\a\b.png`);
      expect(quotePath("a (1).png", shell, "running")).toBe('"a (1).png"');
      expect(quotePath("a&b", shell, "maybe")).toBe('"a&b"');
    }
  });

  it.each(["maybe", "running"] as const)("keeps a shell that may be all there is from expanding it (%s)", (claude) => {
    for (const shell of ["powershell", "posix", "fish", "tcsh"] as const) {
      expect(quotePath("$a.png", shell, claude), shell).toBe("'$a.png'");
      expect(quotePath("a`b.png", shell, claude), shell).toBe("'a`b.png'");
    }
    for (const shell of ["cmd", "other"] as const) expect(quotePath("$a %b%", shell, claude)).toBe('"$a %b%"');
    expect(quotePath("%a%.png", "cmd", claude)).toBe('"%a%.png"');
  });
});

describe("what reads the lines of a tab", () => {
  it("is told from the command of the profile, else from the setting", () => {
    const cases: [string | null, string | null, Shell][] = [
      [null, null, "powershell"],
      [null, "cmd", "cmd"],
      [null, String.raw`C:\Program Files\Git\bin\bash.exe`, "posix"],
      [null, "yash", "other"],
      [null, "fish", "fish"],
      ["tcsh -i", null, "tcsh"],
      ["fish -c make", "cmd", "cmd"],
      [String.raw`"C:\Program Files\Git\bin\bash.exe" -i`, null, "posix"],
      [String.raw`& 'C:\Program Files\Git\bin\bash.exe' --login -i`, null, "posix"],
      ["wsl -d Ubuntu", "cmd", "posix"],
      ["cmd /k prompt", null, "cmd"],
      ["cmd /c build.bat", null, "powershell"],
      ["bash -c make", "cmd", "cmd"],
      ["pwsh -NoProfile", "cmd", "powershell"],
      ["pwsh -File a.ps1", "cmd", "cmd"],
      ["pwsh -NoExit -File a.ps1", "cmd", "powershell"],
      ["npm run dev", "cmd", "cmd"],
      ["nu", null, "other"],
    ];
    for (const [command, setting, shell] of cases) expect(shellOf(command, setting), `${command} ${setting}`).toBe(shell);
  });

  it("knows whether Claude runs", () => {
    expect(claudeIn(true, "working", undefined)).toBe("running");
    expect(claudeIn(true, "waiting", undefined)).toBe("running");
    expect(claudeIn(true, "ended", undefined)).toBe("no");
    expect(claudeIn(true, "unknown", undefined)).toBe("maybe");
    expect(claudeIn(true, undefined, undefined)).toBe("maybe");
    expect(claudeIn(false, undefined, ["claude.exe"])).toBe("running");
    expect(claudeIn(false, undefined, ["node.exe"])).toBe("no");
  });
});

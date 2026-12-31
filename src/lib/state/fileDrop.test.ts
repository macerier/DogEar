import { describe, expect, it } from "vitest";
import {
  offerFor,
  startsWsl,
  terminalPaths,
  treeSpot,
  zoneAt,
  type DropContext,
  type Zone,
} from "./fileDrop";

const zones: Zone[] = [
  { kind: "tabs", box: { left: 200, top: 0, right: 800, bottom: 32 } },
  { kind: "content", box: { left: 200, top: 32, right: 800, bottom: 600 } },
];

const context = (changes: Partial<DropContext> = {}): DropContext => ({
  blocked: false,
  contentCovered: false,
  hasProject: true,
  active: { id: "a", kind: "terminal", running: true },
  own: null,
  kinds: null,
  folder: "C:\\work\\app\\src",
  copying: false,
  ...changes,
});

const plain = { wsl: false, from: null };

describe("the targets of a drop", () => {
  it("finds the zone under the pointer, its far edges excluded", () => {
    expect(zoneAt(zones, 300, 31)?.kind).toBe("tabs");
    expect(zoneAt(zones, 300, 32)?.kind).toBe("content");
    expect(zoneAt(zones, 800, 100)).toBeNull();
    expect(zoneAt(zones, 100, 100)).toBeNull();
  });

  it("says what a release would do on the terminal and on the editor", () => {
    expect(offerFor("content", context(), 1)).toMatchObject({ action: "insert", tabId: "a", label: "Insert path" });
    expect(offerFor("content", context(), 2)?.label).toBe("Insert paths");
    const file = context({ active: { id: "f", kind: "file" } });
    expect(offerFor("content", file, 1)).toMatchObject({ action: "open", label: "Open" });
  });

  it("refuses a terminal that takes no input", () => {
    const ended = context({ active: { id: "a", kind: "terminal", running: false } });
    expect(offerFor("content", ended, 1)).toMatchObject({ action: null, label: "Terminal not running" });
  });

  it("copies into a folder of the tree, but not what is its own", () => {
    expect(offerFor("tree", context(), 1)).toMatchObject({ action: "copy", label: "Copy to src" });
    expect(offerFor("tree", context({ copying: true }), 1)?.action).toBeNull();
    expect(offerFor("tree", context({ own: "tree" }), 1)).toBeNull();
    expect(offerFor("tree", context({ own: "tab" }), 1)).toBeNull();
    expect(offerFor("tree", context({ folder: null }), 1)).toBeNull();
  });

  it("says before the release that folders do not open and files make no project", () => {
    const dirs = context({ kinds: ["dir"], active: { id: "f", kind: "file" } });
    for (const zone of ["content", "tabs"] as const) {
      expect(offerFor(zone, dirs, 1)).toMatchObject({ action: null, label: "Only files can be opened" });
    }
    expect(offerFor("projects", context({ kinds: ["file"] }), 1)?.label).toBe("Only folders can be added");
    // One of the right kind is enough, and one not looked at may be of it.
    expect(offerFor("tabs", context({ kinds: ["dir", "file"] }), 2)?.action).toBe("open");
    expect(offerFor("tabs", context({ kinds: [null] }), 1)?.action).toBe("open");
    expect(offerFor("projects", context({ kinds: [null, "file"] }), 2)?.action).toBe("addProject");
  });

  it("leaves a tab of its own where it was on the tab bar, and opens a row of the tree there", () => {
    expect(offerFor("tabs", context({ own: "tab" }), 1)).toBeNull();
    expect(offerFor("tabs", context({ own: "tree" }), 1)?.action).toBe("open");
  });

  it("takes the folder of a row of the tree, and the root elsewhere", () => {
    const root = "C:\\p";
    const row = (kind: "dir" | "file" | "note", path: string, level: number) => ({ kind, path, level });
    const rows = [
      row("dir", `${root}\\a`, 1),
      row("dir", `${root}\\a\\b`, 2),
      row("file", `${root}\\a\\b\\x`, 3),
      row("file", `${root}\\a\\y`, 2),
      row("dir", `${root}\\c`, 1),
      row("file", `${root}\\z`, 1),
    ];
    const at = (i: number) => treeSpot(rows, i, root);
    expect(at(0)).toEqual({ dir: `${root}\\a`, from: 0, to: 4 });
    expect(at(2)).toEqual({ dir: `${root}\\a\\b`, from: 1, to: 3 });
    expect(at(3)).toEqual({ dir: `${root}\\a`, from: 0, to: 4 });
    expect(at(4)).toEqual({ dir: `${root}\\c`, from: 4, to: 5 });
    for (const i of [5, 6, 40]) expect(at(i)).toEqual({ dir: root, from: -1, to: 6 });
  });

  it("has nothing where there is nothing to drop on", () => {
    for (const zone of ["content", "tabs", "projects", "tree"] as const) {
      expect(offerFor(zone, context({ blocked: true }), 1)).toBeNull();
    }
    expect(offerFor("content", context({ contentCovered: true }), 1)).toBeNull();
    expect(offerFor("content", context({ active: null }), 1)).toBeNull();
    expect(offerFor("tabs", context({ hasProject: false }), 1)).toBeNull();
    expect(offerFor("projects", context({ hasProject: false }), 1)?.action).toBe("addProject");
  });
});

describe("paths in a terminal", () => {
  it("quotes a path where needed, and joins with one space", () => {
    expect(terminalPaths(["C:\\a\\b.png"], plain)).toBe("C:\\a\\b.png");
    expect(terminalPaths(["C:\\a b\\c.png", "D:\\it's&(1).txt"], plain)).toBe(`"C:\\a b\\c.png" "D:\\it's&(1).txt"`);
  });

  it("translates for WSL as Windows Terminal does", () => {
    const wsl = { wsl: true, from: null };
    expect(terminalPaths(["C:\\Data\\it's here.txt"], wsl)).toBe(`'/mnt/c/Data/it'\\''s here.txt'`);
    expect(terminalPaths(["\\\\wsl.localhost\\Ubuntu\\home\\me", "\\\\wsl$\\Ubuntu\\etc"], wsl)).toBe(
      "'/home/me' '/etc'",
    );
    expect(terminalPaths(["\\\\server\\share\\x"], wsl)).toBe("'//server/share/x'");
  });

  it("writes a path inside the folder relative to it, the others in full", () => {
    const from = { wsl: false, from: "C:\\work\\app" };
    expect(terminalPaths(["c:\\Work\\App\\src\\main.ts", "C:\\work\\app2\\x", "C:\\work\\app"], from)).toBe(
      "src\\main.ts C:\\work\\app2\\x C:\\work\\app",
    );
    expect(terminalPaths(["C:\\work\\app\\my docs\\a.md"], from)).toBe(`"my docs\\a.md"`);
    expect(terminalPaths(["C:\\work\\app\\a\\b"], { ...from, wsl: true })).toBe("'a/b'");
  });

  it("writes an image in full for Claude, which attaches it only so", () => {
    const claude = { wsl: false, from: "C:\\work\\app", wholeImages: true };
    expect(terminalPaths(["C:\\work\\app\\a b.PNG", "C:\\work\\app\\a.ts", "C:\\work\\app\\x.jpeg"], claude)).toBe(
      `"C:\\work\\app\\a b.PNG" a.ts C:\\work\\app\\x.jpeg`,
    );
  });

  it("knows a WSL shell written with quotes or the call operator", () => {
    expect(startsWsl(String.raw`& 'C:\Windows\System32\wsl.exe' -d X`)).toBe(true);
    expect(startsWsl("cmd /k wsl")).toBe(false);
  });

  it("knows a WSL shell by its program", () => {
    for (const command of ["wsl", "wsl.exe -d Ubuntu", `"C:\\Windows\\System32\\wsl.exe" ~`, "C:\\x y\\wsl.exe"]) {
      expect(startsWsl(command), command).toBe(true);
    }
    for (const command of [null, "", "pwsh", "C:\\Program Files\\Git\\bin\\bash.exe", "echo wsl", "notwsl.exe"]) {
      expect(startsWsl(command), String(command)).toBe(false);
    }
  });
});

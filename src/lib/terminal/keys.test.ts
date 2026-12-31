import { describe, expect, it } from "vitest";
import { isBrowserShortcut, matchShortcut, type KeyLike, isSystemKey } from "./keys";

function key(code: string, mods: Partial<KeyLike> = {}, altGraph = false): KeyLike {
  return {
    code,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    metaKey: false,
    getModifierState: (m: string) => m === "AltGraph" && altGraph,
    ...mods,
  };
}
const ctrl = { ctrlKey: true };
const ctrlShift = { ctrlKey: true, shiftKey: true };

describe("matchShortcut", () => {
  it("maps the table of the plan", () => {
    expect(matchShortcut(key("KeyT", ctrlShift))).toEqual({ type: "newTab" });
    expect(matchShortcut(key("KeyW", ctrlShift))).toEqual({ type: "closeTab" });
    expect(matchShortcut(key("Tab", ctrl))).toEqual({ type: "stepTab", by: 1 });
    expect(matchShortcut(key("Tab", ctrlShift))).toEqual({ type: "stepTab", by: -1 });
    expect(matchShortcut(key("Digit1", ctrl))).toEqual({ type: "project", index: 0 });
    expect(matchShortcut(key("Digit9", ctrl))).toEqual({ type: "project", index: 8 });
    expect(matchShortcut(key("KeyC", ctrlShift))).toEqual({ type: "copy" });
    expect(matchShortcut(key("KeyC", ctrl))).toEqual({ type: "copyIfSelection" });
    expect(matchShortcut(key("KeyV", ctrl))).toEqual({ type: "paste" });
    expect(matchShortcut(key("KeyV", ctrlShift))).toEqual({ type: "paste" });
    expect(matchShortcut(key("Enter", { shiftKey: true }))).toEqual({ type: "shiftEnter" });
  });

  it("takes Ctrl+Shift+F for the project filter, and leaves Ctrl+F to the program", () => {
    expect(matchShortcut(key("KeyF", ctrlShift))).toEqual({ type: "filterProjects" });
    expect(isBrowserShortcut(key("KeyF", ctrlShift))).toBe(true);
    expect(matchShortcut(key("KeyF", ctrl))).toBeNull();
  });

  it("zooms with Ctrl and plus, minus or zero, on both sets of keys", () => {
    for (const code of ["Equal", "NumpadAdd"]) {
      expect(matchShortcut(key(code, ctrl))).toEqual({ type: "zoom", zoom: "in" });
      // Plus is Shift and = on the main keys.
      expect(matchShortcut(key(code, ctrlShift))).toEqual({ type: "zoom", zoom: "in" });
    }
    for (const code of ["Minus", "NumpadSubtract"]) {
      expect(matchShortcut(key(code, ctrl))).toEqual({ type: "zoom", zoom: "out" });
    }
    for (const code of ["Digit0", "Numpad0"]) {
      expect(matchShortcut(key(code, ctrl))).toEqual({ type: "zoom", zoom: "reset" });
    }
    expect(matchShortcut(key("Equal"))).toBeNull();
    expect(matchShortcut(key("Minus", { ctrlKey: true, altKey: true }))).toBeNull();
  });

  it("leaves Ctrl+_ to the program, which is undo in Claude Code", () => {
    expect(matchShortcut(key("Minus", ctrlShift))).toBeNull();
  });

  it("takes F6 only without modifiers", () => {
    expect(matchShortcut(key("F6"))).toEqual({ type: "toggleFocus" });
    for (const mods of [{ shiftKey: true }, ctrl, ctrlShift, { altKey: true }, { metaKey: true }]) {
      expect(matchShortcut(key("F6", mods))).toBeNull();
    }
    expect(matchShortcut(key("F6", {}, true))).toBeNull();
  });

  it("never matches with AltGr, which Windows reports as Ctrl+Alt", () => {
    for (const code of ["Digit1", "KeyC", "KeyV", "Tab"]) {
      expect(matchShortcut(key(code, { ctrlKey: true, altKey: true }))).toBeNull();
      expect(matchShortcut(key(code, ctrl, true))).toBeNull();
    }
  });

  it("leaves everything else to the terminal", () => {
    for (const code of ["KeyT", "KeyW", "KeyR", "KeyO", "KeyL", "KeyA"]) {
      expect(matchShortcut(key(code, ctrl))).toBeNull();
    }
    expect(matchShortcut(key("Escape"))).toBeNull();
    expect(matchShortcut(key("Enter"))).toBeNull();
    expect(matchShortcut(key("Tab", { shiftKey: true }))).toBeNull();
    expect(matchShortcut(key("Digit1", ctrlShift))).toBeNull();
    expect(matchShortcut(key("KeyC", { metaKey: true, ctrlKey: true }))).toBeNull();
  });
});

describe("isBrowserShortcut", () => {
  it("names the WebView shortcuts that would harm the app", () => {
    expect(isBrowserShortcut(key("F5"))).toBe(true);
    for (const code of ["KeyR", "KeyP", "Equal", "Minus", "Digit0", "NumpadAdd"]) {
      expect(isBrowserShortcut(key(code, ctrl))).toBe(true);
    }
    expect(isBrowserShortcut(key("KeyR", ctrlShift))).toBe(true);
  });

  it("ignores ordinary typing, AltGr and clipboard keys", () => {
    expect(isBrowserShortcut(key("KeyR"))).toBe(false);
    expect(isBrowserShortcut(key("Digit0", { ctrlKey: true, altKey: true }))).toBe(false);
    expect(isBrowserShortcut(key("KeyV", ctrl))).toBe(false);
    expect(isBrowserShortcut(key("KeyC", ctrl))).toBe(false);
  });
});

describe("isSystemKey", () => {
  const key = (code: string, extra: object = {}) => ({
    code,
    ctrlKey: false,
    shiftKey: false,
    altKey: true,
    metaKey: false,
    getModifierState: () => false,
    ...extra,
  });

  it("leaves Alt+F4 and Alt+Space to Windows", () => {
    expect(isSystemKey(key("F4"))).toBe(true);
    expect(isSystemKey(key("Space"))).toBe(true);
  });

  it("gives every other combination to the terminal", () => {
    for (const code of ["KeyV", "KeyP", "KeyT", "Enter", "F5", "ArrowLeft"]) {
      expect(isSystemKey(key(code))).toBe(false);
    }
    expect(isSystemKey(key("Space", { altKey: false }))).toBe(false);
    expect(isSystemKey(key("F4", { ctrlKey: true }))).toBe(false);
    expect(isSystemKey(key("Space", { getModifierState: () => true }))).toBe(false);
  });
});

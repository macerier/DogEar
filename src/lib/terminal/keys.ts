// The application's shortcuts. Everything not listed here belongs to the terminal.
import type { Zoom } from "./zoom";

export interface KeyLike {
  code: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  getModifierState(key: string): boolean;
}

export type Shortcut =
  | { type: "newTab" | "closeTab" | "copy" | "copyIfSelection" | "paste" | "shiftEnter" | "toggleFocus" }
  | { type: "stepTab"; by: 1 | -1 }
  | { type: "zoom"; zoom: Zoom }
  | { type: "project"; index: number }
  /** `always` is the one no terminal program gets. */
  | { type: "quickOpen"; always: boolean };

const ZOOM: Record<string, Zoom> = {
  Equal: "in",
  NumpadAdd: "in",
  Minus: "out",
  NumpadSubtract: "out",
  Digit0: "reset",
  Numpad0: "reset",
};

/** AltGr arrives as Ctrl+Alt on Windows and types characters; it is never a shortcut. */
function modified(e: KeyLike): boolean {
  return e.altKey || e.metaKey || e.getModifierState("AltGraph");
}

export function matchShortcut(e: KeyLike): Shortcut | null {
  if (modified(e)) return null;
  if (!e.ctrlKey) {
    if (e.shiftKey) return e.code === "Enter" ? { type: "shiftEnter" } : null;
    // With a modifier F6 is the program's.
    return e.code === "F6" ? { type: "toggleFocus" } : null;
  }
  if (e.code === "Tab") return { type: "stepTab", by: e.shiftKey ? -1 : 1 };
  if (e.code === "KeyV") return { type: "paste" };
  if (e.code === "KeyP") return { type: "quickOpen", always: e.shiftKey };
  if (e.shiftKey) {
    if (e.code === "KeyT") return { type: "newTab" };
    if (e.code === "KeyW") return { type: "closeTab" };
    if (e.code === "KeyC") return { type: "copy" };
    // Plus is Shift and = on most layouts. Shift and minus is Ctrl+_, undo in Claude Code.
    return ZOOM[e.code] === "in" ? { type: "zoom", zoom: "in" } : null;
  }
  if (e.code === "KeyC") return { type: "copyIfSelection" };
  if (Object.hasOwn(ZOOM, e.code)) return { type: "zoom", zoom: ZOOM[e.code] };
  const digit = /^Digit([1-9])$/.exec(e.code);
  return digit ? { type: "project", index: Number(digit[1]) - 1 } : null;
}

/** Alt+F4 closes the window and Alt+Space opens its menu: both are left to Windows. */
export function isSystemKey(e: KeyLike): boolean {
  if (e.ctrlKey || e.metaKey || e.getModifierState("AltGraph")) return false;
  return e.altKey && (e.code === "F4" || e.code === "Space");
}

const WITH_CTRL = new Set([
  ...["KeyR", "KeyP", "KeyF", "KeyG", "KeyH", "KeyJ", "KeyN", "KeyO", "KeyS", "KeyU"],
  ...["Equal", "Minus", "Digit0", "NumpadAdd", "NumpadSubtract", "Numpad0", "F5"],
]);

/** Reload, print, find, zoom and the like. The page suppresses them; the terminal still gets the key. */
export function isBrowserShortcut(e: KeyLike): boolean {
  if (e.getModifierState("AltGraph")) return false;
  if (e.altKey) return !e.ctrlKey && (e.code === "ArrowLeft" || e.code === "ArrowRight");
  if (e.ctrlKey) return WITH_CTRL.has(e.code);
  return e.code === "F3" || e.code === "F5" || e.code === "F7";
}

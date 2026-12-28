// When Ctrl+P is the page's and when the terminal's.

/** Claude Code has `ctrl+x ctrl+p`: the second key is its own for this long. */
export const CHORD_MS = 3000;

const MODIFIERS = new Set(["Control", "Shift", "Alt", "AltGraph", "Meta"]);

/** Remembers, for each terminal, whether the key before was Ctrl+X. */
export class ChordWatch {
  private armed = new Map<string, number>();

  /** Takes a key press of the terminal; true when it follows Ctrl+X closely enough. */
  press(tabId: string, e: KeyboardEvent): boolean {
    if (e.repeat || MODIFIERS.has(e.key)) return false;
    const at = this.armed.get(tabId);
    const ctrlX = e.code === "KeyX" && e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey;
    if (ctrlX) this.armed.set(tabId, Date.now());
    else this.armed.delete(tabId);
    return at !== undefined && Date.now() - at < CHORD_MS;
  }
}

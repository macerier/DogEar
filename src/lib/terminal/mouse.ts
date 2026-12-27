// What the mouse does besides what xterm.js does with it, as in Windows Terminal.

export type RightClick = "program" | "paste" | "menu";

/** `captured`: the program asked for the mouse, and only Shift gets past it. */
export function rightClick(click: { copyOnSelect: boolean; captured: boolean; shift: boolean }): RightClick {
  if (click.captured && !click.shift) return "program";
  return click.copyOnSelect ? "paste" : "menu";
}

export interface SelectionStart {
  button: number;
  shiftKey: boolean;
  /** Dragging the scrollbar selects nothing, and must not copy the old selection again. */
  onScrollbar: boolean;
}

/** From a press of the left button on the text to its release, for copy on select. */
export class SelectionGesture {
  private running = false;

  down({ button, shiftKey, onScrollbar }: SelectionStart, captured: boolean): void {
    if (button === 0) this.running = !onScrollbar && (!captured || shiftKey);
  }

  /** What the finished gesture puts on the clipboard, if anything. */
  up(button: number, copyOnSelect: boolean, selection: () => string): string | null {
    if (button !== 0 || !this.running) return null;
    this.running = false;
    return (copyOnSelect && selection()) || null;
  }
}

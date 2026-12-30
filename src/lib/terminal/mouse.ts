// What the mouse does besides what xterm.js does with it, as in Windows Terminal.

export type RightClick = "program" | "paste" | "menu";

/** `captured`: the program asked for the mouse, and only Shift gets past it. */
export function rightClick(click: { copyOnSelect: boolean; captured: boolean; shift: boolean }): RightClick {
  if (click.captured && !click.shift) return "program";
  return click.copyOnSelect ? "paste" : "menu";
}

/**
 * A press that will open the link under it stays here: a program with the mouse would open it too.
 * Neither the press nor its release is then reported. Shift already keeps a click from the program.
 */
export function keepsForLink(
  press: { button: number; buttons: number; ctrlKey: boolean; shiftKey: boolean },
  captured: boolean,
  overLink: boolean,
): boolean {
  // With another button held the program would still be told of this release.
  return captured && overLink && press.button === 0 && press.ctrlKey && !press.shiftKey && !(press.buttons & ~1);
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

  /** The press was elsewhere: the release of an earlier one here was never seen. */
  drop(): void {
    this.running = false;
  }

  /** What the finished gesture puts on the clipboard, if anything. */
  up(button: number, copyOnSelect: boolean, selection: () => string): string | null {
    if (button !== 0 || !this.running) return null;
    this.running = false;
    return (copyOnSelect && selection()) || null;
  }
}

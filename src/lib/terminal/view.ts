// What the session layer needs from a terminal; xtermView.ts is the real one.
import type { Settings } from "../contract";
import type { Box } from "../panes/geometry";

export interface Size {
  cols: number;
  rows: number;
}

export interface Disposable {
  dispose(): void;
}

export interface Renderer extends Disposable {
  /** Its context is gone, which is reported only after a while. */
  lost?(): boolean;
}

export interface ViewEvents {
  data(data: string | Uint8Array): void;
  resize(cols: number, rows: number): void;
  paste(text: string, hasImage: boolean): void;
}

export interface TerminalView extends Size {
  write(data: string | Uint8Array, done?: () => void): void;
  show(): void;
  hide(): void;
  /** Where it lies in the host, by style only; null: it fills the host. */
  place(box: Box | null): void;
  /** Into the host of another window, with all it holds; to be placed, shown and fitted after. */
  moveTo(host: HTMLElement): void;
  /** Adapts to the container; only meaningful while shown. */
  fit(): void;
  /** Laid out unseen for one fit, when no terminal is on screen; `ready` runs before the fit. */
  measure(ready: () => void): void;
  /** A size measured on another terminal. */
  resize(size: Size): void;
  focus(): void;
  /** As if the user had typed it. */
  input(data: string): void;
  /** Bracketed when the application asked for it. */
  paste(text: string): void;
  readonly bracketedPaste: boolean;
  /** Takes on the look and the scrollback of the settings; a change of font needs a new fit. */
  configure(settings: Settings): void;
  /** The selected text as it should be copied. */
  getSelection(): string;
  /** Something is selected, and cleaning leaves nothing of it to copy. */
  blankSelection(): boolean;
  clearSelection(): void;
  /**
   * The main screen and its scrollback as they are kept between restarts; null while there is
   * nothing to tell. Output waits meanwhile.
   */
  history(): Promise<string | null>;
  /** From here on, `history` leaves out what the terminal holds now. */
  forgetHistory(): void;
  /** Null when WebGL cannot start. */
  attachWebgl(onContextLoss: () => void): Renderer | null;
  dispose(): void;
}

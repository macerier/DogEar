// A terminal without a screen, for tests of everything above xterm.
import type { Settings } from "../contract";
import type { Size, TerminalView, ViewEvents } from "../terminal/view";

export class FakeView implements TerminalView {
  cols: number;
  rows: number;
  /** Size the container would give this terminal at the next fit. */
  fitsTo = { cols: 120, rows: 40 };
  written: string[] = [];
  pending: (() => void)[] = [];
  pasted: string[] = [];
  visible = false;
  disposed = false;
  fits = 0;
  focused = 0;
  webgl = false;
  webglAttached = 0;
  selection = "";
  bracketedPaste = false;
  scrollback = 5000;
  configured: Settings[] = [];
  loseContext: (() => void) | null = null;

  constructor(
    readonly events: ViewEvents,
    size = { cols: 80, rows: 24 },
  ) {
    this.cols = size.cols;
    this.rows = size.rows;
  }

  write(data: string | Uint8Array, done?: () => void): void {
    this.written.push(typeof data === "string" ? data : new TextDecoder().decode(data));
    if (done) this.pending.push(done);
  }
  configure(settings: Settings): void {
    this.scrollback = settings.scrollback;
    this.configured.push(settings);
  }
  /** Simulates xterm finishing to parse everything queued. */
  parse(): void {
    for (const done of this.pending.splice(0)) done();
  }
  type(data: string): void {
    this.events.data(data);
  }
  show(): void {
    this.visible = true;
  }
  hide(): void {
    this.visible = false;
  }
  fit(): void {
    this.fits += 1;
    const { cols, rows } = this.fitsTo;
    if (cols === this.cols && rows === this.rows) return;
    this.cols = cols;
    this.rows = rows;
    this.events.resize(cols, rows);
  }
  resize({ cols, rows }: Size): void {
    if (cols === this.cols && rows === this.rows) return;
    this.cols = cols;
    this.rows = rows;
    this.events.resize(cols, rows);
  }
  measure(ready: () => void): void {
    ready();
    this.fit();
  }
  focus(): void {
    this.focused += 1;
  }
  input(data: string): void {
    this.events.data(data);
  }
  /** What `history` answers; `forgotten` is how often it was told to leave the past out. */
  text = "";
  forgotten = 0;
  async history(): Promise<string | null> {
    return this.text;
  }
  forgetHistory(): void {
    this.forgotten += 1;
    this.text = "";
  }
  paste(text: string): void {
    this.pasted.push(text);
    this.events.data(text);
  }
  getSelection(): string {
    return this.selection;
  }
  blank = false;
  blankSelection(): boolean {
    return this.blank;
  }
  clearSelection(): void {
    this.selection = "";
  }
  attachWebgl(onLoss: () => void) {
    this.webgl = true;
    this.webglAttached += 1;
    this.loseContext = () => {
      this.webgl = false;
      onLoss();
    };
    return { dispose: () => (this.webgl = false) };
  }
  dispose(): void {
    this.disposed = true;
  }
}

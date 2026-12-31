import type { Backend, PtyRef, StartKind } from "../contract";
import { restored } from "./history";
import type { Size, TerminalView, ViewEvents } from "./view";

export const ACK_STEP = 32 * 1024;
/** Bytes below one step are acked after this much quiet, so they cannot pile up. */
const ACK_IDLE_MS = 100;
/** A window drag changes the size many times a second; the shell hears of it this often at most. */
export const RESIZE_MS = 50;
/** While a separator is dragged, a size is told only once it has stayed this long. */
export const RESIZE_STILL_MS = 200;
/** How often the text of the shell tabs that changed is saved. */
export const HISTORY_SAVE_MS = 10_000;
/**
 * A tab is read again only after this many times what its last read took: its output waits
 * meanwhile, which a very long scrollback must not make felt every round.
 */
const PAUSE_PER_READ = 50;
/**
 * Leaves the alternate screen, soft-resets, and switches off mouse, focus and bracketed paste
 * reporting, so modes left by a dead program do not survive. The buffer is kept.
 */
const RESET_MODES =
  "\x1b[?1047l\x1b[!p\x1b[?9l\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?1016l\x1b[?1004l\x1b[?2004l";

export interface SessionHooks {
  restart(tabId: string): void;
  paste(tabId: string, text: string, hasImage: boolean): void;
  error(message: string): void;
}

/** One tab's terminal, across the starts of its shell. */
export class TerminalSession {
  readonly view: TerminalView;
  generation = 0;
  /** The shell ended or never started; only Enter does something. */
  stopped = false;
  private disposed = false;
  private writes: Promise<unknown> = Promise.resolve();
  private unacked = 0;
  private ackTimer: ReturnType<typeof setTimeout> | undefined;
  private encoder = new TextEncoder();
  /** The size the shell was last told, and the one it has yet to hear. */
  private sent: Size | undefined;
  private wanted: Size | undefined;
  private resizeTimer: ReturnType<typeof setTimeout> | undefined;
  private held = false;
  /** What runs; unknown until a start has answered, and nothing is saved until then. */
  private kind: StartKind | undefined;
  /** Something was run here: a new shell that only greets must not replace the saved text. */
  private touched = false;
  private typed = false;
  /** There is output that is not saved. */
  private dirty = false;
  /** No periodic read before this. */
  private notBefore = 0;

  constructor(
    readonly tabId: string,
    private backend: Backend,
    createView: (events: ViewEvents) => TerminalView,
    private hooks: SessionHooks,
  ) {
    this.view = createView({
      data: (data) => this.onInput(data),
      resize: (cols, rows) => this.onResize({ cols, rows }),
      paste: (text, hasImage) => hooks.paste(tabId, text, hasImage),
    });
  }

  private get ref(): PtyRef {
    return { tabId: this.tabId, generation: this.generation };
  }

  start(generation: number): Promise<void> {
    const first = !this.generation;
    if (!first) {
      const { rows } = this.view;
      // ConPTY clears the screen as it starts: the old screen goes into the scrollback first.
      const scroll = "\r\n".repeat(rows);
      this.view.write(`${RESET_MODES}\r\n\x1b[90m----- restarted -----\x1b[0m${scroll}\x1b[H`);
    }
    this.generation = generation;
    this.stopped = false;
    this.typed = false;
    this.resetAck();
    this.resetResize();
    this.kind = undefined;
    this.sent = undefined;
    const begin = async () => {
      if (this.disposed || generation !== this.generation) return;
      const { cols, rows } = this.view;
      this.sent = { cols, rows };
      const kind = await this.backend.ptyStart(this.ref, cols, rows, (chunk) =>
        this.receive(generation, chunk),
      );
      if (generation === this.generation) this.kind = kind;
    };
    const started = first ? this.restore().then(begin) : begin();
    this.writes = started.catch(() => {});
    return started;
  }

  /** The text of the session before the restart of the application, above the new shell. */
  private async restore(): Promise<void> {
    // A history that cannot be read must not keep the shell from starting.
    const saved = await this.backend.historyLoad(this.tabId).catch(() => null);
    if (saved && !this.disposed) this.view.write(restored(saved.text, saved.savedAt, this.view.rows));
  }

  /** The shell alone or a command; Claude redraws its conversation by itself. */
  private get savable(): boolean {
    return this.kind === "plain" ? this.touched : this.kind === "command";
  }

  /** Whether the user has typed anything since the last start. */
  get used(): boolean {
    return this.typed;
  }

  get unsaved(): boolean {
    return !this.disposed && this.dirty && this.savable;
  }

  /** `last`: the application is closing, so no pause is kept. */
  async save(last = false): Promise<void> {
    if (!this.unsaved || (!last && performance.now() < this.notBefore)) return;
    this.dirty = false;
    try {
      const started = performance.now();
      const text = await this.view.history();
      const pause = PAUSE_PER_READ * (performance.now() - started);
      // A shorter one would only fight with the round's own timing.
      this.notBefore = pause > HISTORY_SAVE_MS ? started + pause : 0;
      if (text === null) this.dirty = true;
      else if (text && !this.disposed && this.savable) await this.backend.historySave(this.tabId, text);
    } catch {
      // The next round tries again. Nothing is said: a notice must never carry the text.
      this.dirty = true;
    }
  }

  /** The user had the saved history cleared: what is on screen now is not written again. */
  forgetHistory(): void {
    this.view.forgetHistory();
    this.touched = false;
    this.dirty = false;
  }

  /** Whatever the terminal holds is to be written again. */
  changed(): void {
    this.dirty = true;
    this.notBefore = 0;
  }

  /** The resume failed (or a session started after all): the tab is a plain shell, or is not. */
  resumeFailed(failed: boolean): void {
    this.kind = failed ? "plain" : "claude";
    // Its file was taken when Claude was started; this puts the text back.
    this.touched ||= failed;
    this.dirty ||= failed;
  }

  private receive(generation: number, chunk: Uint8Array): void {
    if (this.disposed || generation !== this.generation) return;
    this.dirty = true;
    this.view.write(chunk, () => this.parsed(generation, chunk.length));
  }

  private parsed(generation: number, bytes: number): void {
    if (this.disposed || generation !== this.generation) return;
    this.unacked += bytes;
    if (this.unacked >= ACK_STEP) this.ack();
    else this.ackTimer ??= setTimeout(() => this.ack(), ACK_IDLE_MS);
  }

  private ack(): void {
    const bytes = this.unacked;
    this.resetAck();
    if (bytes) this.backend.ptyAck(this.ref, bytes).catch((e) => this.hooks.error(String(e)));
  }

  private resetAck(): void {
    clearTimeout(this.ackTimer);
    this.ackTimer = undefined;
    this.unacked = 0;
  }

  /** Chained so that two calls can never overtake each other. */
  private enqueue(call: (ref: PtyRef) => Promise<void>): void {
    const ref = this.ref;
    this.writes = this.writes
      .then(() => (this.disposed || this.stopped ? undefined : call(ref)))
      .catch((e) => this.hooks.error(String(e)));
  }

  private onInput(data: string | Uint8Array): void {
    if (this.disposed) return;
    if (this.stopped) {
      if (data === "\r") this.hooks.restart(this.tabId);
      return;
    }
    if (!this.generation) return;
    // Enter: typed or pasted by the user, never part of what the terminal answers by itself.
    if (typeof data === "string" && data.includes("\r")) this.touched = true;
    // What the terminal answers by itself starts with Escape.
    if (typeof data === "string" && !data.startsWith("\x1b")) this.typed = true;
    const bytes = typeof data === "string" ? this.encoder.encode(data) : data;
    this.enqueue((ref) => this.backend.ptyWrite(ref, bytes));
  }

  private onResize(size: Size): void {
    if (this.disposed || this.stopped || !this.generation) return;
    this.wanted = size;
    if (this.held) this.sendResizeIn(RESIZE_STILL_MS);
    else if (this.resizeTimer === undefined) this.sendResize();
  }

  /** While on, only a size that stays is told; switching off tells the last one at once. */
  holdResizes(on: boolean): void {
    if (on === this.held) return;
    this.held = on;
    if (on) return;
    clearTimeout(this.resizeTimer);
    this.resizeTimer = undefined;
    this.sendResize();
  }

  /** At once, then again after the pause if the size changed meanwhile. */
  private sendResize(): void {
    const size = this.wanted;
    this.wanted = undefined;
    if (!size || (size.cols === this.sent?.cols && size.rows === this.sent.rows)) return;
    this.sent = size;
    this.enqueue((ref) => this.backend.ptyResize(ref, size.cols, size.rows));
    this.sendResizeIn(RESIZE_MS);
  }

  private sendResizeIn(ms: number): void {
    clearTimeout(this.resizeTimer);
    this.resizeTimer = setTimeout(() => {
      this.resizeTimer = undefined;
      this.sendResize();
    }, ms);
  }

  private resetResize(): void {
    clearTimeout(this.resizeTimer);
    this.resizeTimer = undefined;
    this.wanted = undefined;
  }

  stop(message: string): void {
    if (this.disposed) return;
    this.stopped = true;
    this.view.write(`${RESET_MODES}\r\n\x1b[90m[${message} - press Enter to restart]\x1b[0m\r\n`);
  }

  input(data: string): void {
    if (!this.disposed) this.view.input(data);
  }

  paste(text: string): void {
    if (!this.disposed && !this.stopped) this.view.paste(text);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.resetAck();
    this.resetResize();
    this.view.dispose();
  }
}

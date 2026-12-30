// Keeps the secondary windows on screen the same as those of the snapshots, however fast they
// come: each is opened once and let go once. How that is done is the opener's.

/** Takes everything out of the window, then has it destroyed. */
export type LetGo = () => Promise<void>;

/**
 * Resolves once the window shows its tabs. Aborted, it is not wanted any more: the opener may stop
 * half way, and then cleans up by itself.
 */
export type WindowOpener = (id: string, signal: AbortSignal) => Promise<LetGo | null>;

/** Before each attempt to open one. */
const WAITS_MS = [0, 200, 1000];

interface Held {
  stop: AbortController;
  opened: Promise<LetGo | null>;
}

export class WorkWindows {
  private held = new Map<string, Held>();

  constructor(
    private open: WindowOpener,
    /** It could not be opened: its tabs are nowhere on screen. */
    private failed: (id: string, error: unknown) => void,
  ) {}

  follow(ids: readonly string[]): void {
    for (const [id, { stop, opened }] of this.held) {
      if (ids.includes(id)) continue;
      this.held.delete(id);
      stop.abort();
      void opened.then((letGo) => letGo?.()).catch((error) => console.error("Window not let go", error));
    }
    for (const id of ids) {
      if (this.held.has(id)) continue;
      const stop = new AbortController();
      this.held.set(id, { stop, opened: this.attempt(id, stop.signal) });
    }
  }

  private async attempt(id: string, signal: AbortSignal): Promise<LetGo | null> {
    let last: unknown;
    for (const wait of WAITS_MS) {
      if (wait) await new Promise((done) => setTimeout(done, wait));
      if (signal.aborted) return null;
      try {
        return await this.open(id, signal);
      } catch (error) {
        last = error;
      }
    }
    if (!signal.aborted) this.failed(id, last);
    return null;
  }
}

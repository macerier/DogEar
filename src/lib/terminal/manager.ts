// Owns the terminals. They live here, outside the components: switching only hides them.
import type { Backend, Settings } from "../contract";
import { TerminalSession, type SessionHooks } from "./session";
import type { Size, TerminalView, ViewEvents } from "./view";
import { WebglPool } from "./webglPool";

export type ViewFactory = (tabId: string, events: ViewEvents, size: Size) => TerminalView;

export class TerminalManager {
  visibleId: string | null = null;
  private sessions = new Map<string, TerminalSession>();
  private unshown = new Set<string>();
  private pool: WebglPool;
  /** Size last measured, used to start the hidden ones. */
  private size: Size = { cols: 80, rows: 24 };

  constructor(
    private backend: Backend,
    private createView: ViewFactory,
    private hooks: SessionHooks,
    webglLimit: number,
  ) {
    // The renderers differ in cell width, so a change of renderer needs a new fit.
    this.pool = new WebglPool(webglLimit, (tabId) => {
      if (tabId === this.visibleId) this.fitVisible();
    });
  }

  get(tabId: string): TerminalSession | undefined {
    return this.sessions.get(tabId);
  }

  get visible(): TerminalSession | undefined {
    return this.visibleId ? this.sessions.get(this.visibleId) : undefined;
  }

  ids(): string[] {
    return [...this.sessions.keys()];
  }

  ensure(tabId: string): TerminalSession {
    let session = this.sessions.get(tabId);
    if (!session) {
      session = new TerminalSession(
        tabId,
        this.backend,
        (events) => this.createView(tabId, events, this.size),
        this.hooks,
      );
      this.sessions.set(tabId, session);
      this.unshown.add(tabId);
    }
    return session;
  }

  show(tabId: string | null): void {
    if (tabId === this.visibleId) return;
    this.visible?.view.hide();
    this.visibleId = tabId;
    const session = this.visible;
    if (!session) return;
    this.unshown.delete(session.tabId);
    session.view.show();
    // Before the fit: the size must be measured with the renderer that will draw.
    this.pool.shown(session.tabId, session.view);
    this.refit();
  }

  /** With no terminal on screen, one is measured unseen, so that what starts gets the real size. */
  measure(tabId: string): void {
    if (this.visibleId) return;
    const { view } = this.ensure(tabId);
    view.measure(() => this.pool.shown(tabId, view));
    this.size = { cols: view.cols, rows: view.rows };
  }

  /** The area changed: the terminals never shown take the new size too. */
  refit(): void {
    if (this.visibleId) {
      this.fitVisible();
      for (const id of this.unshown) this.sessions.get(id)!.view.resize(this.size);
      return;
    }
    const [first, ...rest] = this.unshown;
    if (first === undefined) return;
    this.measure(first);
    for (const id of rest) this.sessions.get(id)!.view.resize(this.size);
  }

  private fitVisible(): void {
    const view = this.visible?.view;
    if (!view) return;
    view.fit();
    this.size = { cols: view.cols, rows: view.rows };
  }

  /** New settings: the look and the scrollback at once, the renderer limit from the next switch. */
  configure(settings: Settings): void {
    for (const session of this.sessions.values()) session.view.configure(settings);
    this.pool.limit = settings.webglLimit;
    // The others are fitted when they are shown.
    this.fitVisible();
  }

  private saves: Promise<void> = Promise.resolve();

  /**
   * One tab after the other, the one on screen first; resolves when everything asked for so far
   * is written. `last`: the application is closing.
   */
  saveHistory(last = false): Promise<void> {
    this.saves = this.saves.then(async () => {
      const { visible } = this;
      const rest = [...this.sessions.values()].filter((session) => session !== visible);
      for (const session of visible ? [visible, ...rest] : rest) await session.save(last);
    });
    return this.saves;
  }

  /** `clear` removes the files; nothing still being written may come after it. */
  async clearHistory(clear: () => Promise<void>): Promise<void> {
    for (const session of this.sessions.values()) session.forgetHistory();
    await this.saves;
    await clear();
  }

  /** Saving was switched on again: the files are gone, so every tab has news. */
  historyEnabled(): void {
    for (const session of this.sessions.values()) session.changed();
  }

  focusVisible(): void {
    this.visible?.view.focus();
  }

  dispose(tabId: string): void {
    this.pool.remove(tabId);
    this.sessions.get(tabId)?.dispose();
    this.sessions.delete(tabId);
    this.unshown.delete(tabId);
    if (this.visibleId === tabId) this.visibleId = null;
  }
}

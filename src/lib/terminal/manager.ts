// Owns the terminals. They live here, outside the components: switching only hides them.
import type { Backend, Settings } from "../contract";
import type { Box } from "../panes/geometry";
import { TerminalSession, type SessionHooks } from "./session";
import type { Size, TerminalView, ViewEvents } from "./view";
import { WebglPool } from "./webglPool";

/** `window`: the one the terminal is for. */
export type ViewFactory = (tabId: string, events: ViewEvents, size: Size, window: string) => TerminalView;

/** The window that is always there. */
const MAIN = "main";

/** Around the text, inside the rectangle of its pane. */
export const PANE_MARGIN = { top: 6, left: 8 };
/** While a separator is dragged: a fit reflows the whole scrollback. */
export const DRAG_FIT_MS = 100;

/** A rectangle of a pane; null is the one pane that fills the host, which has its own margin. */
type Pane = Box | null;

const inside = (pane: Pane): Box | null =>
  pane && {
    x: pane.x + PANE_MARGIN.left,
    y: pane.y + PANE_MARGIN.top,
    width: Math.max(0, pane.width - PANE_MARGIN.left),
    height: Math.max(0, pane.height - PANE_MARGIN.top),
  };

const keyOf = (pane: Pane) => (pane ? `${pane.x} ${pane.y} ${pane.width} ${pane.height}` : "");
const shapeOf = (panes: Map<string, Pane>) => [...panes.values()].map(keyOf).sort().join();

/** What one window shows of the terminals. */
class Screen {
  /** The focused terminal on screen. */
  visibleId: string | null = null;
  /** Size of the focused pane as last measured, used to start the hidden ones. */
  size: Size = { cols: 80, rows: 24 };
  /** The panes asked for, by tab; a tab without a terminal (yet) may be among them. */
  panes = new Map<string, Pane>();
  focused: string | null = null;
  /** The terminals on screen, where each was put. */
  onScreen = new Map<string, Pane>();
  resizing = false;
  /** Moved during a drag and not fitted since. */
  stale = new Set<string>();
  fitTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(readonly window: string) {}
}

/** The panes of one window; without `rects`, the focused tab fills the host. */
export interface Shown {
  window: string;
  rects: Readonly<Record<string, Box>> | null;
  focused: string | null;
}

/**
 * Methods with a `window` mean the main one without it. The sessions, the WebGL limit, the
 * settings and the history are common to all windows.
 */
export class TerminalManager {
  private sessions = new Map<string, TerminalSession>();
  private unshown = new Set<string>();
  private pool: WebglPool;
  private screens = new Map([[MAIN, new Screen(MAIN)]]);
  /** The window that has, or last had, the keyboard. */
  private keyboard = MAIN;
  /** The windows of the tabs that are not in the main one, as last told. */
  private homes: ReadonlyMap<string, string> = new Map();
  /** The window each terminal is in; another than its home only until `assign` is done. */
  private windows = new Map<string, string>();
  /** Where terminals that are not on screen are expected to be shown. */
  private expected = new Map<string, Box>();
  /** A terminal on screen was taken to another window. */
  private taken = false;

  constructor(
    private backend: Backend,
    private createView: ViewFactory,
    private hooks: SessionHooks,
    webglLimit: number,
    /** The element the terminals of a window are in. */
    private hostOf: (window: string) => HTMLElement | null = () => null,
  ) {
    // The renderers differ in cell width, so a change of renderer needs a new fit.
    this.pool = new WebglPool(webglLimit, (tabId) => {
      if (this.screenOf(tabId).onScreen.has(tabId)) this.fit(tabId);
    });
  }

  private at(window: string): Screen {
    let screen = this.screens.get(window);
    if (!screen) this.screens.set(window, (screen = new Screen(window)));
    return screen;
  }

  private screenOf(tabId: string): Screen {
    return this.at(this.windows.get(tabId) ?? this.homes.get(tabId) ?? MAIN);
  }

  /** The focused terminal of the window with the keyboard. */
  get visibleId(): string | null {
    return this.at(this.keyboard).visibleId;
  }

  get(tabId: string): TerminalSession | undefined {
    return this.sessions.get(tabId);
  }

  get visible(): TerminalSession | undefined {
    return this.visibleIn(this.keyboard);
  }

  /** The focused terminal of a window. */
  visibleIn(window: string): TerminalSession | undefined {
    const { visibleId } = this.at(window);
    return visibleId ? this.sessions.get(visibleId) : undefined;
  }

  /** Every terminal on screen, in all windows or in one; the focused one first. */
  visibleIds(window?: string): string[] {
    const screens = window === undefined ? [...this.screens.values()] : [this.at(window)];
    const ids = screens.flatMap((s) => [...s.onScreen.keys()]);
    const first = this.at(window ?? this.keyboard).visibleId;
    return ids.sort((a, b) => Number(b === first) - Number(a === first));
  }

  ids(): string[] {
    return [...this.sessions.keys()];
  }

  ensure(tabId: string): TerminalSession {
    let session = this.sessions.get(tabId);
    if (!session) {
      const screen = this.screenOf(tabId);
      session = new TerminalSession(
        tabId,
        this.backend,
        (events) => this.createView(tabId, events, screen.size, screen.window),
        this.hooks,
      );
      session.holdResizes(screen.resizing);
      this.sessions.set(tabId, session);
      this.windows.set(tabId, screen.window);
      this.unshown.add(tabId);
      const expected = this.expected.get(tabId);
      // Its pane was asked for before it existed.
      if (screen.panes.get(tabId)) this.present([{ screen, panes: screen.panes, focused: screen.focused }]);
      else if (expected) this.layOut(tabId, expected);
    }
    return session;
  }

  /**
   * Which tabs are in other windows than the main one. The terminals of those that changed window
   * go there, out of sight until they are shown; what runs in them does not notice.
   */
  assign(homes: ReadonlyMap<string, string>): void {
    if (!homes.size && !this.homes.size) return;
    this.homes = homes;
    for (const id of this.sessions.keys()) this.move(id, homes.get(id) ?? MAIN);
    for (const [window, screen] of this.screens) {
      if (window === MAIN || [...homes.values()].includes(window)) continue;
      clearTimeout(screen.fitTimer);
      this.screens.delete(window);
    }
  }

  private move(tabId: string, window: string): void {
    const from = this.screenOf(tabId);
    const host = this.hostOf(window);
    if (from.window === window || !host) return;
    const session = this.sessions.get(tabId)!;
    if (from.onScreen.delete(tabId)) {
      session.view.hide();
      from.stale.delete(tabId);
      if (from.visibleId === tabId) from.visibleId = null;
      this.taken = true;
    }
    this.windows.set(tabId, window);
    session.view.moveTo(host);
    session.holdResizes(this.at(window).resizing);
    this.pool.moved(tabId);
  }

  /** The window that has the keyboard now: its focused terminal is the first to get WebGL. */
  focusWindow(window: string): void {
    if (window === this.keyboard) return;
    this.keyboard = window;
    const changed = this.shareWebgl();
    for (const id of this.visibleIds()) if (changed.includes(id)) this.fit(id);
  }

  /** One pane that fills the host. */
  show(tabId: string | null, window = MAIN): void {
    this.showAll([{ window, rects: null, focused: tabId }]);
  }

  /**
   * The panes on screen, by tab, in the coordinates of the host, which then has no margin of its
   * own. Tabs that show no terminal may be among them, the focused one too.
   */
  showPanes(rects: Readonly<Record<string, Box>>, focused: string | null, window = MAIN): void {
    this.showAll([{ window, rects, focused }]);
  }

  /** `showPanes` or `show` for several windows at once, so that WebGL is shared out only once. */
  showAll(shown: Shown[]): void {
    const changes = shown.flatMap(({ window, rects, focused }): Change[] => {
      const screen = this.at(window);
      if (rects) return [{ screen, panes: new Map(Object.entries(rects)), focused }];
      const { panes, visibleId } = screen;
      const same = focused ? panes.size === 1 && panes.get(focused) === null : panes.size === 0;
      if (same && focused === visibleId) return [];
      return [{ screen, panes: new Map(focused ? [[focused, null]] : []), focused, reshaped: focused !== null }];
    });
    if (changes.length) this.present(changes);
  }

  /** The panes in which tabs that are not on screen are going to appear. */
  expect(rects: Readonly<Record<string, Box>>): void {
    this.expected = new Map(Object.entries(rects));
    for (const screen of this.screens.values()) if (!screen.resizing) this.sizeHidden(screen);
  }

  /** A separator is being dragged. */
  beginResize(window = MAIN): void {
    const screen = this.at(window);
    if (screen.resizing) return;
    screen.resizing = true;
    this.holdResizes(screen);
  }

  endResize(window = MAIN): void {
    const screen = this.at(window);
    if (!screen.resizing) return;
    screen.resizing = false;
    clearTimeout(screen.fitTimer);
    screen.fitTimer = undefined;
    this.fitStale(screen);
    this.holdResizes(screen);
    this.sizeHidden(screen);
  }

  private holdResizes(screen: Screen): void {
    for (const [id, session] of this.sessions) {
      if (this.screenOf(id) === screen) session.holdResizes(screen.resizing);
    }
  }

  /** With no terminal focused, one is measured unseen, so that what starts gets the real size. */
  measure(tabId: string): void {
    const screen = this.screenOf(tabId);
    if (screen.visibleId) return;
    this.ensure(tabId);
    if (screen.onScreen.has(tabId)) return;
    const expected = this.expected.get(tabId);
    const size = this.layOut(tabId, expected ?? screen.panes.get(screen.focused ?? "") ?? null);
    if (!expected) screen.size = size;
  }

  /** The area changed: the terminals never shown take the new size too. */
  refit(window = MAIN): void {
    const screen = this.at(window);
    if (screen.resizing) {
      for (const id of screen.onScreen.keys()) screen.stale.add(id);
      this.paceFits(screen);
      return;
    }
    for (const id of this.visibleIds(window)) this.fit(id);
    this.sizeHidden(screen);
  }

  private present(changes: Change[]): void {
    const due = new Set<string>();
    const reshaped = changes.map(({ screen, panes, reshaped }) => reshaped ?? shapeOf(panes) !== shapeOf(screen.panes));
    let switched = this.taken;
    this.taken = false;
    for (const change of changes) switched = this.arrange(change, due) || switched;
    // Before the fits: a size must be measured with the renderer that will draw.
    if (switched) for (const id of this.shareWebgl()) if (this.screenOf(id).onScreen.has(id)) due.add(id);

    changes.forEach(({ screen }, i) => {
      if (!screen.resizing) for (const id of screen.stale) due.add(id);
      for (const id of this.visibleIds(screen.window)) if (due.delete(id)) this.fit(id);
      const visible = this.visibleIn(screen.window);
      if (visible) screen.size = sizeOf(visible.view);
      if (screen.resizing) this.paceFits(screen);
      else if (reshaped[i]) this.sizeHidden(screen);
    });
    // A window whose panes did not change may have lost or got a renderer.
    for (const id of due) this.fit(id);
  }

  /** Returns those whose renderer changed. */
  private shareWebgl(): string[] {
    const views = new Map(this.visibleIds().map((id) => [id, this.sessions.get(id)!.view]));
    return this.pool.show(views, this.visibleId);
  }

  /** Returns whether other terminals are on screen, or another one is focused. */
  private arrange({ screen, panes, focused }: Change, due: Set<string>): boolean {
    screen.panes = panes;
    screen.focused = focused;
    const { onScreen, stale } = screen;
    let switched = false;
    for (const id of onScreen.keys()) {
      if (panes.has(id)) continue;
      this.sessions.get(id)!.view.hide();
      onScreen.delete(id);
      stale.delete(id);
      switched = true;
    }
    for (const [id, pane] of panes) {
      const view = this.sessions.get(id)?.view;
      // One that is still in another window comes with `assign`.
      if (!view || this.screenOf(id) !== screen) continue;
      const was = onScreen.get(id);
      onScreen.set(id, pane);
      if (was === undefined) {
        view.place(inside(pane));
        view.show();
        this.unshown.delete(id);
        due.add(id);
        switched = true;
      } else if (keyOf(was) !== keyOf(pane)) {
        view.place(inside(pane));
        stale.add(id);
      }
    }

    const visibleId = focused && onScreen.has(focused) ? focused : null;
    switched ||= visibleId !== screen.visibleId;
    screen.visibleId = visibleId;
    return switched;
  }

  private fit(tabId: string): void {
    const { view } = this.sessions.get(tabId)!;
    const screen = this.screenOf(tabId);
    screen.stale.delete(tabId);
    view.fit();
    if (tabId === screen.visibleId) screen.size = sizeOf(view);
  }

  private fitStale(screen: Screen): void {
    for (const id of this.visibleIds(screen.window)) if (screen.stale.has(id)) this.fit(id);
  }

  /** At once, then again after the pause if something moved meanwhile. */
  private paceFits(screen: Screen): void {
    if (screen.fitTimer !== undefined || !screen.stale.size) return;
    this.fitStale(screen);
    screen.fitTimer = setTimeout(() => {
      screen.fitTimer = undefined;
      this.paceFits(screen);
    }, DRAG_FIT_MS);
  }

  private layOut(tabId: string, pane: Pane): Size {
    const { view } = this.sessions.get(tabId)!;
    view.place(inside(pane));
    view.measure(() => this.pool.measuring(tabId, view));
    return sizeOf(view);
  }

  /** The terminals never shown: each the size of its expected pane, else of the focused one. */
  private sizeHidden(screen: Screen): void {
    const measured = new Map<string, Size>();
    let focused = screen.visibleId ? screen.size : undefined;
    for (const id of this.unshown) {
      if (this.screenOf(id) !== screen) continue;
      const expected = this.expected.get(id);
      const known = expected ? measured.get(keyOf(expected)) : focused;
      if (known) {
        this.sessions.get(id)!.view.resize(known);
        continue;
      }
      const size = this.layOut(id, expected ?? screen.panes.get(screen.focused ?? "") ?? null);
      if (expected) measured.set(keyOf(expected), size);
      else focused = screen.size = size;
    }
  }

  /** New settings: the look and the scrollback at once, the renderer limit from the next switch. */
  configure(settings: Settings): void {
    for (const session of this.sessions.values()) session.view.configure(settings);
    this.pool.limit = settings.webglLimit;
    // The others are fitted when they are shown.
    for (const id of this.visibleIds()) this.fit(id);
  }

  private saves: Promise<void> = Promise.resolve();

  /**
   * One tab after the other, those on screen first; resolves when everything asked for so far
   * is written. `last`: the application is closing.
   */
  saveHistory(last = false): Promise<void> {
    this.saves = this.saves.then(async () => {
      const first = this.visibleIds().map((id) => this.sessions.get(id)!);
      const rest = [...this.sessions.values()].filter((session) => !first.includes(session));
      for (const session of [...first, ...rest]) await session.save(last);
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

  focusVisible(window = this.keyboard): void {
    this.visibleIn(window)?.view.focus();
  }

  dispose(tabId: string): void {
    const screen = this.screenOf(tabId);
    this.pool.remove(tabId);
    this.sessions.get(tabId)?.dispose();
    this.sessions.delete(tabId);
    this.windows.delete(tabId);
    this.unshown.delete(tabId);
    screen.onScreen.delete(tabId);
    screen.stale.delete(tabId);
    this.expected.delete(tabId);
    // A rectangle stays for a terminal made anew; the pane that filled the host does not.
    if (screen.panes.get(tabId) === null) screen.panes.delete(tabId);
    if (screen.visibleId === tabId) screen.visibleId = null;
  }
}

const sizeOf = ({ cols, rows }: Size): Size => ({ cols, rows });

interface Change {
  screen: Screen;
  panes: Map<string, Pane>;
  focused: string | null;
  /** Unless told, whether the rectangles differ. */
  reshaped?: boolean;
}

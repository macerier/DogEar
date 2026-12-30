import { FitAddon } from "@xterm/addon-fit";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import type { ColorScheme, Settings } from "../contract";
import type { ResolvedPath } from "../files/contract";
import { lookOf } from "./appearance";
import { filePathLinks, type FileTarget } from "./filePaths";
import { joinRows, markCleared, serializeRow } from "./history";
import { isSystemKey } from "./keys";
import { isWebUrl, LinkRegistry, openOnCtrlClick } from "./links";
import { keepsForLink, rightClick, SelectionGesture } from "./mouse";
import { BLOCK_EDGES, copiedText, selectionEdges } from "./selection";
import type { Size, TerminalView, ViewEvents } from "./view";
import { WheelZoom, type Zoom } from "./zoom";

export interface ViewEnvironment {
  host: HTMLElement;
  /** Tells whose terminal the element is. */
  tabId?: string;
  settings: Settings;
  windowsBuild: number;
  /** The built-in colour schemes, `DogEar` first. */
  schemes: ColorScheme[];
  /** Whether the tab was opened with a Claude profile. */
  claudeTab(): boolean;
  openUrl(url: string): void;
  copy(text: string): void;
  /** Pastes what the clipboard holds into this terminal. */
  pasteClipboard(): void;
  zoom(zoom: Zoom): void;
  resolvePaths(candidates: string[]): Promise<(ResolvedPath | null)[]>;
  openPath(target: FileTarget): void;
}

interface LinkContext {
  resolvePaths(candidates: string[]): Promise<(ResolvedPath | null)[]>;
  openPath(target: FileTarget): void;
  terminal: Terminal;
  element: HTMLElement;
  open(url: string): void;
  /** Whether the pointer is over a link that Ctrl+click would open. */
  hovered(over: boolean): void;
}

/** Below this a fit would rewrap the whole scrollback into a narrow strip. */
const MIN_COLS = 20;
/** What a double click stops at: `DEFAULT_WORD_DELIMITERS` of Windows Terminal. */
const WORD_DELIMITERS = " ./\\()\"'-:,.;<>~!@#$%^&*|+=[]{}~?\u2502";
/** Rows read for the history between two turns of the page: a few milliseconds of work. */
const HISTORY_SLICE = 400;

/**
 * After a move to another document. `open` tells xterm.js of the new window, but it goes on
 * listening for the release of the button, on behalf of a program with the mouse, in the document
 * it was first opened in: a private field, which a test watches.
 */
export function reopen(terminal: Terminal, element: HTMLElement): void {
  terminal.open(element);
  const { _core: core } = terminal as unknown as { _core: { _document?: Document } };
  if (core._document) core._document = element.ownerDocument;
}

/**
 * A terminal counts as hidden until a frame after it is shown, and xterm.js puts off the resize of
 * the renderer of a hidden one. Its viewport does not wait: with the old height it takes the end
 * for lower than it is, scrolls up from it and stops following the output. So the renderer is
 * resized, and drawn for that first frame, at once. Private fields, which a test watches.
 */
export function resizeUnseen(terminal: Terminal): void {
  const { _core: core } = terminal as unknown as {
    _core: {
      _renderService?: {
        _isPaused: boolean;
        _pausedResizeTask: { flush(): void };
        _renderDebouncer: { refresh(start: number, end: number, rows: number): void };
      };
    };
  };
  const service = core._renderService;
  if (!service?._isPaused) return;
  service._pausedResizeTask.flush();
  service._renderDebouncer.refresh(0, terminal.rows - 1, terminal.rows);
}

/** Lets input and drawing in. Unlike a timer it is not slowed down in a hidden page. */
const turn = () =>
  new Promise<void>((done) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      done();
    };
    channel.port2.postMessage(null);
  });

const links = new LinkRegistry<LinkContext>();

// Plain URLs and OSC 8 hyperlinks. The hover title shows where a disguised link really goes.
links.register(({ terminal, element, open, hovered }) => {
  const activate = openOnCtrlClick(open);
  const hover = (_: MouseEvent, url: string) => {
    if (isWebUrl(url)) element.title = `Ctrl+click to open ${url}`;
    hovered(isWebUrl(url));
  };
  const leave = () => {
    element.removeAttribute("title");
    hovered(false);
  };
  terminal.options.linkHandler = { activate, hover, leave };
  const addon = new WebLinksAddon(activate, { hover, leave });
  terminal.loadAddon(addon);
  return addon;
});

// After the URLs, which therefore win where both would take the text.
links.register(({ terminal, element, resolvePaths, openPath, hovered }) =>
  filePathLinks({ terminal, element, resolve: resolvePaths, open: openPath, hovered }),
);

export function createXtermView(events: ViewEvents, size: Size, env: ViewEnvironment): TerminalView {
  const element = env.host.ownerDocument.createElement("div");
  element.className = "terminal";
  if (env.tabId) element.dataset.tab = env.tabId;
  element.style.display = "none";
  env.host.append(element);

  let look = lookOf(env.settings, env.schemes);
  const terminal = new Terminal({
    cols: size.cols,
    rows: size.rows,
    allowProposedApi: true, // required by the unicode addon
    windowsPty: { backend: "conpty", buildNumber: env.windowsBuild },
    // The console counts on it for the line being typed, or later output lands on the wrong row.
    reflowCursorLine: true,
    scrollback: env.settings.scrollback,
    ...look,
    wordSeparator: WORD_DELIMITERS,
    cursorBlink: true,
  });
  // The end-to-end tests read the buffer; with WebGL the text is not in the page.
  if (import.meta.env.MODE === "e2e") Object.assign(element, { __terminal: terminal });
  const fitAddon = new FitAddon();
  terminal.loadAddon(fitAddon);
  terminal.loadAddon(new Unicode11Addon());
  terminal.unicode.activeVersion = "11";
  let overLink = false;
  const linked = links.attach({
    terminal,
    element,
    open: env.openUrl,
    resolvePaths: env.resolvePaths,
    openPath: env.openPath,
    hovered: (over) => (overLink = over),
  });

  // False makes xterm ignore the key without preventing its default.
  terminal.attachCustomKeyEventHandler((event) => !isSystemKey(event));

  terminal.onData((data) => events.data(data));
  terminal.onBinary((data) => events.data(Uint8Array.from(data, (c) => c.charCodeAt(0))));
  terminal.onResize(({ cols, rows }) => events.resize(cols, rows));

  // Capture on the parent runs before xterm's own paste listeners.
  element.addEventListener(
    "paste",
    (event) => {
      event.preventDefault();
      event.stopPropagation();
      const data = event.clipboardData;
      if (!data) return;
      const hasImage = Array.from(data.items).some((item) => item.type.startsWith("image/"));
      events.paste(data.getData("text/plain"), hasImage);
    },
    true,
  );

  // xterm.js answers a copy (the menu of the page, Ctrl+Insert) with its own selection text, and
  // the cut of that menu takes what a right click left in its text field.
  const onCopy = (event: Event) => {
    if (!env.settings.cleanCopiedText) return;
    event.preventDefault();
    event.stopPropagation();
    const field = event.target as HTMLTextAreaElement;
    const text = terminal.hasSelection()
      ? view.getSelection()
      : copiedText(field.value?.slice(field.selectionStart, field.selectionEnd) ?? "", BLOCK_EDGES, {
          trimIndent: false,
          clean: true,
        });
    // With nothing set the clipboard keeps what it holds.
    if (text) (event as ClipboardEvent).clipboardData?.setData("text/plain", text);
  };
  element.addEventListener("copy", onCopy, true);
  element.addEventListener("cut", onCopy, true);

  /** The program asked for the mouse: xterm.js then selects only with Shift held. */
  const captured = () => terminal.modes.mouseTrackingMode !== "none";
  const clicked = (e: MouseEvent) =>
    rightClick({ copyOnSelect: env.settings.copyOnSelect, captured: captured(), shift: e.shiftKey });

  // xterm does not say that a selection is a block (Alt+drag), only how it decides.
  let block = false;
  const gesture = new SelectionGesture();
  const onMouseDown = (e: MouseEvent) => {
    // Shift extends the selection there is, a second click makes it one of words. Past a
    // program that has the mouse, Shift only starts a selection.
    if (e.button === 0 && (!e.shiftKey || captured())) block = e.altKey && e.detail === 1;
    const onScrollbar = !!(e.target as Element).closest(".scrollbar");
    gesture.down({ button: e.button, shiftKey: e.shiftKey, onScrollbar }, captured());
    // As Windows Terminal, on the press.
    if (e.button !== 2 || clicked(e) !== "paste") return;
    e.preventDefault();
    e.stopPropagation();
    terminal.focus();
    terminal.clearSelection();
    env.pasteClipboard();
  };
  // On the screen after the listener of the links, which opens on the release, and before the one
  // that reports to the program.
  const onScreenDown = (e: MouseEvent) => {
    if (!keepsForLink(e, captured(), overLink)) return;
    e.preventDefault();
    e.stopPropagation();
    terminal.focus();
  };
  // Not a menu after a paste, nor over a program that was given the click.
  const onContextMenu = (e: MouseEvent) => {
    if (clicked(e) === "menu") return;
    e.preventDefault();
    e.stopPropagation();
  };
  // A move reported to the program counts as input and clears the selection made with Shift.
  const onMouseMove = (e: MouseEvent) => {
    if (!e.buttons && captured() && terminal.hasSelection()) e.stopPropagation();
  };
  const wheel = new WheelZoom();
  const onWheel = (e: WheelEvent) => {
    if (!e.ctrlKey) return;
    // Neither the scrollback nor the program gets it.
    e.preventDefault();
    e.stopPropagation();
    const zoom = wheel.turn(e.deltaY);
    if (zoom) env.zoom(zoom);
  };
  element.addEventListener("mousedown", onMouseDown, true);
  element.addEventListener("contextmenu", onContextMenu, true);
  element.addEventListener("mousemove", onMouseMove, true);
  element.addEventListener("wheel", onWheel, { capture: true, passive: false });
  // After the listener of xterm on the document, so that the selection is the final one.
  const onMouseUp = (e: MouseEvent) => {
    const text = gesture.up(e.button, env.settings.copyOnSelect, () => view.getSelection());
    if (text) env.copy(text);
  };
  // The release after a press in another pane is not of a selection here.
  const onAnyMouseDown = (e: MouseEvent) => {
    if (!element.contains(e.target as Node)) gesture.drop();
  };

  let opened = false;
  const fit = () => {
    // A container without a size would shrink the terminal to its minimum.
    if (!opened || element.clientWidth <= 0 || element.clientHeight <= 0) return;
    if ((fitAddon.proposeDimensions()?.cols ?? 0) >= MIN_COLS) fitAddon.fit();
  };
  // A font that arrives after it was asked for was measured as its stand-in.
  const onFontsLoaded = () => {
    const { fontFamily } = terminal.options;
    // The cells are measured again only when the option changes.
    terminal.options.fontFamily = "monospace";
    terminal.options.fontFamily = fontFamily;
    terminal.clearTextureAtlas();
    fit();
  };
  /** In the window the element is in now. */
  const listen = () => {
    const page = element.ownerDocument;
    const own = page.defaultView!;
    own.addEventListener("mouseup", onMouseUp);
    own.addEventListener("mousedown", onAnyMouseDown, true);
    page.fonts?.addEventListener("loadingdone", onFontsLoaded);
    return () => {
      own.removeEventListener("mouseup", onMouseUp);
      own.removeEventListener("mousedown", onAnyMouseDown, true);
      page.fonts?.removeEventListener("loadingdone", onFontsLoaded);
    };
  };
  let unlisten = listen();

  // Output that arrives while the history is read, so that no row moves under the reader.
  let held: [string | Uint8Array, (() => void) | undefined][] | null = null;
  let disposed = false;
  let reading: Promise<string | null> | null = null;
  // Set when the history was forgotten.
  let cleared: ReturnType<typeof markCleared> | null = null;
  let toMark = false;
  const mark = () => {
    cleared?.dispose();
    // Markers belong to the main screen.
    toMark = terminal.buffer.active.type !== "normal";
    cleared = toMark ? null : markCleared(terminal);
  };
  terminal.buffer.onBufferChange(() => toMark && mark());

  const read = async (): Promise<string | null> => {
    const queue: NonNullable<typeof held> = (held = []);
    try {
      // What the terminal has been given and not parsed yet.
      await new Promise<void>((done) => terminal.write("", done));
      for (let attempt = 0; attempt < 3; attempt++) {
        if (disposed || toMark) return null;
        const buffer = terminal.buffer.normal;
        const { cols } = terminal;
        const { length } = buffer;
        const cell = buffer.getNullCell();
        const rows: string[] = [];
        let y = cleared?.firstRow() ?? 0;
        while (y < length && !disposed && terminal.cols === cols && buffer.length === length) {
          for (const end = Math.min(length, y + HISTORY_SLICE); y < end; y++) {
            rows.push(serializeRow(buffer, y, cols, cell));
          }
          if (y < length) await turn();
        }
        // A resize moved the rows: read again.
        if (y >= length) return joinRows(rows);
      }
      return null;
    } finally {
      held = null;
      if (!disposed) for (const [data, done] of queue) terminal.write(data, done);
    }
  };

  const view: TerminalView = {
    get cols() {
      return terminal.cols;
    },
    get rows() {
      return terminal.rows;
    },
    get bracketedPaste() {
      return terminal.modes.bracketedPasteMode;
    },
    write(data, done) {
      if (held) held.push([data, done]);
      else terminal.write(data, done);
    },
    history: () => (reading ??= read().finally(() => (reading = null))),
    forgetHistory: mark,
    configure(settings) {
      terminal.options.scrollback = settings.scrollback;
      const next = lookOf(settings, env.schemes);
      // Each change redraws; the settings are saved for other things too.
      for (const key of Object.keys(next) as (keyof typeof next)[]) {
        if (JSON.stringify(next[key]) !== JSON.stringify(look[key])) {
          Object.assign(terminal.options, { [key]: next[key] });
        }
      }
      look = next;
    },
    show() {
      element.style.display = "";
      if (!opened) {
        terminal.open(element);
        // After the listeners `open` adds, which put the resize off.
        terminal.onResize(() => resizeUnseen(terminal));
        element.querySelector(".xterm-screen")?.addEventListener("mousedown", onScreenDown as EventListener);
        opened = true;
      }
    },
    hide() {
      element.style.display = "none";
    },
    fit,
    moveTo(host) {
      const other = host.ownerDocument !== element.ownerDocument;
      if (other) unlisten();
      host.append(element);
      if (!other) return;
      unlisten = listen();
      gesture.drop();
      if (!opened) return;
      reopen(terminal, element);
      // A terminal that writes nothing would stay blank until it does.
      terminal.refresh(0, terminal.rows - 1);
    },
    place(box) {
      const px = (value?: number) => (value === undefined ? "" : `${value}px`);
      Object.assign(element.style, {
        position: box ? "absolute" : "",
        // While a drag delays the fit, a shrinking box must not paint over its neighbour.
        overflow: box ? "hidden" : "",
        left: px(box?.x),
        top: px(box?.y),
        width: px(box?.width),
        height: px(box?.height),
      });
    },
    resize: ({ cols, rows }) => terminal.resize(cols, rows),
    measure(ready) {
      // All within one task: nothing is painted in between.
      element.style.visibility = "hidden";
      view.show();
      ready();
      fit();
      view.hide();
      element.style.visibility = "";
    },
    focus: () => terminal.focus(),
    input: (data) => terminal.input(data),
    paste: (text) => terminal.paste(text),
    getSelection() {
      const text = terminal.getSelection();
      const range = terminal.getSelectionPosition();
      const clean = env.settings.cleanCopiedText;
      if (!range || (block && !clean)) return text;
      // Bracketed paste is off in the shell that is left once Claude has ended.
      const trimIndent =
        env.settings.trimClaudeIndent && env.claudeTab() && terminal.modes.bracketedPasteMode;
      const edges = block ? BLOCK_EDGES : selectionEdges(terminal.buffer.active, range, terminal.cols);
      return copiedText(text, edges, { trimIndent, clean });
    },
    blankSelection() {
      // A block of no width gives no text at all and is not seen either.
      return (
        env.settings.cleanCopiedText &&
        terminal.hasSelection() &&
        !(block && terminal.getSelection() === "") &&
        view.getSelection() === ""
      );
    },
    clearSelection: () => terminal.clearSelection(),
    attachWebgl(onContextLoss) {
      try {
        const addon = new WebglAddon();
        addon.onContextLoss(onContextLoss);
        terminal.loadAddon(addon);
        const gone = (canvas: HTMLCanvasElement) => !!canvas.getContext("webgl2")?.isContextLost();
        return {
          dispose: () => addon.dispose(),
          lost: () => [...element.querySelectorAll("canvas")].some(gone),
        };
      } catch (error) {
        console.warn("WebGL renderer unavailable", error);
        return null;
      }
    },
    dispose() {
      disposed = true;
      unlisten();
      linked.dispose();
      terminal.dispose();
      element.remove();
    },
  };
  return view;
}

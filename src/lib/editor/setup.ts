// The editor itself: one `EditorView`, one `EditorState` per open file. Reached through `index.ts`.
import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab, isolateHistory } from "@codemirror/commands";
import { bracketMatching, indentOnInput, indentUnit } from "@codemirror/language";
import { gotoLine, highlightSelectionMatches, openSearchPanel, search, searchKeymap } from "@codemirror/search";
import {
  Annotation,
  Compartment,
  EditorSelection,
  EditorState,
  Text,
  type Extension,
  type StateEffect,
  type TransactionSpec,
} from "@codemirror/state";
import {
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
} from "@codemirror/view";
import type { DirEntry, TextFormat } from "../files/contract";
import type { Buffer, Content, TextChange, ViewState } from "../files/document";
import { breaks, breaksField, setBreaks, toLines, toPositions } from "./breaks";
import { completion, keywordSource } from "./complete";
import { detectIndent } from "./indent";
import { languageOf, loadLanguage, type LanguageId, type LoadedLanguage } from "./languages";
import { phpHighlight, themeExtension, type EditorLook } from "./theme";

export interface SessionOptions {
  path: string;
  text: string;
  oddBreaks: TextFormat["oddBreaks"];
  readOnly: "large" | "attribute" | null;
  /** The project folder, for paths in strings. */
  root: () => string | null;
  dirList: (root: string, dir: string) => Promise<DirEntry[]>;
  view?: ViewState;
}

export interface EditorStatus {
  line: number;
  column: number;
  selections: number;
  wrap: boolean;
}

export interface EditorOptions {
  look: EditorLook;
  onStatus: (status: EditorStatus) => void;
  /** Ctrl+S in the editor. */
  onSave: () => void;
}

const fromDisk = Annotation.define<boolean>();

/** Where two-space indentation is the habit, for files that show none. */
const NARROW: LanguageId[] = ["js", "jsx", "ts", "tsx", "json", "jsonc", "html", "vue", "svelte", "css", "scss",
  "sass", "less", "yaml", "xml", "markdown"];

/** The state of one file: it outlives the view, with its history, selection and scroll. */
export class EditorSession implements Buffer {
  state: EditorState;
  language: LanguageId;
  /** Without highlighting and completion, for large files. */
  readonly plain: boolean;
  wrap = false;
  /** Called when the cursor or the scroll moved. */
  onMoved: () => void = () => {};
  /** Called after every change made in the editor, not after one from the disk. */
  onEdit: () => void = () => {};
  /** Resolves when the language is in. */
  ready: Promise<void>;
  view: EditorView | null = null;
  /** The view has put the scroll of this file in place. */
  placed = false;
  scroll: StateEffect<unknown> | null = null;
  /** Set by the editor that shows it. */
  host: { save: () => void; status: () => void; release: () => void } | null = null;
  /** Where to put the view the first time. */
  restore: ViewState | null;

  private theme = new Compartment();
  private languages = new Compartment();
  private wrapping = new Compartment();
  private locked = new Compartment();
  private completing = new Compartment();
  private look: EditorLook | null = null;
  private loaded: LoadedLanguage | null = null;

  constructor(private options: SessionOptions) {
    this.plain = options.readOnly === "large";
    const doc = Text.of(options.text.split("\n"));
    this.language = this.plain ? "text" : languageOf(options.path, doc.line(1).text);
    this.restore = options.view ?? null;
    this.wrap = this.language === "markdown";
    const indent = detectIndent(doc.iterLines(1, Math.min(doc.lines, 2000) + 1), NARROW.includes(this.language) ? 2 : 4);
    this.state = EditorState.create({
      doc,
      selection: options.view ? { anchor: offsetOf(doc, options.view.line, options.view.column) } : undefined,
      extensions: [
        breaks(toPositions(doc, options.oddBreaks)),
        this.locked.of(EditorState.readOnly.of(!!options.readOnly)),
        this.theme.of([]),
        this.languages.of([]),
        this.wrapping.of(this.wrap ? EditorView.lineWrapping : []),
        indentUnit.of(indent.tabs ? "\t" : " ".repeat(indent.size)),
        EditorState.tabSize.of(indent.size),
        this.shortcuts(),
        lineNumbers(),
        highlightSpecialChars(),
        history(),
        drawSelection(),
        dropCursor(),
        EditorState.allowMultipleSelections.of(true),
        EditorView.clickAddsSelectionRange.of((event) => event.altKey),
        rectangularSelection({ eventFilter: (event) => event.altKey && event.shiftKey && event.button === 0 }),
        highlightActiveLine(),
        highlightActiveLineGutter(),
        highlightSelectionMatches(),
        search({ top: true }),
        this.plain
          ? []
          : [
              indentOnInput(),
              bracketMatching(),
              closeBrackets(),
              this.completing.of(this.completionFor(options.path)),
            ],
        keymap.of([
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...searchKeymap,
          ...historyKeymap,
          indentWithTab,
        ]),
      ],
    });
    this.ready = this.language === "text" ? Promise.resolve() : this.loadLanguage();
  }

  private completionFor(path: string): Extension {
    const { root, dirList } = this.options;
    return completion({ language: this.language, path, root, dirList });
  }

  setReadOnly(readOnly: boolean) {
    if (this.state.readOnly === readOnly) return;
    this.dispatch({ effects: this.locked.reconfigure(EditorState.readOnly.of(readOnly)) });
  }

  /** The file was renamed: highlighting and completion follow the new name. */
  setPath(path: string) {
    if (this.plain) return;
    const language = languageOf(path, this.state.doc.line(1).text);
    const changed = language !== this.language;
    this.language = language;
    this.dispatch({ effects: this.completing.reconfigure(this.completionFor(path)) });
    if (!changed) return;
    this.loaded = null;
    this.dispatch({ effects: this.languages.reconfigure([]) });
    this.ready = language === "text" ? Promise.resolve() : this.loadLanguage();
    if (this.look) this.applyLook(this.look, true);
  }

  /** The keys of this application that CodeMirror has otherwise or not at all. */
  private shortcuts(): Extension {
    const scope = "editor search-panel";
    return keymap.of([
      { key: "Mod-s", scope, preventDefault: true, run: () => (this.host?.save(), true) },
      { key: "Mod-g", scope, preventDefault: true, run: gotoLine },
      {
        key: "Mod-h",
        scope,
        preventDefault: true,
        run: (view) => {
          openSearchPanel(view);
          const field = view.dom.querySelector<HTMLInputElement>(".cm-search [name=replace]");
          field?.focus();
          field?.select();
          return true;
        },
      },
      { key: "Alt-z", scope, preventDefault: true, run: () => (this.toggleWrap(), true) },
    ]);
  }

  private async loadLanguage() {
    const language = this.language;
    let loaded: LoadedLanguage;
    try {
      loaded = await loadLanguage(language);
    } catch (error) {
      console.error(`No highlighting for ${language}`, error);
      return;
    }
    // Renamed meanwhile.
    if (language !== this.language) return;
    this.loaded = loaded;
    const data = this.loaded.words.map(([language, list]) => {
      const source = [{ autocomplete: keywordSource(list) }];
      return EditorState.languageData.of((state, pos) => (language.isActiveAt(state, pos, -1) ? source : []));
    });
    this.dispatch({ effects: this.languages.reconfigure([this.loaded.extension, data]) });
    if (this.look) this.applyLook(this.look, true);
  }

  dispatch(...specs: TransactionSpec[]) {
    if (this.view) this.view.dispatch(...specs);
    else this.state = this.state.update(...specs).state;
  }

  applyLook(look: EditorLook, again = false) {
    if (this.look === look && !again) return;
    this.look = look;
    const php = this.language === "php" && this.loaded ? phpHighlight(look, this.loaded.words[0][0]) : [];
    // The more specific style first.
    this.dispatch({ effects: this.theme.reconfigure([php, themeExtension(look)]) });
  }

  toggleWrap() {
    this.wrap = !this.wrap;
    this.dispatch({ effects: this.wrapping.reconfigure(this.wrap ? EditorView.lineWrapping : []) });
    this.host?.status();
  }

  status(): EditorStatus {
    const { selection, doc } = this.state;
    const head = selection.main.head;
    const line = doc.lineAt(head);
    return {
      line: line.number,
      column: head - line.from + 1,
      selections: selection.ranges.length,
      wrap: this.wrap,
    };
  }

  /**
   * The view that tells where the file is scrolled to. Not one that has yet to put it there, nor
   * one that is out of the page, where every scroll reads as 0.
   */
  private scrolled(): EditorView | null {
    return this.placed && this.view?.dom.isConnected ? this.view : null;
  }

  /** While it can still be read: an editor is taken out of the page before it is told. */
  keepScroll() {
    const view = this.scrolled();
    if (!view) return;
    this.scroll = view.scrollSnapshot();
    this.restore = this.viewState();
  }

  viewState(): ViewState {
    const { line, column } = this.status();
    const view = this.scrolled();
    const top = view
      ? view.state.doc.lineAt(view.lineBlockAtHeight(view.scrollDOM.scrollTop).from).number
      : (this.restore?.topLine ?? 1);
    return { line, column, topLine: top };
  }

  reveal(line: number, column = 1) {
    const anchor = offsetOf(this.state.doc, line, column);
    // Should the view be gone before it has moved there.
    this.restore = this.view ? { line, column, topLine: this.state.doc.lineAt(anchor).number } : null;
    this.scroll = null;
    this.dispatch({
      selection: EditorSelection.cursor(anchor),
      effects: EditorView.scrollIntoView(anchor, { y: "center" }),
    });
  }

  content(): Content {
    return this.state.doc as unknown as Content;
  }

  contentOf(text: string): Content {
    const doc = Text.of(text.split("\n"));
    // The very same object when nothing differs, which makes the next comparisons free.
    return (doc.eq(this.state.doc) ? this.state.doc : doc) as unknown as Content;
  }

  oddBreaks(): TextFormat["oddBreaks"] {
    return toLines(this.state.doc, this.state.field(breaksField));
  }

  apply(changes: TextChange[], oddBreaks: TextFormat["oddBreaks"]) {
    const set = this.state.changes(changes);
    const next = set.apply(this.state.doc);
    if (this.scroll) this.scroll = this.scroll.map(set) ?? null;
    this.dispatch({
      changes: set,
      effects: setBreaks.of(toPositions(next, oddBreaks)),
      annotations: [fromDisk.of(true), isolateHistory.of("full")],
      userEvent: "input.reload",
    });
  }

  /** Whether a transaction of the view was made here, to be told to `onEdit`. */
  static edits(annotated: { annotation: (type: typeof fromDisk) => boolean | undefined; docChanged: boolean }) {
    return annotated.docChanged && !annotated.annotation(fromDisk);
  }
}

function offsetOf(doc: Text, line: number, column: number): number {
  const at = doc.line(Math.min(Math.max(1, Math.trunc(line) || 1), doc.lines));
  return Math.min(at.from + Math.max(0, column - 1), at.to);
}

export const createSession = (options: SessionOptions) => new EditorSession(options);

export interface Editor {
  /** Shows the state of a file; null shows nothing. */
  show(session: EditorSession | null): void;
  setLook(look: EditorLook): void;
  focus(): void;
  destroy(): void;
}

export function createEditor(parent: HTMLElement, options: EditorOptions): Editor {
  let session: EditorSession | null = null;
  let look = options.look;
  const report = () => session && options.onStatus(session.status());
  const view = new EditorView({
    parent,
    dispatchTransactions(transactions, view) {
      view.update(transactions);
      if (!session) return;
      session.state = view.state;
      for (const tr of transactions) {
        // What comes from disk is mapped by `apply`.
        if (session.scroll && EditorSession.edits(tr)) session.scroll = session.scroll.map(tr.changes) ?? null;
      }
      if (transactions.some((tr) => EditorSession.edits(tr))) session.onEdit();
      if (transactions.some((tr) => tr.docChanged || tr.selection)) {
        report();
        session.onMoved();
      }
    },
  });
  view.scrollDOM.addEventListener("scroll", () => {
    session?.keepScroll();
    session?.onMoved();
  });

  function leave() {
    if (!session) return;
    session.keepScroll();
    session.restore = session.viewState();
    session.view = null;
    session.host = null;
    session = null;
  }

  function clear() {
    leave();
    view.dom.hidden = true;
    // The view would keep the text and history of the file that was closed.
    view.setState(EditorState.create({}));
  }

  // Runs in the frame that scrolls, just before it does, with nothing in between.
  const placedNext = (shown: EditorSession) =>
    view.requestMeasure({ read: () => {}, write: () => void (shown.placed = true) });

  return {
    show(next) {
      if (next === session) return;
      if (!next) return clear();
      // In the editor of another window until now, which may only later hear that it is not.
      next.host?.release();
      leave();
      view.dom.hidden = false;
      view.setState(next.state);
      session = next;
      next.placed = false;
      next.view = view;
      next.host = { save: options.onSave, status: report, release: clear };
      next.applyLook(look);
      if (next.scroll) view.dispatch({ effects: next.scroll });
      else if (next.restore) {
        const top = offsetOf(next.state.doc, next.restore.topLine, 1);
        view.dispatch({ effects: EditorView.scrollIntoView(top, { y: "start", yMargin: 0 }) });
      }
      placedNext(next);
      report();
    },
    setLook(next) {
      look = next;
      session?.applyLook(look);
      view.requestMeasure();
    },
    focus: () => view.focus(),
    destroy() {
      leave();
      view.destroy();
    },
  };
}

/** The compare view, with `@codemirror/merge` loaded for it. */
export const compare = async (...args: Parameters<typeof import("./compare").compareView>) =>
  (await import("./compare")).compareView(...args);

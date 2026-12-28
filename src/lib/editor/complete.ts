// Completion without a language server: words of the file, keywords and file names. The sources
// the language packages ship (tags, CSS properties, SQL, locals) come on top of these.
import {
  acceptCompletion,
  autocompletion,
  closeCompletion,
  completionKeymap,
  selectedCompletion,
  startCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
  type CompletionSource,
} from "@codemirror/autocomplete";
import { snippets, typescriptSnippets } from "@codemirror/lang-javascript";
import { language, syntaxTree } from "@codemirror/language";
import { EditorState, Prec, type Extension, type Text } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import type { DirEntry } from "../files/contract";
import { KEYWORDS } from "./keywords";
import type { LanguageId, WordList } from "./languages";

export interface CompleteOptions {
  language: LanguageId;
  path: string;
  /** The project folder, when there is one. */
  root: () => string | null;
  dirList: (root: string, dir: string) => Promise<DirEntry[]>;
}

/** How far to each side of the cursor words are looked for, and in what steps. */
const REACH = 300_000;
const STEP = 20_000;
/** Enough to choose from. */
const ENOUGH = 60;

const nodeAt = (state: EditorState, pos: number) => syntaxTree(state).resolveInner(pos, -1);
const inComment = (context: CompletionContext) => /comment/i.test(nodeAt(context.state, context.pos).name);

/** The name of the language at the cursor, which in HTML or PHP is not that of the file. */
function languageAt(state: EditorState, pos: number): string {
  for (let node = syntaxTree(state).resolveInner(pos, -1); ; ) {
    const name = node.name;
    if (name === "StyleSheet" || name === "Stylesheet") return "css";
    if (name === "Script") return "js";
    if (!node.parent) return state.facet(language)?.name ?? "";
    node = node.parent;
  }
}

function wordPattern(id: LanguageId, at: string): string {
  if (/css|sass|scss|less/.test(at) || ["css", "scss", "sass", "less"].includes(id))
    return "[\\p{L}\\p{N}_$@-]";
  if (["html", "xml", "powershell"].includes(id)) return "[\\p{L}\\p{N}_$-]";
  return "[\\p{L}\\p{N}_$]";
}

/**
 * Words that start like `first`, the nearest first. Looks in growing steps and stops as soon as
 * there is enough, so that a big file costs no more than a small one.
 */
export function wordsNear(
  doc: Text,
  from: number,
  to: number,
  first: string,
  pattern: string,
): { words: string[]; complete: boolean } {
  const found = new Map<string, number>();
  const initial = first.toLowerCase();
  const word = new RegExp(`${pattern}+`, "gu");
  const boundary = new RegExp(pattern, "u");
  const scan = (start: number, end: number) => {
    if (start >= end) return;
    // Wider than asked, so that a word cut by the edge of a step is seen whole.
    const low = Math.max(0, start - 100);
    const text = doc.sliceString(low, Math.min(doc.length, end + 100));
    word.lastIndex = 0;
    for (let match; (match = word.exec(text)); ) {
      const at = low + match.index;
      const name = match[0];
      if (at + name.length <= start || at >= end) continue;
      if (at <= to && at + name.length >= from) continue;
      if (name.length < 3 || name.length > 80 || name[0].toLowerCase() !== initial) continue;
      if (/^\p{N}/u.test(name) || !boundary.test(name)) continue;
      const distance = Math.abs(at - from);
      const known = found.get(name);
      if (known === undefined || distance < known) found.set(name, distance);
    }
  };
  let reached = 0;
  while (reached < REACH && found.size < ENOUGH) {
    scan(Math.max(0, from - reached - STEP), Math.max(0, from - reached));
    scan(Math.min(doc.length, to + reached), Math.min(doc.length, to + reached + STEP));
    reached += STEP;
    if (from - reached <= 0 && to + reached >= doc.length) break;
  }
  const words = [...found].sort((a, b) => a[1] - b[1]).map(([name]) => name);
  return { words, complete: from - reached <= 0 && to + reached >= doc.length };
}

const snippetLabels = {
  js: new Set(snippets.map((s) => s.label)),
  ts: new Set(typescriptSnippets.map((s) => s.label)),
};

export function wordSource(id: LanguageId): CompletionSource {
  return (context) => {
    const at = languageAt(context.state, context.pos);
    const pattern = wordPattern(id, at);
    const before = context.matchBefore(new RegExp(`${pattern}+$`, "u"));
    if (!before) return null;
    const node = nodeAt(context.state, context.pos).name;
    // Prose: only once a word is clearly being typed.
    const prose = id === "markdown" || id === "text" || node === "Text" || /comment/i.test(node);
    if (!context.explicit) {
      if (/comment/i.test(node)) return null;
      if (prose && before.text.length < 3) return null;
      if (/^\p{N}/u.test(before.text)) return null;
    }
    const { words, complete } = wordsNear(context.state.doc, before.from, context.pos, before.text[0], pattern);
    const keywords = keywordsAt(id, at);
    const options: Completion[] = words
      .filter((word) => word !== before.text && !keywords.has(word))
      .map((label, rank) => ({ label, boost: -Math.min(60, rank) }));
    if (!options.length) return null;
    return {
      from: before.from,
      options,
      validFor: complete ? new RegExp(`^${pattern}*$`, "u") : undefined,
    };
  };
}

/** Words that another source offers, so that they are not listed twice. */
function keywordsAt(id: LanguageId, at: string): Set<string> {
  if (at === "typescript" || id === "ts" || id === "tsx") return snippetLabels.ts;
  if (at === "javascript" || id === "js" || id === "jsx") return snippetLabels.js;
  return new Set();
}

export function keywordSource(list: WordList): CompletionSource {
  const skip = list === "js" || list === "ts" ? snippetLabels[list] : new Set<string>();
  const options: Completion[] = KEYWORDS[list]
    .filter((label) => !skip.has(label))
    .map((label) => ({ label, type: "keyword", boost: -20 }));
  const chars = list === "powershell" || list === "css" ? /[\w-]+$/ : /\w+$/;
  return (context) => {
    const before = context.matchBefore(chars);
    if (!before || inComment(context)) return null;
    // Not a keyword after `$`, `.`, `->` or `::`.
    const previous = context.state.sliceDoc(Math.max(0, before.from - 2), before.from);
    if (/(\$|\.|->|::)$/.test(previous)) return null;
    const exact = KEYWORDS[list].includes(before.text);
    const rest = exact ? options.filter((o) => o.label !== before.text) : options;
    return { from: before.from, options: rest, validFor: exact ? undefined : /^[\w-]*$/ };
  };
}

export interface PathAt {
  /** The folder part as typed, with its last `/`. */
  folder: string;
  /** Where the name being typed starts, as an offset back from the cursor. */
  typed: number;
}

/** How far back from the cursor a path is looked for: the whole line would be too slow. */
const BEHIND = 300;

/** The path being written in a string before the cursor, from the text of the line up to it. */
export function pathAt(line: string): PathAt | null {
  let quote = "";
  let start = 0;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (quote) {
      if (char === "\\") i++;
      else if (char === quote) quote = "";
    } else if (char === '"' || char === "'" || char === "`") {
      quote = char;
      start = i + 1;
    }
  }
  if (!quote) return null;
  const cut = line.length - start > BEHIND;
  const inside = line.slice(cut ? -BEHIND : start);
  // Where the text was cut, its start is not the start of a path.
  const match = /(?:^|[\s(=:])((?:\.{1,2}\/|\/|[\w@~.-]+\/)(?:[^/\\:*?"<>|'`{}$\s]+\/)*)([^/\\:*?"<>|'`{}$\s]*)$/.exec(
    inside,
  );
  return match && !(cut && match.index === 0 && !/^[\s(=:]/.test(match[0])) ? { folder: match[1], typed: match[2].length } : null;
}

/** `relative` from the folder `base`, with `.` and `..` folded. */
export function joinPath(base: string, relative: string): string {
  const separator = base.includes("\\") ? "\\" : "/";
  const parts = base.split(/[\\/]/).filter((p, i) => p || i < 2);
  while (parts.length > 1 && !parts.at(-1)) parts.pop();
  for (const part of relative.split("/")) {
    if (part === "..") parts.length > 1 && parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return parts.join(separator);
}

export function pathSource({ path, root, dirList }: CompleteOptions): CompletionSource {
  return async (context: CompletionContext): Promise<CompletionResult | null> => {
    const line = context.state.doc.lineAt(context.pos);
    const found = pathAt(line.text.slice(0, context.pos - line.from));
    if (!found || inComment(context)) return null;
    // A network folder is never read on the way of typing.
    if (/^[\\/]{2}/.test(path)) return null;
    const own = path.slice(0, Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/")));
    const project = root() ?? own;
    const { folder } = found;
    const bases = folder.startsWith("/") ? [project] : /^\.{1,2}\//.test(folder) ? [own] : [own, project];
    for (const base of new Set(bases)) {
      const entries = await dirList(project, joinPath(base, folder)).catch(() => []);
      if (!entries.length) continue;
      return {
        from: context.pos - found.typed,
        options: entries.map((entry) => ({
          label: entry.name,
          type: entry.kind === "dir" ? "folder" : "file",
          boost: (entry.ignored ? -50 : 0) + (entry.kind === "dir" ? 1 : 0),
          apply:
            entry.kind === "dir"
              ? (view: EditorView, _: Completion, from: number, to: number) => {
                  const insert = `${entry.name}/`;
                  view.dispatch({
                    changes: { from, to, insert },
                    selection: { anchor: from + insert.length },
                    userEvent: "input.complete",
                  });
                  startCompletion(view);
                }
              : undefined,
        })),
        validFor: /^[^/\\'"`]*$/,
      };
    }
    return null;
  };
}

/** Enter on a word that is already typed out is a new line, not a choice. */
function acceptOrBreak(view: EditorView): boolean {
  const chosen = selectedCompletion(view.state);
  if (chosen && chosen.apply === undefined) {
    const head = view.state.selection.main.head;
    if (view.state.sliceDoc(Math.max(0, head - chosen.label.length), head) === chosen.label) {
      closeCompletion(view);
      return false;
    }
  }
  return acceptCompletion(view);
}

export function completion(options: CompleteOptions): Extension {
  const sources = [{ autocomplete: wordSource(options.language) }, { autocomplete: pathSource(options) }];
  return [
    autocompletion({ activateOnTypingDelay: 0, defaultKeymap: false, maxRenderedOptions: 60 }),
    EditorState.languageData.of(() => sources),
    // A `/` typed into a path asks for what is in the folder.
    EditorView.updateListener.of((update) => {
      if (!update.transactions.some((tr) => tr.isUserEvent("input.type"))) return;
      const head = update.state.selection.main.head;
      if (update.state.sliceDoc(Math.max(0, head - 1), head) !== "/") return;
      const line = update.state.doc.lineAt(head);
      if (pathAt(line.text.slice(0, head - line.from))) startCompletion(update.view);
    }),
    Prec.highest(
      keymap.of([
        { key: "Enter", run: acceptOrBreak },
        { key: "Tab", run: acceptCompletion },
        ...completionKeymap.filter((binding) => binding.key !== "Enter"),
      ]),
    ),
  ];
}

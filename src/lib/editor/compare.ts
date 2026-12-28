// The file on disk beside the text in the editor. Loaded only when asked for.
import { MergeView } from "@codemirror/merge";
import { EditorState, type Extension } from "@codemirror/state";
import { EditorView, lineNumbers } from "@codemirror/view";
import { loadLanguage, type LanguageId } from "./languages";
import { mix, phpHighlight, themeExtension, palette, type EditorLook } from "./theme";

export async function compareView(
  parent: HTMLElement,
  disk: string,
  mine: string,
  language: LanguageId,
  look: EditorLook,
): Promise<() => void> {
  const loaded = await loadLanguage(language).catch(() => null);
  const colors = palette(look.scheme);
  const tint = (color: string) => ({ background: `${color}22` });
  const extensions: Extension = [
    lineNumbers(),
    EditorState.readOnly.of(true),
    language === "php" && loaded ? phpHighlight(look, loaded.words[0][0]) : [],
    loaded?.extension ?? [],
    themeExtension(look),
    EditorView.theme({
      "&": { height: "auto" },
      "&.cm-merge-a .cm-changedLine, .cm-deletedChunk": tint(colors.tag),
      "&.cm-merge-b .cm-changedLine": tint(colors.string),
      "&.cm-merge-a .cm-changedText": { background: `${mix(colors.background, colors.tag, 1)}44` },
      "&.cm-merge-b .cm-changedText": { background: `${mix(colors.background, colors.string, 1)}44` },
      ".cm-collapsedLines": { color: colors.dim, background: colors.panel },
    }),
  ];
  const merge = new MergeView({
    a: { doc: disk, extensions },
    b: { doc: mine, extensions },
    parent,
    gutter: true,
    collapseUnchanged: { margin: 3, minSize: 8 },
  });
  return () => merge.destroy();
}

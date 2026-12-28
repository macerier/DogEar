// The look of the editor, worked out from the colour scheme of the terminal.
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import type { Language } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import type { ColorScheme } from "../contract";
import { contrast, fontStack, selectionColor } from "../terminal/appearance";

export interface EditorLook {
  scheme: ColorScheme;
  /** A CSS list, as in the settings. */
  fontFamily: string;
  fontSize: number;
  fontWeight: string;
}

const TEXT = 4.5;
const COMMENT = 3;

const channels = (color: string) => [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));

/** `a` moved towards `b` by `amount` of 1. */
export function mix(a: string, b: string, amount: number): string {
  const to = channels(b);
  return `#${channels(a)
    .map((v, i) => Math.round(v + (to[i] - v) * amount).toString(16).padStart(2, "0"))
    .join("")}`;
}

export const isDark = (background: string) =>
  contrast(background, "#ffffff") > contrast(background, "#000000");

/** `color`, lightened or darkened only as far as it takes to be read on every background. */
export function readable(color: string, backgrounds: string[], minimum: number): string {
  const pole = isDark(backgrounds[0]) ? "#ffffff" : "#000000";
  for (let amount = 0; amount < 1; amount += 0.05) {
    const moved = mix(color, pole, amount);
    if (backgrounds.every((bg) => contrast(moved, bg) >= minimum)) return moved;
  }
  return pole;
}

export function palette(scheme: ColorScheme) {
  const { background: bg, foreground } = scheme;
  const dark = isDark(bg);
  const activeLine = mix(bg, foreground, 0.055);
  const panel = mix(bg, foreground, 0.07);
  const on = [bg, activeLine];
  const text = readable(foreground, on, TEXT);
  // Of the normal colour, the bright one and the one between, what reads well without glaring.
  const target = dark ? 7.5 : 5.5;
  const pick = (normal: string, bright: string) =>
    [normal, mix(normal, bright, 0.5), bright].sort(
      (a, b) => Math.abs(contrast(a, bg) - target) - Math.abs(contrast(b, bg) - target),
    )[0];
  const red = pick(scheme.red, scheme.brightRed);
  const green = pick(scheme.green, scheme.brightGreen);
  const yellow = pick(scheme.yellow, scheme.brightYellow);
  const blue = pick(scheme.blue, scheme.brightBlue);
  const purple = pick(scheme.purple, scheme.brightPurple);
  const cyan = pick(scheme.cyan, scheme.brightCyan);
  const token = (color: string) => readable(color, on, TEXT);
  return {
    dark,
    background: bg,
    text,
    activeLine,
    panel,
    border: mix(bg, foreground, 0.18),
    dim: readable(mix(foreground, bg, 0.45), [bg, panel], TEXT),
    gutter: readable(mix(foreground, bg, 0.55), on, COMMENT),
    comment: readable(mix(foreground, bg, 0.42), on, COMMENT),
    keyword: token(purple),
    string: token(green),
    number: token(mix(red, yellow, 0.55)),
    func: token(blue),
    type: token(yellow),
    property: token(mix(cyan, text, 0.35)),
    variable: token(mix(red, text, 0.3)),
    tag: token(red),
    attribute: token(mix(yellow, red, 0.25)),
    operator: token(cyan),
    punctuation: token(mix(text, bg, 0.2)),
    heading: token(blue),
    link: token(cyan),
    meta: token(mix(purple, text, 0.45)),
    invalid: token(scheme.brightRed),
    cursor: readable(scheme.cursor, [bg], COMMENT),
    selection: selectionColor(scheme),
    match: `${mix(bg, yellow, 1)}40`,
    matchSelected: `${mix(bg, yellow, 1)}70`,
    accent: readable(blue, [bg, panel], COMMENT),
  };
}

export type Palette = ReturnType<typeof palette>;

function highlight(c: Palette): HighlightStyle {
  return HighlightStyle.define([
    { tag: [t.keyword, t.modifier, t.self, t.definitionKeyword, t.moduleKeyword, t.controlKeyword,
      t.operatorKeyword, t.unit], color: c.keyword },
    { tag: [t.string, t.special(t.string), t.character, t.attributeValue, t.inserted], color: c.string },
    { tag: [t.number, t.bool, t.null, t.atom, t.constant(t.variableName), t.standard(t.name), t.color],
      color: c.number },
    { tag: [t.regexp, t.escape, t.url], color: c.operator },
    { tag: t.comment, color: c.comment, fontStyle: "italic" },
    { tag: [t.variableName, t.name, t.content], color: c.text },
    { tag: [t.function(t.variableName), t.function(t.propertyName), t.macroName, t.labelName,
      t.function(t.definition(t.variableName)), t.standard(t.variableName)], color: c.func },
    { tag: [t.typeName, t.className, t.namespace, t.definition(t.typeName)], color: c.type },
    { tag: [t.propertyName, t.definition(t.propertyName), t.special(t.propertyName)], color: c.property },
    { tag: t.special(t.variableName), color: c.variable },
    { tag: t.tagName, color: c.tag },
    { tag: t.attributeName, color: c.attribute },
    { tag: [t.operator, t.derefOperator, t.arithmeticOperator, t.logicOperator, t.bitwiseOperator,
      t.compareOperator, t.updateOperator, t.definitionOperator, t.typeOperator, t.controlOperator],
      color: c.operator },
    { tag: [t.punctuation, t.separator, t.bracket, t.angleBracket, t.squareBracket, t.paren, t.brace],
      color: c.punctuation },
    { tag: [t.meta, t.documentMeta, t.annotation, t.processingInstruction], color: c.meta },
    { tag: [t.heading, t.heading1, t.heading2, t.heading3], color: c.heading, fontWeight: "bold" },
    { tag: [t.link, t.labelName], color: c.link },
    { tag: t.url, color: c.link, textDecoration: "underline" },
    { tag: t.strong, fontWeight: "bold" },
    { tag: t.emphasis, fontStyle: "italic" },
    { tag: t.strikethrough, textDecoration: "line-through" },
    { tag: t.monospace, color: c.string },
    { tag: t.quote, color: c.string },
    { tag: t.list, color: c.text },
    { tag: t.contentSeparator, color: c.comment },
    { tag: t.deleted, color: c.tag },
    { tag: t.changed, color: c.attribute },
    { tag: t.invalid, color: c.invalid, textDecoration: "underline wavy" },
  ]);
}

/** `$name` of PHP stands out; names of JavaScript in the same file do not. */
export const phpHighlight = (look: EditorLook, language: Language): Extension => {
  const c = palette(look.scheme);
  return syntaxHighlighting(
    HighlightStyle.define(
      [
        { tag: t.variableName, color: c.variable },
        { tag: t.function(t.variableName), color: c.func },
        { tag: t.function(t.definition(t.variableName)), color: c.func },
        { tag: t.special(t.propertyName), color: c.variable },
      ],
      { scope: language },
    ),
  );
};

export function themeExtension(look: EditorLook): Extension {
  const c = palette(look.scheme);
  const font = fontStack(look.fontFamily);
  const button = {
    color: c.text,
    background: c.background,
    border: `1px solid ${c.border}`,
    borderRadius: "4px",
    backgroundImage: "none",
    cursor: "pointer",
  };
  return [
    EditorView.theme(
      {
        "&": {
          height: "100%",
          color: c.text,
          backgroundColor: c.background,
          fontSize: `${look.fontSize}px`,
          fontWeight: look.fontWeight,
          colorScheme: c.dark ? "dark" : "light",
        },
        "&.cm-focused": { outline: "none" },
        ".cm-scroller": { fontFamily: font, lineHeight: "1.45" },
        ".cm-content": { caretColor: c.cursor },
        ".cm-cursor, .cm-dropCursor": { borderLeft: `2px solid ${c.cursor}`, marginLeft: "-1px" },
        "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
          { backgroundColor: c.selection },
        // Under the selection layer, so it has to stay see-through.
        ".cm-activeLine": { backgroundColor: `${look.scheme.foreground}0e` },
        ".cm-gutters": { backgroundColor: c.background, color: c.gutter, border: "none" },
        ".cm-lineNumbers .cm-gutterElement": { padding: "0 10px 0 14px", minWidth: "4ch" },
        ".cm-activeLineGutter": { backgroundColor: c.activeLine, color: c.text },
        "&.cm-focused .cm-matchingBracket": {
          backgroundColor: `${look.scheme.foreground}20`,
          outline: `1px solid ${c.gutter}`,
          color: "inherit",
        },
        "&.cm-focused .cm-nonmatchingBracket": { outline: `1px solid ${c.invalid}`, backgroundColor: "transparent" },
        ".cm-selectionMatch": { backgroundColor: `${look.scheme.foreground}1c` },
        ".cm-searchMatch": { backgroundColor: c.match, outline: `1px solid ${c.match}` },
        ".cm-searchMatch.cm-searchMatch-selected": {
          backgroundColor: c.matchSelected,
          outline: `1px solid ${c.accent}`,
        },
        ".cm-specialChar": { color: c.invalid },
        ".cm-panels": { backgroundColor: c.panel, color: c.text, fontFamily: '"Segoe UI", system-ui, sans-serif', fontSize: "13px" },
        ".cm-panels.cm-panels-top": { borderBottom: `1px solid ${c.border}` },
        ".cm-panels.cm-panels-bottom": { borderTop: `1px solid ${c.border}` },
        ".cm-panel.cm-search": { padding: "4px 32px 4px 8px" },
        ".cm-panel.cm-search label": { color: c.dim },
        ".cm-panel.cm-search [name=close]": { color: c.text, fontSize: "18px", right: "8px", cursor: "pointer" },
        ".cm-textfield": {
          color: c.text,
          backgroundColor: c.background,
          border: `1px solid ${c.border}`,
          borderRadius: "4px",
        },
        ".cm-textfield:focus": { borderColor: c.accent, outline: "none" },
        ".cm-button": button,
        ".cm-dialog": { padding: "6px 32px 6px 8px" },
        ".cm-dialog-close": { color: c.text, cursor: "pointer" },
        ".cm-tooltip": {
          color: c.text,
          backgroundColor: c.panel,
          border: `1px solid ${c.border}`,
          borderRadius: "6px",
          boxShadow: "0 8px 24px #0006",
        },
        ".cm-tooltip.cm-tooltip-autocomplete > ul": { fontFamily: font, maxHeight: "15em" },
        ".cm-tooltip.cm-tooltip-autocomplete > ul > li": { padding: "1px 8px", lineHeight: "1.5" },
        ".cm-tooltip-autocomplete ul li[aria-selected]": {
          color: c.text,
          backgroundColor: mix(c.panel, c.accent, 0.3),
        },
        ".cm-completionMatchedText": { textDecoration: "none", color: c.accent, fontWeight: "bold" },
        ".cm-completionDetail": { color: c.dim },
        ".cm-completionIcon": { color: c.dim, opacity: "1" },
        ".cm-foldPlaceholder": { backgroundColor: c.panel, border: "none", color: c.dim },
      },
      { dark: c.dark },
    ),
    syntaxHighlighting(highlight(c)),
  ];
}

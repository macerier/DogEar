// How a terminal looks, worked out from the settings.
import type { ITheme } from "@xterm/xterm";
import type { ColorScheme, CursorShape, Settings } from "../contract";

export interface Look {
  fontFamily: string;
  fontSize: number;
  fontWeight: FontWeight;
  fontWeightBold: FontWeight;
  cursorStyle: CursorShape;
  theme: ITheme;
}

type FontWeight = "normal" | "bold" | "100" | "200" | "300" | "400" | "500" | "600" | "700" | "800" | "900";

/** Both come with Windows, so a terminal is never left to a proportional font. */
const FALLBACKS = ["Cascadia Mono", "Consolas"];
const GENERIC = new Set(["serif", "sans-serif", "cursive", "fantasy", "system-ui", "ui-monospace", "math", "emoji"]);

/** The families of a CSS list, without their quotes; a comma inside quotes is part of a name. */
function families(list: string): string[] {
  const found = list.match(/(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^,])+/g) ?? [];
  return found
    .map((name) => name.trim().replace(/^(["'])(.*)\1$/, "$2").replace(/\\(.)/g, "$1").trim())
    .filter(Boolean);
}

/**
 * The font list for CSS and for the canvas, which ignores a list it cannot read. Every family is
 * quoted, so that spaces and leading digits need no care; `monospace` comes last.
 */
export function fontStack(list: string): string {
  const names: string[] = [];
  for (const name of [...families(list), ...FALLBACKS]) {
    const lower = name.toLowerCase();
    if (lower !== "monospace" && !names.some((n) => n.toLowerCase() === lower)) names.push(name);
  }
  // A generic name always matches: before the fallbacks it would hide them.
  const generic = (name: string) => GENERIC.has(name.toLowerCase());
  const written = [...names.filter((n) => !generic(n)), ...names.filter(generic)];
  return [
    ...written.map((n) => (generic(n) ? n.toLowerCase() : `"${n.replace(/["\\]/g, "\\$&")}"`)),
    "monospace",
  ].join(", ");
}

/** Custom schemes first; a name that does not exist shows as `DogEar`, the first built-in one. */
export function schemeOf(
  { colorScheme, customSchemes }: Pick<Settings, "colorScheme" | "customSchemes">,
  builtin: ColorScheme[],
): ColorScheme {
  const named = (scheme: ColorScheme) => scheme.name === colorScheme;
  return customSchemes.find(named) ?? builtin.find(named) ?? builtin[0];
}

const channels = (color: string) => [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));

function luminance(rgb: number[]): number {
  const [r, g, b] = rgb.map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(a: number[], b: number[]): number {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}

/** WCAG contrast of two `#rrggbb` colors. */
export const contrast = (a: string, b: string) => ratio(channels(a), channels(b));

/**
 * Windows Terminal draws the selection half transparent. Some schemes select in the color of the
 * text or near it, so it gets as much thinner as the text needs to stay readable.
 */
export function selectionColor({ background, foreground, selection }: ColorScheme): string {
  const [bg, fg, sel] = [background, foreground, selection].map(channels);
  const mixed = (alpha: number) => bg.map((v, i) => v + (sel[i] - v) * alpha);
  const alpha = [0.5, 0.45, 0.4, 0.35, 0.3].find((a) => ratio(fg, mixed(a)) >= 3) ?? 0.25;
  return `${selection}${Math.round(alpha * 255).toString(16).padStart(2, "0")}`;
}

/** xterm calls purple magenta. */
export function themeOf(scheme: ColorScheme): ITheme {
  return {
    background: scheme.background,
    foreground: scheme.foreground,
    cursor: scheme.cursor,
    cursorAccent: scheme.background,
    selectionBackground: selectionColor(scheme),
    black: scheme.black,
    red: scheme.red,
    green: scheme.green,
    yellow: scheme.yellow,
    blue: scheme.blue,
    magenta: scheme.purple,
    cyan: scheme.cyan,
    white: scheme.white,
    brightBlack: scheme.brightBlack,
    brightRed: scheme.brightRed,
    brightGreen: scheme.brightGreen,
    brightYellow: scheme.brightYellow,
    brightBlue: scheme.brightBlue,
    brightMagenta: scheme.brightPurple,
    brightCyan: scheme.brightCyan,
    brightWhite: scheme.brightWhite,
  };
}

export function lookOf(settings: Settings, builtin: ColorScheme[]): Look {
  const weight = settings.fontWeight as FontWeight;
  const heavy = weight === "bold" || Number(weight) >= 700;
  return {
    fontFamily: fontStack(settings.fontFamily),
    fontSize: settings.fontSize,
    fontWeight: weight,
    fontWeightBold: heavy ? "900" : "bold",
    cursorStyle: settings.cursorShape,
    theme: themeOf(schemeOf(settings, builtin)),
  };
}

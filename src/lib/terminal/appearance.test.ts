import { describe, expect, it } from "vitest";
import { makeScheme, makeSettings } from "../testing/fakeBackend";
import { contrast, fontStack, lookOf, schemeOf, selectionColor, themeOf } from "./appearance";

describe("fontStack", () => {
  it("quotes every family, spaces and digits included", () => {
    expect(fontStack("JetBrains Mono, 3270 Nerd Font")).toBe(
      '"JetBrains Mono", "3270 Nerd Font", "Cascadia Mono", "Consolas", monospace',
    );
  });

  it("ends in the fallbacks without repeating one", () => {
    expect(fontStack("Cascadia Mono, Consolas, monospace")).toBe('"Cascadia Mono", "Consolas", monospace');
    expect(fontStack("consolas")).toBe('"consolas", "Cascadia Mono", monospace');
    expect(fontStack("")).toBe('"Cascadia Mono", "Consolas", monospace');
  });

  it("keeps a generic name last, where it cannot hide the others", () => {
    expect(fontStack("monospace, Hack")).toBe('"Hack", "Cascadia Mono", "Consolas", monospace');
    expect(fontStack("ui-monospace")).toBe('"Cascadia Mono", "Consolas", ui-monospace, monospace');
  });

  it("reads names that are quoted already, commas inside them too", () => {
    expect(fontStack(`'Fira Code', "Odd, Font"`)).toBe(
      '"Fira Code", "Odd, Font", "Cascadia Mono", "Consolas", monospace',
    );
    expect(fontStack(`A "quoted" name`)).toBe('"A \\"quoted\\" name", "Cascadia Mono", "Consolas", monospace');
  });
});

describe("schemeOf", () => {
  const builtin = [makeScheme("DogEar"), makeScheme("Campbell", "#0c0c0c")];

  it("looks in the custom schemes first, then in the built-in ones", () => {
    const own = makeScheme("Campbell", "#222222");
    expect(schemeOf({ colorScheme: "Campbell", customSchemes: [own] }, builtin)).toEqual(own);
    expect(schemeOf({ colorScheme: "Campbell", customSchemes: [] }, builtin)).toEqual(builtin[1]);
  });

  it("shows an unknown name as DogEar", () => {
    expect(schemeOf({ colorScheme: "Gone", customSchemes: [] }, builtin)).toEqual(builtin[0]);
  });
});

describe("themeOf", () => {
  it("names the colors as xterm does", () => {
    const scheme = { ...makeScheme("s"), purple: "#800080", brightPurple: "#ff00ff", cursor: "#00ff00" };
    const theme = themeOf(scheme);
    expect(theme.magenta).toBe("#800080");
    expect(theme.brightMagenta).toBe("#ff00ff");
    expect(theme.cursor).toBe("#00ff00");
    expect(theme.cursorAccent).toBe(scheme.background);
    expect(theme.background).toBe(scheme.background);
    for (const key of ["black", "red", "green", "yellow", "blue", "cyan", "white"] as const) {
      expect(theme[key]).toBe(scheme[key]);
      const bright = `bright${key[0].toUpperCase()}${key.slice(1)}` as "brightRed";
      expect(theme[bright]).toBe(scheme[bright]);
    }
    expect(theme.selectionBackground).toBe(selectionColor(scheme));
  });
});

/** What a translucent `#rrggbbaa` looks like over `background`. */
function over(color: string, background: string): string {
  const part = (c: string, i: number) => parseInt(c.slice(i, i + 2), 16);
  const alpha = part(color, 7) / 255;
  const mixed = [1, 3, 5].map((i) => Math.round(part(color, i) * alpha + part(background, i) * (1 - alpha)));
  return `#${mixed.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

describe("selectionColor", () => {
  const scheme = (background: string, foreground: string, selection: string) => ({
    ...makeScheme("s", background, foreground),
    selection,
  });

  it("is always translucent and keeps the text readable", () => {
    // Campbell, One Half Light and Tango Light: white on dark, and dark on white.
    for (const [bg, fg, sel] of [["#0c0c0c", "#cccccc", "#ffffff"], ["#fafafa", "#383a42", "#383a42"], ["#ffffff", "#555753", "#141414"]]) {
      const color = selectionColor(scheme(bg, fg, sel));
      expect(color).toMatch(/^#[0-9a-f]{8}$/);
      expect(color.slice(0, 7)).toBe(sel);
      expect(contrast(fg, over(color, bg))).toBeGreaterThanOrEqual(3);
      // Still to be seen against the background.
      expect(contrast(bg, over(color, bg))).toBeGreaterThan(1.3);
    }
  });

  it("blends half and half when the text allows, as Windows Terminal does", () => {
    expect(selectionColor(scheme("#101114", "#d6d7db", "#3a4a6b"))).toBe("#3a4a6b80");
  });
});

describe("lookOf", () => {
  it("takes font, cursor and theme from the settings", () => {
    const settings = makeSettings({ fontFamily: "Hack", fontSize: 16, fontWeight: "300", cursorShape: "bar" });
    const look = lookOf(settings, [makeScheme("DogEar")]);
    expect(look).toMatchObject({ fontSize: 16, fontWeight: "300", fontWeightBold: "bold", cursorStyle: "bar" });
    expect(look.fontFamily).toBe(fontStack("Hack"));
    expect(look.theme.background).toBe("#101114");
  });

  it("keeps bold heavier than a heavy regular", () => {
    const bold = (fontWeight: string) => lookOf(makeSettings({ fontWeight }), [makeScheme("DogEar")]).fontWeightBold;
    expect(bold("600")).toBe("bold");
    expect(bold("bold")).toBe("900");
    expect(bold("800")).toBe("900");
  });
});

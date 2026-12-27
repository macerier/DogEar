import { describe, expect, it } from "vitest";
import { copiedText, type SelectionEdges } from "./selection";

/** From the first column to the end of the last row. */
const whole: SelectionEdges = { column: 0, textBefore: false, textAfter: false };
const rows = (...lines: string[]) => lines.join("\r\n");
const trimmed = (text: string, edges: Partial<SelectionEdges> = {}) =>
  copiedText(text, { ...whole, ...edges }, { trimIndent: true, clean: false });
const literal = (text: string, edges: Partial<SelectionEdges> = {}) =>
  copiedText(text, { ...whole, ...edges }, { trimIndent: false, clean: false });

describe("the indentation of a copied selection", () => {
  it("goes from a command in Claude's answer", () => {
    expect(trimmed("  ! git status")).toBe("! git status");
    expect(trimmed(" ! git status", { column: 1 })).toBe("! git status");
    expect(trimmed("! git status", { column: 2 })).toBe("! git status");
  });

  it("goes from the rows Claude broke a long command into, wherever the drag began", () => {
    const wanted = rows("! git apply --index", "F:/a.patch");
    expect(trimmed(rows("  ! git apply --index", "  F:/a.patch"))).toBe(wanted);
    expect(trimmed(rows("! git apply --index", "  F:/a.patch"), { column: 2 })).toBe(wanted);
    expect(trimmed(rows("apply --index", "  F:/a.patch"), { column: 8, textBefore: true })).toBe(
      rows("apply --index", "F:/a.patch"),
    );
  });

  it("stays inside the selection", () => {
    const code = rows("  def f():", "      if x:", "", "          run()");
    const wanted = rows("def f():", "    if x:", "", "        run()");
    expect(trimmed(code)).toBe(wanted);
    expect(trimmed(code.slice(2), { column: 2 })).toBe(wanted);
    // After the bullet that opens an answer.
    expect(trimmed(code.slice(2), { column: 2, textBefore: true })).toBe(wanted);
  });

  it("is what the least indented row has, be it the first or a later one", () => {
    expect(trimmed(rows("  src", "    main.rs", "    lib.rs"))).toBe(rows("src", "  main.rs", "  lib.rs"));
    expect(trimmed(rows("      deep", "  shallow"))).toBe(rows("    deep", "shallow"));
    expect(trimmed(rows("top", "  below"))).toBe(rows("top", "  below"));
  });

  it("does not count empty rows, nor a drag that ended in the margin", () => {
    expect(trimmed(rows("  a", "", "   ", "  b"))).toBe(rows("a", "", "", "b"));
    expect(trimmed(rows("  a", " "), { textAfter: true })).toBe(rows("a", ""));
  });

  it("is not a space between two words", () => {
    expect(trimmed(" status", { column: 7, textBefore: true })).toBe(" status");
  });

  it("stays where Claude does not draw", () => {
    const listing = rows("  two", "    four");
    expect(literal(listing)).toBe(listing);
  });
});

describe("spaces at the end of a copied row", () => {
  it("go in every tab, as in Windows Terminal", () => {
    expect(literal(rows("a   ", "  b ", "c  "))).toBe(rows("a", "  b", "c"));
    expect(trimmed("  ! echo hi      ")).toBe("! echo hi");
  });

  it("stay when the row goes on after the selection", () => {
    expect(literal(rows("a  ", "foo "), { textAfter: true })).toBe(rows("a", "foo "));
  });
});

it("copies nothing from nothing", () => {
  expect(trimmed("")).toBe("");
  expect(trimmed("    ")).toBe("");
});

describe("cleaned text", () => {
  const cleaned = (text: string, edges: Partial<SelectionEdges> = {}) =>
    copiedText(text, { ...whole, ...edges }, { trimIndent: false, clean: true });

  it("loses the spaces at both ends of a single row", () => {
    expect(cleaned("  ! command")).toBe("! command");
    expect(cleaned("  ! command   ", { textAfter: true })).toBe("! command");
    expect(cleaned(" status", { column: 7, textBefore: true })).toBe("status");
    expect(cleaned("\u200b \u00a0! command")).toBe("! command");
  });

  it("loses the blank rows around the selection, not those inside", () => {
    expect(cleaned(rows("", "  ", "  a", "", "  b", "   ", ""))).toBe(rows("a", "", "b"));
    expect(cleaned(rows("", "    one", "  "))).toBe("one");
  });

  it("loses the indentation the rows share, in any tab", () => {
    expect(cleaned(rows("    if x:  ", "        run()"))).toBe(rows("if x:", "    run()"));
    expect(cleaned(rows("      deep", "  shallow"))).toBe(rows("    deep", "shallow"));
  });

  it("counts the first row from the column where it starts", () => {
    expect(cleaned(rows("def f():", "      run()"), { column: 2 })).toBe(rows("def f():", "    run()"));
    expect(cleaned(rows("apply", "  F:/a"), { column: 8, textBefore: true })).toBe(rows("apply", "F:/a"));
  });

  it("is empty when only blank space was selected", () => {
    expect(cleaned("    ", { textAfter: true })).toBe("");
    expect(cleaned(rows(" ", "\u00a0", ""))).toBe("");
  });

  it("is left alone with cleaning off", () => {
    const text = rows("", "\u200b  a\u00a0 ", "");
    expect(literal(text)).toBe(rows("", "\u200b  a\u00a0", ""));
  });
});

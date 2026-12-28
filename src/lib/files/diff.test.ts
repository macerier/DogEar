import { describe, expect, it } from "vitest";
import { changesBetween, type TextChange } from "./diff";

const apply = (text: string, changes: TextChange[]) =>
  [...changes].reverse().reduce((t, c) => t.slice(0, c.from) + c.insert + t.slice(c.to), text);

const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`).join("\n");

describe("changesBetween", () => {
  it("gives nothing for the same text", () => {
    expect(changesBetween("a\nb", "a\nb")).toEqual([]);
  });

  it("touches only what differs inside a line", () => {
    expect(changesBetween("one two three", "one 2 three")).toEqual([{ from: 4, to: 7, insert: "2" }]);
  });

  it("keeps the lines between two edits", () => {
    const old = lines(100);
    const next = old.replace("line 3\n", "LINE three\n").replace("line 90\n", "line 90\nadded\n");
    const changes = changesBetween(old, next);
    expect(apply(old, changes)).toBe(next);
    expect(changes).toHaveLength(2);
    const middle = old.indexOf("line 50");
    expect(changes.every((c) => c.to < middle || c.from > middle)).toBe(true);
  });

  it.each([
    ["", "a\nb\n"],
    ["a\nb\n", ""],
    ["a\n\n\nb", "a\n\nb"],
    ["x\ny\nz", "z\ny\nx"],
    ["a\na\na\na", "a\na\nb\na\na"],
    ["no newline", "no newline\n"],
  ])("turns %j into %j", (a, b) => {
    expect(apply(a, changesBetween(a, b))).toBe(b);
  });

  it("is quick on a big file", () => {
    const old = lines(200_000);
    const next = old.replace("line 10\n", "x\n").replace("line 199000\n", "y\n");
    const start = performance.now();
    const changes = changesBetween(old, next);
    expect(performance.now() - start).toBeLessThan(2000);
    expect(apply(old, changes)).toBe(next);
  });
});

import { expect, it } from "vitest";
import { nextSlots, type Slot } from "./editorSlots";

const all = () => true;
const steps = (...inPanes: string[][]) =>
  inPanes.reduce<Slot[]>((slots, files) => nextSlots(slots, files, all), []);
const text = (slots: Slot[]) => slots.map((s) => `${s.key}:${s.tab}`).join(" ");

it("is one editor for as long as one file is shown at a time", () => {
  expect(text(steps(["f"]))).toBe("1:f");
  expect(text(steps(["f"], ["g"]))).toBe("1:g");
  // Out of sight behind a terminal, and then for another file.
  expect(text(steps(["f"], []))).toBe("1:f");
  expect(text(steps(["f"], [], ["g"]))).toBe("1:g");
});

it("goes with the last file when that is closed", () => {
  expect(nextSlots(steps(["f"]), [], (id) => id !== "f")).toEqual([]);
});

it("keeps each file in its editor through splits and swaps", () => {
  expect(text(steps(["f"], ["g", "f"]))).toBe("1:f 2:g");
  expect(text(steps(["f", "g"], ["g", "f"]))).toBe("1:f 2:g");
  expect(text(steps(["f", "g"], ["h", "g"]))).toBe("1:h 2:g");
});

it("keeps one spare", () => {
  expect(text(steps(["f", "g", "h"], []))).toBe("1:f");
  expect(text(steps(["f", "g", "h"], ["g"]))).toBe("1:f 2:g");
  expect(text(steps(["f", "g"], ["g"], ["g", "h"]))).toBe("1:h 2:g");
});

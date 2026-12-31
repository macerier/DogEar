import { describe, expect, it } from "vitest";
import { fromPointer } from "./menu";

const event = (button: number, clientX: number, clientY: number) => ({ button, clientX, clientY }) as MouseEvent;

describe("fromPointer", () => {
  it("is a right click", () => {
    expect(fromPointer(event(2, 225, 16))).toBe(true);
  });

  // As Chromium sends them for the Menu key and Shift+F10, and as a script may.
  it("is not the keyboard, with or without a place", () => {
    expect(fromPointer(event(-1, 225, 16))).toBe(false);
    expect(fromPointer(event(0, 0, 0))).toBe(false);
  });
});

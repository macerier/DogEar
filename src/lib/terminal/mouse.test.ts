import { describe, expect, it } from "vitest";
import { keepsForLink, rightClick, SelectionGesture } from "./mouse";

describe("rightClick", () => {
  const click = (copyOnSelect: boolean, captured: boolean, shift: boolean) =>
    rightClick({ copyOnSelect, captured, shift });

  it("pastes with copy on select, and Shift is needed past a program that has the mouse", () => {
    expect(click(true, false, false)).toBe("paste");
    expect(click(true, false, true)).toBe("paste");
    expect(click(true, true, true)).toBe("paste");
  });

  it("belongs to the program that has the mouse", () => {
    expect(click(true, true, false)).toBe("program");
    expect(click(false, true, false)).toBe("program");
  });

  it("opens the menu as before without copy on select", () => {
    expect(click(false, false, false)).toBe("menu");
    expect(click(false, true, true)).toBe("menu");
  });
});

describe("SelectionGesture", () => {
  const down = { button: 0, shiftKey: false, onScrollbar: false };
  const finish = (gesture: SelectionGesture, copyOnSelect = true, text = "picked", button = 0) =>
    gesture.up(button, copyOnSelect, () => text);

  it("copies a finished selection once", () => {
    const gesture = new SelectionGesture();
    gesture.down(down, false);
    expect(finish(gesture)).toBe("picked");
    expect(finish(gesture)).toBeNull();
  });

  it("copies nothing when off, or when nothing is selected", () => {
    const gesture = new SelectionGesture();
    gesture.down(down, false);
    expect(finish(gesture, false)).toBeNull();
    gesture.down(down, false);
    expect(finish(gesture, true, "")).toBeNull();
  });

  it("starts only with the left button on the text", () => {
    const gesture = new SelectionGesture();
    for (const other of [{ ...down, button: 2 }, { ...down, onScrollbar: true }]) {
      gesture.down(other, false);
      expect(finish(gesture)).toBeNull();
    }
    gesture.down(down, false);
    expect(finish(gesture, true, "picked", 2)).toBeNull();
    expect(finish(gesture)).toBe("picked");
  });

  it("needs Shift while a program has the mouse", () => {
    const gesture = new SelectionGesture();
    gesture.down(down, true);
    expect(finish(gesture)).toBeNull();
    gesture.down({ ...down, shiftKey: true }, true);
    expect(finish(gesture)).toBe("picked");
  });
});

describe("keepsForLink", () => {
  const press = { button: 0, buttons: 1, ctrlKey: true, shiftKey: false };

  it("keeps only a Ctrl press of the left button, alone, on a link, from a program with the mouse", () => {
    expect(keepsForLink(press, true, true)).toBe(true);
    expect(keepsForLink(press, false, true)).toBe(false);
    expect(keepsForLink(press, true, false)).toBe(false);
    for (const other of [{ ctrlKey: false }, { button: 2 }, { shiftKey: true }, { buttons: 3 }]) {
      expect(keepsForLink({ ...press, ...other }, true, true), JSON.stringify(other)).toBe(false);
    }
  });
});

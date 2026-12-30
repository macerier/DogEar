import { describe, expect, it } from "vitest";
import { awayPlace, beforeInBar, dragPlace, type Carried, type Ground, type Under } from "./dragPlace";

// A tree at the left, a bar over the panes.
const window = { width: 1000, height: 700 };
const panes = { left: 200, top: 32, right: 1000, bottom: 700 };
const bar: Ground = { list: { box: { left: 200, top: 0, right: 1000, bottom: 32 }, slack: 40 }, panes, window };
const tree: Ground = { list: { box: { left: 0, top: 0, right: 200, bottom: 400 }, slack: 24 }, panes, window };
/** With the size of the pane under the pointer, along the way out of the list. */
const low = (ground: Ground, pane: number): Ground => ({ ...ground, pane });
const at = (x: number, y: number) => ({ x, y });

describe("where a drag is", () => {
  it.each<[string, Ground, number, number, Carried, boolean, string]>([
    ["on the bar", bar, 500, 10, "file", true, "list"],
    ["a hair under the bar, over a low pane", low(bar, 120), 500, 47, "tab", false, "list"],
    ["just past it", low(bar, 120), 500, 48, "tab", false, "panes"],
    ["the whole slack under the bar, over a pane of normal size", low(bar, 320), 500, 72, "tab", false, "list"],
    ["just past the slack", low(bar, 320), 500, 73, "tab", false, "panes"],
    ["half the up zone of a middling pane", low(bar, 200), 500, 57, "file", false, "list"],
    ["past that half", low(bar, 200), 500, 58, "file", false, "panes"],
    ["never less than the least", low(bar, 20), 500, 40, "tab", false, "list"],
    ["rows keep all the slack over a low pane", low(bar, 120), 500, 70, "rows", false, "list"],
    ["beside the bar, over the sidebar, within its slack", bar, 170, 50, "file", false, "list"],
    ["rows keep all the slack", bar, 500, 70, "rows", false, "list"],
    ["rows further on", bar, 500, 100, "rows", true, "nowhere"],
    ["right of the tree, over a wide pane", low(tree, 800), 224, 200, "tab", false, "list"],
    ["past the slack of the tree", low(tree, 800), 225, 200, "tab", false, "panes"],
    ["just right of the tree, over a narrow pane", low(tree, 80), 210, 200, "tab", false, "list"],
    ["further right of it", low(tree, 80), 211, 200, "tab", false, "panes"],
    ["below the tree, within its slack", tree, 100, 420, "file", false, "list"],
    ["a file over the panes", bar, 500, 300, "file", false, "panes"],
    ["a file over the panes with Ctrl", bar, 500, 300, "file", true, "file"],
    ["a terminal tab with Ctrl", bar, 500, 300, "tab", true, "panes"],
    ["a file over the sidebar", bar, 50, 300, "file", false, "nowhere"],
    ["a file over the sidebar with Ctrl", bar, 50, 300, "file", true, "file"],
    ["a file out of the window", bar, 1000, 300, "file", false, "file"],
    ["a file left of the window", bar, -1, 300, "file", false, "file"],
    ["a terminal tab out of the window", bar, 500, 700, "tab", false, "outside"],
    ["rows out of the window", bar, 500, 900, "rows", false, "nowhere"],
    ["a header out of the window", { panes, window }, 500, -5, "tab", false, "outside"],
    ["a header over the sidebar", { panes, window }, 50, 300, "tab", false, "nowhere"],
    ["a file without panes, off its list", { list: bar.list, window }, 500, 90, "file", false, "file"],
  ])("%s", (_name, ground, x, y, carried, ctrl, place) => {
    expect(dragPlace(at(x, y), ground, carried, ctrl)).toBe(place);
  });
});

describe("Shift, for a file", () => {
  it.each<[string, Ground, number, number, boolean, string]>([
    ["out of the window it goes as the tab", bar, 1200, 300, false, "outside"],
    ["so with Ctrl", bar, 1200, 300, true, "outside"],
    ["over the panes it is shown there", bar, 500, 300, true, "panes"],
    ["on its list it stays there", bar, 500, 10, false, "list"],
  ])("%s", (_name, ground, x, y, ctrl, place) => {
    expect(dragPlace(at(x, y), ground, "file", ctrl, true)).toBe(place);
  });
});

describe("what lies under a pointer outside its window", () => {
  const there = (x: number, y: number, source = false): Under => ({
    source,
    point: { x, y },
    window: { width: 800, height: 500 },
    bar: { left: 0, top: 0, right: 800, bottom: 32 },
    panes: { left: 0, top: 32, right: 800, bottom: 500 },
  });

  it.each<[string, Under, string]>([
    ["nothing of ours", null, "new"],
    ["the bar of another window", there(400, 10), "bar"],
    ["its panes", there(400, 300), "panes"],
    ["its title bar", there(400, -10), "nothing"],
    ["its frame", there(805, 300), "nothing"],
    ["its own title bar", there(400, -10, true), "new"],
    ["itself", there(400, 300, true), "nothing"],
    ["a window without panes", { ...there(400, 300)!, panes: null }, "nothing"],
  ])("%s", (_name, under, away) => {
    expect(awayPlace(under)).toBe(away);
  });

  it("puts a tab in a bar before the one whose first half it is let go on", () => {
    const tabs = ["a", "b", "c"].map((id, i) => ({ id, start: i * 100, size: 100 }));
    expect([20, 60, 149, 151, 260].map((x) => beforeInBar(tabs, "z", x))).toEqual(["a", "b", "b", "c", null]);
    // Not before itself.
    expect(beforeInBar(tabs, "b", 120)).toBe("c");
  });
});

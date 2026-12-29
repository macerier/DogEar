import { afterEach, describe, expect, it, vi } from "vitest";
import type { Project } from "../lib/contract";
import { makeProject, makeTab } from "../lib/testing/fakeBackend";
import { rowDrag } from "./rowDrag";

const rect = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top }) as DOMRect;

afterEach(() => (document.body.innerHTML = ""));

/** A tab bar 32 px high with two tabs of 100 px; drags the first to (150, y) and lets go. */
function dragDown(y: number) {
  const project: Project = makeProject("p1", [makeTab("a"), makeTab("b")]);
  const bar = document.body.appendChild(document.createElement("div"));
  bar.getBoundingClientRect = () => rect(0, 0, 600, 32);
  const rows = project.tabs.map((tab, i) => {
    const row = bar.appendChild(document.createElement("div"));
    row.dataset.row = `tab:${tab.id}`;
    row.getBoundingClientRect = () => rect(i * 100, 0, 100, 32);
    return row;
  });
  const move = vi.fn();
  const outward = vi.fn(() => true);
  const stop = rowDrag({ axis: "x", projects: () => [project], move, outward })(bar);
  const pointer = (target: EventTarget, type: string, x: number, at: number) =>
    target.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: at }));
  pointer(rows[0], "pointerdown", 50, 16);
  pointer(window, "pointermove", 180, 16);
  pointer(window, "pointermove", 180, y);
  pointer(window, "pointerup", 180, y);
  stop?.();
  return { move, outward };
}

describe("a file tab dragged below the bar", () => {
  it("still reorders where the release would", () => {
    const { move, outward } = dragDown(32 + 10);
    expect(outward).not.toHaveBeenCalled();
    expect(move).toHaveBeenCalledTimes(1);
  });

  it("leaves as a file once a release would do nothing", () => {
    const { move, outward } = dragDown(32 + 50);
    expect(outward).toHaveBeenCalledTimes(1);
    expect(move).not.toHaveBeenCalled();
  });
});

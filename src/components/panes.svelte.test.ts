import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Box } from "../lib/panes/geometry";
import type { PaneInfo } from "../lib/panes/header";
import { apply, type Panes, type PaneOp } from "../lib/panes/tree";
import PaneDropZone from "./PaneDropZone.svelte";
import PaneFrames from "./PaneFrames.svelte";

// The frames of the browser run when asked.
let frames = new Map<number, () => void>();
let next = 0;
const frame = () => {
  const due = [...frames.values()];
  frames.clear();
  for (const run of due) run();
  flushSync();
};

beforeEach(() => {
  frames = new Map();
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => (frames.set(++next, run), next));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
});

let mounted: Record<string, unknown>[] = [];
afterEach(async () => {
  for (const component of mounted.splice(0)) await unmount(component);
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const two: Panes = { split: "row", children: [{ tab: "a" }, { tab: "b" }], sizes: [0.5, 0.5] };
const info = (tab: string): PaneInfo => ({
  title: `Tab ${tab}`,
  status: { indicator: "working", text: "Working" },
});

function show(start: { panes?: Panes; active?: string; maximised?: string | null } = {}) {
  const props = $state({
    panes: start.panes === undefined ? two : start.panes,
    active: start.active ?? "a",
    maximised: start.maximised ?? null,
    size: { width: 1001, height: 601 },
    info,
    onfocus: vi.fn(),
    onmaximise: vi.fn(),
    onclose: vi.fn(),
    onmenu: vi.fn(),
    ondblclick: vi.fn(),
    onresize: vi.fn(),
    onresizeend: vi.fn(),
    onresizing: vi.fn<(on: boolean) => void>(),
  });
  mounted.push(mount(PaneFrames, { target: document.body, props }));
  flushSync();
  return props;
}

const header = (tab: string) => document.querySelector<HTMLElement>(`[data-pane="${tab}"]`)!;
const separators = () => [...document.querySelectorAll<HTMLElement>("[role=separator]")];
/** Where the header of each pane on screen is: its left and width. */
const heads = () =>
  Object.fromEntries(
    [...document.querySelectorAll<HTMLElement>("[data-pane]")]
      .filter((e) => !e.hidden)
      .map((e) => [e.dataset.pane!, [parseFloat(e.style.left), parseFloat(e.style.width)]]),
  );

const fire = (element: EventTarget, type: string, init: MouseEventInit = {}) => {
  element.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...init }));
  flushSync();
};
const key = (element: EventTarget, name: string) => {
  const event = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true });
  element.dispatchEvent(event);
  flushSync();
  return event;
};

describe("PaneFrames", () => {
  it("draws nothing for one pane", () => {
    show({ panes: null });
    expect(header("a")).toBeNull();
    expect(separators()).toEqual([]);
  });

  it("draws a header over each pane, the focused one marked", () => {
    show();
    expect(header("a").textContent).toContain("Tab a");
    expect(header("a").querySelector("[aria-label=Working]")).not.toBeNull();
    expect(header("a").querySelector("[aria-current=true]")).not.toBeNull();
    expect(header("b").querySelector("[aria-current]")).toBeNull();
    expect(heads()).toEqual({ a: [0, 500], b: [501, 500] });
  });

  it("keeps the elements of a tab through split, swap, close and resize", () => {
    const props = show({ panes: two });
    const [a, b] = [header("a"), header("b")];
    const run = (op: PaneOp) => {
      const result = apply({ tabs: ["a", "b", "c"], panes: props.panes, active: props.active }, op);
      if ("error" in result) throw new Error(result.error);
      props.panes = result.panes;
      props.active = result.active!;
      flushSync();
    };
    run({ type: "split", target: "b", side: "down", tab: "c" });
    const c = header("c");
    expect([header("a"), header("b")]).toEqual([a, b]);
    run({ type: "place", target: "a", tab: "c" });
    expect([header("a"), header("b"), header("c")]).toEqual([a, b, c]);
    run({ type: "resize", path: [], sizes: [0.3, 0.7] });
    props.size = { width: 700, height: 500 };
    flushSync();
    expect([header("a"), header("b"), header("c")]).toEqual([a, b, c]);
    run({ type: "closePane", tab: "b" });
    expect([header("a"), header("c")]).toEqual([a, c]);
    expect(header("b")).toBeNull();
  });

  it("computes everything again when the area changes size", () => {
    const props = show();
    props.size = { width: 601, height: 301 };
    flushSync();
    expect(heads().b).toEqual([301, 300]);
  });

  it("gives a maximised pane the whole area and hides the others", () => {
    const props = show({ maximised: "b", active: "b" });
    expect(header("a").hidden).toBe(true);
    expect(separators()).toEqual([]);
    expect(heads()).toEqual({ b: [0, 1001] });
    expect(header("b").querySelector("[aria-label='Restore panes']")).not.toBeNull();
    const a = header("a");
    props.maximised = null;
    flushSync();
    expect(header("a")).toBe(a);
    expect(a.hidden).toBe(false);
    expect(Object.keys(heads())).toEqual(["a", "b"]);
  });

  it("tells of clicks, the menu and the buttons, by tab", () => {
    const props = show();
    fire(header("b").querySelector(".text")!, "click");
    expect(props.onfocus).toHaveBeenCalledWith("b");
    fire(header("b").querySelector(".text")!, "dblclick");
    expect(props.ondblclick).toHaveBeenCalledWith("b");
    fire(header("b").querySelector(".text")!, "contextmenu");
    expect(props.onmenu).toHaveBeenCalledWith("b", expect.any(MouseEvent));
    props.onfocus.mockClear();
    const close = header("b").querySelector<HTMLElement>("[aria-label='Close pane']")!;
    expect(close.title).toBe("Close pane (the tab stays open)");
    fire(close, "click");
    fire(close, "dblclick");
    fire(header("a").querySelector("[aria-label='Maximise pane']")!, "click");
    expect(props.onclose).toHaveBeenCalledWith("b");
    expect(props.onmaximise).toHaveBeenCalledWith("a");
    expect(props.onfocus).not.toHaveBeenCalled();
    expect(props.ondblclick).toHaveBeenCalledTimes(1);
  });
});

describe("a separator", () => {
  const widths = () => [heads().a[1], heads().b[1]];

  it("says where it is", () => {
    show();
    const [line] = separators();
    expect(line.getAttribute("aria-orientation")).toBe("vertical");
    expect(line.getAttribute("aria-valuenow")).toBe("50");
    expect(line.getAttribute("aria-valuemin")).toBe("22");
    expect(line.getAttribute("aria-valuemax")).toBe("78");
    expect([line.style.left, line.style.width]).toEqual(["496px", "9px"]);
  });

  it("calls back once a frame while dragged, and once at the end", () => {
    const props = show();
    const [line] = separators();
    fire(line, "pointerdown", { clientX: 500 });
    fire(line, "pointermove", { clientX: 520 });
    fire(line, "pointermove", { clientX: 560 });
    expect(props.onresize).not.toHaveBeenCalled();
    frame();
    expect(props.onresize).toHaveBeenCalledTimes(1);
    expect(widths()).toEqual([560, 440]);
    fire(line, "pointermove", { clientX: 600 });
    fire(line, "pointerup", { clientX: 600 });
    frame();
    expect(props.onresize).toHaveBeenCalledTimes(1);
    expect(props.onresizeend).toHaveBeenCalledExactlyOnceWith([], [0.6, 0.4]);
    expect(widths()).toEqual([600, 400]);
    expect(separators()[0]).toBe(line);
  });

  it("shows the sizes until the tree changes, also when a new snapshot brings the same one", () => {
    const props = show();
    const [line] = separators();
    fire(line, "pointerdown", { clientX: 500 });
    fire(line, "pointermove", { clientX: 600 });
    frame();
    props.panes = structuredClone(two);
    flushSync();
    expect(widths()).toEqual([600, 400]);
    fire(line, "pointerup", { clientX: 600 });
    props.panes = { split: "row", children: [{ tab: "a" }, { tab: "b" }], sizes: [0.6, 0.4] };
    flushSync();
    // Back to equal shares from elsewhere: nothing of the drag is left.
    props.panes = structuredClone(two);
    flushSync();
    expect(widths()).toEqual([500, 500]);
  });

  it("restores on Escape, which goes no further, and stores nothing", () => {
    const props = show();
    const [line] = separators();
    const reached = vi.fn();
    window.addEventListener("keydown", reached);
    fire(line, "pointerdown", { clientX: 500 });
    fire(line, "pointermove", { clientX: 600 });
    frame();
    expect(key(document.body, "Escape").defaultPrevented).toBe(true);
    window.removeEventListener("keydown", reached);
    expect(reached).not.toHaveBeenCalled();
    expect(widths()).toEqual([500, 500]);
    expect(props.onresize).toHaveBeenLastCalledWith([], [0.5, 0.5]);
    fire(line, "pointerup", { clientX: 600 });
    expect(props.onresizeend).not.toHaveBeenCalled();
  });

  it("says when a drag begins and that it is over, however it ends", () => {
    const props = show();
    const calls = () => props.onresizing.mock.calls.splice(0).map(([on]) => on);
    const drag = () => {
      fire(separators()[0], "pointerdown", { clientX: 500 });
      expect(calls()).toEqual([]);
      fire(separators()[0], "pointermove", { clientX: 600 });
      frame();
      expect(calls()).toEqual([true]);
    };
    drag();
    fire(separators()[0], "pointerup", { clientX: 600 });
    expect(calls()).toEqual([false]);
    drag();
    key(document.body, "Escape");
    expect(calls()).toEqual([false]);
    drag();
    fire(separators()[0], "lostpointercapture");
    expect(calls()).toEqual([false]);
    // The tree changes under the drag: nothing to store.
    drag();
    const stored = props.onresizeend.mock.calls.length;
    props.panes = { ...two, split: "column" } as Panes;
    flushSync();
    fire(separators()[0], "pointerup", { clientX: 600 });
    expect(calls()).toEqual([false]);
    expect(props.onresizeend).toHaveBeenCalledTimes(stored);
    // The separator goes away under it.
    props.panes = structuredClone(two);
    flushSync();
    drag();
    props.panes = null;
    flushSync();
    expect(calls()).toEqual([false]);
  });

  it("stores nothing for a click, and equalises on a double click", () => {
    const uneven: Panes = { split: "row", children: [{ tab: "a" }, { tab: "b" }], sizes: [0.3, 0.7] };
    const props = show({ panes: uneven });
    const [line] = separators();
    fire(line, "pointerdown", { clientX: 300 });
    fire(line, "pointerup", { clientX: 300 });
    expect(props.onresizeend).not.toHaveBeenCalled();
    fire(line, "dblclick");
    expect(props.onresizeend).toHaveBeenCalledExactlyOnceWith([], [0.5, 0.5]);
    expect(widths()).toEqual([500, 500]);
  });

  it("moves with the arrows along its split, to the limits with Home and End", () => {
    const props = show();
    const [line] = separators();
    key(line, "ArrowRight");
    expect(widths()).toEqual([516, 484]);
    key(line, "ArrowLeft");
    key(line, "ArrowUp");
    expect(widths()).toEqual([500, 500]);
    key(line, "Home");
    expect(widths()).toEqual([220, 780]);
    key(line, "End");
    expect(widths()).toEqual([780, 220]);
    const stored = props.onresizeend.mock.calls.length;
    key(line, "ArrowRight");
    expect(props.onresizeend).toHaveBeenCalledTimes(stored);
    key(line, "Enter");
    expect(widths()).toEqual([500, 500]);
  });

  it("lies flat in a column", () => {
    show({ panes: { split: "column", children: [{ tab: "a" }, { tab: "b" }], sizes: [0.5, 0.5] } });
    const [line] = separators();
    expect(line.getAttribute("aria-orientation")).toBe("horizontal");
    expect([line.style.top, line.style.height]).toEqual(["296px", "9px"]);
  });
});

describe("PaneDropZone", () => {
  it("is there only with a rectangle", () => {
    const props = $state({ rect: null as Box | null });
    mounted.push(mount(PaneDropZone, { target: document.body, props }));
    flushSync();
    expect(document.querySelector(".zone")).toBeNull();
    props.rect = { x: 1, y: 2, width: 3, height: 4 };
    flushSync();
    expect(document.querySelector<HTMLElement>(".zone")!.style.width).toBe("3px");
  });
});

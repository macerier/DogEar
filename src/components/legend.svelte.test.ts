// The legend of the marks: every indicator of the code has a line in it, and it says what the
// tooltips say.
import { flushSync, mount, unmount } from "svelte";
import { afterEach, describe, expect, it } from "vitest";
import contract from "../lib/contract.ts?raw";
import status from "../lib/state/status.ts?raw";
import { countText, conditionOf } from "../lib/state/status";
import { BACKGROUND_LINES, COUNT_LINES, FILE_LINES, NAME_LINES, stateLines } from "./legend";
import legendSource from "./Legend.svelte?raw";
import pastSessions from "./PastSessions.svelte?raw";
import fileTab from "./fileTab.ts?raw";
import badge from "../../src-tauri/src/badge.rs?raw";
import app from "../App.svelte?raw";
import { AppController } from "../lib/state/controller";
import { FakeBackend } from "../lib/testing/fakeBackend";
import { FakeFiles } from "../lib/testing/fakeFiles";
import { FakeView } from "../lib/testing/fakeView";
import Legend from "./Legend.svelte";

const components = import.meta.glob("./*.svelte", { query: "?raw", import: "default", eager: true }) as Record<
  string,
  string
>;

/** The strings of a type written as a union of strings. */
function union(source: string, name: string): string[] {
  const body = new RegExp(`export type ${name} =([^;]+);`).exec(source.replace(/\/\*\*[\s\S]*?\*\//g, ""));
  return [...body![1].matchAll(/"([\w-]+)"/g)].map((m) => m[1]);
}
const sorted = (all: string[]) => [...all].sort();

const isMark = (path: string) => /(Marks?|StatusDot)\.svelte$/.test(path);

describe("every indicator has a line in the legend", () => {
  it("of the states of a tab", () => {
    const states = union(status, "Indicator");
    expect(states.length).toBeGreaterThan(10);
    expect(sorted(Object.keys(stateLines(60)))).toEqual(sorted(states));
  });

  it("of the marks of a file and of a background session", () => {
    const kinds = [...fileTab.matchAll(/kind: "(\w+)"/g)].map((m) => m[1]);
    expect(sorted(Object.keys(FILE_LINES))).toEqual(sorted(kinds));
    expect(sorted(Object.keys(BACKGROUND_LINES))).toEqual(sorted(union(contract, "BackgroundActivity")));
  });

  it("of every mark component, which the legend draws itself", () => {
    const marks = Object.keys(components).filter(isMark);
    expect(marks.length).toBeGreaterThan(8);
    for (const path of marks) expect(legendSource, path).toContain(`from "${path}"`);
  });

  it("of nothing drawn as a picture outside a mark component", () => {
    const elsewhere = Object.entries(components)
      .filter(([path, source]) => !isMark(path) && source.includes('role="img"'))
      .map(([path]) => path);
    // Make it a component named `…Mark.svelte` and give it a line in the legend.
    expect(elsewhere).toEqual([]);
  });
});

describe("the words", () => {
  const condition = (status: Parameters<typeof conditionOf>[0]["status"], now = 0) =>
    conditionOf({ claude: true, resumed: false, runtime: { status: "running" } as never, status, processes: undefined }, now);

  it("are the tooltips' own", () => {
    const lines = stateLines(60);
    expect(condition({ state: "working" } as never).text).toBe(lines.working.text);
    expect(condition({ state: "waiting", since: null } as never).text).toBe(lines.waiting.text);
    expect(condition(undefined).text).toBe(lines.unknown.text);
    expect(countText({ working: 0, waiting: 1, asking: 0 })).toBe(COUNT_LINES.one.text);
    expect(countText({ working: 2, waiting: 0, asking: 0 })).toBe(COUNT_LINES.working.text.replace("N", "2"));
  });

  it("of the past sessions are those of that list", () => {
    expect(pastSessions).toContain("WORDS.openInTab");
    expect(pastSessions).toContain("<OpenMark />");
    expect(NAME_LINES.past.text).toBe("Open in a tab");
  });

  it("go with the colours of the taskbar icon", () => {
    for (const [name, constant] of [["waiting", "WAITING"], ["attention", "ASKING"]]) {
      const page = new RegExp(`--${name}: #(\\w{6});`).exec(app)![1];
      const icon = new RegExp(`${constant}: \\[u8; 3\\] = \\[([^\\]]+)\\]`).exec(badge)![1];
      expect(icon.split(",").map((part) => Number(part).toString(16).padStart(2, "0")).join("")).toBe(page);
    }
  });
});

describe("the legend", () => {
  let mounted: ReturnType<typeof mount> | null = null;
  afterEach(() => {
    if (mounted) void unmount(mounted);
    mounted = null;
    document.body.innerHTML = "";
  });

  it("draws one line for every entry, with no line twice", () => {
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.open = true;
    };
    const controller = new AppController(new FakeBackend([]), (_, events, size) => new FakeView(events, size), new FakeFiles({}));
    mounted = mount(Legend, { target: document.body, props: { app: controller } });
    flushSync();
    const lines = [...document.querySelectorAll<HTMLElement>("[data-line]")].map((e) => e.dataset.line);
    expect(new Set(lines).size).toBe(lines.length);
    for (const state of union(status, "Indicator")) expect(lines).toContain(`state-${state}`);
    for (const line of document.querySelectorAll("[data-line]")) {
      expect(line.querySelector(".mark")!.innerHTML.trim(), line.getAttribute("data-line")!).not.toBe("");
    }
  });
});

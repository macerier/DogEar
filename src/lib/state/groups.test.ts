import { describe, expect, it } from "vitest";
import type { Project } from "../contract";
import { FakeBackend, makeGroup, makeProject, makeTab } from "../testing/fakeBackend";
import {
  blocks,
  items,
  nextColor,
  nextGroupName,
  PALETTE,
  stepGroupMove,
  stepTabMove,
  visibleTabs,
  type Move,
} from "./groups";

/** `a Gb Gc d`: tabs in order, an upper case letter being the group. `()` closes a group, `E` alone is an empty one. */
function project(tabs: string, collapsed = "", empty = ""): Project {
  const list = tabs.split(" ").map((word) => makeTab(word.at(-1)!, { groupId: word.slice(0, -1) || null }));
  const ids = [...new Set([...list.map((t) => t.groupId), ...empty].filter((id) => id !== null))];
  const groups = ids.map((id) => makeGroup(id, { collapsed: collapsed.includes(id) }));
  return makeProject("p", list, { groups });
}
const shown = (p: Project) => p.tabs.map((t) => (t.groupId ?? "") + t.id).join(" ");
const keys = (p: Project, active: string | null) => items(p, active).map((i) => i.key.replace(/(\w)\w+:/, "$1:"));

/** The order after the backend did the move. */
async function moved(p: Project, move: Move | null): Promise<string | null> {
  if (!move) return null;
  const backend = new FakeBackend([structuredClone(p)]);
  if (move.type === "tab") await backend.tabMove(move.id, move.groupId, move.beforeTabId);
  else if (move.type === "group") await backend.groupMove(move.id, move.beforeTabId);
  return shown(backend.snapshot.projects[0]);
}

describe("what is shown", () => {
  it("keeps the order of the tabs and puts empty groups last", () => {
    const p = project("a Gb Gc d", "", "E");
    expect(blocks(p).map((b) => [b.group?.id ?? null, b.tabs.map((t) => t.id).join("")])).toEqual([
      [null, "a"],
      ["G", "bc"],
      [null, "d"],
      ["E", ""],
    ]);
    expect(keys(p, "a")).toEqual(["t:a", "g:G", "t:b", "t:c", "t:d", "g:E"]);
  });

  it("hides the tabs of a collapsed group except the one on screen", () => {
    const p = project("a Gb Gc d", "G");
    expect(keys(p, "a")).toEqual(["t:a", "g:G", "t:d"]);
    expect(keys(p, "c")).toEqual(["t:a", "g:G", "t:c", "t:d"]);
    expect(visibleTabs(p, "c").map((t) => t.id)).toEqual(["a", "c", "d"]);
  });
});

describe("a step by keyboard", () => {
  it.each([
    // tabs, collapsed, the tab, the step, the order after it
    ["a b c", "", "a", 1, "b a c"],
    ["a b c", "", "c", -1, "a c b"],
    ["a Gb Gc d", "", "a", 1, "Ga Gb Gc d"],
    ["a Gb Gc d", "", "d", -1, "a Gb Gc Gd"],
    ["a Gb Gc d", "", "b", 1, "a Gc Gb d"],
    ["a Gb Gc d", "", "c", 1, "a Gb c d"],
    ["a Gb Gc d", "", "b", -1, "a b Gc d"],
    ["a Gb He", "", "b", 1, "a b He"],
    ["a Gb Gc d", "G", "a", 1, "Gb Gc a d"],
    ["a Gb Gc d", "G", "d", -1, "a d Gb Gc"],
    ["a Gb Gc d", "G", "b", 1, "a Gc b d"],
    ["a Gb Gc d", "G", "c", -1, "a c Gb d"],
  ] as const)("%s, %s closed: %s by %i", async (tabs, collapsed, id, by, expected) => {
    const p = project(tabs, collapsed);
    expect(await moved(p, stepTabMove(p, id, by))).toBe(expected);
  });

  it("goes nowhere past the ends", () => {
    const p = project("a b");
    expect(stepTabMove(p, "a", -1)).toBeNull();
    expect(stepTabMove(p, "b", 1)).toBeNull();
    expect(stepTabMove(p, "x", 1)).toBeNull();
  });

  it.each([
    ["a Gb Gc d", "G", -1, "Gb Gc a d"],
    ["a Gb Gc d", "G", 1, "a d Gb Gc"],
    ["Ga Hb Hc d", "G", 1, "Hb Hc Ga d"],
    ["Ga Hb Hc", "H", -1, "Hb Hc Ga"],
    ["a Gb", "G", 1, null],
    ["Ga b", "G", -1, null],
  ] as const)("moves the group in %s: %s by %i", async (tabs, id, by, expected) => {
    const p = project(tabs);
    expect(await moved(p, stepGroupMove(p, id, by))).toBe(expected);
  });
});

it("names and colours a new group like none before it", () => {
  const p = makeProject("p", [], {
    groups: [makeGroup("1", { name: "Group 2", color: PALETTE[0].color })],
  });
  expect(nextGroupName(p)).toBe("Group 3");
  expect(nextColor(p.groups)).toBe(PALETTE[1].color);
});

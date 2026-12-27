// The fake follows the registry of the backend: the cases are those of `tests/groups.rs`.
import { describe, expect, it } from "vitest";
import { FakeBackend, makeGroup, makeProject, makeTab } from "./fakeBackend";
import type { Snapshot } from "../contract";

/** One tab for each word; a capital says it is in the group of that letter. */
function fake(spec: string) {
  const tabs = spec
    .split(" ")
    .map((word) => makeTab(word.slice(-1), { groupId: word.slice(0, -1) || null }));
  const groups = [...new Set(tabs.flatMap((t) => t.groupId ?? []))].map((id) => makeGroup(id));
  return new FakeBackend([makeProject("p", tabs, { groups })]);
}

const shown = (s: Snapshot) => s.projects[0].tabs.map((t) => (t.groupId ?? "") + t.id).join(" ");

describe("groups of the fake backend", () => {
  it.each([
    ["a", "G", "c", "Gb Ga Gc d He"],
    ["a", "G", null, "Gb Gc Ga d He"],
    ["a", "G", "d", "Gb Gc Ga d He"],
    ["e", "G", "b", "a Ge Gb Gc d"],
    ["b", null, null, "a Gc d He b"],
    ["d", null, "c", "a d Gb Gc He"],
    ["c", null, "a", "c a Gb d He"],
    ["c", null, "c", "a Gb c d He"],
    ["a", null, "e", "Gb Gc d a He"],
  ] as const)("moves %s into %s before %s", async (id, group, before, expected) => {
    expect(shown(await fake("a Gb Gc d He").tabMove(id, group, before))).toBe(expected);
  });

  it.each([
    ["a", "Gb Gc a d He Hf"],
    ["f", "a d Gb Gc He Hf"],
    ["c", "a Gb Gc d He Hf"],
    [null, "a d He Hf Gb Gc"],
  ])("moves a group before %s", async (before, expected) => {
    expect(shown(await fake("a Gb Gc d He Hf").groupMove("G", before))).toBe(expected);
  });

  it("gathers the tabs of a new group and closes a group with them", async () => {
    const backend = fake("Ax Ay Az w");
    const made = await backend.groupCreate("p", "B", null, ["y", "w"]);
    expect(made.projects[0].tabs.map((t) => t.id).join("")).toBe("xzyw");
    await backend.tabActivate("x");
    const closed = await backend.groupClose("A", ["z", "x"]);
    expect(closed.projects[0].tabs.map((t) => t.id).join("")).toBe("yw");
    expect(closed.projects[0].activeTabId).toBe("y");
  });
});

import { describe, expect, it } from "vitest";
import type { SidebarSection } from "../contract";
import {
  defaultOrder,
  defaultSections,
  fillerOf,
  moveSection,
  normalizeSections,
  patchSection,
  separatorEdge,
  withSections,
  type SectionId,
} from "./sections";

const ids = (list: SidebarSection[]) => list.map((s) => s.id).join(" ");
const entry = (id: string, more: object = {}) => ({ id, collapsed: false, hidden: false, height: 300, ...more });
const ordered = (...order: SectionId[]) =>
  order.map((id) => normalizeSections([entry(id)]).find((s) => s.id === id)!);

describe("the sections of the sidebar", () => {
  it("are projects, past and files by default, past collapsed", () => {
    expect(defaultSections(333)).toEqual([
      { id: "projects", collapsed: false, hidden: false, height: 0 },
      { id: "past", collapsed: true, hidden: false, height: 220 },
      { id: "files", collapsed: false, hidden: false, height: 333 },
    ]);
    expect(normalizeSections(undefined, 333)).toEqual(defaultSections(333));
    expect(normalizeSections("nonsense")).toEqual(defaultSections());
  });

  it("drop unknown ids, doubles and entries that cannot be read", () => {
    const list = [
      entry("git"),
      entry("files", { height: 5000 }),
      entry("files", { collapsed: true }),
      entry("past", { hidden: "yes" }),
      null,
      entry("projects", { hidden: true, collapsed: true }),
    ];
    expect(normalizeSections(list)).toEqual([
      defaultSections()[1],
      { id: "files", collapsed: false, hidden: false, height: 1200 },
      { id: "projects", collapsed: true, hidden: false, height: 0 },
    ]);
  });

  it("put a missing one before the first that follows it by default, else at the end", () => {
    expect(ids(normalizeSections([entry("files"), entry("projects")]))).toBe("past files projects");
    expect(ids(normalizeSections([entry("past"), entry("projects")]))).toBe("past projects files");
    expect(ids(normalizeSections([entry("files"), entry("past")]))).toBe("projects files past");
  });

  it("keep the height of the files where older versions read it", () => {
    const panels = { sidebarWidth: 1, bottomVisible: false, bottomHeight: 1, filesHeight: 240, sections: [] };
    expect(withSections(panels, undefined).filesHeight).toBe(240);
    expect(withSections(panels, [entry("files", { height: 10 })]).filesHeight).toBe(80);
  });

  it("move next to another, and go back to the default order with the rest kept", () => {
    const list = patchSection(defaultSections(), "files", { hidden: true });
    const moved = moveSection(list, "files", "projects", "before");
    expect(ids(moved)).toBe("files projects past");
    expect(ids(moveSection(moved, "files", "past", "after"))).toBe("projects past files");
    expect(moveSection(moved, "past", "past", "after")).toBe(moved);
    expect(defaultOrder(moved)).toEqual(list);
  });

  it("give the rest to the projects, else to the last expanded one", () => {
    const list = ordered("past", "projects", "files");
    expect(fillerOf(list)).toBe("projects");
    const closed = patchSection(list, "projects", { collapsed: true });
    expect(fillerOf(closed)).toBe("files");
    expect(fillerOf(patchSection(closed, "files", { collapsed: true }))).toBe("past");
    expect(fillerOf(closed.map((s) => ({ ...s, collapsed: true })))).toBeNull();
  });

  it("put the separator on the edge towards the one that takes the rest", () => {
    const list = ordered("past", "projects", "files");
    expect(["past", "projects", "files"].map((id) => separatorEdge(list, id as SectionId))).toEqual([
      "bottom",
      null,
      "top",
    ]);
    expect(separatorEdge(patchSection(list, "files", { collapsed: true }), "files")).toBeNull();
  });
});

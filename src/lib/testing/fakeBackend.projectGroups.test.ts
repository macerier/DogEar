import { describe, expect, it } from "vitest";
import { FakeBackend, makeProject } from "./fakeBackend";

// Missing folders, so that nothing is watched.
const backend = (...ids: string[]) => new FakeBackend(ids.map((id) => makeProject(id, [], { missing: true })));
/** The projects in their order, each with its group before it. */
const shown = (b: FakeBackend) =>
  b.snapshot.projects
    .map((p) => (b.snapshot.projectGroups.find((g) => g.id === p.projectGroupId)?.name ?? "") + p.id)
    .join(" ");

describe("project groups", () => {
  it("keeps the projects of a group together", async () => {
    const b = backend("a", "b", "c", "d");
    await b.projectGroupCreate("G", null, ["d", "b"]);
    const g = b.snapshot.projectGroups[0].id;
    expect(shown(b)).toBe("a Gb Gd c");
    await b.projectMove("a", g, "d");
    expect(shown(b)).toBe("Gb Ga Gd c");
    await b.projectMove("c", null, "a");
    expect(shown(b)).toBe("c Gb Ga Gd");
    await b.projectGroupMove(g, "c");
    expect(shown(b)).toBe("Gb Ga Gd c");
    await b.projectAdd("C:\\work\\e", g);
    expect(shown(b).replace(/p\d+-new/, "e")).toBe("Gb Ga Gd Ge c");
    await b.projectGroupUpdate(g, { name: "H", collapsed: true });
    expect(b.snapshot.projectGroups[0]).toMatchObject({ name: "H", collapsed: true });
    await b.projectGroupDelete(g);
    expect(b.snapshot.projectGroups).toEqual([]);
    expect(b.snapshot.projects.every((p) => p.projectGroupId === null)).toBe(true);
  });

  it("only activates a folder that is listed, and leaves it where it is", async () => {
    const b = backend("a", "b");
    await b.projectGroupCreate("G", null, []);
    await b.projectAdd("c:\\work\\b", b.snapshot.projectGroups[0].id);
    expect(shown(b)).toBe("a b");
    expect(b.snapshot.activeProjectId).toBe("b");
  });
});

// The fake follows the core: the cases are those of `tests/windows.rs` in dogear-core.
import { describe, expect, it } from "vitest";
import { leaves, type Panes } from "../panes/tree";
import { FakeBackend, makeFileTab, makeGroup, makeProject, makeTab } from "./fakeBackend";

const bounds = { x: 1, y: 2, width: 800, height: 600, maximized: false };
const shown = (panes: Panes) => (panes ? leaves(panes) : []);
/** `a` with t0 to t3, the last one active; `b` with one tab. */
function fake() {
  const tabs = ["t0", "t1", "t2", "t3"].map((id) => makeTab(id));
  return new FakeBackend([makeProject("a", tabs, { activeTabId: "t3" }), makeProject("b", [makeTab("o")])]);
}
/** The window shows t0 and the tab of `b`. */
async function spread() {
  const backend = fake();
  const window = (await backend.tabToWindow("t0", { new: bounds })).windows[0].id;
  await backend.tabToWindow("o", { window });
  return { backend, window };
}
const refused = async (backend: FakeBackend, call: Promise<unknown>, error: string) => {
  const before = structuredClone(backend.snapshot);
  await expect(call).rejects.toThrow(error);
  expect(backend.snapshot).toEqual(before);
};

describe("windows of the fake backend", () => {
  it("keep an order of their own", async () => {
    const { backend, window } = await spread();
    await backend.tabToWindow("t1", { window });
    const order = async (tab: string, before: string | null) => (await backend.windowTabMove(tab, before)).windows[0].tabs.join();
    expect(await order("t1", "t0")).toBe("t1,t0,o");
    expect(await order("t1", null)).toBe("t0,o,t1");
    expect(await order("t0", "t1")).toBe("o,t0,t1");
    expect(await order("t0", "t0")).toBe("o,t0,t1");
    expect(backend.snapshot.projects[0].tabs.map((t) => t.id)).toEqual(["t0", "t1", "t2", "t3"]);
    await refused(backend, backend.windowTabMove("t2", null), "not in that window");
    await refused(backend, backend.windowTabMove("t0", "t2"), "not in that window");
  });

  it("activate a tab where it is", async () => {
    const { backend } = await spread();
    const s = await backend.tabActivate("t0");
    expect(s.windows[0]).toMatchObject({ tabs: ["t0", "o"], activeTabId: "t0" });
    expect([s.projects[0].activeTabId, s.activeProjectId]).toEqual(["t3", "a"]);
  });

  it("show an open file there, and leave the main window", async () => {
    const backend = new FakeBackend([
      makeProject("a", [makeTab("t"), makeFileTab("f", "C:\\a\\x")]),
      makeProject("b", [makeTab("o")]),
    ]);
    await backend.tabToWindow("f", { new: bounds });
    await backend.projectActivate("b");
    const s = await backend.fileTabOpen("b", "c:\\A\\x", null, "new");
    expect([s.windows[0].activeTabId, s.activeProjectId, s.projects[1].tabs.length]).toEqual(["f", "b", 1]);
  });

  it("leave a project whose tabs are all in windows with none on screen", async () => {
    const backend = new FakeBackend([makeProject("a", [makeTab("x"), makeTab("y")])]);
    await backend.tabToWindow("x", { new: bounds });
    let s = await backend.tabToWindow("y", { new: bounds });
    expect([s.windows.length, s.projects[0].activeTabId]).toEqual([2, null]);
    s = await backend.tabCreate("a", null, null);
    const made = s.projects[0].activeTabId!;
    expect(made).toBeTruthy();
    expect((await backend.tabClose(made)).projects[0].activeTabId).toBeNull();
    s = await backend.tabToMain("y");
    expect([s.windows.length, s.projects[0].activeTabId]).toEqual([1, "y"]);
  });

  it("close without closing a tab or changing what is shown", async () => {
    const backend = fake();
    const before = (await backend.paneSplit("t3", "right", "t2")).projects[0].panes;
    const window = (await backend.tabToWindow("t0", { new: bounds })).windows[0].id;
    await backend.tabToWindow("t1", { window });
    await backend.paneSplit("t1", "down", "t0");
    const s = await backend.windowClose(window);
    expect(s.windows).toEqual([]);
    expect(s.projects[0]).toMatchObject({ panes: before, activeTabId: "t2" });
    expect(s.projects[0].tabs).toHaveLength(4);
  });

  it("lose the tabs that are closed, and go when they are empty", async () => {
    const tabs = ["t0", "t1", "t2", "t3", "t4"].map((id) => makeTab(id, { groupId: id === "t0" ? "g" : null }));
    const backend = new FakeBackend([makeProject("a", tabs, { activeTabId: "t4", groups: [makeGroup("g")] })]);
    await backend.paneSplit("t4", "right", "t3");
    const window = (await backend.tabToWindow("t0", { new: bounds })).windows[0].id;
    await backend.tabToWindow("t1", { window });
    await backend.paneSplit("t1", "left", "t0");
    let s = await backend.tabsClose(["t3", "t4", "t1"]);
    expect(s.projects[0]).toMatchObject({ panes: null, activeTabId: "t2" });
    expect(s.windows[0]).toMatchObject({ tabs: ["t0"], panes: null, activeTabId: "t0" });
    s = await backend.groupClose("g", ["t0"]);
    expect(s.windows).toEqual([]);
  });

  it("take a tab of another area next to the target or in its place", async () => {
    const { backend, window } = await spread();
    let s = await backend.paneSplit("o", "right", "t3");
    expect(s.windows[0]).toMatchObject({ tabs: ["t0", "o", "t3"], activeTabId: "t3" });
    expect(shown(s.windows[0].panes)).toEqual(["o", "t3"]);
    expect(s.projects[0].activeTabId).toBe("t2");
    s = await backend.panePlace("t2", "t3");
    expect(s.windows[0]).toMatchObject({ tabs: ["t0", "o"], activeTabId: "t0" });
    expect(shown(s.windows[0].panes)).toEqual(["o", "t0"]);
    expect(s.projects[0]).toMatchObject({ panes: null, activeTabId: "t3" });
    await backend.tabToWindow("t2", { new: bounds });
    s = await backend.panePlace("o", "t2");
    expect(s.windows.map((w) => w.id)).toEqual([window]);
    expect(shown(s.windows[0].panes)).toEqual(["t2", "t0"]);
    expect(s.windows[0].activeTabId).toBe("t2");
  });

  it("refuse without changing anything", async () => {
    const { backend, window } = await spread();
    await refused(backend, backend.paneSplit("t3", "right", "o"), "otherProject");
    await refused(backend, backend.panePlace("t1", "t0"), "notShown");
    await refused(backend, backend.paneClose("t3"), "onlyPane");
    await refused(backend, backend.panesResize({ window }, [], [1]), "badPath");
    await refused(backend, backend.windowClose("none"), "unknown window");
    await refused(backend, backend.tabToWindow("t1", { window: "none" }), "unknown window");
    await refused(backend, backend.tabCreate("b", null, null, undefined, { pane: "t3" }), "otherProject");
    await refused(backend, backend.tabCreate("a", null, null, undefined, { window: "none" }), "unknown window");
    const s = await backend.windowBounds(window, { ...bounds, width: 0 });
    expect(s.windows[0].bounds).toEqual(bounds);
  });

  it("take a new tab of any project, by name or beside a tab in them", async () => {
    const { backend, window } = await spread();
    let s = await backend.tabCreate("a", null, null, undefined, { window });
    const joined = s.windows[0].activeTabId!;
    expect(s.windows[0].tabs).toEqual(["t0", "o", joined]);
    s = await backend.tabCreate("b", null, null, undefined, { split: { target: joined, side: "left" } });
    expect(shown(s.windows[0].panes)).toEqual([s.windows[0].activeTabId, joined]);
    expect([s.projects[0].activeTabId, s.activeProjectId]).toEqual(["t3", "a"]);
  });
});

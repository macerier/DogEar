// "Close all tabs" of a project and of a group, and closing the others of a tab.
import { describe, expect, it } from "vitest";
import { get } from "svelte/store";
import type { Project, TabStatus } from "../contract";
import type { PaneNode } from "../panes/tree";
import { leaves } from "../panes/tree";
import { FakeBackend, makeFileTab, makeGroup, makeProject, makeTab } from "../testing/fakeBackend";
import { FakeFiles } from "../testing/fakeFiles";
import { FakeView } from "../testing/fakeView";
import type { Kind } from "./closing";
import { AppController, type Dialog } from "./controller";

const flush = async () => {
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
};
const row = (...tabs: string[]): PaneNode => ({
  split: "row",
  children: tabs.map((tab) => ({ tab })),
  sizes: tabs.map(() => 1 / tabs.length),
});
const FILE = "C:\\work\\one.txt";
const F = "00000000-0000-4000-8000-00000000000f";

async function setup(...projects: Project[]) {
  const backend = new FakeBackend(projects);
  const views = new Map<string, FakeView>();
  const files = new FakeFiles({ [FILE]: "one\n" });
  const app = new AppController(
    backend,
    (id, events, size) => {
      const view = new FakeView(events, size);
      views.set(id, view);
      return view;
    },
    files,
  );
  app.setArea({ width: 1001, height: 626 });
  await app.boot();
  await flush();
  const state = () => get(app.state);
  const project = (id = "p") => state().snapshot!.projects.find((p) => p.id === id)!;
  const ids = (id?: string) => project(id).tabs.map((t) => t.id);
  const closes = () => backend.calls.filter(([n]) => /^(tabsClose|tabClose|groupClose|projectActivate)$/.test(n));
  const dialog = () => state().dialog as Extract<Dialog, { type: "closeTabs" | "closeGroup" }> | null;
  const rowsOf = (kind: Kind["kind"]) => dialog()?.kinds.find((k) => k.kind === kind)?.rows.map((r) => r.id);
  const edit = async (id: string) => {
    await app.activateTab(id);
    await flush();
    const doc = app.workspace.document(id)!;
    doc.buffer!.apply([{ from: 0, to: doc.text().length, insert: "edited\n" }], []);
    doc.edited();
  };
  const working = (tabId: string, state: TabStatus["state"] = "working", since = 1) =>
    backend.emitStatus({ tabId, state, attention: false, background: false, since });
  return { app, backend, views, files, state, project, ids, closes, dialog, rowsOf, working, edit };
}

const tabs = (...ids: string[]) => ids.map((id) => makeTab(id));
const claude = (id: string) => makeTab(id, { profileId: "claude" });

describe("closing all tabs of a project", () => {
  it("asks nothing for three tabs with nothing running", async () => {
    const all = await setup(makeProject("p", tabs("a", "b", "c")));
    await all.app.closeProjectTabs("p");
    expect(all.dialog()).toBeNull();
    expect(all.closes()).toEqual([["tabsClose", ["a", "b", "c"]]]);
    // The project stays, on screen and empty.
    expect(all.project()).toMatchObject({ tabs: [] });
    expect(all.state().snapshot!.activeProjectId).toBe("p");
  });

  it("asks for more than three, and cancelling closes nothing", async () => {
    const all = await setup(makeProject("p", tabs("a", "b", "c", "d")));
    await all.app.closeProjectTabs("p");
    expect(all.dialog()).toMatchObject({ type: "closeTabs", name: "p", tabs: 4, kinds: [] });
    expect(all.dialog()!.claude).toBeUndefined();
    all.app.cancelDialog();
    await flush();
    expect(all.ids()).toHaveLength(4);
    expect(all.closes()).toEqual([]);
  });

  it("asks once for what runs in any tab, hidden ones too, and closes in one command", async () => {
    const all = await setup(
      makeProject("p", [makeTab("a"), makeTab("b", { groupId: "g" })], {
        groups: [makeGroup("g", { collapsed: true })],
      }),
    );
    all.backend.busy = { a: ["node.exe"], b: ["git.exe"] };
    await all.app.closeProjectTabs("p");
    expect(all.rowsOf("processes")).toEqual(["a", "b"]);
    await all.app.confirmDialog();
    expect(all.closes()).toEqual([["tabsClose", ["a", "b"]]]);
    expect(all.state().dialog).toBeNull();
  });

  it("works in a project that is not on screen, without bringing it up", async () => {
    const all = await setup(makeProject("p", tabs("a")), makeProject("q", tabs("x", "y", "z", "w")));
    await all.app.closeProjectTabs("q");
    await all.app.confirmDialog();
    expect(all.ids("q")).toEqual([]);
    expect(all.state().snapshot!.activeProjectId).toBe("p");
    expect(all.closes()).toEqual([["tabsClose", ["x", "y", "z", "w"]]]);
  });

  it("closes only what was asked about", async () => {
    const all = await setup(makeProject("p", tabs("a", "b", "c", "d")));
    await all.app.closeProjectTabs("p");
    all.app.apply(await all.backend.tabCreate("p", null, null));
    await all.app.confirmDialog();
    expect(all.ids()).toHaveLength(1);
  });

  it("closes what is left when a tab went by itself meanwhile", async () => {
    const all = await setup(makeProject("p", tabs("a", "b", "c", "d")));
    await all.app.closeProjectTabs("p");
    all.app.apply(await all.backend.tabClose("b"));
    all.backend.calls.length = 0;
    await all.app.confirmDialog();
    expect(all.closes()).toEqual([["tabsClose", ["a", "c", "d"]]]);
  });

  it("leaves open what began to work meanwhile, and says so", async () => {
    const all = await setup(makeProject("p", [claude("c"), ...tabs("a", "b", "d")]));
    all.working("c", "waiting");
    await all.app.closeProjectTabs("p");
    expect(all.dialog()).toMatchObject({ claude: true });
    expect(all.rowsOf("waiting")).toEqual(["c"]);
    all.working("c", "working", 2);
    all.backend.busy.a = ["node.exe"];
    await all.app.confirmDialog();
    expect(all.ids()).toEqual(["c", "a"]);
    const [notice] = all.state().notices;
    expect(notice.message).toMatch(/^Left open, changed while you were asked: p: .+, p: .+\.$/);
  });

  it("lists a session that works, and closes it once confirmed", async () => {
    const all = await setup(makeProject("p", [claude("c")]));
    all.working("c");
    all.backend.busy.c = ["claude.exe"];
    await all.app.closeProjectTabs("p");
    expect(all.rowsOf("claude")).toEqual(["c"]);
    expect(all.rowsOf("processes")).toBeUndefined();
    await all.app.confirmDialog();
    expect(all.ids()).toEqual([]);
  });

  it("asks for a working session in which no process was found", async () => {
    const all = await setup(makeProject("p", [claude("c")]));
    all.working("c");
    await all.app.closeProjectTabs("p");
    expect(all.rowsOf("claude")).toEqual(["c"]);
    all.app.cancelDialog();
    expect(all.ids()).toEqual(["c"]);
  });

  it("asks nothing for a waiting session in which nothing was found", async () => {
    const all = await setup(makeProject("p", [claude("c")]));
    all.working("c", "waiting");
    await all.app.closeProjectTabs("p");
    expect(all.dialog()).toBeNull();
    expect(all.ids()).toEqual([]);
  });

  it("asks for a waiting session as closing its tab does, and lists it", async () => {
    const all = await setup(makeProject("p", [claude("c")]));
    all.working("c", "waiting");
    all.backend.busy.c = ["claude.exe"];
    await all.app.closeProjectTabs("p");
    expect(all.dialog()).toMatchObject({ tabs: 1, claude: true, kinds: [{ kind: "waiting" }] });
    expect(all.rowsOf("processes")).toBeUndefined();
  });

  it("offers to save, not to save and to cancel for unsaved files", async () => {
    const all = await setup(makeProject("p", [makeFileTab(F, FILE), makeTab("a")]));
    await all.edit(F);
    await all.app.closeProjectTabs("p");
    expect(all.dialog()).toMatchObject({ files: ["p: one.txt"] });
    expect(all.rowsOf("unsaved")).toEqual([F]);
    all.app.cancelDialog();
    expect(all.ids()).toHaveLength(2);
    await all.app.closeProjectTabs("p");
    await all.app.confirmDialog();
    await flush();
    expect(all.files.text(FILE)).toBe("edited\n");
    expect(all.ids()).toEqual([]);
  });

  it("closes without saving when told", async () => {
    const all = await setup(makeProject("p", [makeFileTab(F, FILE)]));
    await all.edit(F);
    await all.app.closeProjectTabs("p");
    await all.app.discardDialog();
    expect(all.files.text(FILE)).toBe("one\n");
    expect(all.ids()).toEqual([]);
  });

  it("leaves no pane behind in a split project", async () => {
    const all = await setup(makeProject("p", tabs("a", "b", "c", "d"), { panes: row("a", "b") }));
    all.app.toggleMaximised();
    await all.app.closeProjectTabs("p");
    await all.app.confirmDialog();
    await flush();
    expect(all.project()).toMatchObject({ tabs: [], panes: null });
    expect(get(all.app.main.rects)).toEqual({});
    expect([...all.views.values()].every((v) => v.disposed)).toBe(true);
    expect(all.app.terminals!.visibleIds()).toEqual([]);
  });
});

describe("closing all tabs of a group", () => {
  const grouped = (...members: string[]) =>
    makeProject("p", [makeTab("a"), ...members.map((id) => makeTab(id, { groupId: "g" }))], {
      groups: [makeGroup("g", { name: "Task" })],
    });

  it("asks for more than three tabs even when nothing runs", async () => {
    const all = await setup(grouped("b", "c", "d", "e"));
    await all.app.closeGroup("g");
    expect(all.dialog()).toMatchObject({ type: "closeGroup", name: "Task", tabs: 4, kinds: [] });
    await all.app.confirmDialog();
    expect(all.ids()).toEqual(["a"]);
    expect(all.project().groups).toEqual([]);
  });

  it("closes three at once", async () => {
    const all = await setup(grouped("b", "c", "d"));
    await all.app.closeGroup("g");
    expect(all.dialog()).toBeNull();
    expect(all.ids()).toEqual(["a"]);
  });

  it("asks for a working session with no process found, and says it stays", async () => {
    const all = await setup(
      makeProject("p", [makeTab("c", { profileId: "claude", groupId: "g" })], { groups: [makeGroup("g")] }),
    );
    all.working("c");
    await all.app.closeGroup("g");
    expect(all.dialog()).toMatchObject({ claude: true });
    expect(all.rowsOf("claude")).toEqual(["c"]);
  });
});

describe("closing the others of a tab", () => {
  const split = () => makeProject("p", tabs("a", "b", "c", "d", "e"), { panes: row("a", "b", "c") });

  const sound = (all: Awaited<ReturnType<typeof setup>>) => {
    const { panes, activeTabId } = all.project();
    const shown = panes ? leaves(panes) : [activeTabId!];
    expect(shown.every((id) => all.ids().includes(id))).toBe(true);
    expect(shown).toContain(activeTabId);
    expect(Object.keys(get(all.app.main.rects)).sort()).toEqual([...shown].sort());
    expect(all.app.terminals!.visibleIds().sort()).toEqual([...shown].sort());
  };

  it.each([false, true])("leaves one sound pane, from a tab in a pane (maximised: %s)", async (full) => {
    const all = await setup(split());
    if (full) all.app.toggleMaximised();
    await all.app.closeOtherTabs("b");
    expect(all.dialog()).toMatchObject({ type: "closeTabs", tabs: 4 });
    expect(all.dialog()).not.toHaveProperty("name");
    await all.app.confirmDialog();
    await flush();
    expect(all.ids()).toEqual(["b"]);
    expect(all.project().panes).toBeNull();
    sound(all);
  });

  it("closes several panes at once for those right of a tab", async () => {
    const all = await setup(split());
    await all.app.closeTabsAfter("b");
    expect(all.closes()).toEqual([["tabsClose", ["c", "d", "e"]]]);
    await flush();
    expect(leaves(all.project().panes!)).toEqual(["a", "b"]);
    sound(all);
  });

  it("does nothing where there is nothing to the right", async () => {
    const all = await setup(makeProject("p", tabs("a", "b")));
    await all.app.closeTabsAfter("b");
    expect(all.dialog()).toBeNull();
    expect(all.closes()).toEqual([]);
  });

  it("works from a tab of a project that is not on screen", async () => {
    const all = await setup(makeProject("p", tabs("a")), makeProject("q", tabs("x", "y", "z")));
    await all.app.closeOtherTabs("y");
    expect(all.ids("q")).toEqual(["y"]);
    expect(all.state().snapshot!.activeProjectId).toBe("p");
  });

  it("gives the keyboard to what is on screen afterwards", async () => {
    const all = await setup(makeProject("p", tabs("a", "b")));
    const before = all.views.get("a")!.focused;
    await all.app.closeOtherTabs("a");
    await flush();
    expect(all.views.get("a")!.focused).toBeGreaterThan(before);
  });
});

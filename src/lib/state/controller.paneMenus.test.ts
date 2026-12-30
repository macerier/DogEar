// The pane items of the menus, and where a file opened from a terminal goes.
import { describe, expect, it } from "vitest";
import { get } from "svelte/store";
import { headerItems, tabItems, type View } from "../../components/actions";
import type { Project } from "../contract";
import type { PaneNode } from "../panes/tree";
import { FakeBackend, makeFileTab, makeProject, makeTab } from "../testing/fakeBackend";
import { FakeFiles } from "../testing/fakeFiles";
import { FakeView } from "../testing/fakeView";
import { AppController, type Environment } from "./controller";

const flush = async () => {
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
};
const row = (...tabs: string[]): PaneNode => ({
  split: "row",
  children: tabs.map((tab) => ({ tab })),
  sizes: tabs.map(() => 1 / tabs.length),
});
const tabs = (...ids: string[]) => ids.map((id) => makeTab(id));
const FILE = "C:\\work\\one.txt";
const OTHER = "C:\\work\\two.txt";
// Drafts are kept by UUID.
const F = "00000000-0000-4000-8000-00000000000f";

async function setup(projects: Project[], size = { width: 1001, height: 626 }) {
  const backend = new FakeBackend(projects);
  const environments = new Map<string, Environment>();
  const app = new AppController(
    backend,
    (id, events, at, env) => (environments.set(id, env), new FakeView(events, at)),
    new FakeFiles({ [FILE]: "one\n", [OTHER]: "two\n" }),
  );
  app.setArea(size);
  await app.boot();
  await flush();
  const project = (id = "p") => get(app.state).snapshot!.projects.find((p) => p.id === id)!;
  const sent = () => backend.calls.filter(([name]) => /^(tab|pane|project|fileTabOpen)/.test(name) && name !== "tabSeen");
  const click = async (tab: string, path: string) => {
    environments.get(tab)!.openPath({ path, kind: "file", line: null, column: null });
    await flush();
  };
  const view: View = { app, axis: "x", rename: () => {} };
  const labels = (id: string, header = false, of = "p") => {
    const tab = project(of).tabs.find((t) => t.id === id)!;
    return (header ? headerItems : tabItems)(view, project(of), tab).map((i) => i.label);
  };
  return { app, backend, project, sent, click, labels, view };
}

const PANE_ITEMS = ["Split right", "Split down", "Maximise pane", "Close pane (the tab stays open)", "Even out panes"];
const paneLabels = (labels: string[]) => labels.filter((l) => PANE_ITEMS.includes(l));

describe("pane items", () => {
  it("are the splits alone with one pane, and on a hidden tab", async () => {
    const one = await setup([makeProject("p", tabs("a", "b"))]);
    expect(paneLabels(one.labels("a"))).toEqual(["Split right", "Split down"]);
    const two = await setup([makeProject("p", tabs("a", "b", "c"), { panes: row("a", "b") })]);
    expect(paneLabels(two.labels("c"))).toEqual(["Split right", "Split down"]);
    expect(paneLabels(two.labels("b"))).toEqual(PANE_ITEMS.slice(0, 4));
  });

  it("come first in the menu of a header, with the menu of the tab after them", async () => {
    const all = await setup([makeProject("p", tabs("a", "b"), { panes: row("a", "b") })]);
    const labels = all.labels("a", true);
    expect(labels.slice(0, 5)).toEqual(PANE_ITEMS);
    expect(labels.slice(5)).toEqual(all.labels("a").filter((l) => !PANE_ITEMS.includes(l)));
  });

  it("put a hidden tab beside the focused pane", async () => {
    const { app, sent } = await setup([makeProject("p", tabs("a", "b", "c"), { panes: row("a", "b") })]);
    await app.splitFrom("c", "down");
    expect(sent()).toEqual([["paneSplit", "a", "down", "c"]]);
  });

  it("keep a visible tab and show the next hidden one beside it", async () => {
    const { app, project } = await setup([makeProject("p", tabs("a", "b"))]);
    await app.splitFrom("a", "right");
    expect(project().panes).toEqual(row("a", "b"));
    expect(project().activeTabId).toBe("a");
  });

  it("make a terminal when no tab is hidden", async () => {
    const { app, sent, project } = await setup([makeProject("p", tabs("a"))]);
    await app.splitFrom("a", "right");
    expect(sent()).toEqual([["tabCreate", "p", null, null, undefined, { split: { target: "a", side: "right" } }]]);
    expect(project().tabs).toHaveLength(2);
    expect(project().panes).not.toBeNull();
  });

  it("are disabled with the reason when a pane would get too small", async () => {
    const { app, sent, labels, view, project } = await setup([makeProject("p", tabs("a"))], {
      width: 300,
      height: 626,
    });
    const [right] = tabItems(view, project(), project().tabs[0]).filter((i) => i.label === "Split right");
    expect(right).toMatchObject({ disabled: true, title: "Not enough room: a pane would get too small" });
    expect(labels("a")).toContain("Split down");
    await app.splitFrom("a", "right");
    expect(sent()).toEqual([]);
  });

  it("bring up the project of a tab that is not on screen first", async () => {
    const { app, sent } = await setup([
      makeProject("p", tabs("a")),
      makeProject("q", tabs("x", "y")),
    ]);
    await app.splitFrom("y", "right");
    expect(sent().map((c) => c[0])).toEqual(["projectActivate", "paneSplit"]);
  });
});

describe("a file opened from a terminal", () => {
  const withFile = (panes: PaneNode | null, extra: Partial<Project> = {}) =>
    makeProject("p", [...tabs("a", "b", "c"), makeFileTab(F, FILE)], { panes, ...extra });
  const holding = (tree: PaneNode | null, id: string) =>
    (tree as { children: { tab: string }[] }).children.map((c) => c.tab).indexOf(id);

  it("takes a pane that shows a file", async () => {
    const { click, project } = await setup([withFile(row("a", "b", F))]);
    await click("a", OTHER);
    const panes = project().panes;
    expect(holding(panes, project().activeTabId!)).toBe(2);
    expect(holding(panes, "a")).toBe(0);
  });

  it("takes the pane focused before the clicked one", async () => {
    const { app, click, project } = await setup([withFile(row("a", "b", "c"))]);
    await app.activateTab("c");
    await app.activateTab("a");
    await click("a", OTHER);
    expect(holding(project().panes, project().activeTabId!)).toBe(2);
  });

  it("is shown where it is when already visible", async () => {
    const { click, project, sent } = await setup([withFile(row("a", "b", F))]);
    await click("a", FILE);
    expect(sent()).toEqual([["tabActivate", F]]);
    expect(project().panes).toEqual(row("a", "b", F));
  });

  it("goes beside by the same rule when hidden", async () => {
    const { click, project } = await setup([withFile(row("a", "b"))]);
    await click("a", FILE);
    expect(project().panes).toEqual(row("a", F));
    expect(project().activeTabId).toBe(F);
  });

  it("ends a maximised pane, so that both are seen", async () => {
    const { app, click } = await setup([withFile(row("a", "b"))]);
    app.toggleMaximised("a");
    await flush();
    await click("a", OTHER);
    expect(get(app.state).maximised).toEqual({});
  });

  it("takes the clicked pane when the setting is off", async () => {
    const { app, backend, click, project } = await setup([withFile(row("a", "b"))]);
    await app.saveSettings({ ...backend.settings, openFilesBeside: false });
    await app.activateTab("b");
    await click("a", OTHER);
    expect(holding(project().panes, "b")).toBe(1);
    expect(holding(project().panes, "a")).toBe(-1);
  });

  it("takes the only pane", async () => {
    const { click, project, sent } = await setup([withFile(null)]);
    await click("a", OTHER);
    expect(sent().map((c) => c[0])).toEqual(["fileTabOpen"]);
    expect(project().panes).toBeNull();
  });
});

describe("the session that waits", () => {
  it("is focused where it is when its tab is in another pane", async () => {
    const { app, project } = await setup([makeProject("p", tabs("a", "b"), { panes: row("a", "b") })]);
    await app.activateTab("b");
    expect(project().panes).toEqual(row("a", "b"));
    expect(project().activeTabId).toBe("b");
  });
});

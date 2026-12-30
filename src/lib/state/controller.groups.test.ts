import { afterEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import type { TabStatus } from "../contract";
import { FakeBackend, makeGroup, makeProject, makeTab } from "../testing/fakeBackend";
import { FakeView } from "../testing/fakeView";
import { AppController, BUSY_POLL_MS } from "./controller";
import { FakeFiles } from "../testing/fakeFiles";

const flush = () => new Promise((r) => setTimeout(r, 0));

async function setup(backend: FakeBackend) {
  const app = new AppController(backend, (_, events, size) => new FakeView(events, size), new FakeFiles());
  await app.boot();
  await flush();
  return { app, backend, state: () => get(app.state) };
}
const member = (id: string) => makeTab(id, { groupId: "g" });
const grouped = (collapsed = false) =>
  new FakeBackend([
    makeProject("p1", [makeTab("a"), member("b"), member("c"), makeTab("d")], {
      groups: [makeGroup("g", { name: "Task", collapsed })],
    }),
    makeProject("p2", [makeTab("e"), makeTab("f")]),
  ]);
const status = (tabId: string, state: TabStatus["state"]): TabStatus => ({
  tabId,
  state,
  attention: false,
  background: false,
  since: 1,
});
const names = (b: FakeBackend) => b.calls.map((c) => c[0]);

afterEach(() => vi.useRealTimers());

describe("session states", () => {
  it("starts with none when the bootstrap has none, then takes each change", async () => {
    const { backend, state } = await setup(grouped());
    expect(state().statuses).toEqual({});
    backend.emitStatus(status("a", "working"));
    backend.emitStatus(status("a", "waiting"));
    expect(state().statuses.a.state).toBe("waiting");
  });

  it("takes those of the bootstrap, keeping an event that overtook it", async () => {
    const backend = grouped();
    backend.statuses = [status("a", "working"), status("b", "working")];
    const bootstrap = backend.appBootstrap.bind(backend);
    backend.appBootstrap = async () => {
      const answer = await bootstrap();
      backend.emitStatus(status("b", "waiting"));
      return answer;
    };
    const { state } = await setup(backend);
    expect(state().statuses.a.state).toBe("working");
    expect(state().statuses.b.state).toBe("waiting");
  });

  it("forgets the state of a closed tab", async () => {
    const { app, backend, state } = await setup(grouped());
    backend.emitStatus(status("a", "working"));
    await app.closeTab("a");
    expect(state().statuses).toEqual({});
  });

  it("asks the running shell tabs what runs in them while the window is visible", async () => {
    vi.useFakeTimers();
    const backend = grouped();
    backend.snapshot.projects[0].tabs[0].profileId = "claude";
    backend.busy = { b: ["node.exe"] };
    const app = new AppController(backend, (_, events, size) => new FakeView(events, size), new FakeFiles());
    await app.boot();
    await vi.advanceTimersByTimeAsync(BUSY_POLL_MS);
    // Not the Claude tab, nor those of a project never shown.
    expect(backend.calls.filter((c) => c[0] === "ptyBusy")).toEqual([["ptyBusy", ["b", "c", "d"]]]);
    expect(get(app.state).busy).toEqual({ b: ["node.exe"], c: [], d: [] });

    const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await vi.advanceTimersByTimeAsync(BUSY_POLL_MS * 2);
    expect(names(backend).filter((n) => n === "ptyBusy")).toHaveLength(1);
    hidden.mockRestore();
  });
});

describe("tabs across projects and groups", () => {
  it("comes up on the chosen tab of another project at once", async () => {
    const { app, backend, state } = await setup(grouped());
    backend.calls = [];
    await app.activateTab("f");
    expect(names(backend).filter((n) => /Activate/.test(n))).toEqual(["tabActivate", "projectActivate"]);
    expect(state().snapshot!.activeProjectId).toBe("p2");
    expect(state().openProjects).toEqual({ p1: true, p2: true });
  });

  it("opens a tab in a group of a project not on screen, and shows it", async () => {
    const { app, backend, state } = await setup(grouped());
    await app.activateProject("p2");
    await app.newTab("shell", "g");
    expect(state().snapshot!.activeProjectId).toBe("p1");
    expect(backend.calls.find((c) => c[0] === "tabCreate")).toEqual(["tabCreate", "p1", "shell", "g"]);
  });

  it("passes over the hidden tabs of a collapsed group with Ctrl+Tab", async () => {
    const { app, state } = await setup(grouped(true));
    const active = () => state().snapshot!.projects[0].activeTabId;
    await app.run({ type: "stepTab", by: 1 });
    expect(active()).toBe("d");
    await app.run({ type: "stepTab", by: 1 });
    expect(active()).toBe("a");
    // From inside one, the step goes to what follows.
    await app.activateTab("b");
    await app.run({ type: "stepTab", by: 1 });
    expect(active()).toBe("d");
  });

  it("makes a group with a name and a colour of its own", async () => {
    const { app, state } = await setup(grouped());
    const id = await app.createGroup("p1", ["d"]);
    const group = state().snapshot!.projects[0].groups.find((g) => g.id === id)!;
    expect(group).toMatchObject({ name: "Group 2" });
    expect(group.color).toMatch(/^#/);
  });
});

describe("closing a group", () => {
  it("lists every busy terminal in one question", async () => {
    const backend = grouped();
    backend.busy = { b: ["node.exe"], c: ["git.exe"] };
    const { app, state } = await setup(backend);
    await app.closeGroup("g");
    expect(state().dialog).toMatchObject({ type: "closeGroup", name: "Task", tabs: 2 });
    expect(state().dialog).toMatchObject({ kinds: [{ kind: "processes", rows: [{ id: "b" }, { id: "c" }] }] });
    expect(names(backend)).not.toContain("groupClose");
    await app.confirmDialog();
    expect(state().snapshot!.projects[0].tabs.map((t) => t.id)).toEqual(["a", "d"]);
    expect(state().snapshot!.projects[0].groups).toEqual([]);
  });

  it("asks again, with the present members, when the group changed meanwhile", async () => {
    const backend = grouped();
    backend.busy = { b: ["node.exe"] };
    const { app, state } = await setup(backend);
    await app.closeGroup("g");
    // Dragged into the group while the question is on screen.
    app.apply(await backend.tabMove("d", "g", null));
    await app.confirmDialog();
    expect(state().snapshot!.projects[0].tabs).toHaveLength(4);
    expect(state().dialog).toMatchObject({ type: "closeGroup", tabs: 3, changed: true });
    await app.confirmDialog();
    expect(state().snapshot!.projects[0].tabs.map((t) => t.id)).toEqual(["a"]);
  });

  it("asks when a group changed under a close that needed no question", async () => {
    const backend = grouped();
    const { app, state } = await setup(backend);
    const busy = backend.ptyBusy.bind(backend);
    backend.ptyBusy = async (ids) => {
      backend.ptyBusy = busy;
      app.apply(await backend.tabMove("d", "g", null));
      return busy(ids);
    };
    await app.closeGroup("g");
    expect(state().dialog).toMatchObject({ type: "closeGroup", tabs: 3, changed: true });
    expect(state().snapshot!.projects[0].tabs).toHaveLength(4);
  });

  it("asks nothing when nothing runs", async () => {
    const { app, backend, state } = await setup(grouped());
    await app.closeGroup("g");
    expect(state().dialog).toBeNull();
    expect(names(backend)).toContain("groupClose");
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import type { TabStatus } from "../contract";
import { FakeBackend, makeProject, makeTab } from "../testing/fakeBackend";
import { FakeView } from "../testing/fakeView";
import { AppController } from "./controller";
import { describeNotice } from "./notices";
import { FakeFiles } from "../testing/fakeFiles";

const flush = () => new Promise((r) => setTimeout(r, 0));
/** With nothing busy and nothing unsaved a close request asks nothing. */
const running = [{ tabId: "a", processes: ["node"] }];

async function setup(backend: FakeBackend) {
  const views = new Map<string, FakeView>();
  const app = new AppController(backend, (tabId, events, size) => {
    const view = new FakeView(events, size);
    views.set(tabId, view);
    return view;
  }, new FakeFiles());
  await app.boot();
  await flush();
  const state = () => get(app.state);
  return { app, views, state, backend };
}
const two = () =>
  new FakeBackend([
    makeProject("p1", [makeTab("a"), makeTab("b")]),
    makeProject("p2", [makeTab("c")]),
  ]);
const started = (b: FakeBackend) => b.ptys.map((p) => p.tabId);

afterEach(() => vi.useRealTimers());

describe("lazy start", () => {
  it("starts the active project's tabs, others at their first show", async () => {
    const { app, backend, views } = await setup(two());
    expect(started(backend).sort()).toEqual(["a", "b"]);
    await app.activateProject("p2");
    await flush();
    expect(started(backend).sort()).toEqual(["a", "b", "c"]);
    await app.activateProject("p1");
    await flush();
    expect(backend.ptys).toHaveLength(3);
    expect(views.get("a")!.visible).toBe(true);
    expect(views.get("c")!.visible).toBe(false);
  });

  it("starts the hidden tabs with the size of the visible one", async () => {
    const { backend } = await setup(two());
    expect(backend.pty("b")).toMatchObject({ cols: 120, rows: 40 });
  });

  it("starts nothing for a missing project", async () => {
    const backend = new FakeBackend([makeProject("p1", [makeTab("a")], { missing: true })]);
    await setup(backend);
    expect(backend.ptys).toHaveLength(0);
  });

  it("starts a newly created tab", async () => {
    const { app, backend, state } = await setup(two());
    await app.newTab();
    await flush();
    expect(backend.ptys).toHaveLength(3);
    expect(state().runtime[backend.ptys[2].tabId].status).toBe("running");
  });
});

describe("a window that is maximised as it is shown", () => {
  async function start(beforeTheAnswer?: (app: AppController, views: Map<string, FakeView>) => void) {
    vi.useFakeTimers();
    const backend = new FakeBackend([makeProject("p1", [makeTab("a"), makeTab("b")], { activeTabId: "b" })]);
    backend.maximized = true;
    const views = new Map<string, FakeView>();
    const app = new AppController(backend, (tabId, events, size) => {
      const view = new FakeView(events, size);
      views.set(tabId, view);
      return view;
    }, new FakeFiles());
    const ready = backend.appReady.bind(backend);
    backend.appReady = () => {
      beforeTheAnswer?.(app, views);
      return ready();
    };
    await app.boot();
    await vi.advanceTimersByTimeAsync(0);
    return { app, backend, views };
  }

  it("starts the hidden terminals once it has its size", async () => {
    const { app, backend, views } = await start();
    expect(started(backend)).toEqual(["b"]);
    views.get("b")!.fitsTo = { cols: 200, rows: 50 };
    app.resized();
    await vi.advanceTimersByTimeAsync(50);
    expect(started(backend)).toEqual(["b"]);
    await vi.advanceTimersByTimeAsync(100);
    expect(started(backend)).toEqual(["b", "a"]);
    expect(backend.pty("a")).toMatchObject({ cols: 200, rows: 50 });
  });

  it("counts a size that comes before the answer", async () => {
    const { backend } = await start((app, views) => {
      views.get("b")!.fitsTo = { cols: 200, rows: 50 };
      app.resized();
    });
    await vi.advanceTimersByTimeAsync(150);
    expect(started(backend)).toEqual(["b", "a"]);
    expect(backend.pty("a")).toMatchObject({ cols: 200, rows: 50 });
  });

  it("does not wait for a size that never comes", async () => {
    const { backend } = await start();
    await vi.advanceTimersByTimeAsync(1400);
    expect(started(backend)).toEqual(["b"]);
    await vi.advanceTimersByTimeAsync(200);
    expect(started(backend)).toEqual(["b", "a"]);
  });
});

describe("snapshots", () => {
  it("ignores one older than the one shown", async () => {
    const { app, state } = await setup(two());
    const old = structuredClone(state().snapshot!);
    await app.renameProject("p1", "Renamed");
    app.apply(old);
    expect(state().snapshot!.projects[0].name).toBe("Renamed");
  });

  it("reports a failed command as a notice", async () => {
    const { app, backend, state } = await setup(two());
    backend.failing.add("projectRename");
    await app.renameProject("p1", "x");
    expect(state().notices[0].message).toContain("projectRename failed");
    app.dismissNotice(state().notices[0].id);
    expect(state().notices).toEqual([]);
  });
});

describe("shell exit", () => {
  it("closes the tab on code 0", async () => {
    const { backend, views, state } = await setup(two());
    backend.emitExit("a", 0);
    await flush();
    expect(state().snapshot!.projects[0].tabs.map((t) => t.id)).toEqual(["b"]);
    expect(views.get("a")!.disposed).toBe(true);
  });

  it("keeps the tab otherwise and restarts it on Enter with a newer generation", async () => {
    const { backend, views, state } = await setup(two());
    const first = backend.pty("a")!.generation;
    backend.emitExit("a", 2);
    expect(state().runtime.a).toMatchObject({ status: "exited", code: 2 });
    views.get("a")!.type("\r");
    await flush();
    expect(backend.pty("a")!.generation).toBeGreaterThan(first);
    expect(state().runtime.a.status).toBe("running");
  });

  it("ignores the exit of an old generation", async () => {
    const { backend, state } = await setup(two());
    backend.emitExit("a", 1, backend.pty("a")!.generation - 100);
    expect(state().runtime.a.status).toBe("running");
  });

  it("marks a start that failed", async () => {
    const backend = two();
    backend.failing.add("ptyStart");
    const { state } = await setup(backend);
    expect(state().runtime.a.status).toBe("failed");
  });
});

describe("closing", () => {
  it("closes an idle tab at once and asks for a busy one", async () => {
    const { app, backend, state } = await setup(two());
    await app.closeTab("b");
    expect(state().dialog).toBeNull();
    backend.busy.a = ["node"];
    await app.closeTab("a");
    expect(state().dialog).toMatchObject({ type: "closeTab", items: [{ processes: ["node"] }] });
    expect(backend.calls.filter((c) => c[0] === "tabClose")).toHaveLength(1);
    await app.confirmDialog();
    expect(backend.calls.filter((c) => c[0] === "tabClose")).toHaveLength(2);
  });

  it("asks before removing a project with busy tabs", async () => {
    const { app, backend, state } = await setup(two());
    backend.busy.a = ["node"];
    await app.removeProject("p1");
    expect(state().dialog?.type).toBe("removeProject");
    app.cancelDialog();
    expect(backend.calls.some((c) => c[0] === "projectRemove")).toBe(false);
  });

  it("acknowledges a close request at once", async () => {
    const { app, backend, state } = await setup(two());
    backend.emitClose({ busy: [{ tabId: "a", processes: ["node"] }] });
    // Then the main window comes to the front with the question.
    expect(backend.calls.slice(-2)).toEqual([["closeAck"], ["windowFocus", null]]);
    expect(state().dialog?.type).toBe("closeApp");
    app.cancelDialog();
    expect(backend.calls.at(-1)![0]).toBe("closeCancel");
    backend.emitClose({ busy: running });
    await app.confirmDialog();
    expect(backend.calls.at(-1)![0]).toBe("closeConfirm");
  });
});

describe("focus", () => {
  const focusGained = async (view: FakeView, action: () => unknown) => {
    await flush();
    const before = view.focused;
    await action();
    await flush();
    return view.focused > before;
  };

  it("goes to the terminal that is switched to", async () => {
    const { app, views } = await setup(two());
    await app.activateTab("b");
    expect(await focusGained(views.get("a")!, () => app.activateTab("a"))).toBe(true);
  });

  it("returns after closing a background tab or removing another project", async () => {
    const { app, views } = await setup(two());
    expect(await focusGained(views.get("a")!, () => app.closeTab("b"))).toBe(true);
    expect(await focusGained(views.get("a")!, () => app.removeProject("p2"))).toBe(true);
  });

  it("returns after a dialog is answered", async () => {
    const { app, backend, views } = await setup(two());
    backend.emitClose({ busy: running });
    expect(await focusGained(views.get("a")!, () => app.cancelDialog())).toBe(true);
  });
});

describe("dialogs", () => {
  const busy = () => {
    const backend = two();
    backend.busy = { a: ["node"], b: ["git"] };
    return backend;
  };
  const count = (backend: FakeBackend, name: string) =>
    backend.calls.filter((c) => c[0] === name).length;

  it("asks rather than kill when the busy question fails", async () => {
    const { app, backend, state } = await setup(two());
    backend.failing.add("ptyBusy");
    await app.closeTab("a");
    expect(state().dialog).toMatchObject({ type: "closeTab" });
    expect(count(backend, "tabClose")).toBe(0);
  });

  it("closes no tab while a dialog is open", async () => {
    const { app, backend, views, state } = await setup(two());
    views.get("a")!.events.paste("one\ntwo", false);
    await app.closeTab("b");
    expect(count(backend, "tabClose")).toBe(0);
    expect(state().dialog?.type).toBe("paste");
  });

  it("puts closing the application first and brings the other one back", async () => {
    const { app, backend, state } = await setup(busy());
    await app.closeTab("a");
    backend.emitClose({ busy: running });
    expect(state().dialog?.type).toBe("closeApp");
    expect(count(backend, "closeCancel")).toBe(0);
    app.cancelDialog();
    expect(count(backend, "closeCancel")).toBe(1);
    expect(state().dialog?.type).toBe("closeTab");
    await app.confirmDialog();
    expect(count(backend, "tabClose")).toBe(1);
    expect(state().dialog).toBeNull();
  });

  it("queues a late question behind the close request", async () => {
    const backend = busy();
    const { app, state } = await setup(backend);
    const closing = app.closeTab("a");
    backend.emitClose({ busy: running });
    await closing;
    expect(state().dialog?.type).toBe("closeApp");
    app.cancelDialog();
    expect(state().dialog?.type).toBe("closeTab");
  });

  it("asks nothing more once the application closes", async () => {
    const { app, backend, state } = await setup(busy());
    await app.closeTab("a");
    backend.emitClose({ busy: running });
    await app.confirmDialog();
    expect(state().dialog).toBeNull();
    expect(count(backend, "tabClose")).toBe(0);
  });

  it("removes the question of a tab that is gone", async () => {
    const { app, backend, views, state } = await setup(busy());
    await app.closeTab("a");
    backend.emitExit("a", 0);
    await flush();
    expect(state().dialog).toBeNull();
    views.get("b")!.events.paste("one\ntwo", false);
    backend.emitExit("b", 0);
    await flush();
    expect(state().dialog).toBeNull();
    expect(state().notices).toEqual([]);
  });

  it("does not ask about a tab that ended while the busy question was out", async () => {
    const backend = busy();
    const { app, state } = await setup(backend);
    const closing = app.closeTab("a");
    backend.emitExit("a", 0);
    await closing;
    await flush();
    expect(state().dialog).toBeNull();
    expect(state().notices).toEqual([]);
  });
});

describe("copy", () => {
  it("tells a terminal whether its tab has a Claude profile", async () => {
    const tabs = [makeTab("a", { profileId: "claude" }), makeTab("b"), makeTab("c", { profileId: "gone" })];
    const claudeTab = new Map<string, () => boolean>();
    const app = new AppController(new FakeBackend([makeProject("p1", tabs)]), (tabId, events, size, env) => {
      claudeTab.set(tabId, env.claudeTab);
      return new FakeView(events, size);
    }, new FakeFiles());
    await app.boot();
    await flush();
    expect(tabs.map((t) => claudeTab.get(t.id)!())).toEqual([true, false, false]);
  });
});

describe("paste", () => {
  it("drops the confirmed paste when the shell was restarted meanwhile", async () => {
    const { app, views, state } = await setup(two());
    views.get("a")!.events.paste("one\ntwo", false);
    app.terminals!.get("a")!.stop("gone");
    views.get("a")!.type("\r");
    await flush();
    expect(state().runtime.a.status).toBe("running");
    await app.confirmDialog();
    expect(views.get("a")!.pasted).toEqual([]);
  });

  it("pastes nothing while a dialog is open", async () => {
    const { backend, views } = await setup(two());
    backend.emitClose({ busy: running });
    views.get("a")!.events.paste("x", false);
    expect(views.get("a")!.pasted).toEqual([]);
  });

  it("asks and pastes on the text without control characters", async () => {
    const { app, views, state } = await setup(two());
    views.get("a")!.events.paste("one\x1b\x03", false);
    expect(views.get("a")!.pasted).toEqual(["one"]);
    views.get("a")!.events.paste("a\x1b[201~\rb", false);
    expect(state().dialog).toMatchObject({ type: "paste", shown: "a[201~\nb" });
    await app.confirmDialog();
    expect(views.get("a")!.pasted.at(-1)).toBe("a[201~\rb");
    views.get("a")!.events.paste("\x1b", false);
    expect(views.get("a")!.pasted).toHaveLength(2);
  });

  it("asks in a claude tab too, unless bracketed paste is on", async () => {
    const backend = new FakeBackend([makeProject("p1", [makeTab("a", { profileId: "claude" })])]);
    const { app, views, state } = await setup(backend);
    views.get("a")!.events.paste("one\ntwo", false);
    expect(state().dialog?.type).toBe("paste");
    app.cancelDialog();
    views.get("a")!.bracketedPaste = true;
    views.get("a")!.events.paste("one\ntwo", false);
    expect(state().dialog).toBeNull();
    expect(views.get("a")!.pasted).toEqual(["one\ntwo"]);
  });

  it("keeps the confirmed paste on the terminal it was meant for", async () => {
    const { app, views, state } = await setup(two());
    views.get("a")!.events.paste("one\ntwo", false);
    expect(state().dialog?.type).toBe("paste");
    await app.activateTab("b");
    await app.confirmDialog();
    expect(views.get("a")!.pasted).toEqual(["one\ntwo"]);
    expect(views.get("b")!.pasted).toEqual([]);
  });

  it("sends Alt+V for an image", async () => {
    const { backend, views } = await setup(two());
    views.get("a")!.events.paste("", true);
    await flush();
    expect(backend.writes.at(-1)!.text).toBe("\x1bv");
  });
});

describe("shortcuts and navigation", () => {
  it("steps through tabs and picks projects by number", async () => {
    const { app, state } = await setup(two());
    await app.run({ type: "stepTab", by: -1 });
    expect(state().snapshot!.projects[0].activeTabId).toBe("b");
    await app.run({ type: "project", index: 1 });
    expect(state().snapshot!.activeProjectId).toBe("p2");
    await app.run({ type: "project", index: 7 });
    expect(state().snapshot!.activeProjectId).toBe("p2");
  });

  it("saves the sidebar width once after dragging", async () => {
    const { app, backend } = await setup(two());
    vi.useFakeTimers();
    app.resizeSidebar(300);
    app.resizeSidebar(320);
    await vi.advanceTimersByTimeAsync(500);
    const saves = backend.calls.filter((c) => c[0] === "panelsSet");
    expect(saves).toHaveLength(1);
    expect(saves[0][1]).toMatchObject({ sidebarWidth: 320 });
  });
});

describe("backend events", () => {
  const missing = (backend: FakeBackend, value: boolean) => {
    backend.snapshot.projects[0].missing = value;
    backend.snapshot.revision += 1;
    backend.emitSnapshot(structuredClone(backend.snapshot));
  };

  it("applies a snapshot that arrives before the bootstrap answer", async () => {
    const backend = two();
    const bootstrap = backend.appBootstrap.bind(backend);
    backend.appBootstrap = async () => {
      const answer = await bootstrap();
      missing(backend, true);
      return answer;
    };
    const { state } = await setup(backend);
    expect(state().snapshot!.projects[0].missing).toBe(true);
  });

  it("starts the tabs once a missing folder is back", async () => {
    const backend = new FakeBackend([makeProject("p1", [makeTab("a")], { missing: true })]);
    await setup(backend);
    missing(backend, false);
    await flush();
    expect(started(backend)).toEqual(["a"]);
  });

  it("removes failed terminals of a project found missing, and starts them again later", async () => {
    const backend = new FakeBackend([makeProject("p1", [makeTab("a")])]);
    backend.failing.add("ptyStart");
    const { state, views } = await setup(backend);
    expect(state().runtime.a.status).toBe("failed");
    missing(backend, true);
    expect(state().runtime.a).toBeUndefined();
    expect(views.get("a")!.disposed).toBe(true);
    backend.failing.clear();
    missing(backend, false);
    await flush();
    expect(state().runtime.a.status).toBe("running");
  });

  it("removes a terminal whose start fails after the folder was found missing", async () => {
    const backend = new FakeBackend([makeProject("p1", [makeTab("a")])]);
    let fail!: (error: Error) => void;
    backend.ptyStart = () => new Promise((_, reject) => (fail = reject));
    const { state } = await setup(backend);
    missing(backend, true);
    fail(new Error("working folder does not exist"));
    await flush();
    expect(state().runtime.a).toBeUndefined();
  });

  it("keeps a running terminal of a project whose folder disappears", async () => {
    const backend = new FakeBackend([makeProject("p1", [makeTab("a")])]);
    const { state, views } = await setup(backend);
    missing(backend, true);
    expect(state().runtime.a.status).toBe("running");
    expect(views.get("a")!.disposed).toBe(false);
  });

  it("shows notices sent later, and keeps the one about saving", async () => {
    const backend = two();
    backend.notices = [{ code: "state_saving_disabled", detail: "d" }];
    const { backend: b, state } = await setup(backend);
    b.emitNotice({ code: "state_save_failed", detail: "disk full" });
    expect(state().notices.map((n) => [n.code, n.detail, n.persistent])).toEqual([
      ["state_saving_disabled", "", true],
      ["state_save_failed", "disk full", false],
    ]);
    expect(state().notices[1].message).toBe("Your latest changes could not be saved.");
  });

  it("says it is ready, also when loading failed", async () => {
    const { backend } = await setup(two());
    expect(backend.calls.filter(([name]) => name === "appReady")).toHaveLength(1);
    const broken = two();
    broken.failing.add("appBootstrap");
    await setup(broken);
    expect(broken.calls.some(([name]) => name === "appReady")).toBe(true);
  });
});

describe("tab notices", () => {
  it("go away with their tab", async () => {
    const { app, backend, state } = await setup(two());
    backend.emitNotice({ code: "session_missing", detail: "", tabId: "a" });
    backend.emitNotice({ code: "resume_failed", detail: "", tabId: "b" });
    backend.emitNotice({ code: "state_save_failed", detail: "" });
    await app.closeTab("a");
    await app.confirmDialog();
    await flush();
    expect(state().notices.map((n) => n.code)).toEqual(["resume_failed", "state_save_failed"]);
  });
});

describe("notice texts", () => {
  it("has a sentence for every known code and names an unknown one", () => {
    const codes = [
      ...["state_corrupt", "state_newer_version", "state_unreadable", "state_backup_failed"],
      ...["state_repaired", "state_save_failed", "state_saving_disabled"],
      ...["settings_invalid", "settings_unreadable", "settings_create_failed"],
      ...["settings_newer_version", "settings_migrate_failed", "settings_invalid_kept"],
      "settings_unknown_option",
    ];
    for (const code of codes) {
      expect(describeNotice(code, "d").message).not.toContain("reported a problem");
    }
    expect(describeNotice("toString", "d")).toEqual({
      message: "DogEar reported a problem (toString).",
      detail: "d",
    });
  });
});

describe("saved history", () => {
  it("is written when the application asks before it exits, unless saving is off", async () => {
    const { app, backend, views } = await setup(two());
    views.get("a")!.text = "kept";
    views.get("a")!.type("\r");
    backend.pty("a")!.send("output");
    backend.emitHistoryFlush();
    await flush();
    expect(backend.histories.a?.text).toBe("kept");
    expect(backend.flushed).toBe(1);

    await app.saveSettings({ ...backend.settings, saveTerminalHistory: false });
    backend.histories = {};
    backend.pty("a")!.send("more");
    backend.emitHistoryFlush();
    await flush();
    expect(backend.histories).toEqual({});
    expect(backend.flushed).toBe(2);
  });

  it("can be cleared", async () => {
    const { app, backend, views } = await setup(two());
    backend.histories.c = { text: "of a tab not started", savedAt: 0 };
    expect(await app.clearHistory()).toBeNull();
    expect(backend.histories).toEqual({});
    expect(views.get("a")!.forgotten).toBe(1);
  });
});

describe("the sessions that wait", () => {
  const HOUR = 3_600_000;
  const claude = (id: string) => makeTab(id, { profileId: "claude" });
  const two = async () => {
    const backend = new FakeBackend([
      makeProject("web", [claude("a"), claude("b")]),
      makeProject("api", [claude("c")]),
    ]);
    const { app } = await setup(backend);
    const emit = (tabId: string, extra: Partial<TabStatus> = {}) =>
      backend.emitStatus({
        ...{ tabId, state: "waiting", attention: false, background: false, since: Date.now() },
        ...extra,
      });
    // What runs in a project not shown yet is not started, so it has to be shown once.
    await app.activateProject("api");
    await app.activateProject("web");
    await app.activateTab("a");
    await flush();
    return { app, backend, emit, state: () => get(app.state) };
  };
  const badges = (backend: FakeBackend) =>
    backend.calls.filter((c) => c[0] === "windowBadge").map((c) => c.slice(1));

  it("goes straight to the only one, and to the list once it is on screen", async () => {
    const { app, emit, state } = await two();
    emit("c");
    await app.goToWaiting();
    expect(state().sessionsOpen).toBe(false);
    expect(state().snapshot!.activeProjectId).toBe("api");
    await app.goToWaiting();
    expect([state().sessionsOpen, state().sessionsFilter]).toEqual([true, "waiting"]);
    await app.goToWaiting();
    expect(state().sessionsOpen).toBe(false);
  });

  it("opens the list of them when several wait, and the whole list when none does", async () => {
    const { app, emit, state } = await two();
    await app.goToWaiting();
    expect([state().sessionsOpen, state().sessionsFilter]).toEqual([true, "all"]);
    app.hideSessions();
    emit("b");
    emit("c", { attention: true });
    await app.goToWaiting();
    expect([state().sessionsOpen, state().sessionsFilter]).toEqual([true, "waiting"]);
    app.setSessionsFilter("working");
    app.hideSessions();
    app.showSessions();
    expect(state().sessionsFilter).toBe("all");
  });

  it("tells the window their number, only when it changes, without the idle ones", async () => {
    const { backend, emit } = await two();
    expect(badges(backend)).toEqual([[0, false]]);
    emit("b");
    emit("c", { state: "working" });
    emit("b", { since: Date.now() - 1000 });
    expect(badges(backend)).toEqual([[0, false], [1, false]]);
    emit("c", { attention: true, since: Date.now() - 5 * HOUR });
    emit("b", { since: Date.now() - 2 * HOUR });
    expect(badges(backend)).toEqual([[0, false], [1, false], [2, true], [1, true]]);
  });
});

// The controller's side of notices, live settings and past sessions.
import { describe, expect, it } from "vitest";
import { get } from "svelte/store";
import { FakeBackend, makeProject, makeSettings, makeTab } from "../testing/fakeBackend";
import { FakeView } from "../testing/fakeView";
import { AppController } from "./controller";
import { handleKey } from "./keyboard";
import { FakeFiles } from "../testing/fakeFiles";

const flush = () => new Promise((r) => setTimeout(r, 0));

async function setup(backend: FakeBackend) {
  const views = new Map<string, FakeView>();
  const app = new AppController(backend, (tabId, events, size) => {
    const view = new FakeView(events, size);
    views.set(tabId, view);
    return view;
  }, new FakeFiles());
  await app.boot();
  await flush();
  return { app, views, state: () => get(app.state), backend };
}
const project = () =>
  new FakeBackend([
    makeProject("site", [
      makeTab("a", { profileId: "claude", sessionTitle: "Fix login" }),
      makeTab("b"),
    ]),
  ]);

describe("tab notices", () => {
  it("names the project and the tab, and says what to do", async () => {
    const { backend, state } = await setup(project());
    for (const code of ["session_missing", "resume_failed", "profile_missing", "session_untracked"]) {
      backend.emitNotice({ code, detail: "", tabId: "a" });
    }
    const messages = state().notices.map((n) => n.message);
    expect(messages).toHaveLength(4);
    for (const message of messages) {
      expect(message).toContain('site, tab "Fix login"');
      expect(message).not.toContain("reported a problem");
    }
    expect(messages[1]).toContain("tried again at the next start");
    expect(messages[1]).toContain("Past sessions");
  });

  it("removes the one that was cleared", async () => {
    const { backend, state } = await setup(project());
    backend.emitNotice({ code: "resume_failed", detail: "", tabId: "a" });
    backend.emitNotice({ code: "resume_failed", detail: "", tabId: "b" });
    backend.emitNoticeCleared({ code: "resume_failed", tabId: "a" });
    expect(state().notices.map((n) => n.tabId)).toEqual(["b"]);
  });

  it("withdraws a failed resume when the shell of the tab is started again", async () => {
    const { views, backend, state } = await setup(project());
    backend.emitNotice({ code: "resume_failed", detail: "", tabId: "a" });
    backend.emitNotice({ code: "session_untracked", detail: "launcher", tabId: "a" });
    backend.emitNotice({ code: "session_elsewhere", detail: "b", tabId: "a" });
    backend.emitNotice({ code: "session_foreign", detail: "C:\\other", tabId: "a" });
    backend.emitNotice({ code: "claude_outdated", detail: "2.0.14" });
    backend.emitExit("a", 1);
    views.get("a")!.type("\r");
    await flush();
    expect(state().notices.map((n) => n.code)).toEqual(["claude_outdated"]);
  });

  it("says what to do about an unrecorded session, by cause", async () => {
    const { backend, state } = await setup(project());
    const said = () => state().notices.map((n) => [n.message, n.offersSettings]);
    const advice = { outdated: "2.1.139", disabled: "disableAllHooks", files: "data folder", no_args: "{claude_args}", launcher: "launcher" };
    for (const [cause, words] of Object.entries(advice)) {
      backend.emitNotice({ code: "session_untracked", detail: cause, tabId: "a" });
      // Said again, it replaces what was said.
      expect(said()).toEqual([[expect.stringContaining(words), cause === "no_args"]]);
      expect(state().notices[0].message).toContain('site, tab "Fix login": this session is not being recorded');
    }
    backend.emitNoticeCleared({ code: "session_untracked", tabId: "a" });
    expect(said()).toEqual([]);
  });

  it("says which Claude Code is too old, about no tab", async () => {
    const { app, backend, state } = await setup(project());
    backend.emitNotice({ code: "claude_outdated", detail: "2.0.14" });
    await app.closeTab("a");
    expect(state().notices.map((n) => [n.code, n.offersSettings, n.detail])).toEqual([["claude_outdated", false, ""]]);
    expect(state().notices[0].message).toContain("Claude Code 2.0.14 is older than 2.1.139");
    expect(state().notices[0].message).toContain("Update Claude Code");
  });

  it("names the folder of a session that is another project's", async () => {
    const { backend, state } = await setup(project());
    backend.emitNotice({ code: "session_foreign", detail: "C:\\other", tabId: "a" });
    expect(state().notices[0].message).toContain('site, tab "Fix login": the Claude session recorded for it belongs to C:\\other');
    expect(state().notices[0].detail).toBe("");
  });

  it("names the tab that has the session", async () => {
    const { backend, state } = await setup(project());
    backend.emitNotice({ code: "session_elsewhere", detail: "b", tabId: "a" });
    expect(state().notices[0].message).toContain('site, tab "Fix login": its Claude session is open in site, tab "Shell"');
    expect(state().notices[0].detail).toBe("");
  });

  it("says once that a profile is missing", async () => {
    const backend = new FakeBackend([makeProject("p", [makeTab("a", { profileId: "gone" })])]);
    const { state } = await setup(backend);
    expect(state().notices.map((n) => n.code)).toEqual(["profile_missing"]);
  });
});

describe("live settings", () => {
  const paste = (views: Map<string, FakeView>) => views.get("a")!.events.paste("one\ntwo", false);

  it("takes over a file changed outside and says to repeat the change", async () => {
    const { app, backend, views, state } = await setup(project());
    backend.emitNotice({ code: "settings_unreadable", detail: "" });
    backend.changedOnDisk = makeSettings({ scrollback: 7 });
    const typed = makeSettings({ scrollback: 9 });
    expect(await app.saveSettings(typed)).toContain("repeat the change");
    expect(state().settings?.scrollback).toBe(7);
    expect(views.get("a")!.scrollback).toBe(7);
    expect(state().notices).toEqual([]);
    expect(await app.saveSettings(typed)).toBeNull();
    expect(state().settings?.scrollback).toBe(9);
  });

  it("applies saved settings to what is already open", async () => {
    const { app, views, state } = await setup(project());
    const next = makeSettings({ confirmMultilinePaste: false, scrollback: 100 });
    expect(await app.saveSettings(next)).toBeNull();
    expect(state().settings?.scrollback).toBe(100);
    expect(views.get("a")!.scrollback).toBe(100);
    paste(views);
    expect(state().dialog).toBeNull();
  });

  it("returns the backend's validation error and changes nothing", async () => {
    const { app, state } = await setup(project());
    const settings = state().settings!;
    const bad = { ...settings.profiles[1], id: "x", name: "" };
    const error = await app.saveSettings({ ...settings, profiles: [...settings.profiles, bad] });
    expect(error).toContain("name");
    expect(state().settings!.profiles).toHaveLength(2);
  });

  it("starts no shortcut and takes no focus while settings are open", async () => {
    const { app, backend, views } = await setup(project());
    app.openSettings();
    const focused = views.get("a")!.focused;
    app.focusTerminal();
    handleKey(
      new KeyboardEvent("keydown", { code: "KeyT", ctrlKey: true, shiftKey: true }),
      app,
      () => {},
    );
    await flush();
    expect(views.get("a")!.focused).toBe(focused);
    expect(backend.calls.some((c) => c[0] === "tabCreate")).toBe(false);
    app.closeSettings();
    await flush();
    expect(views.get("a")!.focused).toBe(focused + 1);
  });
});

describe("opening a past session", () => {
  it("opens a tab that resumes it, then activates that tab the next time", async () => {
    const { app, state, backend } = await setup(project());
    await app.openSession("site", "claude", "s1");
    await flush();
    const tabs = () => state().snapshot!.projects[0].tabs;
    expect(tabs()).toHaveLength(3);
    expect(tabs()[2].claudeSessionId).toBe("s1");
    expect(backend.pty(tabs()[2].id)).toBeDefined();
    await app.activateTab("a");
    await app.openSession("site", "claude", "s1");
    expect(tabs()).toHaveLength(3);
    expect(state().snapshot!.projects[0].activeTabId).toBe(tabs()[2].id);
  });

  it("follows the active project", async () => {
    const backend = new FakeBackend([makeProject("p1"), makeProject("p2")]);
    const { app } = await setup(backend);
    app.toggleSection("past");
    await app.activateProject("p2");
    await flush();
    expect(backend.calls.filter((c) => c[0] === "sessionsList").map((c) => c[1])).toEqual(["p1", "p2"]);
  });
});

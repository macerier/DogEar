// A profile whose program is the tab's own shell: its tabs are shell tabs like any other.
import { get } from "svelte/store";
import { describe, expect, it, vi } from "vitest";
import type { Profile } from "../contract";
import { FakeBackend, makeProject, makeSettings, makeTab } from "../testing/fakeBackend";
import { FakeFiles } from "../testing/fakeFiles";
import { FakeView } from "../testing/fakeView";
import { AppController, type Environment } from "./controller";
import { conditions } from "./status";

const settle = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
};

const root = "C:\\work\\p1";
const spaced = "C:\\Temp\\a b (1)\\x.txt";
const BASH = "& 'C:\\Program Files\\Git\\bin\\bash.exe' --login -i";
const SHELLS: Record<string, string> = { cmd: "cmd", pwsh: "pwsh", bash: BASH, wsl: "wsl -d Invented" };

/** One tab of each shell in the first project, with a default shell that none of them is. */
async function setup(defaultShell = "wsl.exe") {
  const settings = makeSettings({ shell: defaultShell });
  for (const [id, command] of Object.entries(SHELLS)) {
    const profile: Profile = { ...settings.profiles[0], id, name: id, command, ownShell: true };
    settings.profiles.push(profile);
  }
  const tabs = Object.keys(SHELLS).map((id) => makeTab(id, { cwd: root, profileId: id }));
  const later = makeProject("p2", [makeTab("later", { cwd: root, profileId: "bash" })]);
  const backend = new FakeBackend([makeProject("p1", tabs), later], settings);
  backend.kinds = { [spaced]: "file" };
  const views = new Map<string, FakeView>();
  const environments = new Map<string, Environment>();
  const files = new FakeFiles({ [`${root}\\a.txt`]: "" });
  const app = new AppController(
    backend,
    (tabId, events, size, env) => {
      environments.set(tabId, env);
      const view = new FakeView(events, size);
      views.set(tabId, view);
      return view;
    },
    files,
  );
  app.main.editorFocus = () => {};
  await app.boot();
  await settle();
  const state = () => get(app.state);
  const called = (name: string) => backend.calls.filter((c) => c[0] === name);
  const show = async (id: string) => {
    await app.activateTab(id);
    await settle();
  };
  return { app, backend, files, state, called, views, environments, show };
}

describe("a tab whose own shell is its profile's program", () => {
  it("shows the prompt while free and a running program as a Shell tab does", async () => {
    const { app, backend, state } = await setup();
    const marks = async () => {
      await (app as unknown as { pollBusy(): Promise<void> }).pollBusy();
      const { snapshot, settings, runtime, busy } = state();
      const sources = { runtime, busy, statuses: {}, settings };
      const found = conditions(snapshot!.projects[0].tabs, settings!.profiles, sources, 0);
      return Object.values(found).map((c) => c.indicator);
    };
    expect(await marks()).toEqual(["prompt", "prompt", "prompt", "prompt"]);
    backend.busy = { pwsh: ["node.exe"], wsl: ["wsl.exe"] };
    expect(await marks()).toEqual(["prompt", "running", "prompt", "running"]);
  });

  it("closes without a question when free, and asks while a program runs", async () => {
    const { app, backend, state, called } = await setup();
    await app.closeTab("cmd");
    expect(state().dialog).toBeNull();
    expect(called("tabClose")).toEqual([["tabClose", "cmd"]]);
    backend.busy = { bash: ["node.exe"] };
    await app.closeTab("bash");
    expect(state().dialog).toMatchObject({ type: "closeTab", items: [{ processes: ["node.exe"] }] });
    expect(called("tabClose")).toHaveLength(1);
  });

  it("closes the tab on exit, and keeps one that ended with an error", async () => {
    const { backend, called, views, show } = await setup();
    await show("pwsh");
    views.get("pwsh")!.events.data("exit\r");
    backend.emitExit("pwsh", 0);
    await settle();
    expect(called("tabClose")).toEqual([["tabClose", "pwsh"]]);
    backend.emitExit("wsl", 4294967295);
    await settle();
    expect(called("tabClose")).toHaveLength(1);
  });

  it.each([
    ["cmd", `"${spaced}"`],
    ["pwsh", `"${spaced}"`],
    ["bash", `'${spaced}'`],
    ["wsl", "'/mnt/c/Temp/a b (1)/x.txt'"],
  ])("quotes a dropped path for %s, whatever the default shell", async (id, expected) => {
    for (const defaultShell of ["wsl.exe", "cmd", "C:\\tools\\nu.exe"]) {
      const { app, views, show } = await setup(defaultShell);
      await show(id);
      await app.dropFiles(app.dropOffer("content", 1, false)!, [spaced]);
      await settle();
      expect(views.get(id)!.pasted, defaultShell).toEqual([expected]);
    }
  });

  it("resolves the paths of its links from the folder of the tab", async () => {
    const { environments, files } = await setup();
    const resolve = vi.spyOn(files, "pathsResolve");
    await environments.get("bash")!.resolvePaths(["src/a.ts"]);
    expect(resolve).toHaveBeenCalledWith(root, ["src/a.ts"]);
  });

  it("leaves Open terminal here to the built-in shell", async () => {
    const { app, called } = await setup();
    await app.openTerminalAt(`${root}\\src`);
    expect(called("tabCreate").at(-1)).toEqual(["tabCreate", "p1", "shell", null, `${root}\\src`]);
  });

  it("keeps the output of a program that ended before anything was typed", async () => {
    const { backend, called, views, show } = await setup();
    await show("cmd");
    // The terminal's own answer to the console is not the user's.
    views.get("cmd")!.events.data("\x1b[1;1R");
    backend.emitExit("cmd", 0);
    await settle();
    expect(called("tabClose")).toEqual([]);
    expect(views.get("cmd")!.written.join("")).toContain("process exited with code 0");
  });

  it("starts when its project is first shown, like any tab", async () => {
    const { app, backend } = await setup();
    expect(backend.pty("later")).toBeUndefined();
    await app.activateProject("p2");
    await settle();
    expect(backend.pty("later")).toBeDefined();
  });

  it("keeps its tab and profile when the shell does not start, and says why", async () => {
    const { app, backend, views, state } = await setup();
    backend.failing.add("ptyStart");
    await app.activateProject("p2");
    await settle();
    expect(state().runtime.later?.status).toBe("failed");
    expect(views.get("later")!.written.join("")).toContain("could not start");
    expect(state().snapshot!.projects[1].tabs[0].profileId).toBe("bash");
  });
});

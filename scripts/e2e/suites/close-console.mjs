// Ending a tab closes its console first: what runs there is told and has a moment to leave.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import * as app from "../lib/app.mjs";
import { claudeProfile, claudeSetup, newClaudeTab, nextStart, quit, savedState, say, startWith, starts, tabOf } from "../lib/claude.mjs";
import { adopt, check, dialogWindow, E2E_EXE, gone, launch, onScreen, tree, until, waitExit, win } from "../lib/harness.mjs";
import { addProject } from "./basic.mjs";

const closes = ({ claude }) => {
  const log = join(claude, "closed.log");
  return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
};

/** Three Claude tabs with a conversation each, and the application started again over them. */
async function restored(dir, profiles) {
  const folder = claudeSetup(dir, profiles);
  let one = await startWith(folder);
  const project = await addProject(one, folder.work, 0);
  const tabs = [];
  for (const word of ["one", "two", "three"]) {
    const made = await newClaudeTab(one, folder, project);
    await say(one, made.tab, word);
    tabs.push(made);
  }
  const shell = await app.command(one, "tabCreate", project.id, "shell");
  const shellTab = shell.projects.find((p) => p.id === project.id).activeTabId;
  await app.running(one, [shellTab]);
  await app.sees(one, />/);
  await app.type(one, "echo SHELL-TEXT");
  await app.sees(one, /^SHELL-TEXT/m);
  await quit(one);
  const before = starts(folder).length;
  const closedBefore = closes(folder).length;
  one = await startWith(folder);
  return { folder, one, tabs, shellTab, before, closedBefore };
}

/** Shows each tab, so that it starts, and waits for its Claude. */
async function shown(one, folder, tabs, after) {
  for (const { tab, id } of tabs) {
    await app.command(one, "tabActivate", tab);
    const started = await nextStart(folder, tab, after);
    check(started.source === "resume" && started.id === id, `${started.source} of ${started.id}, not a resume of ${id}`);
  }
}

async function resumesAgain(folder, tabs) {
  const after = starts(folder).length;
  const one = await startWith(folder);
  await shown(one, folder, tabs, after);
  for (const { tab, id } of tabs) check((await tabOf(one, tab)).claudeSessionId === id, "the tab forgot its session");
  await quit(one);
}

async function byClosingTheApplication(dir) {
  const { folder, one, tabs, shellTab, before, closedBefore } = await restored(dir);
  await shown(one, folder, tabs, before);
  await app.command(one, "tabActivate", shellTab);
  await app.running(one, [shellTab]);
  // Renamed a moment before the close: only the save of the exit can have written it.
  await app.command(one, "tabRename", shellTab, "renamed last");
  const started = Date.now();
  await quit(one);
  const took = Date.now() - started;
  const closed = closes(folder).slice(closedBefore);
  check(closed.length === 3, `${closed.length} of 3 were told of the close`);
  for (const { tab, id, saved } of closed) {
    check(tabs.some((t) => t.tab === tab && t.id === id), "told of a session that is not its own");
    const kept = saved.state.projects?.flatMap((p) => p.tabs) ?? [];
    check(kept.length === 4, `${kept.length} tabs saved when the console closed`);
    check(saved.history.includes("SHELL-TEXT"), "the shell's text was not saved before the close");
    check(kept.some((t) => t.id === shellTab && t.title === "renamed last"), "the last change was not saved before the close");
  }
  await resumesAgain(folder, tabs);
  return `closed and gone in ${took} ms`;
}

async function byClosingTabs(dir) {
  const { folder, one, tabs, before, closedBefore } = await restored(dir);
  await shown(one, folder, tabs, before);
  const all = await tree(one.pid);
  const started = Date.now();
  await app.command(one, "tabsClose", tabs.map((t) => t.tab));
  const took = Date.now() - started;
  check(took < 1000, `closing the tabs waited: ${took} ms`);
  await until("the three to be told", () => closes(folder).length === closedBefore + 3);
  const left = (await app.ui(one)).snapshot.projects.flatMap((p) => p.tabs);
  check(!left.some((t) => tabs.some((c) => c.tab === t.id)), "a closed tab is still there");
  await quit(one);
  await gone(all);
  const state = savedState(folder).projects.flatMap((p) => p.tabs);
  check(!state.some((t) => tabs.some((c) => c.tab === t.id)), "a closed tab is still saved");
}

/** Says when a window is no longer visible, looking often; asking win.ps1 each time is too slow. */
function watchWindow(hwnd) {
  const script = `
    Add-Type -Name W -Namespace T -MemberDefinition '[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);'
    'ready'
    for ($i = 0; $i -lt 2000 -and [T.W]::IsWindowVisible([IntPtr]${hwnd}); $i++) { Start-Sleep -Milliseconds 10 }
    'hidden'`;
  const child = spawn("pwsh", ["-NoProfile", "-NonInteractive", "-Command", script], { stdio: ["ignore", "pipe", "ignore"] });
  const says = (word) => new Promise((done) => child.stdout.on("data", (data) => String(data).includes(word) && done(Date.now())));
  return { ready: says("ready"), hidden: says("hidden") };
}

/** A profile whose Claude does not leave when its console is closed. */
const stayingProfile = (claude, id = "claude") =>
  claudeProfile(claude, id, "Claude", [], { env: { FAKE_CLAUDE_DIR: claude, FAKE_CLAUDE_STAYS: "1" } });
const stays = (claude) => [stayingProfile(claude)];

/** The process that `leaving` started as it ended, once its window is there. */
async function startedBy(leaving) {
  const next = await until("the application to start again", () => {
    const found = execFileSync("pwsh", [
      "-NoProfile",
      "-Command",
      // The path too: a parent's pid may be an old one used again, and an installed DogEar is not ours.
      `Get-CimInstance Win32_Process -Filter "ParentProcessId=${leaving.pid}" | Where-Object ExecutablePath -eq '${E2E_EXE.replaceAll("'", "''")}' | ForEach-Object { "$($_.ProcessId) $($_.CreationDate.ToFileTimeUtc())" }`,
    ]);
    const [pid, created] = String(found).trim().split(/\s+/);
    if (!created) return;
    adopt(leaving.pid, Number(pid), created);
    return Number(pid);
  });
  await tree(next);
  await until("its window", async () => (await win("windows", next)).find((w) => w.visible && /DogEar$/.test(w.title)));
  return next;
}

/** A second start while the closing application waits for its terminals. */
async function startedAgainWhileLeaving(dir) {
  const folder = claudeSetup(dir, stays);
  const one = await startWith(folder);
  const project = await addProject(one, folder.work, 0);
  await newClaudeTab(one, folder, project);
  const all = await tree(one.pid);
  await app.askToClose(one);
  await until("the question", async () => (await app.ui(one)).dialog?.type === "closeApp");
  // Nothing is told to close while the question is open, nor after it was refused.
  await app.evaluate(one, "__dogear.cancelDialog(); new Promise((r) => setTimeout(r, 500))");
  check(closes(folder).length === 0 && one.exitCode === null, "closed without an answer");
  await app.askToClose(one);
  await until("the question again", async () => (await app.ui(one)).dialog?.type === "closeApp");
  const watch = watchWindow(one.window.hwnd);
  await watch.ready;
  const confirmed = Date.now();
  await app.evaluate(one, "__dogear.confirmDialog(); 0").catch(() => {});
  const hidden = (await watch.hidden) - confirmed;
  check(hidden < 1500, `the window was there for ${hidden} ms`);
  const second = launch(E2E_EXE, { stateDir: folder.state, args: ["--claude-dir", folder.claude] });
  check((await waitExit(second)) === 0, "the second start did not leave");
  check(one.exitCode === null, "the application had left before the second start");
  const back = (await win("windows", one.pid)).some((w) => w.visible && /DogEar$/.test(w.title));
  check(!back, "the second start brought the closing window back");
  check((await waitExit(one)) === 0, `exit code ${one.exitCode}`);
  const took = Date.now() - confirmed;
  check(took >= 1900, `a program that ignores the close was not given its time: ${took} ms`);
  const next = await startedBy(one);
  await gone(all);
  const left = await tree(next);
  // The new one and its terminal stay for the run to stop, by the ids just seen.
  return `hidden after ${hidden} ms, left after ${took} ms; a new process (${left.length} in its tree) opened`;
}

/** A second start while the closing application asks whether to close without saving. */
async function startedAgainWhileAsking(dir) {
  const folder = claudeSetup(dir);
  const one = await startWith(folder);
  const project = await addProject(one, folder.work, 0);
  const file = join(folder.state, "state.json");
  await until("the first save", () => existsSync(file));
  rmSync(file);
  mkdirSync(join(file, "in-the-way"), { recursive: true });
  await app.command(one, "projectRename", project.id, "renamed");
  await app.askToClose(one);
  const native = await dialogWindow(one);
  const second = launch(E2E_EXE, { stateDir: folder.state, args: ["--claude-dir", folder.claude] });
  check((await waitExit(second)) === 0, "the second start did not leave");
  check(one.exitCode === null, "the application left without an answer");
  rmSync(file, { recursive: true });
  // Dismissing the dialog tries again.
  await win("close", native.hwnd);
  check((await waitExit(one)) === 0, `exit code ${one.exitCode}`);
  await tree(await startedBy(one));
}

/** A session is opened again, and another deleted, while the Claude of its closed tab still leaves. */
async function closedSessionTakenUpAtOnce(dir) {
  const folder = claudeSetup(dir, stays);
  const one = await startWith(folder);
  const project = await addProject(one, folder.work, 0);
  const made = [];
  for (const word of ["one", "two"]) {
    const tab = await newClaudeTab(one, folder, project);
    await say(one, tab.tab, word);
    made.push(tab);
  }
  const [reopened, deleted] = made;

  const after = starts(folder).length;
  let closed = Date.now();
  await app.command(one, "tabsClose", [reopened.tab]);
  await app.command(one, "sessionOpen", project.id, "claude", reopened.id);
  const again = await until("the session to start again", () => starts(folder)[after]);
  check(again.id === reopened.id && again.source === "resume", `${again.source} of ${again.id}`);
  check(again.at - closed >= 1900, `resumed ${again.at - closed} ms after the close, beside the old Claude`);

  closed = Date.now();
  await app.command(one, "tabsClose", [deleted.tab]);
  const [result] = await app.evaluate(one, `__dogear.backend.sessionsDelete(["${deleted.id}"])`);
  const took = Date.now() - closed;
  // The test build has no Recycle Bin: getting as far as that is past the refusals.
  check(/no Recycle Bin/.test(result.error ?? ""), `not deleted: ${result.error}`);
  check(took >= 1900, `deleted ${took} ms after the close, under the old Claude`);
  await quit(one);
}

/** What a Claude says as it leaves is not told to the page that loads meanwhile. */
async function reloadedWhileClaudeLeaves(dir) {
  const profiles = (claude) => [claudeProfile(claude, "claude", "Claude"), stayingProfile(claude, "stays")];
  const folder = claudeSetup(dir, profiles);
  const one = await startWith(folder);
  const project = await addProject(one, folder.work, 0);
  const leaves = await newClaudeTab(one, folder, project);
  await say(one, leaves.tab, "one");
  const holdsOn = await newClaudeTab(one, folder, project, "stays");
  const after = starts(folder).length;
  await one.page.send("Page.enable");
  // The next page notes every exit it is told of: its own first news soon replaces it.
  const watched = `
    let app;
    window.__exits = [];
    Object.defineProperty(window, "__dogear", {
      get: () => app,
      set: (value) => {
        app = value;
        app.state.subscribe((s) => window.__exits.push(...Object.values(s.statuses).filter((t) => t.state === "ended")));
      },
    });`;
  await one.page.send("Page.addScriptToEvaluateOnNewDocument", { source: watched });
  await one.page.send("Page.reload");
  await nextStart(folder, holdsOn.tab, after);
  await app.ready(one);
  await app.sees(one, /claude> /, 30_000);
  const told = await app.evaluate(one, "__exits.length");
  check(told === 0, "the new page was told that the Claude of the old one exited");
  await quit(one);
}

export default [
  ["close console: three restored Claude tabs, the application closed", byClosingTheApplication],
  ["close console: three restored Claude tabs, the tabs closed", byClosingTabs],
  ["close console: a second start while closing", startedAgainWhileLeaving],
  ["close console: a second start while the last save is asked about", onScreen(startedAgainWhileAsking)],
  ["close console: a closed session opened or deleted at once", closedSessionTakenUpAtOnce],
  ["close console: a page reload while Claude leaves", reloadedWhileClaudeLeaves],
];

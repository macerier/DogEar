import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as app from "../lib/app.mjs";
import { check, gone, until, win, onScreen } from "../lib/harness.mjs";

export function folders(dir, ...names) {
  return names.map((name) => {
    const path = join(dir, name);
    mkdirSync(path, { recursive: true });
    return path;
  });
}

/** A state folder whose terminals run `cmd`, which keeps no history of what the tests type. */
export function cmdState(dir) {
  const [state] = folders(dir, "state");
  writeFileSync(join(state, "settings.json"), JSON.stringify({ version: 1, shell: "cmd" }));
  return state;
}

/** Adds a project with `tabs` running terminals. */
export async function addProject(running, path, tabs) {
  let snapshot = await app.command(running, "projectAdd", path);
  const id = snapshot.activeProjectId;
  for (let i = 0; i < tabs; i++) snapshot = await app.command(running, "tabCreate", id, null);
  const added = snapshot.projects.find((p) => p.id === id);
  await app.running(running, added.tabs.map((t) => t.id));
  return added;
}

const stored = (state) => JSON.parse(readFileSync(join(state, "state.json"), "utf8"));
const shape = (snapshot) =>
  snapshot.projects.map((p) => [p.path, p.activeTabId, p.tabs.map((t) => t.id)]);

async function defaultShell(dir) {
  const [state, work] = folders(dir, "state", "project ăîșț with spaces");
  const one = await app.start(state);
  check((await app.ui(one)).snapshot.projects.length === 0, "not empty");
  await addProject(one, work, 1);
  await app.sees(one, /PS .*ăîșț/, 30_000);
  check(existsSync(join(state, "settings.json")), "settings.json was not created");
  await gone(await app.quit(one));
  check(stored(state).projects[0].tabs.length === 1, "tab not saved");
  return `window after ${one.shownAfter} ms`;
}

async function restart(dir) {
  const state = cmdState(dir);
  const [a, b] = folders(dir, "alpha", "beta");
  let one = await app.start(state);
  const alpha = await addProject(one, a, 2);
  await app.type(one, "set /a 6*7*1000");
  await app.sees(one, /42000/);
  await app.type(one, "echo %DOGEAR_TAB_ID% %TERM%");
  await app.sees(one, new RegExp(`${alpha.activeTabId} xterm-256color`));
  await app.type(one, "for /L %i in (1,1,4000) do @echo row-%i-end");
  await app.sees(one, /row-4000-end/, 60_000);
  await app.type(one, "ping -t 127.0.0.1");
  await app.sees(one, /127\.0\.0\.1: bytes/);
  await app.ctrlC(one);
  await app.type(one, "set /a 1000+234");
  await app.sees(one, /1234/);
  await addProject(one, b, 2);
  const before = (await app.ui(one)).snapshot;
  await gone(await app.quit(one));

  one = await app.start(state);
  const snapshot = (await app.ui(one)).snapshot;
  check(JSON.stringify(shape(snapshot)) === JSON.stringify(shape(before)), "projects or tabs differ");
  const beta = app.project(snapshot, "beta");
  check(snapshot.activeProjectId === beta.id, "active project differs");
  await app.running(one, beta.tabs.map((t) => t.id));
  const { runtime } = await app.ui(one);
  check(Object.keys(runtime).length === 2, "terminals of a hidden project started");
  check((await app.shells(one)).length === 2, "expected two shells");
  await app.command(one, "projectActivate", app.project(snapshot, "alpha").id);
  await app.running(one, alpha.tabs.map((t) => t.id));
  check((await app.shells(one)).length === 4, "expected four shells");
  await gone(await app.quit(one));
}

async function missingFolder(dir) {
  const state = cmdState(dir);
  const [a, b] = folders(dir, "kept", "removed");
  let one = await app.start(state);
  await addProject(one, b, 1);
  await addProject(one, a, 1);
  await gone(await app.quit(one));
  rmSync(b, { recursive: true });

  one = await app.start(state);
  const lost = app.project((await app.ui(one)).snapshot, "removed");
  await until("the project to be marked", async () =>
    app.project((await app.ui(one)).snapshot, "removed").missing);
  await app.command(one, "projectActivate", lost.id);
  check((await app.shells(one)).length === 1, "a terminal started in a missing folder");
  const error = await app.evaluate(
    one,
    `__dogear.backend.ptyStart({ tabId: ${JSON.stringify(lost.tabs[0].id)}, generation: 1 }, 80, 24, () => {}).then(() => "", String)`,
  );
  check(/working folder does not exist/.test(error), `unclear error: ${error}`);
  mkdirSync(b);
  await app.command(one, "projectActivate", lost.id);
  await app.running(one, [lost.tabs[0].id]);
  await gone(await app.quit(one));
}

async function corruptState(dir) {
  const state = cmdState(dir);
  writeFileSync(join(state, "state.json"), '{"version": 1, "projects": [');
  const one = await app.start(state);
  const { snapshot, notices } = await app.ui(one);
  check(snapshot.projects.length === 0, "not empty");
  check(notices.some((n) => n.code === "state_corrupt"), "no notice");
  const copy = readdirSync(state).find((n) => n.startsWith("state.corrupt-"));
  check(copy && readFileSync(join(state, copy), "utf8").endsWith("["), "no backup");
  await gone(await app.quit(one));
}

async function saveFailures(dir) {
  const state = cmdState(dir);
  const [a] = folders(dir, "alpha");
  // A folder where the file belongs can not be read.
  mkdirSync(join(state, "state.json"));
  let one = await app.start(state);
  const first = await app.ui(one);
  check(first.notices.some((n) => n.code === "state_saving_disabled" && n.persistent), "no persistent notice");
  await gone(await app.quit(one));
  rmSync(join(state, "state.json"), { recursive: true });

  one = await app.start(state);
  await app.command(one, "projectAdd", a);
  await until("the first save", () => existsSync(join(state, "state.json")));
  renameSync(join(state, "state.json"), join(state, "state.saved"));
  mkdirSync(join(state, "state.json", "in-the-way"), { recursive: true });
  await app.command(one, "projectAdd", dir);
  await until("the save failure notice", async () =>
    (await app.ui(one)).notices.some((n) => n.code === "state_save_failed"));
  rmSync(join(state, "state.json"), { recursive: true });
  await gone(await app.quit(one));
  check(stored(state).projects.length === 2, "not saved at exit");
}

async function windowPlacement(dir) {
  const state = cmdState(dir);
  const write = (window) =>
    writeFileSync(join(state, "state.json"), JSON.stringify({ version: 1, projects: [], window }));
  write({ x: -9000, y: -9000, width: 900, height: 600, maximized: false });
  let one = await app.start(state);
  check(one.window.x > -2000 && one.window.y > -2000, `off screen: ${one.window.x},${one.window.y}`);
  await gone(await app.quit(one));

  write({ x: 60, y: 70, width: 900, height: 600, maximized: true });
  one = await app.start(state);
  check(one.window.zoomed, "not maximised");
  await win("minimize", one.window.hwnd);
  await app.evaluate(one, "new Promise((r) => setTimeout(r, 800))");
  await gone(await app.quit(one));
  const saved = stored(state).window;
  check(
    saved.maximized && saved.x === 60 && saved.y === 70 && saved.width === 900 && saved.height === 600,
    `saved ${JSON.stringify(saved)}`,
  );
}

/** Maximising a running window must not replace the remembered normal size. */
async function maximiseRunning(dir) {
  const state = cmdState(dir);
  const normal = { x: 60, y: 70, width: 900, height: 600 };
  writeFileSync(
    join(state, "state.json"),
    JSON.stringify({ version: 1, projects: [], window: { ...normal, maximized: false } }),
  );
  const one = await app.start(state);
  const settle = () => app.evaluate(one, "new Promise((r) => setTimeout(r, 800))");
  const shown = async () => (await win("windows", one.pid)).find((w) => w.hwnd === one.window.hwnd);
  for (const [action, reached] of [
    ["maximize", (w) => w.zoomed],
    ["minimize", (w) => w.iconic],
    ["restore", (w) => w.zoomed && !w.iconic],
  ]) {
    await win(action, one.window.hwnd);
    await until(`the window to ${action}`, async () => reached(await shown()));
    await settle();
  }
  await gone(await app.quit(one));
  const saved = stored(state).window;
  check(
    saved.maximized && Object.entries(normal).every(([key, value]) => saved[key] === value),
    `saved ${JSON.stringify(saved)}`,
  );
}

export default [
  ["start with the default shell", defaultShell],
  ["type, output, Ctrl+C, restart", restart],
  ["missing folder", missingFolder],
  ["corrupt state", corruptState],
  ["save failures", saveFailures],
  ["window placement", onScreen(windowPlacement)],
  ["window bounds after maximise", onScreen(maximiseRunning)],
];

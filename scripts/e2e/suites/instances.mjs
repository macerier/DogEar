import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as app from "../lib/app.mjs";
import { check, dialogWindow, E2E_EXE, gone, launch, mainWindow, until, waitExit, win, onScreen } from "../lib/harness.mjs";
import { addProject, cmdState, folders } from "./basic.mjs";

async function secondInstance(dir) {
  const state = cmdState(dir);
  const [a] = folders(dir, "alpha");
  const [other] = folders(dir, "other-state");
  const one = await app.start(state);
  await addProject(one, a, 1);
  await win("minimize", one.window.hwnd);
  const second = launch(E2E_EXE, { stateDir: state.toUpperCase() });
  check((await waitExit(second)) === 0, `second instance exit code ${second.exitCode}`);
  await until("the first window to come back", async () => !(await mainWindow(one)).iconic);
  check((await app.shells(one)).length === 1, "the terminals changed");
  const elsewhere = launch(E2E_EXE, { stateDir: other });
  await mainWindow(elsewhere);
  check(one.exitCode === null && elsewhere.exitCode === null, "another folder is another instance");
  await win("close", (await mainWindow(elsewhere)).hwnd);
  await waitExit(elsewhere);
  await gone(await app.quit(one));
}

async function lockedFolder(dir) {
  const state = cmdState(dir);
  const script = join(dirname(fileURLToPath(import.meta.url)), "../lib/win.ps1");
  const holder = spawn("pwsh", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, "-Action", "lock", "-Arg", join(state, "instance.lock")]);
  try {
    await new Promise((done) => holder.stdout.once("data", done));
    const one = launch(E2E_EXE, { stateDir: state });
    const message = await dialogWindow(one);
    await win("close", message.hwnd);
    check((await waitExit(one)) === 2, `exit code ${one.exitCode}`);
    let written = true;
    try {
      readFileSync(join(state, "state.json"));
    } catch {
      written = false;
    }
    check(!written, "wrote a state it does not own");
  } finally {
    holder.stdin.end();
  }
}

/** Every file under `dir` with its content. */
const contents = (dir) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort()
    .map((path) => `${path.slice(dir.length)} ${readFileSync(path).toString("base64")}`);

async function oldState(dir) {
  const [appdata] = folders(dir, "appdata");
  const old = join(appdata, "Organisator");
  const now = join(appdata, "DogEar");
  const [a] = folders(dir, "alpha");
  mkdirSync(old);
  writeFileSync(join(old, "settings.json"), JSON.stringify({ version: 2, shell: "cmd" }));
  let one = await app.start(old);
  const project = await addProject(one, a, 2);
  await gone(await app.quit(one));
  const record = join("sessions", `${project.tabs[0].id}.json`);
  mkdirSync(join(old, "sessions"), { recursive: true });
  writeFileSync(join(old, record), "{}");
  writeFileSync(join(old, "hook", "left-behind"), "x");
  const before = contents(old);
  const tabs = project.tabs.map((t) => t.id).join();
  const shown = async () => (await app.ui(one)).snapshot.projects.flatMap((p) => p.tabs.map((t) => t.id)).join();

  one = await app.start(undefined, { appdata });
  check((await shown()) === tabs, "the tabs did not come over");
  for (const name of ["settings.json", record]) {
    check(readFileSync(join(now, name)).equals(readFileSync(join(old, name))), `${name} was not copied`);
  }
  check(!existsSync(join(now, "hook", "left-behind")), "more than the saved data was copied");
  await gone(await app.quit(one));
  check(contents(old).join() === before.join(), "the old folder was changed");

  // Once: what the old application saves later stays there.
  writeFileSync(join(old, "state.json"), JSON.stringify({ version: 1, projects: [] }));
  one = await app.start(undefined, { appdata });
  check((await shown()) === tabs, "the old state was copied again");
  await gone(await app.quit(one));
}

export default [
  ["the state saved under the old name is copied once", oldState],
  ["second instance", onScreen(secondInstance)],
  ["state folder locked", onScreen(lockedFolder)],
];

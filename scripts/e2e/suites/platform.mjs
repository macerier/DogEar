import { copyFileSync, readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import * as app from "../lib/app.mjs";
import {
  check, dialogWindow, E2E_EXE, freePort, gone, launch, mainWindow, RELEASE_EXE, root, sleep, until, waitExit, win, onScreen,
} from "../lib/harness.mjs";
import { addProject, cmdState, folders } from "./basic.mjs";

const conptyModules = async (one) =>
  (await win("modules", one.pid)).filter((m) => /\\conpty\.dll$/i.test(m)).map((m) => m.toLowerCase());

/** A valid `conpty.dll` in the current folder and on `PATH` must never be the one loaded. */
async function decoyDll(dir) {
  const state = cmdState(dir);
  const [a, decoy, bare] = folders(dir, "alpha", "decoy", "bare");
  copyFileSync(join(root, "src-tauri/vendor/conpty/conpty.dll"), join(decoy, "conpty.dll"));
  const options = { cwd: decoy, env: { PATH: `${decoy};${process.env.PATH}` } };

  let one = await app.start(state, options);
  await addProject(one, a, 1);
  const beside = await conptyModules(one);
  check(beside.length === 1 && beside[0] === join(dirname(E2E_EXE), "conpty.dll").toLowerCase(), `loaded ${beside}`);
  await gone(await app.quit(one));

  // Without the vendored copy beside the exe, the one of Windows is used.
  copyFileSync(E2E_EXE, join(bare, "dogear.exe"));
  one = await app.start(state, { ...options, exe: join(bare, "dogear.exe") });
  await app.running(one, [(await app.ui(one)).snapshot.projects[0].tabs[0].id]);
  await app.type(one, "set /a 40+2000");
  await app.sees(one, /2040/);
  const loaded = await conptyModules(one);
  check(loaded.length === 0, `loaded ${loaded}`);
  await gone(await app.quit(one));
}

async function dialogsAndLinks(dir) {
  const state = cmdState(dir);
  const one = await app.start(state);
  await app.evaluate(one, "window.__picked = __dogear.backend.pickFolder(); 0");
  const picker = await dialogWindow(one);
  await win("close", picker.hwnd);
  check((await app.evaluate(one, "window.__picked")) === null, "the picker did not return nothing");
  for (const url of ["file:///C:/Windows/notepad.exe", "javascript:alert(1)", "C:\\\\x.exe"]) {
    const error = await app.evaluate(one, `__dogear.backend.openUrl(${JSON.stringify(url)}).then(() => "", String)`);
    check(error, `opened ${url}`);
  }
  let note = "opener not tried (--opener)";
  if (process.argv.includes("--opener")) {
    // Opens one tab in the default browser.
    let hit = false;
    const server = createServer((_, response) => {
      hit = true;
      response.end("DogEar end-to-end test: this tab can be closed.");
    });
    const port = await freePort();
    server.listen(port, "127.0.0.1");
    await app.evaluate(one, `__dogear.backend.openUrl("http://127.0.0.1:${port}/")`);
    await until("the browser to ask for the page", () => hit);
    server.close();
    server.closeAllConnections();
    note = "the default browser asked for the page";
  }
  await gone(await app.quit(one));
  return note;
}

/** The ordinary release build: no debugging port whatever the environment says, no console. */
async function releaseBuild(dir) {
  const state = cmdState(dir);
  const port = await freePort();
  const started = Date.now();
  const one = launch(RELEASE_EXE, {
    stateDir: state,
    env: { WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}` },
  });
  const window = await mainWindow(one);
  const shown = Date.now() - started;
  await sleep(3000);
  const answered = await fetch(`http://127.0.0.1:${port}/json/version`).then(() => true, () => false);
  check(!answered, "the debugging port is open");
  const exe = readFileSync(RELEASE_EXE);
  check(exe.readUInt16LE(exe.readUInt32LE(0x3c) + 0x5c) === 2, "not a GUI subsystem exe");
  // The assets inside the exe are compressed; look at what went into it.
  const assets = join(root, "dist/assets");
  check(!readdirSync(assets).some((f) => readFileSync(join(assets, f), "utf8").includes("__dogear")), "e2e hook in dist");
  await win("close", window.hwnd);
  check((await waitExit(one)) === 0, `exit code ${one.exitCode}`);
  return `window after ${shown} ms`;
}

export default [
  ["decoy conpty.dll", onScreen(decoyDll)],
  ["native dialogs and URLs", onScreen(dialogsAndLinks)],
  ["release build", onScreen(releaseBuild)],
];

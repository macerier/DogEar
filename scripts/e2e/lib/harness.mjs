// Process handling shared by the end-to-end tests: one run at a time, a time limit, a memory
// guard on what was started, and cleanup by recorded process id only.
import { execFile, execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { waitGone } from "./gone.mjs";

// Started from a terminal of DogEar or from Claude Code, a test must not pass on whose tab or
// session that was: a hook under test would write into the user's own state.
for (const name of Object.keys(process.env)) {
  if (/^(DOGEAR_(?!E2E_)|CLAUDE)/i.test(name)) delete process.env[name];
}

export const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
export const E2E_EXE = join(root, "src-tauri/target/e2e/release/dogear.exe");
export const RELEASE_EXE = join(root, "src-tauri/target/release/dogear.exe");

const RUN_LIMIT_MS = 4 * 60_000;
const TREE_LIMIT_MB = Number(process.env.DOGEAR_E2E_TREE_MB) || 1500;
const FREE_MIN_MB = 4096;
const WIN = join(dirname(fileURLToPath(import.meta.url)), "win.ps1");
const LOCK = join(tmpdir(), "dogear-e2e.lock");

const psArgs = (action, id, arg) => [
  ...["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", WIN],
  ...["-Action", action, "-Id", String(id), "-Arg", arg],
];
// PowerShell unrolls a list of one and drops an empty one.
const LISTS = new Set(["tree", "alive", "kill", "windows", "modules"]);
const parse = (action, text) => {
  const value = JSON.parse(text.trim() || "null");
  return LISTS.has(action) ? [value ?? []].flat() : value;
};

export function win(action, id = 0, arg = "") {
  return new Promise((done, fail) =>
    execFile("pwsh", psArgs(action, id, arg), { maxBuffer: 1 << 22 }, (error, out, err) =>
      error ? fail(new Error(`win.ps1 ${action}: ${err.slice(0, 500)}`)) : done(parse(action, out)),
    ),
  );
}

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

export async function until(what, probe, timeout = 20_000, every = 150) {
  const deadline = Date.now() + timeout;
  let last;
  for (;;) {
    try {
      const value = await probe();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}${last ? `: ${last.message}` : ""}`);
    await sleep(every);
  }
}

export function check(condition, message) {
  if (!condition) throw new Error(message);
}

export function freePort() {
  return new Promise((done) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
}

/** Every process this run started or saw below one it started, as `pid:created`. */
const seen = new Set();
const roots = new Set();

/**
 * By PID, between which moments (as FILETIME) a process this run holds to be its own was created.
 * A PID is used again once its process has gone, and whoever has it then is someone else's.
 */
const born = new Map();
const filetime = (ms) => (BigInt(ms) + 11_644_473_600_000n) * 10_000n;

/** A process that one of ours started by itself, with its time of creation, to be asked for too. */
export function adopt(parent, pid, created) {
  check(BigInt(created) >= born.get(parent)[0], `process ${pid} is older than the one said to have started it`);
  born.set(pid, [BigInt(created) - 10_000n, BigInt(created) + 10_000n]);
}

export async function tree(pid) {
  check(born.has(pid), `process ${pid} was not started by this run`);
  const list = await win("tree", pid, born.get(pid).join(","));
  for (const p of list) seen.add(`${p.pid}:${p.created}`);
  return list;
}

export const alive = (processes) =>
  win("alive", 0, processes.map((p) => `${p.pid}:${p.created}`).join(","));

export async function gone(processes, timeout = 15_000) {
  const took = await waitGone(() => alive(processes), timeout, { sleep });
  if (took > timeout) console.log(`  WebView2 took ${Math.round(took / 1000)} s to end`);
}

export function launch(exe, { stateDir, appdata, args = [], env = {}, cwd = tmpdir() }) {
  // The one start without --state-dir: the default folder under an %APPDATA% of the test's own.
  // Only the test build keeps such a start away from the user's profile.
  check(stateDir || (appdata && exe === E2E_EXE), "tests never run the application on the user's own data");
  const folder = stateDir ? ["--state-dir", stateDir] : [];
  // Without it the application would read the user's own Claude folder.
  const claude = args.includes("--claude-dir") ? [] : ["--claude-dir", `${stateDir ?? appdata}-claude`];
  // Nor the user's own Windows Terminal: by default a file that does not exist.
  const wt = args.includes("--wt-settings") ? [] : ["--wt-settings", `${stateDir ?? appdata}-wt.json`];
  const before = Date.now();
  const child = spawn(exe, [...folder, ...claude, ...wt, ...args], {
    cwd,
    env: { ...process.env, ...env, ...(appdata && { APPDATA: appdata }) },
    stdio: "ignore",
  });
  // The process was made within the call. The system's time of creation may lag by a clock tick.
  born.set(child.pid, [filetime(before - 100), filetime(Date.now() + 20)]);
  const app = { pid: child.pid, child, exitCode: null };
  app.exited = new Promise((done) =>
    child.on("exit", (code) => {
      app.exitCode = code ?? -1;
      done(app.exitCode);
    }),
  );
  roots.add(app);
  return app;
}

export async function waitExit(app, timeout = 20_000) {
  await until("the application to exit", () => app.exitCode !== null, timeout);
  return app.exitCode;
}

/** With the number of sessions that wait, when some do. */
export const MAIN_TITLE = /^(\(\d+\) )?DogEar$/;

export async function mainWindow(app, timeout = 15_000) {
  return until(
    "the main window",
    async () => (await win("windows", app.pid)).find((w) => MAIN_TITLE.test(w.title) && w.visible && w.cls !== "#32770"),
    timeout,
    100,
  );
}

export const dialogWindow = (app, timeout = 15_000) =>
  until("a native dialog", async () => (await win("windows", app.pid)).find((w) => w.cls === "#32770" && w.visible), timeout);

/** PowerShell now and then fails for a reason of its own: the clean-up asks again, and never throws. */
async function insist(action) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await action();
    } catch (error) {
      console.log(`  clean-up, attempt ${attempt}: ${String(error.message).slice(0, 200)}`);
      await sleep(500);
    }
  }
}

async function cleanup() {
  for (const app of roots) if (app.exitCode === null) await tree(app.pid).catch(() => {});
  return (seen.size && (await insist(() => win("kill", 0, [...seen].join(","))))) || [];
}

function takeLock() {
  try {
    writeFileSync(LOCK, String(process.pid), { flag: "wx" });
  } catch {
    const owner = Number(readFileSync(LOCK, "utf8"));
    let running = true;
    try {
      process.kill(owner, 0);
    } catch {
      running = false;
    }
    check(!running, `another end-to-end run (pid ${owner}) holds ${LOCK}`);
    unlinkSync(LOCK);
    writeFileSync(LOCK, String(process.pid), { flag: "wx" });
  }
}

/** For tests about the window itself: its place, size, focus, dialogs. It is shown as usual. */
export const onScreen = (test) => Object.assign(test, { onScreen: true });

/** Runs the named tests one after another and prints one line for each. */
export async function run(tests) {
  takeLock();
  const work = mkdtempSync(join(tmpdir(), "dogear-e2e-"));
  let monitor;
  let abort;
  const aborted = new Promise((_, fail) => (abort = fail));
  aborted.catch(() => {});
  const limit = setTimeout(() => abort(new Error("the run exceeded 4 minutes")), RUN_LIMIT_MS);
  let failed = 0;
  let peak = 0;
  try {
    const free = await win("freemem");
    check(free >= FREE_MIN_MB, `only ${free} MB of RAM free`);
    let busy = false;
    monitor = setInterval(async () => {
      if (busy) return;
      busy = true;
      for (const app of roots) {
        if (app.exitCode !== null) continue;
        const mb = (await tree(app.pid).catch(() => [])).reduce((sum, p) => sum + p.memory, 0) / 1e6;
        peak = Math.max(peak, mb);
        if (mb > TREE_LIMIT_MB) abort(new Error(`the started processes use ${Math.round(mb)} MB`));
      }
      busy = false;
    }, 3000);
    for (const [name, test] of tests) {
      const dir = join(work, String(failed + Math.random()).replace(".", "-"));
      mkdirSync(dir);
      const start = Date.now();
      // The other tests keep the window out of the way of whoever is at the machine.
      process.env.DOGEAR_E2E_BACKGROUND = test.onScreen ? "0" : "1";
      try {
        const note = await Promise.race([test(dir), aborted]);
        console.log(`PASS ${name} (${((Date.now() - start) / 1000).toFixed(1)}s)${note ? ` - ${note}` : ""}`);
      } catch (error) {
        failed += 1;
        console.log(`FAIL ${name}: ${String(error.message).slice(0, 600)}`);
        if (/exceeded|MB$/.test(error.message)) break;
      }
      const left = await cleanup();
      if (left.length) console.log(`  stopped left-overs: ${left.map((p) => p.name).join(", ")}`);
    }
  } finally {
    clearTimeout(limit);
    clearInterval(monitor);
    const left = await cleanup();
    const remaining = seen.size ? await insist(() => win("alive", 0, [...seen].join(","))) : [];
    console.log(`peak private memory of a started tree: ${Math.round(peak)} MB; left running: ${remaining?.length ?? "unknown"}; stopped at the end: ${left.length}`);
    for (let i = 0; i < 20; i++) {
      try {
        rmSync(work, { recursive: true, force: true });
        break;
      } catch {
        await sleep(250);
      }
    }
    unlinkSync(LOCK);
  }
  process.exit(failed ? 1 : 0);
}

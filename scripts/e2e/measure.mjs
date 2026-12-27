// Memory, start-up and large-output measurements of the real application.
// Build first: `npm run app` and `npm run app:e2e`.
//   node scripts/e2e/measure.mjs all [--out=DIR]          every scenario, one after the other
//   node scripts/e2e/measure.mjs NAME [--out=DIR]         one scenario (see SCENARIOS)
// Each scenario is its own process (lock, time limit and memory guard of the harness) and writes
// DIR/NAME.json. Memory is the private working set of the application and its WebView2 processes;
// shells and console hosts are reported apart. Nothing is collected or trimmed by force.
import { execFile, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import * as app from "./lib/app.mjs";
import {
  check, E2E_EXE, gone, launch, mainWindow, RELEASE_EXE, run, sleep, until, waitExit, win,
} from "./lib/harness.mjs";
import { folders } from "./suites/basic.mjs";

const SPLIT = [4, 2, 2];

const mem = (lines, window, more = {}) => ({ kind: "memory", lines, window, shell: "cmd", ...more });
const SCENARIOS = {
  "5000-normal-1": mem(5000, "normal"),
  "5000-normal-2": mem(5000, "normal"),
  "5000-normal-3": mem(5000, "normal"),
  "5000-max-1": mem(5000, "max"),
  "5000-max-2": mem(5000, "max"),
  "5000-max-3": mem(5000, "max"),
  "2000-normal-1": mem(2000, "normal"),
  "2000-max-1": mem(2000, "max"),
  "10000-normal-1": mem(10000, "normal"),
  "10000-max-1": mem(10000, "max"),
  "pwsh-idle": mem(5000, "normal", { shell: "pwsh", idleOnly: true }),
  "minimised": mem(5000, "normal", { minimised: true }),
  "big-output": { kind: "big" },
  "start-cmd-1": { kind: "start", shell: "cmd", split: [1] },
  "start-cmd-8": { kind: "start", shell: "cmd", split: SPLIT },
  "start-pwsh-1": { kind: "start", shell: "pwsh", split: [1] },
  "start-pwsh-8": { kind: "start", shell: "pwsh", split: SPLIT },
};

const pwsh = (script) =>
  new Promise((done, fail) =>
    execFile("pwsh", ["-NoProfile", "-NonInteractive", "-Command", script], { maxBuffer: 1 << 22 }, (error, out, err) =>
      error ? fail(new Error(err.slice(0, 500))) : done(JSON.parse(out.trim() || "null")),
    ),
  );

const load = () =>
  pwsh(`$c = (Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor -Filter "Name='_Total'").PercentProcessorTime
    $f = [long]((Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory / 1024)
    @{ cpu = [int]$c; freeMb = $f } | ConvertTo-Json -Compress`);

// --- memory ------------------------------------------------------------------------------------

/** One reading of the tree below `pid`, per process kind, in MB (10^6 bytes). */
async function reading(pid) {
  const list = await win("tree", pid);
  const ids = list.map((p) => p.pid).join(",");
  const rows = [
    await pwsh(`$ids = @(${ids})
      $cmd = @{}; Get-CimInstance Win32_Process -Property ProcessId, CommandLine | Where-Object { $ids -contains $_.ProcessId } | ForEach-Object { $cmd[[int]$_.ProcessId] = $_.CommandLine }
      $r = @(Get-CimInstance Win32_PerfRawData_PerfProc_Process -Property IDProcess, WorkingSetPrivate, PrivateBytes | Where-Object { $ids -contains $_.IDProcess } | ForEach-Object {
        $t = if ($cmd[[int]$_.IDProcess] -match '--type=([a-z-]+)') { $Matches[1] } else { '' }
        @{ pid = [int]$_.IDProcess; type = $t; ws = [long]$_.WorkingSetPrivate; bytes = [long]$_.PrivateBytes } })
      ConvertTo-Json -InputObject $r -Compress`),
  ].flat();
  const sum = { ws: 0, bytes: 0, shellsWs: 0, processes: {} };
  for (const row of rows) {
    const name = list.find((p) => p.pid === row.pid).name.toLowerCase();
    const webview = name === "msedgewebview2.exe";
    if (!webview && name !== "dogear.exe") {
      sum.shellsWs += row.ws / 1e6;
      continue;
    }
    const kind = webview ? (row.type || "browser").replace("-process", "") : "exe";
    const into = (sum.processes[kind] ??= { ws: 0, bytes: 0 });
    into.ws += row.ws / 1e6;
    into.bytes += row.bytes / 1e6;
    sum.ws += row.ws / 1e6;
    sum.bytes += row.bytes / 1e6;
  }
  return sum;
}

/** The reading with the median total of three. */
async function sample(one) {
  const three = [];
  for (let i = 0; i < 3; i++) three.push(await reading(one.pid));
  return three.sort((a, b) => a.ws - b.ws)[1];
}

/** A coloured file of `lines` lines of 100 visible characters, the last one being `mark`. */
function fillFile(path, mark, { lines, bytes }) {
  const colour = [(n) => `3${1 + (n % 7)}`, (n) => `38;5;${16 + (n % 216)}`, (n) => `38;2;${n % 256};${(n * 7) % 256};180`];
  const out = [];
  let written = 0;
  for (let i = 1; lines ? i < lines : written < bytes; i++) {
    let text = `${String(i).padStart(7, "0")} `;
    for (let part = 0; part < 8; part++) text += `\x1b[${colour[(i + part) % 3](i * 13 + part * 29)}m${"abcdefghij k".slice(0, 11)} `;
    text = `${text.slice(0, -1)}\x1b[0m \x1b[1mzz\x1b[0m\r\n`;
    written += text.length;
    out.push(text);
  }
  out.push(`${mark}\r\n`);
  writeFileSync(path, out.join(""));
  return { lines: out.length, bytes: written };
}

const ELEMENTS = `[...document.querySelectorAll(".host > div.terminal")]`;

const terminals = (one) =>
  app.evaluate(
    one,
    `${ELEMENTS}.map((e) => { const t = e.__terminal; return { cols: t.cols, rows: t.rows, length: t.buffer.active.length, opened: !!e.querySelector(".xterm-screen") }; })`,
  );

/** How many terminals have `pattern` in their last `last` lines. */
const showing = (one, pattern, last = 80) =>
  app.evaluate(
    one,
    `${ELEMENTS}.filter((e) => { const b = e.__terminal.buffer.active;
      for (let i = Math.max(0, b.length - ${last}); i < b.length; i++) if (${pattern}.test(b.getLine(i).translateToString(true))) return true;
      return false; }).length`,
  );

const allShow = (one, count, pattern, timeout = 90_000) =>
  until(`${count} terminals showing ${pattern}`, async () => (await showing(one, pattern)) === count, timeout, 250);

async function setUp(dir, { shell, lines, split, window, profile }) {
  const [state] = folders(dir, "state");
  const settings = { version: 1, shell, scrollback: lines, webglLimit: 8 };
  if (profile) settings.profiles = [profile];
  writeFileSync(join(state, "settings.json"), JSON.stringify(settings));
  const one = await app.start(state);
  if (window === "max") {
    await win("maximize", one.window.hwnd);
    await sleep(1000);
  }
  const projects = [];
  for (const [index, tabs] of split.entries()) {
    const [path] = folders(dir, `p${index + 1}`);
    let snapshot = await app.command(one, "projectAdd", path);
    const id = snapshot.activeProjectId;
    for (let i = 0; i < tabs; i++) {
      snapshot = await app.command(one, "tabCreate", id, profile?.id ?? null);
      await sleep(150);
    }
    const project = snapshot.projects.find((p) => p.id === id);
    await app.running(one, project.tabs.map((t) => t.id));
    projects.push(project);
  }
  return { one, state, projects };
}

async function close(one) {
  const problems = one.page.problems.slice(0, 3);
  await gone(await app.quit(one));
  return problems;
}

async function memory(dir, config, result) {
  const { one, projects } = await setUp(dir, { ...config, split: SPLIT });
  const count = SPLIT.reduce((a, b) => a + b);
  await allShow(one, count, config.shell === "cmd" ? />/ : /PS .*>/, 60_000);
  await sleep(config.idleOnly ? 15_000 : 5000);
  const w = (await win("windows", one.pid)).find((x) => x.hwnd === one.window.hwnd);
  result.window = { width: w.width, height: w.height, maximized: w.zoomed, dpr: await app.evaluate(one, "devicePixelRatio") };
  const states = (result.states = {});
  states.idle = await sample(one);
  result.webglCanvases = await app.evaluate(one, `document.querySelectorAll(".host canvas").length`);

  if (!config.idleOnly) {
    const file = join(dir, "fill.txt");
    result.fill = fillFile(file, "ENDMARK-FILL", { lines: Math.round(config.lines * 1.1) });
    if (config.minimised) {
      await win("minimize", one.window.hwnd);
      await sleep(1500);
      states.minimisedIdle = await sample(one);
      result.minimised = (await win("windows", one.pid)).find((x) => x.hwnd === one.window.hwnd).iconic;
      check(result.minimised, "the window was not minimised");
      result.visibility = await app.evaluate(one, "document.visibilityState");
    }
    const started = Date.now();
    await app.evaluate(one, `${ELEMENTS}.forEach((e) => e.__terminal.input(${JSON.stringify(`type "${file}"\r`)}))`);
    await allShow(one, count, /ENDMARK-FILL/, 120_000);
    result.fillSeconds = (Date.now() - started) / 1000;
    const filled = Date.now();
    await sleep(8000);
    states.full8 = await sample(one);
    await sleep(filled + 60_000 - Date.now());
    states.full60 = await sample(one);
    if (config.minimised) {
      await win("restore", one.window.hwnd);
      await sleep(5000);
      states.restored = await sample(one);
    }
    for (let round = 0; round < 2; round++) {
      for (const project of projects) {
        await app.command(one, "projectActivate", project.id);
        for (const tab of project.tabs) {
          await app.command(one, "tabActivate", tab.id);
          await sleep(400);
        }
      }
    }
    await sleep(8000);
    states.cycled = await sample(one);
  }
  result.terminals = await terminals(one);
  const full = result.terminals.filter((t) => t.length >= config.lines + t.rows).length;
  check(config.idleOnly || full === count, `only ${full} of ${count} terminals are full`);
  check(result.terminals.every((t) => t.opened), "a terminal was never drawn");
  result.problems = await close(one);
  const totals = Object.entries(states).map(([name, s]) => `${name} ${Math.round(s.ws)}/${Math.round(s.bytes)}`);
  const sizes = [...new Set(result.terminals.map((t) => `${t.cols}x${t.rows}`))];
  return `${totals.join(", ")} (WS/bytes MB); ${sizes.join(" ")}; fill ${result.fillSeconds ?? "-"}s`;
}

// --- large output ------------------------------------------------------------------------------

/** In the page: frame gaps, long tasks and the time from a `~` key press to its echo. */
const PROBE = `(() => {
  const terminal = ${ELEMENTS}[0].__terminal;
  const p = (window.__probe = { gap: 0, last: performance.now(), long: 0, key: 0, echoes: [], frames: 0 });
  const frame = () => { const now = performance.now(); p.gap = Math.max(p.gap, now - p.last); p.last = now; p.frames++; requestAnimationFrame(frame); };
  requestAnimationFrame(frame);
  new PerformanceObserver((l) => l.getEntries().forEach((e) => (p.long = Math.max(p.long, e.duration)))).observe({ type: "longtask" });
  addEventListener("keydown", (e) => { if (e.key === "~") p.key = performance.now(); }, true);
  const write = terminal.write.bind(terminal);
  terminal.write = (data, done) => {
    const echo = p.key && typeof data !== "string" && data.includes(126);
    const key = p.key;
    if (echo) p.key = 0;
    write(data, () => { done?.(); if (echo) { const parsed = performance.now() - key; requestAnimationFrame(() => p.echoes.push({ parsed, frame: performance.now() - key })); } });
  };
})()`;

async function keys(one, count, every, more = () => true) {
  await app.evaluate(one, "__dogear.focusTerminal(); __probe.echoes = []; __probe.key = 0");
  let sent = 0;
  while (sent < count && (await more())) {
    await app.press(one, "~", "Backquote", 192, { modifiers: 8, text: "~" });
    sent += 1;
    await sleep(every);
  }
  await sleep(1000);
  const echoes = await app.evaluate(one, "__probe.echoes");
  const stats = (field) => {
    const v = echoes.map((e) => e[field]).sort((a, b) => a - b);
    return v.length ? { median: Math.round(v[v.length >> 1]), max: Math.round(v.at(-1)) } : null;
  };
  await app.press(one, "Escape", "Escape", 27, { text: "\x1b" });
  return { sent, echoed: echoes.length, parsedMs: stats("parsed"), frameMs: stats("frame") };
}

const resetProbe = (one) => app.evaluate(one, "__probe.gap = 0; __probe.long = 0; __probe.frames = 0; __probe.last = performance.now()");
const readProbe = (one) =>
  app.evaluate(one, `({ rafGapMs: Math.round(__probe.gap), longTaskMs: Math.round(__probe.long), frames: __probe.frames, visibility: document.visibilityState })`);

async function big(dir, config, result) {
  const { one } = await setUp(dir, { shell: "cmd", lines: 5000, split: [1], window: "normal" });
  await allShow(one, 1, />/);
  const file = join(dir, "big.txt");
  result.file = fillFile(file, "ENDMARK-BIG", { bytes: 5e6 });
  await app.evaluate(one, PROBE);
  await sleep(3000);
  result.idle = await sample(one);
  result.baseline = await keys(one, 10, 200);
  await resetProbe(one);
  await sleep(3000);
  result.probeIdle = await readProbe(one);

  // The plain `type`: duration and freezes. The shell does not read keys meanwhile.
  await resetProbe(one);
  let started = Date.now();
  await app.type(one, `type "${file}"`);
  await until("the end of the file", async () => (await showing(one, /ENDMARK-BIG/)) === 1, 90_000, 50);
  result.typeSeconds = (Date.now() - started) / 1000;
  result.typeProbe = await readProbe(one);

  // The same file written in the background, so that the shell keeps echoing keys.
  await app.type(one, "cls");
  await sleep(1500);
  await resetProbe(one);
  started = Date.now();
  await app.type(one, `start /b cmd /c type "${file}"`);
  await sleep(100);
  result.during = await keys(one, 100, 100, async () => (await showing(one, /ENDMARK-BIG/)) === 0);
  await until("the end of the file", async () => (await showing(one, /ENDMARK-BIG/)) === 1, 90_000, 100);
  result.backgroundSeconds = (Date.now() - started) / 1000;
  result.duringProbe = await readProbe(one);
  result.after = await keys(one, 10, 200);
  await sleep(60_000);
  result.after60 = await sample(one);
  result.problems = await close(one);
  return `type ${result.typeSeconds}s, gap ${result.typeProbe.rafGapMs} ms, echo during ${JSON.stringify(result.during)}, after ${JSON.stringify(result.after)}, WS ${Math.round(result.after60.ws)}`;
}

// --- start-up ----------------------------------------------------------------------------------

// Waits for a process id on stdin, then reports, in ms since that process started, when its window
// became visible and when each file named on the command line appeared.
const WATCHER = `
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices; using System.Text;
public static class W {
  delegate bool P(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(P f, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  public static bool Shown(uint wanted) {
    bool found = false;
    EnumWindows((h, l) => { uint pid; GetWindowThreadProcessId(h, out pid);
      if (pid != wanted || !IsWindowVisible(h)) return true;
      var t = new StringBuilder(64); GetWindowText(h, t, 64); if (t.ToString() == "DogEar") found = true; return !found; }, IntPtr.Zero);
    return found;
  }
}
'@
$files = $env:MEASURE_FILES | ConvertFrom-Json
'ready'; [Console]::Out.Flush()
$id = [int][Console]::In.ReadLine()
$start = (Get-Process -Id $id).StartTime
$seen = @{}; $window = $null; $first = $null
while (((Get-Date) - $start).TotalSeconds -lt 30) {
  $now = ((Get-Date) - $start).TotalMilliseconds
  if ($null -eq $window -and [W]::Shown($id)) { $window = $now }
  foreach ($f in $files) { if (-not $seen.ContainsKey($f) -and [IO.File]::Exists($f)) { $seen[$f] = $now; if ($null -eq $first) { $first = $now } } }
  if ($null -ne $window -and $null -ne $first -and ($now - $first) -gt 6000) { break }
  Start-Sleep -Milliseconds 5
}
@{ window = $window; ready = @($files | ForEach-Object { $seen[$_] }) } | ConvertTo-Json -Compress`;

async function watcher(files) {
  const child = spawn("pwsh", ["-NoProfile", "-NonInteractive", "-Command", WATCHER], {
    env: { ...process.env, MEASURE_FILES: JSON.stringify(files) },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  check((await lines.next()).value === "ready", "the watcher did not start");
  return async (pid) => {
    child.stdin.end(`${pid}\n`);
    return JSON.parse((await lines.next()).value);
  };
}

/** Warm starts of the release build. A tab is ready when its shell has run its start command. */
async function startUp(dir, config, result) {
  // The command of the profile is run by the shell as it starts, just before its first prompt.
  const command = config.shell === "cmd" ? "cd .>%DOGEAR_TAB_ID%.ready" : "$null > ($env:DOGEAR_TAB_ID + '.ready')";
  const profile = { id: "mark", name: "Mark", command, kind: "command" };
  const { one, state, projects } = await setUp(dir, { shell: config.shell, lines: 5000, split: config.split, window: "normal", profile });
  const tabs = projects.flatMap((p, i) => p.tabs.map((t) => ({ id: t.id, path: join(dir, `p${i + 1}`, `${t.id}.ready`) })));
  await until("every start command", () => tabs.every((t) => existsSync(t.path)), 30_000);
  // Left active: the first project and its first tab.
  await app.command(one, "projectActivate", projects[0].id);
  await app.command(one, "tabActivate", projects[0].tabs[0].id);
  await close(one);

  result.runs = [];
  for (let i = 0; i < 6; i++) {
    for (const t of tabs) rmSync(t.path, { force: true });
    const watch = await watcher(tabs.map((t) => t.path));
    const release = launch(RELEASE_EXE, { stateDir: state });
    const seen = await watch(release.pid);
    const window = await mainWindow(release);
    const before = await win("tree", release.pid);
    await win("close", window.hwnd);
    await waitExit(release);
    await gone(before);
    const ready = seen.ready.filter((v) => v !== null);
    check(seen.window !== null && seen.ready[0] !== null, `window ${seen.window}, first tab ${seen.ready[0]}`);
    // The first launch warms the caches and is not counted.
    if (i) result.runs.push({ window: Math.round(seen.window), prompt: Math.round(seen.ready[0]), tabsStarted: ready.length, lastStarted: Math.round(Math.max(...ready)) });
  }
  const range = (field) => `${Math.min(...result.runs.map((r) => r[field]))}-${Math.max(...result.runs.map((r) => r[field]))}`;
  return `window ${range("window")} ms, prompt ${range("prompt")} ms, tabs started ${range("tabsStarted")} (last ${range("lastStarted")} ms)`;
}

// -----------------------------------------------------------------------------------------------

const [name, ...flags] = process.argv.slice(2);
const out = flags.find((f) => f.startsWith("--out="))?.slice(6) ?? join(tmpdir(), "dogear-measure");
mkdirSync(out, { recursive: true });
check(name === "all" || SCENARIOS[name], `scenario: all, ${Object.keys(SCENARIOS).join(", ")}`);
for (const exe of [E2E_EXE, RELEASE_EXE]) check(existsSync(exe), `missing ${exe}`);

if (name === "all") {
  let failed = false;
  for (const each of Object.keys(SCENARIOS)) {
    const args = [fileURLToPath(import.meta.url), each, `--out=${out}`];
    failed = spawnSync(process.execPath, args, { stdio: "inherit" }).status !== 0 || failed;
  }
  console.log(`results in ${out}: ${readdirSync(out).length} files`);
  process.exit(failed ? 1 : 0);
}
const config = SCENARIOS[name];
const test = async (dir) => {
  const result = { name, config, time: new Date().toISOString(), loadBefore: await load() };
  const action = { memory, big, start: startUp }[config.kind];
  try {
    return await action(dir, config, result);
  } catch (error) {
    result.error = String(error.message);
    throw error;
  } finally {
    result.loadAfter = await load();
    writeFileSync(join(out, `${name}.json`), JSON.stringify(result, null, 1));
  }
};
await run([[name, test]]);

// The bundled ConPTY against the one of Windows, same measurements. Build first: `npm run app:e2e`.
//   node scripts/e2e/conpty-compare.mjs <bundled|windows> <results.jsonl> [part of a test name ...]
// One invocation is one repetition of one variant, under the usual lock and limits.
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import * as app from "./lib/app.mjs";
import { alive, check, E2E_EXE, run, sleep, tree, until, win } from "./lib/harness.mjs";
import { compareLines, node, resizeWindow } from "./lib/terminal.mjs";
import { addProject, folders } from "./suites/basic.mjs";

const [variant, results, ...wanted] = process.argv.slice(2);
check(["bundled", "windows"].includes(variant) && results, "usage: conpty-compare.mjs <bundled|windows> <results.jsonl>");
const report = (measure, value) =>
  appendFileSync(resolve(results), JSON.stringify({ variant, measure, ...value }) + "\n");

// Nothing typed by a test belongs in the user's history, and no ghost text from it on screen.
const PSREADLINE = "Set-PSReadLineOption -HistorySaveStyle SaveNothing -PredictionSource None";

async function open(dir, shell = "cmd") {
  const [state, work] = folders(dir, "state", "work");
  const profile = { id: "shell", name: "Shell", kind: "command" };
  if (shell === "pwsh") profile.command = PSREADLINE;
  writeFileSync(join(state, "settings.json"), JSON.stringify({ version: 1, shell, profiles: [profile] }));
  let exe = E2E_EXE;
  if (variant === "windows") {
    const [bare] = folders(dir, "bare");
    exe = join(bare, "dogear.exe");
    copyFileSync(E2E_EXE, exe);
  }
  const one = await app.start(state, { exe });
  await addProject(one, work, 1);
  const dlls = (await win("modules", one.pid)).filter((m) => /\\conpty\.dll$/i.test(m));
  check(dlls.length === (variant === "bundled" ? 1 : 0), `wrong ConPTY: ${dlls}`);
  return one;
}

const SHRINK = [720, 420];
const GROW = [1500, 950];
const window = async (one) => (await win("windows", one.pid)).find((w) => w.hwnd === one.window.hwnd);
const settle = () => sleep(1000);

async function resizeAtRest(dir) {
  const one = await open(dir);
  const { width, height } = await window(one);
  for (const [name, width_] of [["short", 0], ["long", 100]]) {
    await app.type(one, `cls && ${node("lines.mjs", 200, 0, 0, width_)}`);
    await app.sees(one, /END-OF-LINES/);
    await settle();
    const step = async (action, size) => {
      await win("sizes", one.window.hwnd, size.join("x"));
      await settle();
      const lines = await app.logicalLines(one);
      report(`rest ${name} ${action}`, compareLines(lines, 200, { width: width_ }));
    };
    report(`rest ${name} before`, compareLines(await app.logicalLines(one), 200, { width: width_ }));
    await step("shrink", SHRINK);
    await step("grow", GROW);
    await step("back", [width, height]);
  }
}

async function resizeDuringOutput(dir) {
  const one = await open(dir);
  for (const [name, width] of [["short", 0], ["long", 100]]) {
    await app.type(one, `cls && ${node("lines.mjs", 1500, 4, 20, width)}`);
    await app.sees(one, /L00050 row/);
    await resizeWindow(one, [SHRINK, GROW, [760, 450], [1300, 500], [800, 800]]);
    const running = !/END-OF-LINES/.test(await app.screen(one));
    await app.sees(one, /END-OF-LINES/, 60_000);
    await settle();
    report(`during ${name}`, { ...compareLines(await app.logicalLines(one), 1500, { width }), running });
  }
}

async function psReadLine(dir) {
  const one = await open(dir, "pwsh");
  const prompt = /PS [^\n]*>\s*$/;
  await app.sees(one, prompt, 40_000);
  const { width, height } = await window(one);
  const insert = async (text) => {
    await one.page.send("Input.insertText", { text });
    await sleep(500);
  };
  let failed = 0;
  let repeats = 0;
  for (let round = 0; round < 3; round++) {
    await app.type(one, "cls");
    await sleep(700);
    await app.evaluate(one, "__dogear.focusTerminal(); new Promise((r) => setTimeout(r, 50))");
    const parts = ["a", "b", "c"].map((letter) => letter.repeat(90));
    await insert(`$t = '${parts[0]}`);
    await win("sizes", one.window.hwnd, SHRINK.join("x"));
    await insert(parts[1]);
    await win("sizes", one.window.hwnd, GROW.join("x"));
    await insert(parts[2]);
    await win("sizes", one.window.hwnd, `${width}x${height}`);
    await insert(`'; "LEN$($t.Length)R${round}"`);
    // How the command line looks before it is run.
    const shown = (await app.logicalLines(one)).join("\n");
    repeats += shown.split("$t = '").length - 2;
    await app.press(one, "Enter", "Enter", 13, { text: "\r" });
    await app.sees(one, new RegExp(`LEN270R${round}\\s*\\n`), 8000).catch(async () => {
      failed += 1;
      console.log(JSON.stringify((await app.logicalLines(one)).filter(Boolean).slice(-8)));
    });
  }
  const text = await app.screen(one);
  report("psreadline", { failed, extraPrompts: repeats, exception: /Oops|PSReadLine:|Exception/.test(text) });
}

async function widths(dir) {
  const one = await open(dir, "pwsh");
  await app.sees(one, /PS [^\n]*>\s*$/, 40_000);
  const [out] = folders(dir, "width");
  const script = join(resolve(import.meta.dirname), "programs/width.ps1");
  await app.type(one, `cls; pwsh -NoProfile -File "${script}" "${out}"`);
  const names = ["precomposed a+ă", "4 x a+combining breve", "plain emoji", "ZWJ family", "flag", "VS16 heart", "CJK"];
  for (const [i, name] of names.entries()) {
    const file = join(out, `at-${i}`);
    await until(`sample ${i}`, () => existsSync(file) && readFileSync(file, "utf8"), 30_000);
    await sleep(300);
    const xterm = await app.onTerminal(one, "return terminal.buffer.active.cursorX;");
    report(`width ${name}`, { shell: Number(readFileSync(file, "utf8")), xterm });
    writeFileSync(join(out, `go-${i}`), "");
  }
  await app.sees(one, /WIDTH-DONE/);
}

async function latencyAndThroughput(dir) {
  const one = await open(dir);
  await app.sees(one, />\s*$/);
  const times = await app.evaluate(
    one,
    `(async () => {
      const terminal = [...document.querySelectorAll(".host > div.terminal")].find((e) => e.style.display !== "none").__terminal;
      const times = [];
      let typed = "";
      for (let i = 0; i < 60; i++) {
        const char = "abcdefghij"[i % 10];
        typed += char;
        const start = performance.now();
        await new Promise((done, fail) => {
          const timer = setTimeout(() => fail(new Error("no echo of " + typed)), 3000);
          const watch = terminal.onWriteParsed(() => {
            const b = terminal.buffer.active;
            if (!b.getLine(b.baseY + b.cursorY).translateToString(true).endsWith(typed)) return;
            clearTimeout(timer); watch.dispose(); done();
          });
          terminal.input(char);
        });
        times.push(performance.now() - start);
        await new Promise((r) => setTimeout(r, 40));
        if (typed.length === 20) { typed = ""; terminal.input("\\x1b"); await new Promise((r) => setTimeout(r, 100)); }
      }
      return times;
    })()`,
  );
  times.sort((a, b) => a - b);
  report("echo ms", { median: Number(times[30].toFixed(1)), p95: Number(times[57].toFixed(1)) });
  await app.press(one, "Escape", "Escape", 27);

  const file = join(dir, "big.txt");
  writeFileSync(file, Array.from({ length: 49000 }, (_, i) => `L${String(i + 1).padStart(5, "0")} row`.padEnd(100, "=") + "\r\n").join(""));
  for (const [name, command] of [
    ["type 5 MB", `cls && type "${file}" && echo SENT-ALL`],
    ["node 5 MB", `cls && ${node("lines.mjs", 49000, 0, 0, 100)}`],
  ]) {
    const end = name.startsWith("type") ? /\nSENT-ALL/ : /END-OF-LINES/;
    const start = Date.now();
    await app.type(one, command);
    await app.sees(one, end, 90_000);
    const seconds = Number(((Date.now() - start) / 1000).toFixed(2));
    const lines = await app.logicalLines(one);
    // The scrollback keeps the last 5,000 lines.
    report(name, { seconds, ...compareLines(lines, 49000, { width: 100, from: 44100 }) });
  }

  // Exit: with a program running, nothing may stay behind.
  await app.type(one, "ping -n 100 127.0.0.1");
  await app.sees(one, /127\.0\.0\.1: bytes/);
  const all = await tree(one.pid);
  const hosts = [...new Set(all.map((p) => p.name).filter((n) => /openconsole|conhost/i.test(n)))];
  const start = Date.now();
  await app.askToClose(one);
  await until("the dialog", async () => (await app.ui(one)).dialog);
  await app.evaluate(one, "setTimeout(() => __dogear.confirmDialog(), 50)");
  await until("the processes to end", async () => (await alive(all)).length === 0, 15_000, 300).catch(() => {});
  report("exit", { orphans: (await alive(all)).length, hosts: hosts.join("+"), seconds: (Date.now() - start) / 1000 });
}

async function repaint(dir) {
  const one = await open(dir);
  for (const [name, width] of [["narrow lines", 40], ["full width", 0]]) {
    for (const resized of [false, true]) {
      await app.type(one, `cls && ${node("repaint.mjs", 100, width)}`);
      await app.sees(one, /BLOCK-HEADER frame 1\d/);
      if (resized) await resizeWindow(one, [[900, 620], [1400, 900], [760, 500], [1300, 600], [820, 800]]);
      const running = !/REPAINT-DONE/.test(await app.screen(one));
      await app.sees(one, /REPAINT-DONE/, 60_000);
      await settle();
      const lines = await app.logicalLines(one);
      // What this run printed starts after its own command line.
      const own = lines.slice(lines.findLastIndex((l) => l.includes("repaint.mjs")) + 1);
      const count = (pattern) => own.filter((l) => pattern.test(l)).length;
      const items = own.flatMap((l) => l.match(/ITEM-\d{3}/g) ?? []);
      report(`repaint ${name} ${resized ? "resized" : "still"}`, {
        headers: count(/BLOCK-HEADER/),
        items: `${new Set(items).size}/12`,
        duplicatedItems: items.length - new Set(items).size,
        ...(resized && { running }),
      });
    }
  }
}

mkdirSync(resolve(results, ".."), { recursive: true });
const tests = [
  ["resize at rest", resizeAtRest],
  ["resize during output", resizeDuringOutput],
  ["PSReadLine", psReadLine],
  ["widths", widths],
  ["latency, throughput, exit", latencyAndThroughput],
  ["repaint", repaint],
];
await run(tests.filter(([name]) => !wanted.length || wanted.some((w) => name.includes(w))));

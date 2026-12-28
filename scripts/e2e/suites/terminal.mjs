// Output, size and lifetime of terminals in the real application.
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as app from "../lib/app.mjs";
import { writeSettings } from "../lib/claude.mjs";
import { check, gone, sleep, until, win, onScreen } from "../lib/harness.mjs";
import { compareLines, node, resizeWindow, sameSize } from "../lib/terminal.mjs";
import { addProject, cmdState, folders } from "./basic.mjs";

const SIZES = [[900, 620], [720, 400], [1400, 900], [760, 430], [1200, 500], [800, 800]];
const clean = (result) => !result.missing && !result.duplicated && !result.broken;

async function startOne(dir, tabs = 1) {
  const state = cmdState(dir);
  const [a] = folders(dir, "alpha");
  const one = await app.start(state);
  const project = await addProject(one, a, tabs);
  return { one, project, state };
}

/** Records every size the shells are told, with the tab that was on screen at the time. */
const recordResizes = (one) =>
  app.evaluate(
    one,
    `(() => {
      const backend = __dogear.backend;
      const resize = backend.ptyResize;
      window.__resizes = [];
      backend.ptyResize = (ref, cols, rows) => {
        __resizes.push({ tab: ref.tabId, visible: __dogear.terminals.visibleId });
        return resize(ref, cols, rows);
      };
    })()`,
  );

async function resizeDuringOutput(dir) {
  const { one } = await startOne(dir);
  await app.type(one, node("lines.mjs", 1800, 4, 20));
  await app.sees(one, /L00050 row/);
  await recordResizes(one);
  await resizeWindow(one, SIZES);
  const running = !/END-OF-LINES/.test(await app.screen(one));
  await app.sees(one, /END-OF-LINES/, 90_000);
  const result = compareLines(await app.logicalLines(one), 1800);
  const told = await app.evaluate(one, "__resizes.length");
  const size = await sameSize(one, dir);
  check(told >= SIZES.length, `the shell was told of only ${told} sizes`);
  check(running, "the output ended before the resizing did");
  check(clean(result), `lines: ${JSON.stringify(result)}`);
  await gone(await app.quit(one));
  return `1800 lines intact, final size ${size}`;
}

async function switchingDuringOutput(dir) {
  const { one, project: alpha } = await startOne(dir, 2);
  const [first, second] = alpha.tabs.map((t) => t.id);
  const [b] = folders(dir, "beta");
  const beta = await addProject(one, b, 1);
  await app.command(one, "projectActivate", alpha.id);
  await app.command(one, "tabActivate", second);
  await app.type(one, node("lines.mjs", 1500, 3, 20));
  await app.command(one, "tabActivate", first);
  await app.type(one, node("lines.mjs", 1500, 3, 20));
  await recordResizes(one);
  for (let i = 0; i < 6; i++) {
    await app.command(one, "tabActivate", second);
    await sleep(250);
    await app.command(one, "projectActivate", beta.id);
    // Both producing terminals are hidden while the window changes.
    if (i === 2) await resizeWindow(one, SIZES.slice(0, 3));
    await sleep(250);
    await app.command(one, "projectActivate", alpha.id);
    await app.command(one, "tabActivate", first);
    await sleep(250);
  }
  const resizes = await app.evaluate(one, "__resizes");
  const hidden = resizes.filter((r) => r.tab !== r.visible);
  check(resizes.length > 0, "no resize was recorded at all");
  check(hidden.length === 0, `${hidden.length} resizes went to hidden terminals`);
  for (const id of [first, second]) {
    await app.command(one, "tabActivate", id);
    await app.sees(one, /END-OF-LINES/, 60_000);
    const result = compareLines(await app.logicalLines(one), 1500);
    check(clean(result), `tab ${id === first ? 1 : 2}: ${JSON.stringify(result)}`);
  }
  await gone(await app.quit(one));
  return `2 x 1500 lines intact, ${resizes.length} resizes, none to a hidden terminal`;
}

async function restartExited(dir) {
  const { one } = await startOne(dir);
  await app.type(one, "set /a 700000+77");
  await app.sees(one, /700077/);
  await app.type(one, node("lines.mjs", 100));
  await app.sees(one, /END-OF-LINES/);
  await app.type(one, "exit 1");
  await app.sees(one, /exited with code 1 - press Enter/);
  await app.press(one, "Enter", "Enter", 13, { text: "\r" });
  await app.sees(one, /restarted[\s\S]*alpha>\s*$/);
  await sleep(500);
  const cursor = () =>
    app.onTerminal(
      one,
      `const b = terminal.buffer.active;
       return { row: b.cursorY, x: b.cursorX, line: b.getLine(b.baseY + b.cursorY).translateToString(true) };`,
    );
  const prompt = await cursor();
  check(/^[A-Z]:\\.*\\alpha>$/.test(prompt.line) && prompt.x === prompt.line.length, `prompt ${JSON.stringify(prompt)}`);
  // Nothing of the old screen is above the new prompt: only cmd's banner and blank rows.
  const above = await app.onTerminal(
    one,
    `const b = terminal.buffer.active;
     return Array.from({ length: b.cursorY }, (_, i) => b.getLine(b.baseY + i).translateToString(true));`,
  );
  check(above.every((l) => !l || /Microsoft/.test(l)), `above the new prompt: ${JSON.stringify(above)}`);
  await app.type(one, "set /a 800000+88");
  await app.sees(one, /800088/);
  const lines = await app.logicalLines(one);
  check(lines.includes("700077") || lines.some((l) => l.startsWith("700077")), "old result lost");
  const result = compareLines(lines, 100);
  check(clean(result), `scrollback: ${JSON.stringify(result)}`);
  check(lines.some((l) => l.endsWith("alpha>set /a 800000+88")), "typing is not on the prompt line");
  await gone(await app.quit(one));
}

/**
 * The line being typed is rewrapped with the rest, or the console and the terminal disagree about
 * the cursor and PSReadLine draws over old text.
 */
async function resizeWhileTyping(dir) {
  const [state, a] = folders(dir, "state", "alpha");
  // Nothing typed by a test belongs in the user's history, and no ghost text from it on screen.
  const command = "Set-PSReadLineOption -HistorySaveStyle SaveNothing -PredictionSource None";
  writeFileSync(
    join(state, "settings.json"),
    JSON.stringify({ version: 1, shell: "pwsh", profiles: [{ id: "shell", name: "Shell", kind: "command", command }] }),
  );
  const one = await app.start(state);
  await addProject(one, a, 1);
  await app.sees(one, /PS [^\n]*alpha>\s*$/, 40_000);
  await app.type(one, "cls");
  await sleep(700);
  const [first, second] = ["a", "b"].map((letter) => letter.repeat(90));
  const insert = async (text) => {
    await app.evaluate(one, "__dogear.focusTerminal(); new Promise((r) => setTimeout(r, 50))");
    await one.page.send("Input.insertText", { text });
    await sleep(500);
  };
  const resize = async (size) => {
    await win("sizes", one.window.hwnd, size);
    await sleep(500);
  };
  const typed = async () => (await app.logicalLines(one)).join("\n");
  await insert(`$t = '${first}`);
  await resize("720x420");
  check((await typed()).includes(`$t = '${first}`), `after shrinking: ${await typed()}`);
  await insert(second);
  await resize("1500x900");
  check((await typed()).includes(`$t = '${first}${second}`), `after growing: ${await typed()}`);
  await insert(`'; "LEN$($t.Length)"`);
  await app.press(one, "Enter", "Enter", 13, { text: "\r" });
  await app.sees(one, /LEN180[^\n]*\n/);
  await sleep(500);
  const lines = await app.logicalLines(one);
  check(lines.includes("LEN180"), `the output line differs: ${JSON.stringify(lines.filter(Boolean))}`);
  await gone(await app.quit(one));
}

/** Saved or dragged smaller, the window stays large enough for 20 columns beside the sidebar. */
async function minimumSize(dir) {
  const state = cmdState(dir);
  const [a] = folders(dir, "alpha");
  writeFileSync(
    join(state, "state.json"),
    JSON.stringify({
      version: 1,
      projects: [],
      window: { x: 60, y: 70, width: 200, height: 100, maximized: false },
      panels: { sidebarWidth: 520, bottomVisible: false, bottomHeight: 200 },
    }),
  );
  const one = await app.start(state);
  await addProject(one, a, 1);
  await sleep(700);
  const { width, height } = await app.evaluate(one, "({ width: innerWidth, height: innerHeight })");
  const { cols } = await app.size(one);
  check(width >= 719 && height >= 399, `restored: ${width}x${height}`);
  check(cols >= 20, `restored: ${cols} columns`);
  // What limits a drag of the border; another program calling SetWindowPos is not held back by it.
  const [minWidth, minHeight] = await win("smallest", one.window.hwnd);
  check(minWidth >= 720 && minHeight >= 400, `smallest drag size ${minWidth}x${minHeight}`);
  const note = `restored ${width}x${height} with ${cols} columns, smallest drag ${minWidth}x${minHeight}`;
  await gone(await app.quit(one));
  return note;
}

/**
 * The terminals behind the one on screen start with the size the maximised window ends with.
 * With a file on screen all of them are behind, and none waits for the whole time allowed.
 */
async function maximisedStart(dir, fileInFront = false) {
  const [state, work] = folders(dir, "state", "work");
  const ids = ["first", "front", "last"];
  const files = ids.map((id) => join(dir, `${id}.json`));
  writeSettings(state, ids.map((id, i) => ({ id, name: id, command: node("size.mjs", `"${files[i]}"`) })));
  const sizes = () =>
    until("the three sizes", () => files.every(existsSync) && files.map((f) => JSON.parse(readFileSync(f, "utf8"))));

  let one = await app.start(state);
  let snapshot = await app.command(one, "projectAdd", work);
  const project = snapshot.activeProjectId;
  for (const id of ids) snapshot = await app.command(one, "tabCreate", project, id);
  const tabs = snapshot.projects[0].tabs.map((t) => t.id);
  await app.running(one, tabs);
  await app.command(one, "tabActivate", tabs[1]);
  await sizes();
  if (fileInFront) {
    const path = join(work, "front.txt");
    writeFileSync(path, "front\n");
    await app.evaluate(one, `void __dogear.openFile(${JSON.stringify(path)})`);
    await until("the file tab", () => app.evaluate(one, `!!document.querySelector(".cm-content")`));
  }
  await gone(await app.quit(one));

  const file = join(state, "state.json");
  const window = { x: 60, y: 70, width: 900, height: 600, maximized: true };
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), window }));
  files.forEach((f) => rmSync(f));
  const launched = Date.now();
  one = await app.start(state);
  const started = await sizes();
  const took = Math.max(...files.map((f) => statSync(f).mtimeMs)) - launched;
  if (fileInFront) {
    check(!(await app.evaluate(one, "__dogear.terminals.visibleId")), "a terminal is on screen");
    // A size that was never seen to change would hold them for 1.5 s after the window is shown.
    check(took < 1500, `the programs started ${Math.round(took)} ms after the launch`);
    await app.command(one, "tabActivate", tabs[1]);
    await sleep(500);
  }
  const front = await app.size(one);
  check(one.window.zoomed, "not maximised");
  check(
    started.every((s) => s.cols === front.cols && s.rows === front.rows),
    `terminal on screen ${front.cols}x${front.rows}, started with ${started.map((s) => `${s.cols}x${s.rows}`)}`,
  );
  await gone(await app.quit(one));
  return `${front.cols}x${front.rows}, programs up ${Math.round(took)} ms after the launch`;
}

/** Pixels of the terminal that differ clearly from its background, from a screenshot. */
async function inked(one) {
  const clip = await app.onTerminal(
    one,
    `const r = element.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, scale: 1 };`,
  );
  const { data } = await one.page.send("Page.captureScreenshot", { format: "png", clip });
  return app.evaluate(
    one,
    `(async () => {
      const bytes = Uint8Array.from(atob("${data}"), (c) => c.charCodeAt(0));
      const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
      const context = new OffscreenCanvas(image.width, image.height).getContext("2d");
      context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, image.width, image.height).data;
      let count = 0;
      for (let i = 0; i < pixels.length; i += 4) if (pixels[i] > 120) count++;
      return count;
    })()`,
  );
}

async function tenTerminals(dir) {
  const { one, project } = await startOne(dir, 10);
  const tabs = project.tabs.map((t) => t.id);
  for (const [i, id] of tabs.entries()) {
    await app.command(one, "tabActivate", id);
    await app.type(one, `echo marker-of-tab-${i}`);
    await app.sees(one, new RegExp(`^marker-of-tab-${i}`, "m"));
  }
  // The WebGL canvas is on the screen element; xterm also keeps a small one for measuring.
  const webgl = () =>
    app.evaluate(one, `[...document.querySelectorAll(".host > div.terminal")].filter((e) => e.querySelector(".xterm-screen canvas")).length`);
  let most = 0;
  let least = Infinity;
  for (const [i, id] of [...tabs.entries(), ...[...tabs.entries()].reverse()]) {
    await app.command(one, "tabActivate", id);
    await sleep(200);
    most = Math.max(most, await webgl());
    check(new RegExp(`^marker-of-tab-${i}`, "m").test(await app.screen(one)), `tab ${i} lost its text`);
    const ink = await inked(one);
    least = Math.min(least, ink);
    check(ink > 200, `tab ${i} draws nothing (${ink} light pixels)`);
  }
  check(most === 8, `${most} terminals hold a WebGL canvas`);
  await gone(await app.quit(one));
  return `at most ${most} WebGL terminals, least inked ${least} px`;
}

async function minimisedDuringOutput(dir) {
  const { one } = await startOne(dir);
  const shown = async () => (await win("windows", one.pid)).find((w) => w.hwnd === one.window.hwnd);
  // Paced output, then about 3 MB at once, which needs the flow control to keep being answered.
  await app.type(one, `${node("lines.mjs", 1000, 5, 20)} && ${node("lines.mjs", 30000, 500, 0, 100)}`);
  await app.sees(one, /L00020 row/);
  await win("minimize", one.window.hwnd);
  await until("the window to minimise", async () => (await shown()).iconic);
  const start = Date.now();
  const page = await app.evaluate(one, "document.visibilityState");
  await app.sees(one, /L30000 row=+\nEND-OF-LINES/, 60_000);
  const took = ((Date.now() - start) / 1000).toFixed(1);
  check((await shown()).iconic, "the window did not stay minimised");
  await win("restore", one.window.hwnd);
  await until("the window to return", async () => !(await shown()).iconic);
  await sleep(500);
  const lines = await app.logicalLines(one);
  const last = lines.findLastIndex((l) => l.startsWith("L30000"));
  // The scrollback holds the last 5,000 lines of the flood.
  const result = compareLines(lines.slice(0, last + 1), 30000, { width: 100, from: 25100 });
  check(clean(result), `after restore: ${JSON.stringify(result)}`);
  await app.type(one, "set /a 90000+9");
  await app.sees(one, /90009/);
  await gone(await app.quit(one));
  return `output finished ${took} s after minimising (page ${page})`;
}

export default [
  ["resize during output", onScreen(resizeDuringOutput)],
  ["switching tabs and projects during output", onScreen(switchingDuringOutput)],
  ["minimum window size", onScreen(minimumSize)],
  ["hidden terminals of a maximised start", onScreen((dir) => maximisedStart(dir))],
  ["hidden terminals of a maximised start with a file in front", onScreen((dir) => maximisedStart(dir, true))],
  ["resize while typing", onScreen(resizeWhileTyping)],
  ["restart of an exited shell", restartExited],
  ["ten terminals", tenTerminals],
  ["minimised window during output", onScreen(minimisedDuringOutput)],
];

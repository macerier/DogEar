// Links, paste and keys, down to the bytes a program in the terminal receives.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as app from "../lib/app.mjs";
import { claudeProfile, writeSettings } from "../lib/claude.mjs";
import { check, gone, sleep, until } from "../lib/harness.mjs";
import { hex, hexProgram, node } from "../lib/terminal.mjs";
import { addProject, cmdState, folders } from "./basic.mjs";

export async function startOne(dir) {
  const state = cmdState(dir);
  const [a] = folders(dir, "alpha");
  const one = await app.start(state);
  await addProject(one, a, 1);
  return one;
}

/** Clicks the first cell of the line that starts with `text`, a little to the right. */
async function click(one, text, modifiers) {
  const point = await app.onTerminal(
    one,
    `const b = terminal.buffer.active;
     let row = 0;
     while (row < terminal.rows && !b.getLine(b.viewportY + row).translateToString(true).startsWith(${JSON.stringify(text)})) row++;
     if (row === terminal.rows) return null;
     const r = element.querySelector(".xterm-screen").getBoundingClientRect();
     return { x: r.x + (r.width / terminal.cols) * 3.5, y: r.y + (r.height / terminal.rows) * (row + 0.5) };`,
  );
  check(point, `${text} is not on screen`);
  const mouse = (type, more) => one.page.send("Input.dispatchMouseEvent", { type, ...point, modifiers, ...more });
  await mouse("mouseMoved", { x: point.x + 1 });
  await mouse("mouseMoved");
  await sleep(150);
  await mouse("mousePressed", { button: "left", clickCount: 1 });
  await mouse("mouseReleased", { button: "left", clickCount: 1 });
  await sleep(150);
}

async function links(dir) {
  const one = await startOne(dir);
  // The user's browser must not open: the call is recorded instead of made.
  await app.evaluate(
    one,
    `window.__opened = []; __dogear.backend.openUrl = async (url) => { __opened.push(url); };
     window.__windows = []; window.open = (url) => { __windows.push(String(url)); return null; }; 0`,
  );
  await app.type(one, `cls && ${node("links.mjs")}`);
  await app.sees(one, /LINKS-DONE/);
  const opened = () => app.evaluate(one, "__opened");
  const lines = ["http://example.com/plain", "OSC-WEB", "OSC-FILE", "OSC-OTHER", "file:///C:/Windows/win.ini"];
  for (const text of lines) await click(one, text, 0);
  check((await opened()).length === 0, `a plain click opened ${await opened()}`);
  for (const text of lines) await click(one, text, 2);
  const got = await opened();
  const wanted = ["http://example.com/plain?q=1&x=%20#frag", "https://example.com/osc/target"];
  check(JSON.stringify(got) === JSON.stringify(wanted), `opened ${JSON.stringify(got)}`);
  const stray = await app.evaluate(one, "__windows");
  check(stray.length === 0, `window.open: ${stray}`);
  await gone(await app.quit(one));
  return "plain and OSC 8 http links open; file: and ms-settings: do not";
}

const dialog = async (one) => (await app.ui(one)).dialog;

async function pasting(dir) {
  const one = await startOne(dir);
  const file = join(dir, "hex.txt");
  let program = await hexProgram(one, file);

  await app.paste(one, "single line ăîșțâ ĂÎȘȚÂ 🙂👨‍👩‍👧 €");
  check((await program.next()) === hex("single line ăîșțâ ĂÎȘȚÂ 🙂👨‍👩‍👧 €"), "single line differs");
  check(!(await dialog(one)), "a dialog for one line");

  await app.paste(one, "first\nsecond\r\nthird");
  await until("the confirmation", async () => (await dialog(one))?.type === "paste");
  check((await dialog(one)).lines === 3, "wrong line count");
  await app.evaluate(one, "__dogear.cancelDialog()");
  check((await program.next(500, false)) === "", "cancelled paste arrived");

  await app.paste(one, "first\nsecond\r\nthird");
  await until("the confirmation", async () => (await dialog(one))?.type === "paste");
  await app.evaluate(one, "__dogear.confirmDialog()");
  const confirmed = await program.next();
  check(confirmed === hex("first\rsecond\rthird"), `confirmed paste: ${confirmed}`);
  await program.end();

  program = await hexProgram(one, file, true);
  const bracketed = async (text, expected) => {
    await app.paste(one, text);
    const got = await program.next(600);
    check(!(await dialog(one)), "a dialog although the program asked for bracketed paste");
    const want = hex(`\x1b[200~${expected}\x1b[201~`);
    check(got === want, `bracketed: ${got.length / 2} bytes, expected ${want.length / 2}: ${got.slice(0, 80)}`);
  };
  await bracketed("one\ntwo ăîșț 🙂", "one\rtwo ăîșț 🙂");
  await bracketed("before\x1b[201~\rafter", "before[201~\rafter");
  const many = Array.from({ length: 250 }, (_, i) => `line ${i + 1} of 250`);
  await bracketed(many.join("\n"), many.join("\r"));
  // A program that asked for brackets gets the line break it was given.
  await bracketed("one line\r\n", "one line\r");
  await program.end();

  // Without them it goes, as in Windows Terminal, and nothing is asked.
  program = await hexProgram(one, file);
  await app.paste(one, "echo not-run-yet \r\n");
  const trimmed = await program.next();
  check(trimmed === hex("echo not-run-yet"), `trailing line break: ${trimmed}`);
  check(!(await dialog(one)), "a dialog for one line with a line break");
  await program.end();
  await gone(await app.quit(one));
  return "exact bytes: single, confirm, cancel, bracketed, ESC[201~ removed, 250 lines, one line trimmed";
}

const CTRL = 2;
const ALT = 1;
const SHIFT = 8;
const F = ["\x1bOP", "\x1bOQ", "\x1bOR", "\x1bOS", "\x1b[15~", "\x1b[17~", "\x1b[18~", "\x1b[19~", "\x1b[20~", "\x1b[21~", "\x1b[23~", "\x1b[24~"];
const KEYS = [
  ["Esc", ["Escape", "Escape", 27], "\x1b"],
  // Undo in Claude Code; Ctrl and minus alone is zoom.
  ["Ctrl+_", ["_", "Minus", 189, { modifiers: CTRL | SHIFT }], "\x1f"],
  ["Shift+Enter", ["Enter", "Enter", 13, { modifiers: SHIFT, text: "\r" }], "\x1b\r"],
  ["Ctrl+C", ["c", "KeyC", 67, { modifiers: CTRL }], "\x03"],
  ["Ctrl+T", ["t", "KeyT", 84, { modifiers: CTRL }], "\x14"],
  ["Ctrl+W", ["w", "KeyW", 87, { modifiers: CTRL }], "\x17"],
  ["Ctrl+R", ["r", "KeyR", 82, { modifiers: CTRL }], "\x12"],
  ["Ctrl+O", ["o", "KeyO", 79, { modifiers: CTRL }], "\x0f"],
  ["Alt+V", ["v", "KeyV", 86, { modifiers: ALT }], "\x1bv"],
  ["Alt+Enter", ["Enter", "Enter", 13, { modifiers: ALT }], "\x1b\r"],
  ["Up", ["ArrowUp", "ArrowUp", 38], "\x1b[A"],
  ["Down", ["ArrowDown", "ArrowDown", 40], "\x1b[B"],
  ["Right", ["ArrowRight", "ArrowRight", 39], "\x1b[C"],
  ["Left", ["ArrowLeft", "ArrowLeft", 37], "\x1b[D"],
  ["Shift+Tab", ["Tab", "Tab", 9, { modifiers: SHIFT }], "\x1b[Z"],
  ["Tab", ["Tab", "Tab", 9], "\t"],
  // F6 alone is the application's; with a modifier it is the program's.
  ...F.map((sequence, i) => [`F${i + 1}`, [`F${i + 1}`, `F${i + 1}`, 112 + i], sequence]).filter(([name]) => name !== "F6"),
  ["Shift+F6", ["F6", "F6", 117, { modifiers: SHIFT }], "\x1b[17;2~"],
  ["Ctrl+F6", ["F6", "F6", 117, { modifiers: CTRL }], "\x1b[17;5~"],
  ["Home", ["Home", "Home", 36], "\x1b[H"],
  ["End", ["End", "End", 35], "\x1b[F"],
  ["Ctrl+Left", ["ArrowLeft", "ArrowLeft", 37, { modifiers: CTRL }], "\x1b[1;5D"],
  ["Ctrl+Right", ["ArrowRight", "ArrowRight", 39, { modifiers: CTRL }], "\x1b[1;5C"],
  // AltGr as Windows reports it: Ctrl+Alt with the character.
  ...[["@", "Digit2", 50], ["€", "KeyE", 69], ["[", "BracketLeft", 219], ["]", "BracketRight", 221],
    ["{", "KeyB", 66], ["}", "KeyN", 78], ["\\", "KeyQ", 81], ["|", "KeyW", 87]].map(([char, code, vk]) => [
    `AltGr ${char}`, [char, code, vk, { modifiers: CTRL | ALT, text: char }], char,
  ]),
];

async function keys(dir) {
  const one = await startOne(dir);
  await app.evaluate(
    one,
    `window.__copied = []; navigator.clipboard.writeText = async (text) => { __copied.push(text); }; 0`,
  );
  const program = await hexProgram(one, join(dir, "hex.txt"));
  await app.evaluate(one, "__dogear.focusTerminal(); new Promise((r) => setTimeout(r, 50))");
  const wrong = [];
  const expect = (name, got, want) => got !== hex(want) && wrong.push(`${name}: ${got || "nothing"} instead of ${hex(want)}`);
  for (const [name, args, want] of KEYS) {
    await app.press(one, ...args);
    expect(name, await program.next(150), want);
  }
  // With a selection Ctrl+C copies and sends nothing; the next one interrupts.
  await app.onTerminal(one, "terminal.selectAll();");
  await app.press(one, "c", "KeyC", 67, { modifiers: CTRL });
  const silent = await program.next(500, false);
  check(silent === "", `Ctrl+C with a selection sent ${silent}`);
  check((await app.evaluate(one, "__copied")).some((t) => t.includes("HEX-READY")), "the selection was not copied");
  await app.press(one, "c", "KeyC", 67, { modifiers: CTRL });
  expect("Ctrl+C after copying", await program.next(150), "\x03");
  // A composition, as a dead key or an input method produces it.
  for (const [steps, text] of [[["^"], "â"], [["n", "ni"], "に"]]) {
    for (const step of steps) {
      await one.page.send("Input.imeSetComposition", { text: step, selectionStart: step.length, selectionEnd: step.length });
    }
    check((await program.next(200, false)) === "", "an unfinished composition was sent");
    await one.page.send("Input.insertText", { text });
    expect(`composition of ${text}`, await program.next(300), text);
  }
  check(wrong.length === 0, wrong.join("; "));
  await program.end();
  await gone(await app.quit(one));
  return `${KEYS.length} keys, selection copy and 2 compositions give the expected bytes`;
}

/** Selects with the mouse, from the left edge of one cell to that of another, as [column, text of the row]. */
export async function select(one, [column, start], [endColumn, end] = [column, start], { modifiers = 0, clicks = 1 } = {}) {
  const points = await app.onTerminal(
    one,
    `const b = terminal.buffer.active;
     const r = element.querySelector(".xterm-screen").getBoundingClientRect();
     return ${JSON.stringify([[column, start], [endColumn, end]])}.map(([column, text]) => {
       let row = 0;
       while (row < terminal.rows && !b.getLine(b.viewportY + row).translateToString(true).includes(text)) row++;
       if (row === terminal.rows) throw new Error(text + " is not on screen");
       return { x: r.x + (r.width / terminal.cols) * (column + 0.05), y: r.y + (r.height / terminal.rows) * (row + 0.5) };
     });`,
  );
  const mouse = (type, at, more) => one.page.send("Input.dispatchMouseEvent", { type, ...at, modifiers, button: "left", ...more });
  for (let clickCount = 1; clickCount <= clicks; clickCount++) {
    await mouse("mousePressed", points[0], { clickCount, buttons: 1 });
    if (clicks === 1) await mouse("mouseMoved", points[1], { buttons: 1 });
    await mouse("mouseReleased", points[1], { clickCount });
  }
  await sleep(100);
}

async function copying(dir) {
  const [state, work] = folders(dir, "state", "work");
  const files = { claude: join(dir, "claude.txt"), shell: join(dir, "shell.txt") };
  for (const file of Object.values(files)) writeFileSync(file, "");
  const answer = (file, bracketed) => node("answer.mjs", `"${file}"`, bracketed);
  writeSettings(state, [claudeProfile(dir, "claude", "Claude", [], { command: answer(files.claude, 1) })]);
  const one = await app.start(state);
  await app.evaluate(one, "window.__copied = []; navigator.clipboard.writeText = async (text) => { __copied.push(text); }; 0");
  const { id } = await addProject(one, work, 0);
  // What 0.1.0 did, which "Clean copied text" turned off gives again.
  await app.evaluate(one, "__dogear.saveSettings({ ...__ui().settings, cleanCopiedText: false })");
  const wrong = [];
  const copies = async (name, wanted, ...gesture) => {
    await select(one, ...gesture);
    await app.press(one, "c", "KeyC", 67, { modifiers: CTRL });
    const got = await app.evaluate(one, "__copied.pop() ?? null");
    if (got !== wanted) wrong.push(`${name}: ${JSON.stringify(got)} instead of ${JSON.stringify(wanted)}`);
    return got;
  };
  const open = async (profile) => {
    const snapshot = await app.command(one, "tabCreate", id, profile, null);
    await app.running(one, [snapshot.projects[0].activeTabId]);
  };
  const [bullet, command, patch, code, body, message] = ["Next step:", "! git", "lot-6.patch", "if ready:", "run()", "a message"];
  const both = "! git -C F:/work apply --index\r\nF:/work/lot-6.patch";

  await open("claude");
  await app.sees(one, /ANSWER-READY/, 30_000);
  const line = await copies("triple click", "! git -C F:/work apply --index", [10, command], undefined, { clicks: 3 });
  await copies("from the margin", both, [0, command], [40, patch]);
  await copies("from the !", both, [2, command], [40, patch]);
  await copies("code", "if ready:\r\n    run()", [0, code], [20, body]);
  await copies("after the bullet", `Next step:\r\n\r\n${both}`, [2, bullet], [40, patch]);
  await copies("a block", "ready:\r\n run()", [5, code], [11, body], { modifiers: ALT });
  await copies("a padded row", "\u276f a message", [0, message], undefined, { clicks: 3 });
  const trim = (on) =>
    app.evaluate(one, `__dogear.saveSettings({ ...__ui().settings, trimClaudeIndent: ${on} })`);
  await trim(false);
  await copies("trimming off", "  if ready:\r\n      run()", [0, code], [20, body]);
  await trim(true);
  // Claude runs a pasted command only when its `!` comes first.
  await app.paste(one, line);
  const pasted = await until("the paste", () => existsSync(files.claude) && readFileSync(files.claude, "utf8"));
  check(pasted === hex("\x1b[200~! git -C F:/work apply --index\x1b[201~"), `Claude received ${pasted}`);
  await app.press(one, "d", "KeyD", 68, { modifiers: CTRL });
  await app.sees(one, /ANSWER-END/);
  await copies("the shell after Claude", "  if ready:\r\n      run()", [0, code], [20, body]);

  await open("shell");
  await app.type(one, answer(files.shell, 1));
  await app.sees(one, /ANSWER-READY/, 30_000);
  await copies("a Shell tab", "  if ready:\r\n      run()", [0, code], [20, body]);
  check(wrong.length === 0, wrong.join("; "));
  await app.press(one, "d", "KeyD", 68, { modifiers: CTRL });
  await app.sees(one, /ANSWER-END/);
  await gone(await app.quit(one));
  return "10 selections with the mouse, and a copied command pasted back";
}

/** "Ctrl+P opens files from terminals": off, the program has the key; Ctrl+Shift+P opens the box either way. */
async function quickOpenSetting(dir) {
  const one = await startOne(dir);
  const program = await hexProgram(one, join(dir, "hex.txt"));
  const box = () => app.evaluate(one, `!!document.querySelector("[role=combobox]")`);
  const set = (on) => app.evaluate(one, `__dogear.saveSettings({ ...__ui().settings, ctrlPOpensFiles: ${on} })`);
  const press = async (modifiers) => {
    await app.evaluate(one, "__dogear.focusTerminal(); new Promise((r) => setTimeout(r, 50))");
    await app.press(one, "p", "KeyP", 80, { modifiers });
  };
  const opens = async (name, modifiers) => {
    await press(modifiers);
    await until(`the box on ${name}`, box);
    const got = await program.next(300, false);
    check(got === "", `${name} also reached the program: ${got}`);
    await app.press(one, "Escape", "Escape", 27);
    await until("the box to close", async () => !(await box()));
  };

  await set(false);
  await press(CTRL);
  const got = await program.next();
  check(got === hex("\x10"), `with the setting off the program got ${got || "nothing"} for Ctrl+P`);
  check(!(await box()), "with the setting off Ctrl+P opened the box");
  await opens("Ctrl+Shift+P", CTRL | SHIFT);

  await set(true);
  await opens("Ctrl+P", CTRL);
  await program.end();
  await gone(await app.quit(one));
  return "off: Ctrl+P is the program's, Ctrl+Shift+P opens the box; on again: Ctrl+P opens it at once";
}

export default [
  ["URLs", links],
  ["paste", pasting],
  ["copying from Claude", copying],
  ["keys", keys],
  ["Ctrl+P setting", quickOpenSetting],
];

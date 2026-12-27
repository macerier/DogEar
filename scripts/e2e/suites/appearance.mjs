// The look of the terminal, zoom, copy on select and the right click, and the import from
// Windows Terminal. The clipboard is always a stand-in: nothing here reads or writes the real one.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as app from "../lib/app.mjs";
import { click } from "../lib/claude.mjs";
import { check, gone, sleep, until } from "../lib/harness.mjs";
import { hex, hexProgram, node, sameSize } from "../lib/terminal.mjs";
import { addProject, folders } from "./basic.mjs";
import { select } from "./input.mjs";

const CTRL = 2;
const SHIFT = 8;
const ALT = 1;
/** Where to put screenshots, when some are wanted. */
const CAPTURES = process.env.DOGEAR_E2E_CAPTURES;

const DUSK = {
  name: "Sample Dusk",
  background: "#1e2838",
  foreground: "#d8dee9",
  cursorColor: "#ffcc66",
  selectionBackground: "#ffffff",
  black: "#3b4252", red: "#e06c75", green: "#98c379", yellow: "#e5c07b",
  blue: "#61afef", purple: "#c678dd", cyan: "#56b6c2", white: "#d8dee9",
  brightBlack: "#6b7689", brightRed: "#ff8b94", brightGreen: "#b5e890", brightYellow: "#ffe09a",
  brightBlue: "#8ecbff", brightPurple: "#e39ff6", brightCyan: "#7fdbe6", brightWhite: "#ffffff",
};

/** A `settings.json` of Windows Terminal, with the comments and commas it may have. */
function wtFile(dir, { scheme = DUSK.name, copyOnSelect = true } = {}) {
  const file = join(dir, "wt-sample.json");
  const profile = {
    guid: "{11111111-2222-3333-4444-555555555555}",
    name: "Sample",
    font: { face: "Consolas", size: 12, weight: "light" },
    colorScheme: scheme,
    cursorShape: "underscore",
  };
  const text = JSON.stringify(
    { copyOnSelect, defaultProfile: profile.guid, profiles: { list: [profile] }, schemes: [DUSK] },
    null,
    2,
  );
  writeFileSync(file, `// Invented, for a test.\n${text.replace(/\n}$/, ",\n}")}`);
  return file;
}

function stateWith(dir, settings) {
  const [state] = folders(dir, "state");
  const content = { version: 3, shell: "cmd", appearanceImported: true, ...settings };
  writeFileSync(join(state, "settings.json"), JSON.stringify(content));
  return state;
}

const stored = (state) => JSON.parse(readFileSync(join(state, "settings.json"), "utf8"));
const current = async (one) => (await app.ui(one)).settings;
const change = (one, part) =>
  app.evaluate(one, `__dogear.saveSettings({ ...__ui().settings, ...${JSON.stringify(part)} })`);

const look = (one) =>
  app.onTerminal(
    one,
    `const { fontFamily, fontSize, fontWeight, cursorStyle, theme, scrollback } = terminal.options;
     return {
       fontFamily, fontSize, fontWeight, cursorStyle, theme,
       area: getComputedStyle(document.querySelector(".area")).backgroundColor,
       viewport: getComputedStyle(element.querySelector(".xterm-viewport")).backgroundColor,
       lines: terminal.buffer.active.length, cols: terminal.cols, webgl: !!element.querySelector("canvas"),
     };`,
  );

/** The width of a cell on screen, and what the font it should be drawn in asks for. */
const cell = (one, family) =>
  app.onTerminal(
    one,
    `const context = document.createElement("canvas").getContext("2d");
     context.font = terminal.options.fontSize + "px " + ${family ? JSON.stringify(family) : "terminal.options.fontFamily"};
     const screen = element.querySelector(".xterm-screen").getBoundingClientRect();
     return {
       shown: screen.width / terminal.cols,
       wanted: Math.floor(context.measureText("W").width * devicePixelRatio) / devicePixelRatio,
     };`,
  );

const fits = async (one, family) => {
  const { shown, wanted } = await cell(one, family);
  return Math.abs(shown - wanted) < 0.05;
};

/** Counts the pixels of the terminal on screen that have this colour, as they are drawn. */
async function painted(one, color) {
  const { data } = await one.page.send("Page.captureScreenshot", { format: "png" });
  return app.onTerminal(
    one,
    `const r = element.querySelector(".xterm-screen").getBoundingClientRect();
     return (async () => {
       const image = new Image();
       image.src = "data:image/png;base64,${data}";
       await image.decode();
       const context = new OffscreenCanvas(image.width, image.height).getContext("2d");
       context.drawImage(image, 0, 0);
       const d = devicePixelRatio;
       const pixels = context.getImageData(r.x * d, r.y * d, r.width * d, r.height * d).data;
       const wanted = [1, 3, 5].map((i) => parseInt(${JSON.stringify(color)}.slice(i, i + 2), 16));
       let count = 0;
       for (let i = 0; i < pixels.length; i += 4) {
         if (wanted.every((value, c) => Math.abs(pixels[i + c] - value) <= 3)) count += 1;
       }
       return { count, share: count / (pixels.length / 4) };
     })();`,
  );
}

async function capture(one, name, height) {
  if (!CAPTURES) return;
  if (height) {
    await one.page.send("Emulation.setDeviceMetricsOverride", { width: 1100, height, deviceScaleFactor: 1, mobile: false });
  }
  await sleep(500);
  const { data } = await one.page.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(CAPTURES, name), Buffer.from(data, "base64"));
  if (height) await one.page.send("Emulation.clearDeviceMetricsOverride");
}

const said = (one) =>
  app.evaluate(one, `document.querySelector('[aria-label="Import from Windows Terminal"][role="group"]')?.innerText ?? ""`);

async function askImport(one) {
  await click(one, "Import from Windows Terminal");
  return until("the preview", async () => (await said(one)) || null);
}

async function firstStart(dir) {
  const state = stateWith(dir, { version: 2, appearanceImported: undefined, fontSize: 20 });
  const [work] = folders(dir, "work");
  const sample = wtFile(dir);
  const args = ["--wt-settings", sample];
  let one = await app.start(state, { args });

  const imported = stored(state);
  check(imported.appearanceImported === true, "no marker");
  check(imported.fontSize === 20, `the changed size became ${imported.fontSize}`);
  check(imported.colorScheme === DUSK.name && imported.copyOnSelect === true, JSON.stringify(imported));
  check(imported.cursorShape === "underline" && imported.fontWeight === "300", JSON.stringify(imported));
  check(existsSync(join(state, "settings.v2.json")), "no copy of the old settings");

  await addProject(one, work, 1);
  const shown = await look(one);
  check(shown.fontFamily === '"Consolas", "Cascadia Mono", monospace', shown.fontFamily);
  check(shown.fontSize === 20 && shown.fontWeight === "300" && shown.cursorStyle === "underline", JSON.stringify(shown));
  check(shown.theme.background === DUSK.background && shown.theme.magenta === DUSK.purple, "the theme");
  check(shown.area === "rgb(30, 40, 56)" && shown.viewport === shown.area, `around: ${shown.area}, ${shown.viewport}`);
  check(await fits(one), `cell ${JSON.stringify(await cell(one))}`);
  await gone(await app.quit(one));

  // Once only, whatever the file says now.
  wtFile(dir, { scheme: "Campbell", copyOnSelect: false });
  one = await app.start(state, { args });
  check(stored(state).colorScheme === DUSK.name && stored(state).copyOnSelect === true, "imported twice");

  // With the default size again the preview of the import is all change.
  await change(one, { fontSize: 14 });
  await app.command(one, "tabCreate", (await app.ui(one)).snapshot.projects[0].id, null);
  await app.type(one, node("colors.mjs"));
  await app.sees(one, /COLORS-DONE/);
  await capture(one, "terminal-imported-scheme.png");

  await click(one, "Settings");
  await app.evaluate(one, `document.querySelector("#appearance-title").scrollIntoView()`);
  const preview = await askImport(one);
  for (const part of [sample, "Color scheme", "Sample Dusk", "Campbell", "Copy on select", "16 px"]) {
    check(preview.includes(part), `the preview lacks ${part}: ${preview}`);
  }
  await capture(one, "settings-appearance.png", 1500);
  await click(one, "Cancel");
  check(stored(state).colorScheme === DUSK.name, "Cancel applied it");
  await askImport(one);
  await click(one, "Apply");
  await until("the file", () => stored(state).colorScheme === "Campbell");
  check(stored(state).fontSize === 16 && stored(state).copyOnSelect === false, JSON.stringify(stored(state)));
  check((await askImport(one)).includes("Nothing to change"), await said(one));
  await click(one, "OK");
  rmSync(sample);
  check((await askImport(one)).includes("No settings of Windows Terminal"), await said(one));
  await app.evaluate(one, "__dogear.closeSettings()");
  const after = await look(one);
  check(after.theme.background === "#0c0c0c" && after.fontSize === 16, JSON.stringify(after));
  await gone(await app.quit(one));
  return "imported once, the changed size kept; preview, cancel, apply, nothing to change, no file";
}

async function liveLook(dir) {
  const state = stateWith(dir, {});
  const [work] = folders(dir, "work");
  const one = await app.start(state);
  const project = await addProject(one, work, 2);
  await app.type(one, node("lines.mjs", "600"));
  await app.sees(one, /END-OF-LINES/);
  const before = await look(one);
  check(before.webgl, "the terminal is not drawn with WebGL");
  check(before.lines > 600, `${before.lines} lines`);

  const scheme = {
    name: "E2E", background: "#203040", foreground: "#00ff7f", cursor: "#ff00ff", selection: "#ffffff",
    black: "#000000", red: "#ff0000", green: "#00ff00", yellow: "#ffff00", blue: "#0000ff",
    purple: "#800080", cyan: "#00ffff", white: "#c0c0c0", brightBlack: "#808080", brightRed: "#ff8080",
    brightGreen: "#80ff80", brightYellow: "#ffff80", brightBlue: "#8080ff", brightPurple: "#ff80ff",
    brightCyan: "#80ffff", brightWhite: "#ffffff",
  };
  check((await change(one, { customSchemes: [scheme], colorScheme: "E2E", cursorShape: "bar" })) === null, "not saved");
  await until("the new colours", async () => (await painted(one, scheme.background)).share > 0.5);
  check((await painted(one, scheme.foreground)).count > 50, "the text kept its colour");

  await change(one, { fontFamily: "Courier New", fontSize: 19, fontWeight: "bold" });
  await until("the new cell size", () => fits(one, '"Courier New"'));
  const after = await look(one);
  check(after.cursorStyle === "bar" && after.fontWeight === "bold", JSON.stringify(after));
  check(after.cols < before.cols, `no new fit: ${before.cols} then ${after.cols} columns`);
  check(after.lines >= before.lines, `the scrollback shrank from ${before.lines} to ${after.lines}`);
  check((await painted(one, scheme.background)).share > 0.5, "not redrawn after the font");
  await sameSize(one, dir);

  // The other terminal was hidden all along.
  await app.command(one, "tabActivate", project.tabs[0].id);
  const hidden = await look(one);
  check(hidden.fontSize === 19 && hidden.theme.background === scheme.background, JSON.stringify(hidden));
  await until("its cell size", () => fits(one, '"Courier New"'));
  await sameSize(one, dir);

  // A font that is missing when it is asked for, and arrives later.
  await change(one, { fontFamily: "DogEar Late, Consolas" });
  await until("the next font", () => fits(one, "Consolas"));
  await app.evaluate(
    one,
    `(async () => { const face = new FontFace("DogEar Late", "local('Courier New')"); document.fonts.add(face); await face.load(); })()`,
  );
  await until("the late font", () => fits(one, '"Courier New"'));
  await sameSize(one, dir);
  await gone(await app.quit(one));
  return "scheme, font and cursor on both terminals, scrollback kept, late font measured";
}

/** What the Font size field of the settings screen holds. */
async function sizeField(one) {
  await click(one, "Settings");
  const value = await until("the field", () =>
    app.evaluate(
      one,
      `[...document.querySelectorAll("form label")].find((l) => l.querySelector("span")?.textContent === "Font size")?.querySelector("input").value`,
    ),
  );
  await app.evaluate(one, "__dogear.closeSettings(); new Promise((r) => setTimeout(r, 50))");
  return value;
}

async function zooming(dir) {
  // Not the default, so that Ctrl+0 is seen to go back to what is saved.
  const state = stateWith(dir, { fontSize: 16 });
  const [work] = folders(dir, "work");
  const one = await app.start(state);
  const project = await addProject(one, work, 2);
  await app.type(one, node("lines.mjs", "300"));
  await app.sees(one, /END-OF-LINES/);
  const { lines } = await look(one);
  const program = await hexProgram(one, join(dir, "hex.txt"));
  await app.evaluate(one, "__dogear.focusTerminal(); new Promise((r) => setTimeout(r, 50))");

  const size = async () => (await look(one)).fontSize;
  const keys = [
    ["Ctrl+=", ["=", "Equal", 187, { modifiers: CTRL }], 17],
    ["Ctrl+Shift+=", ["+", "Equal", 187, { modifiers: CTRL | SHIFT }], 18],
    ["Ctrl+-", ["-", "Minus", 189, { modifiers: CTRL }], 17],
    ["Ctrl+0", ["0", "Digit0", 48, { modifiers: CTRL }], 16],
    ["Ctrl+keypad +", ["+", "NumpadAdd", 107, { modifiers: CTRL }], 17],
    ["Ctrl+keypad -", ["-", "NumpadSubtract", 109, { modifiers: CTRL }], 16],
    ["Ctrl+keypad -", ["-", "NumpadSubtract", 109, { modifiers: CTRL }], 15],
    ["Ctrl+keypad 0", ["0", "Numpad0", 96, { modifiers: CTRL }], 16],
  ];
  for (const [name, args, wanted] of keys) {
    await app.press(one, ...args);
    check((await size()) === wanted, `${name}: ${await size()} instead of ${wanted}`);
  }
  check((await program.next(400, false)) === "", "a zoom key reached the program");
  await app.press(one, "_", "Minus", 189, { modifiers: CTRL | SHIFT });
  check((await program.next(300)) === "1f", "Ctrl+_ did not reach the program");
  check((await size()) === 16, "Ctrl+_ zoomed");

  const at = await app.onTerminal(one, `const r = element.getBoundingClientRect(); return { x: r.x + 100, y: r.y + 100 };`);
  const wheel = (deltaY) =>
    one.page.send("Input.dispatchMouseEvent", { type: "mouseWheel", ...at, deltaX: 0, deltaY, modifiers: CTRL });
  for (const delta of [-100, -100, -100, 100]) await wheel(delta);
  await until("two steps up", async () => (await size()) === 18);
  check((await program.next(300, false)) === "", "the wheel reached the program");
  check((await look(one)).lines >= lines, "scrollback lost");
  await until("the cell size", () => fits(one));
  await program.end();
  await sameSize(one, dir);
  // For the window: the terminal that was hidden has it too.
  await app.command(one, "tabActivate", project.tabs[0].id);
  check((await size()) === 18, "the hidden terminal kept its size");
  await sameSize(one, dir);

  // Never saved: not in the file, nor in the settings screen, also after a save of something else.
  check((await current(one)).fontSize === 16 && stored(state).fontSize === 16, "the zoom was saved");
  check((await sizeField(one)) === "16", "the form shows the zoomed size");
  await change(one, { scrollback: 4000 });
  check((await size()) === 18, "a save of something else ended the zoom");
  check(stored(state).fontSize === 16, "the zoom was saved with something else");
  await change(one, { fontSize: 20 });
  check((await size()) === 20, `a new saved size: ${await size()}`);
  await app.evaluate(one, "__dogear.focusTerminal(); new Promise((r) => setTimeout(r, 50))");
  await app.press(one, "-", "Minus", 189, { modifiers: CTRL });
  check((await size()) === 19, "zoom from the new size");
  await gone(await app.quit(one));

  // Nothing of it survives a restart.
  const again = await app.start(state);
  await app.running(again, [project.tabs[0].id]);
  check((await look(again)).fontSize === 20, "the zoom survived a restart");
  await gone(await app.quit(again));
  return "keys and wheel; never saved; Ctrl+0 and a new size end it; Ctrl+_ reaches the program";
}

const stubClipboard = (one) =>
  app.evaluate(
    one,
    `window.__copied = []; window.__reads = 0; window.__clip = { text: "", types: [] };
     navigator.clipboard.writeText = async (text) => { __copied.push(text); };
     navigator.clipboard.readText = async () => { __reads += 1; return __clip.text; };
     navigator.clipboard.read = async () => [{ types: __clip.types }];
     window.__events = []; window.__menus = 0;
     addEventListener("contextmenu", (event) => __events.push(event), true);
     addEventListener("contextmenu", (event) => { if (!event.defaultPrevented) __menus += 1; event.preventDefault(); });
     0`,
  );

const clip = (one, text, types = []) => app.evaluate(one, `__clip = ${JSON.stringify({ text, types })}; 0`);
const copied = (one) => app.evaluate(one, "__copied.splice(0)");
/** Menus that would have opened, and right clicks whose menu was stopped. */
const menus = (one) =>
  app.evaluate(one, "({ open: __menus, stopped: __events.splice(0).filter((e) => e.defaultPrevented).length })");

async function rightClick(one, modifiers = 0) {
  const at = await app.onTerminal(one, `const r = element.getBoundingClientRect(); return { x: r.x + 200, y: r.y + 120 };`);
  const mouse = (type, more) => one.page.send("Input.dispatchMouseEvent", { type, ...at, modifiers, button: "right", ...more });
  await mouse("mousePressed", { buttons: 2, clickCount: 1 });
  await mouse("mouseReleased", { clickCount: 1 });
  await sleep(200);
}

const PATH = "C:\\synthetic\\my dir\\fișier ă.txt";

async function copyOnSelect(dir) {
  const state = stateWith(dir, { copyOnSelect: true, cleanCopiedText: false });
  const [work] = folders(dir, "work");
  const one = await app.start(state);
  await stubClipboard(one);
  await addProject(one, work, 1);
  const line = "alpha.beta/gamma-delta one two";
  await app.type(one, `cls && echo ${line}`);
  // Not the typed command, which holds the same words until the screen is cleared.
  await app.sees(one, /^alpha\..* one two/m);
  const wrong = [];
  const gives = async (name, wanted, ...gesture) => {
    await select(one, ...gesture);
    const got = await copied(one);
    if (JSON.stringify(got) !== JSON.stringify(wanted)) wrong.push(`${name}: ${JSON.stringify(got)}`);
  };
  await gives("a drag", ["alpha"], [0, "alpha"], [5, "alpha"]);
  await gives("a click", [], [3, "alpha"], undefined);
  await gives("a double click stops at . and /", ["beta"], [7, "alpha"], undefined, { clicks: 2 });
  await gives("and at -", ["gamma"], [12, "alpha"], undefined, { clicks: 2 });
  // Each release of a triple click copies what is selected by then.
  await select(one, [7, "alpha"], undefined, { clicks: 3 });
  check((await copied(one)).at(-1) === line, "triple click");
  check(wrong.length === 0, wrong.join("; "));

  const program = await hexProgram(one, join(dir, "hex.txt"));
  await copied(one);
  await clip(one, `${PATH}\r\n`);
  await rightClick(one);
  const pasted = await program.next();
  check(pasted === hex(PATH), `right click pasted ${pasted}`);
  check(!(await app.ui(one)).dialog, "a dialog for one line");
  check(JSON.stringify(await menus(one)) === '{"open":0,"stopped":1}', "a menu after the paste");

  await clip(one, "first\nsecond");
  await rightClick(one);
  await until("the confirmation", async () => (await app.ui(one)).dialog?.type === "paste");
  await app.evaluate(one, "__dogear.cancelDialog()");
  check((await program.next(400, false)) === "", "a cancelled paste arrived");

  await clip(one, "", ["image/png"]);
  await rightClick(one);
  check((await program.next()) === hex("\x1bv"), "a picture did not ask for Alt+V");
  await menus(one);

  await change(one, { copyOnSelect: false });
  const reads = await app.evaluate(one, "__reads");
  await select(one, [0, "HEX-READY"], [9, "HEX-READY"]);
  check((await copied(one)).length === 0, "copied although off");
  await rightClick(one);
  check((await app.evaluate(one, "__reads")) === reads, "read the clipboard although off");
  check((await menus(one)).open === 1, "no menu as before");
  check((await program.next(300, false)) === "", "something arrived");
  await program.end();
  await gone(await app.quit(one));
  return "drag, double and triple click; right click pastes a path, asks for lines, sends Alt+V";
}

/** What a copy from the menu of the page puts on the clipboard; the real one is not written. */
const menuCopy = (one, type = "copy") =>
  app.onTerminal(
    one,
    `const data = new DataTransfer();
     const event = new ClipboardEvent("${type}", { clipboardData: data, bubbles: true, cancelable: true });
     terminal.textarea.dispatchEvent(event);
     return { prevented: event.defaultPrevented, types: data.types.length, text: data.getData("text/plain") };`,
  );

async function cleanCopy(dir) {
  const state = stateWith(dir, { copyOnSelect: true });
  const [work] = folders(dir, "work");
  const one = await app.start(state);
  await stubClipboard(one);
  await addProject(one, work, 1);
  const show = join(dir, "show.cmd");
  writeFileSync(show, "@echo off\r\ncls\r\necho   first-row   \r\necho     second-row\r\necho.\r\necho END-OF-ROWS\r\n");
  await app.type(one, `"${show}"`);
  await app.sees(one, /^END-OF-ROWS/m);

  const wanted = JSON.stringify("first-row\r\n  second-row");
  const dragged = () => select(one, [0, "  first-row"], [14, "    second-row"]);
  const gives = async (name, text) => {
    const got = JSON.stringify(text);
    check(got === wanted, `${name}: ${got}`);
  };
  await dragged();
  await gives("copy on select", (await copied(one)).at(-1));
  await gives("the menu", (await menuCopy(one)).text);
  await gives("the cut of the menu", (await menuCopy(one, "cut")).text);
  for (const [name, modifiers] of [["Ctrl+C", CTRL], ["Ctrl+Shift+C", CTRL | SHIFT]]) {
    await change(one, { copyOnSelect: false });
    await dragged();
    await copied(one);
    const key = { key: "c", code: "KeyC", windowsVirtualKeyCode: 67, modifiers };
    await one.page.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...key });
    await one.page.send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
    await gives(name, (await copied(one)).at(-1));
  }
  await change(one, { copyOnSelect: true });

  // A block, with Alt.
  await select(one, [0, "  first-row"], [14, "    second-row"], { modifiers: ALT });
  await gives("a block", (await copied(one)).at(-1));

  // Nothing but blank space: the clipboard is left as it is.
  await select(one, [20, "  first-row"], [30, "  first-row"]);
  check((await copied(one)).length === 0, "blank space was copied");
  const blank = await menuCopy(one);
  check(blank.prevented && blank.types === 0, `the menu over blank space: ${JSON.stringify(blank)}`);

  await change(one, { cleanCopiedText: false });
  await dragged();
  const raw = (await copied(one)).at(-1);
  check(raw === "  first-row\r\n    second-row", `off: ${JSON.stringify(raw)}`);
  check((await menuCopy(one)).text.startsWith("  first-row   "), "off: the menu");
  await gone(await app.quit(one));
  return "copy on select, Ctrl+C, Ctrl+Shift+C, menu copy and cut, a block; blank space; off";
}

async function mouseProgram(dir) {
  const state = stateWith(dir, { copyOnSelect: true });
  const [work] = folders(dir, "work");
  const one = await app.start(state);
  await stubClipboard(one);
  await addProject(one, work, 1);
  const program = await hexProgram(one, join(dir, "hex.txt"), true, true);
  await until("the mouse to be taken", () => app.onTerminal(one, `return terminal.modes.mouseTrackingMode !== "none";`));
  await program.next(400, false);
  const text = async () => Buffer.from(await program.next(300, false), "hex").toString();
  /** The buttons of the reports the program received: 0 left, 2 right, 35 a move, 64 the wheel. */
  const reports = async () => [...(await text()).matchAll(/\x1b\[<(\d+);\d+;\d+[Mm]/g)].map((m) => Number(m[1]));
  const selected = () => app.onTerminal(one, "return terminal.getSelection();");
  const words = "point-at-these";

  await select(one, [0, words], [5, words]);
  const plain = await reports();
  check(plain.includes(0), `the program did not get the drag: ${plain}`);
  check((await copied(one)).length === 0 && (await selected()) === "", "selected without Shift");

  await select(one, [0, words], [5, words], { modifiers: SHIFT });
  check(JSON.stringify(await copied(one)) === '["point"]', "Shift did not select");
  check(!(await reports()).some((button) => button !== 39), "the program got the Shift drag");
  const at = await app.onTerminal(one, `const r = element.getBoundingClientRect(); return { x: r.x + 300, y: r.y + 200 };`);
  const move = (x) => one.page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x + x, y: at.y });
  await move(0);
  await move(40);
  check((await selected()) === "point", "moving the mouse cleared the selection");
  await app.onTerminal(one, "terminal.clearSelection();");
  await move(0);
  check((await reports()).includes(35), "the program no longer gets moves");

  await clip(one, "from the clipboard");
  await rightClick(one);
  const right = await reports();
  check(right.filter((button) => button === 2).length === 2, `press and release for the program: ${right}`);
  check((await app.evaluate(one, "__reads")) === 0, "pasted over the program");
  check(JSON.stringify(await menus(one)) === '{"open":0,"stopped":1}', "a menu over the program");

  await rightClick(one, SHIFT);
  const got = await text();
  check(got.includes("\x1b[200~from the clipboard\x1b[201~"), `Shift+right click: ${JSON.stringify(got)}`);

  const wheel = (modifiers) =>
    one.page.send("Input.dispatchMouseEvent", { type: "mouseWheel", ...at, deltaX: 0, deltaY: -100, modifiers });
  await wheel(CTRL);
  await until("the zoom", async () => (await look(one)).fontSize === 15);
  check((await reports()).every((button) => button < 64), "the program got Ctrl+wheel");
  await wheel(0);
  check((await reports()).includes(64), "the program no longer gets the wheel");
  await program.end();
  await gone(await app.quit(one));
  return "drag, moves, right click and wheel go to the program; Shift selects and pastes";
}

export default [
  ["appearance: import from Windows Terminal", firstStart],
  ["appearance: live settings", liveLook],
  ["appearance: zoom", zooming],
  ["appearance: copy on select", copyOnSelect],
  ["appearance: clean copied text", cleanCopy],
  ["appearance: a program that takes the mouse", mouseProgram],
];

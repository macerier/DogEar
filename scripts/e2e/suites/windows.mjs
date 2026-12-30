// Secondary windows in the running application: opened from the menus, with live terminals and
// files in them, closed, remembered and made again. Nothing writes the clipboard.
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as app from "../lib/app.mjs";
import { check, E2E_EXE, gone, launch, onScreen, sleep, tree, until, waitExit, win } from "../lib/harness.mjs";
import {
  at, barTab, boxOf, choose, chord, click, clickOn, countResizes, drag, handle, header, hears, insert, layoutOf, line,
  menuItems, middle, mouse, openMenu, paneOf, sizesTold, textOf,
} from "../lib/panes.mjs";
import { compareLines, hexProgram, node } from "../lib/terminal.mjs";
import { addProject, cmdState, folders } from "./basic.mjs";

const json = JSON.stringify;

export async function setUp(dir, count) {
  const state = cmdState(dir);
  const one = await app.start(state);
  const [path] = folders(dir, "alpha");
  const project = await addProject(one, path, count);
  await app.sees(one, />/);
  return { one, state, path, ids: project.tabs.map((t) => t.id) };
}

export const windowsOf = async (one) => (await app.ui(one)).snapshot.windows;
export const nativeWindows = async (one) =>
  (await win("windows", one.pid)).filter((w) => w.visible && / - DogEar$/.test(w.title) && w.cls !== "#32770");

/** From the menu of the tab, in the window that shows it. */
export async function moveOut(one, tab, from = one) {
  await openMenu(from, barTab(tab));
  await choose(from, "Move to new window");
  const { id } = await until("the window in the state", async () =>
    (await windowsOf(one)).find((w) => w.tabs.length === 1 && w.tabs[0] === tab));
  const there = await app.windowOf(one, id);
  await until("the tab in the window", async () => {
    const { terminals, editors } = await layoutOf(there);
    return terminals[tab] ?? editors[tab];
  });
  return there;
}

export const keyboardOn = (there, tab) =>
  until("the keyboard on the tab", async () => (await layoutOf(there)).keyboard === tab, 8000);

export async function moveBack(one, there, tab) {
  await openMenu(there, barTab(tab));
  await choose(there, "Move to main window");
  await until("the tab in the main window", async () => (await layoutOf(one)).terminals[tab] ?? (await layoutOf(one)).editors[tab]);
}

const terminalOf = (one, tab, body) =>
  app.evaluate(one, `(() => { const terminal = document.querySelector('.terminal[data-tab="${tab}"]').__terminal; ${body} })()`);

/** The size its program is told, which must be the one on screen. */
async function told(there, dir, tab) {
  const file = join(dir, `size-${Date.now()}.json`);
  await click(there, middle(await paneOf(there, tab)));
  await keyboardOn(there, tab);
  await line(there, node("size.mjs", `"${file}"`));
  const size = await until("the size of the program", () => existsSync(file) && JSON.parse(readFileSync(file, "utf8")));
  const { cols, rows } = await paneOf(there, tab);
  check(size.cols === cols && size.rows === rows, `program ${size.cols}x${size.rows}, terminal ${cols}x${rows}`);
  return `${cols}x${rows}`;
}

const linesOf = async (one, tab) => (await textOf(one, tab)).split("\n").map((l) => l.trimEnd());

async function flood(dir) {
  const { one, ids: [, b] } = await setUp(dir, 2);
  const loaded = () => app.evaluate(one, "performance.getEntriesByType('resource').some((r) => /workWindow/.test(r.name))");
  check(!(await loaded()), "the code of the windows was loaded before the first one");
  const LINES = 4500;
  const before = (await app.shells(one)).map((p) => p.pid).sort().join();
  const generation = (await app.ui(one)).runtime[b].generation;
  await countResizes(one);
  await app.type(one, node("lines.mjs", String(LINES), "15", "5"));
  const sizes = [];
  for (let i = 0; i < 3; i++) {
    const there = await moveOut(one, b);
    await sleep(300);
    sizes.push(await sizesTold(one));
    check((await layoutOf(one)).keyboard !== b && !(await layoutOf(one)).terminals[b], "the main window still shows it");
    await moveBack(one, there, b);
    await sleep(300);
    sizes.push(await sizesTold(one));
  }
  check(!/END-OF-LINES/.test(await textOf(one, b)), "the output ended before the moves did: nothing was tested");
  await hears(one, b, /END-OF-LINES/, 60_000);
  const found = compareLines(await linesOf(one, b), LINES);
  check(!found.missing && !found.duplicated && !found.broken, `lines: ${json(found)}`);
  check(await loaded(), "it goes by another name: the check at the start says nothing");
  check(sizes.every((s) => s.length === 1), `sizes told at each move: ${json(sizes)}`);
  check((await app.shells(one)).map((p) => p.pid).sort().join() === before, "a shell was started or ended");
  check((await app.ui(one)).runtime[b].generation === generation, "the program was started again");
  check((await nativeWindows(one)).length === 0, "a window was left");

  // The view stays where the user left it: at a change of height xterm.js keeps its last row, give
  // or take the empty one under the prompt. What is typed arrives.
  await terminalOf(one, b, "terminal.scrollToLine(1000)");
  const last = (where) =>
    terminalOf(where, b, "const { active } = terminal.buffer; return active.getLine(active.viewportY + terminal.rows - 1).translateToString(true)");
  const was = await last(one);
  const there = await moveOut(one, b);
  const now = await last(there);
  const number = (text) => Number(/^L(\d+)/.exec(text)[1]);
  check(Math.abs(number(now) - number(was)) <= 1, `the view moved from ${was} to ${now}`);
  await keyboardOn(there, b);
  await line(there, "set /a 6*7*1000");
  await hears(there, b, /42000/);
  const size = await told(there, dir, b);
  await win("close", (await nativeWindows(one))[0].hwnd);
  await until("the window to go", async () => !(await nativeWindows(one)).length);
  await gone(await app.quit(one));
  return `${LINES} lines whole after 6 moves under output, one size each; ${size} in the window`;
}

async function withMouse(dir) {
  const { one, ids: [, b] } = await setUp(dir, 2);
  const program = await hexProgram(one, join(dir, "hex.txt"), false, true);
  const there = await moveOut(one, b);
  await program.next(400, false);
  const box = await paneOf(there, b);
  const [from, to] = [at(box, 0.3, 0.3), at(box, 0.5, 0.5)];
  await mouse(there, "mouseMoved", from);
  await mouse(there, "mousePressed", from, { buttons: 1 });
  await mouse(there, "mouseMoved", to, { buttons: 1 });
  await mouse(there, "mouseReleased", to);
  const reports = Buffer.from(await program.next(400), "hex").toString();
  check(/\x1b\[<0;\d+;\d+M/.test(reports) && /\x1b\[<32;\d+;\d+M/.test(reports) && /\x1b\[<0;\d+;\d+m/.test(reports), `reports: ${json(reports)}`);
  await moveBack(one, there, b);
  await program.next(400, false);
  const back = middle(await paneOf(one, b));
  await click(one, back);
  const again = Buffer.from(await program.next(400), "hex").toString();
  check(/\x1b\[<0;\d+;\d+M/.test(again) && /\x1b\[<0;\d+;\d+m/.test(again), `reports after the way back: ${json(again)}`);
  await program.end();
  await gone(await app.quit(one));
}

/** Two windows and the main one, typed in by turns. */
async function typing(dir) {
  const { one, ids: [a, b, c, d] } = await setUp(dir, 4);
  const first = await moveOut(one, d);
  const second = await moveOut(one, c);
  check((await nativeWindows(one)).length === 2, "not two windows");
  const main = (await app.ui(one)).snapshot.projects[0].activeTabId;
  check([a, b].includes(main), "the main window shows a tab of a window");
  const all = [[one, main], [first, d], [second, c]];
  for (const [i, [where, tab]] of [...all, ...all, ...all].entries()) {
    await click(where, middle(await paneOf(where, tab)));
    await insert(where, `rem w${i}w `);
  }
  for (const [n, [where, tab]] of all.entries()) {
    await hears(where, tab, new RegExp(`w${n + 6}w`));
    const got = [...(await textOf(where, tab)).matchAll(/w(\d)w/g)].map((m) => Number(m[1]));
    check(json(got) === json([n, n + 3, n + 6]), `window ${n} has ${json(got)}`);
    await chord(where, "Escape");
  }
  // A shortcut acts on the window it is pressed in.
  await clickOn(first, ".add");
  await until("the menu", async () => (await menuItems(first)).length);
  check(!(await menuItems(one)).length && !(await menuItems(second)).length, "the menu is in another window too");
  await chord(first, "Escape");
  await click(first, middle(await paneOf(first, d)));
  await chord(first, "Ctrl+Shift+T");
  const made = await until("the new tab in that window", async () => (await windowsOf(one)).find((w) => w.id === first.id && w.tabs.length === 2));
  await app.running(one, made.tabs);
  await keyboardOn(first, made.activeTabId);
  // The bar has an order of its own, which a drag changes.
  const [left, right] = await Promise.all(made.tabs.map((id) => boxOf(first, `.bar [data-row="tab:${id}"]`)));
  await drag(first, { x: left.x + 30, y: left.y + 16 }, { x: right.x + right.width - 10, y: right.y + 16 });
  await until("the other order there", async () =>
    json((await windowsOf(one)).find((w) => w.id === first.id).tabs) === json([...made.tabs].reverse()));
  await chord(first, "Ctrl+Shift+E");
  await until("two panes there", async () => Object.keys((await layoutOf(first)).headers).length === 2);
  check(!Object.keys((await layoutOf(one)).headers).length, "the main window was split");
  // The menu of a header, to a window of its own.
  await openMenu(first, header(made.activeTabId));
  await choose(first, "Move to new window");
  await until("a third window", async () => (await nativeWindows(one)).length === 3);

  // The X: the tabs go back, hidden; nothing is asked, stopped or changed on screen.
  const shells = (await app.shells(one)).length;
  const third = (await nativeWindows(one)).map((w) => w.hwnd);
  for (const hwnd of third) await win("close", hwnd);
  await until("every window to go", async () => !(await nativeWindows(one)).length && !(await windowsOf(one)).length);
  const { dialog, snapshot } = await app.ui(one);
  check(!dialog && snapshot.projects[0].activeTabId === main, "something was asked or shown");
  check((await app.shells(one)).length === shells, "a terminal ended");
  await gone(await app.quit(one));
}

async function unsavedFile(dir) {
  const { one, path } = await setUp(dir, 1);
  const file = join(path, "notes.txt");
  writeFileSync(file, "one\ntwo\nthree\n");
  await app.evaluate(one, `__dogear.openFile(${json(file)})`);
  const tab = (await app.ui(one)).snapshot.projects[0].activeTabId;
  const text = (where) => app.evaluate(where, `document.querySelector('.editing:not(.off) .cm-content')?.innerText ?? ""`);
  await until("the text", async () => /three/.test(await text(one)));
  await click(one, at(await paneOf(one, tab), 0.4, 0.05));
  await insert(one, "FIRST ");
  await sleep(700);
  await insert(one, "SECOND ");
  const there = await moveOut(one, tab);
  await until("the unsaved text there", async () => /FIRST SECOND|SECOND/.test(await text(there)));
  await until("the keyboard in the editor", () => app.evaluate(there, "!!document.activeElement.closest('.cm-editor')"));
  await chord(there, "Ctrl+Z");
  await until("the undo there", async () => /FIRST/.test(await text(there)) && !/SECOND/.test(await text(there)));
  await insert(there, "THIRD ");
  await win("close", (await nativeWindows(one))[0].hwnd);
  await until("the window to go", async () => !(await windowsOf(one)).length);
  await clickOn(one, barTab(tab));
  await until("the text back in the main window", async () => /THIRD/.test(await text(one)));
  await until("the keyboard in the editor", () => app.evaluate(one, "!!document.activeElement.closest('.cm-editor')"));
  await chord(one, "Ctrl+Z");
  await until("the undo back there", async () => !/THIRD/.test(await text(one)) && /FIRST/.test(await text(one)));
  await chord(one, "Ctrl+Z");
  await until("the first undo", async () => !/FIRST/.test(await text(one)));
  check(readFileSync(file, "utf8") === "one\ntwo\nthree\n", "the file was written");
  await gone(await app.quit(one));
}

export const placeOf = ({ x, y, width, height }) => json([x, y, width, height]);

async function remembered(dir) {
  const { one: first, state, ids: [, b, c] } = await setUp(dir, 3);
  let one = first;
  await moveOut(one, c);
  let [w] = await nativeWindows(one);
  await win("place", w.hwnd, "300,200,820,560");
  [w] = await nativeWindows(one);
  const lone = placeOf(w);
  await moveOut(one, b);
  const other = (await nativeWindows(one)).find((n) => n.hwnd !== w.hwnd);
  await win("place", other.hwnd, "150,120,700,500");
  await sleep(300);
  const normal = placeOf((await nativeWindows(one)).find((n) => n.hwnd === other.hwnd));
  await win("maximize", other.hwnd);
  await until("the maximised bounds", async () => (await windowsOf(one)).length === 2 && (await nativeWindows(one)).some((n) => n.zoomed));
  await sleep(300);
  await gone(await app.quit(one));

  one = await app.start(state);
  await until("both windows", async () => (await nativeWindows(one)).length === 2);
  const [small, large] = [false, true].map((zoomed) => async () => (await nativeWindows(one)).find((n) => n.zoomed === zoomed));
  check(placeOf(await small()) === lone, `the window is at ${placeOf(await small())}, not ${lone}`);
  check(await large(), "the maximised window came back normal");
  for (const saved of await windowsOf(one)) {
    const there = await app.windowOf(one, saved.id);
    const [tab] = saved.tabs;
    await app.running(one, [tab]);
    await hears(there, tab, />/);
    // What the program was started with is what is on screen.
    await told(there, dir, tab);
  }
  const { hwnd } = await large();
  await win("restore", hwnd);
  await until("the normal bounds of the maximised one", async () => {
    const now = (await nativeWindows(one)).find((n) => n.hwnd === hwnd);
    return !now.zoomed && placeOf(now) === normal;
  });
  await gone(await app.quit(one));

  // A monitor that is gone.
  const file = join(state, "state.json");
  const saved = JSON.parse(readFileSync(file, "utf8"));
  for (const each of saved.windows) Object.assign(each.bounds, { x: 30_000, y: 9000, maximized: false });
  writeFileSync(file, json(saved));
  one = await app.start(state);
  await until("both windows", async () => (await nativeWindows(one)).length === 2);
  for (const n of await nativeWindows(one)) check(n.x < 20_000 && n.y < 8000, `a window is out of reach at ${placeOf(n)}`);

  // A second start of the application brings the main one, and opens nothing.
  await win("minimize", one.window.hwnd);
  const second = launch(E2E_EXE, { stateDir: state });
  check((await waitExit(second)) === 0, `second start: ${second.exitCode}`);
  await until("the main window back", async () => (await win("windows", one.pid)).some((n) => n.hwnd === one.window.hwnd && !n.iconic));
  check((await nativeWindows(one)).length === 2, "the second start changed the windows");
  await gone(await app.quit(one));
}

/** Each program of a page that loads is started with the size it keeps. */
async function reloaded(dir) {
  const { one, ids: [a, b, c] } = await setUp(dir, 3);
  await moveOut(one, b);
  await win("maximize", (await nativeWindows(one))[0].hwnd);
  await moveOut(one, c);
  await sleep(300);
  await one.page.send("Page.enable");
  await one.page.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `window.__told = []; const real = window.fetch;
      window.fetch = (url, init) => { const name = String(url).split("/").pop();
        if (["pty_start", "pty_resize"].includes(name)) { const { tabId, cols, rows } = JSON.parse(init.body); __told.push([name, tabId, cols + "x" + rows]); }
        return real(url, init); };`,
  });
  const before = (await windowsOf(one)).map((w) => w.id).join();
  await app.evaluate(one, "void location.reload()").catch(() => {});
  await sleep(500);
  await app.ready(one);
  await until("both windows", async () => (await nativeWindows(one)).length === 2);
  check((await windowsOf(one)).map((w) => w.id).join() === before, "the windows are other ones");
  await app.running(one, [a, b, c]);
  await sleep(1000);
  const asked = await app.evaluate(one, "__told");
  check(json(asked.map(([name]) => name)) === json(["pty_start", "pty_start", "pty_start"]), `told: ${json(asked)}`);
  for (const { id, tabs: [tab] } of await windowsOf(one)) {
    const { cols, rows } = await paneOf(await app.windowOf(one, id), tab);
    check(asked.some(([, t, size]) => t === tab && size === `${cols}x${rows}`), `${cols}x${rows} on screen: ${json(asked)}`);
  }
  await gone(await app.quit(one));
}

/** While the page is busy with something else, the X of a window works all the same. */
async function hanging(dir) {
  const { one, ids: [, b, c] } = await setUp(dir, 3);
  await moveOut(one, b);
  const other = await moveOut(one, c);
  const [first] = (await nativeWindows(one)).filter((w) => w.title.startsWith("Shell 2"));
  check(first, `titles: ${(await nativeWindows(one)).map((w) => w.title)}`);
  await app.evaluate(one, "void setTimeout(() => { const end = Date.now() + 9000; while (Date.now() < end); })");
  await sleep(200);
  const asked = Date.now();
  await win("close", first.hwnd);
  await until("the window to go", async () => (await nativeWindows(one)).length === 1, 8500, 100);
  const took = Date.now() - asked;
  check(took > 4000, `it went after ${took} ms: the page was not hanging`);
  // The terminal was in a document that is gone. It goes on in the main window.
  await until("the page again", async () => (await windowsOf(one)).length === 1, 15_000);
  await clickOn(one, barTab(b));
  await keyboardOn(one, b);
  await line(one, "set /a 6*7*1000");
  await hears(one, b, /42000/);
  await click(other, middle(await paneOf(other, c)));
  await line(other, "set /a 6*7*1000");
  await hears(other, c, /42000/);
  await gone(await app.quit(one));
  return `closed after ${took} ms`;
}

/** The marks in the main window lead to the other; a question stays where it was asked. */
async function backAndForth(dir) {
  const { one, ids: [, b] } = await setUp(dir, 2);
  const there = await moveOut(one, b);
  const [{ hwnd }] = await nativeWindows(one);
  // They are listed from the front to the back; an invisible desktop has no foreground window.
  const front = (wanted, what) =>
    until(`${what} in front`, async () => {
      const shown = (await win("windows", one.pid)).filter((w) => w.visible && !w.iconic && /DogEar$/.test(w.title));
      return shown[0]?.hwnd === wanted;
    }, 5000).catch(async (error) => {
      const seen = await app.evaluate(one, `JSON.stringify([__dogear.keyboard.window, __ui().focused])`);
      const list = (await win("windows", one.pid)).filter((w) => w.visible && /DogEar$/.test(w.title)).map((w) => `${w.hwnd} ${w.title} ${w.iconic}`);
      throw new Error(`${error.message}; keyboard ${seen} main ${one.window.hwnd} other ${hwnd} order ${list.join(" | ")}`);
    });
  await front(hwnd, "the new window");
  await win("minimize", hwnd);
  await clickOn(one, barTab(b));
  await until("the window restored", async () => !(await nativeWindows(one))[0].iconic);
  await front(hwnd, "the window of the tab");
  await keyboardOn(there, b);
  check(!(await layoutOf(one)).terminals[b], "the main window took the tab");

  await line(there, "ping -t 127.0.0.1");
  await hears(there, b, /127\.0\.0\.1: bytes/);
  await chord(there, "Ctrl+Shift+W");
  await until("the question", () => boxOf(there, "dialog[open]"));
  check(!(await boxOf(one, "dialog")), "the question is in the main window");
  check(await app.evaluate(one, "document.body.inert"), "the main window takes input meanwhile");
  await chord(there, "Escape");
  await until("the answer", async () => !(await boxOf(there, "dialog")));
  await keyboardOn(there, b);
  await app.press(there, "c", "KeyC", 67, { modifiers: 2 });
  // An invisible desktop now and then raises a restored window and leaves the main one the active
  // one. Asked to the front then, the main one stays where it is, so only the asking is checked.
  const handedOver = await app.evaluate(one, "__ui().focused.main === false");
  await app.evaluate(one, `(() => { const real = __dogear.backend.windowFocus; window.__asked = [];
    __dogear.backend.windowFocus = (id) => (__asked.push(id), real(id)); })()`);
  await chord(there, "F6");
  await until("the main window asked to the front", () => app.evaluate(one, "__asked.includes(null)"));
  if (handedOver) await front(one.window.hwnd, "the main window");
  await gone(await app.quit(one));
  if (!handedOver) return "the main window was still the active one: its place in front was not checked";
}

async function rendererLost(dir) {
  const { one, ids: [, b, c] } = await setUp(dir, 3);
  await moveOut(one, b);
  await moveOut(one, c);
  const before = (await windowsOf(one)).map((w) => [w.id, w.tabs]);
  const places = (await nativeWindows(one)).map(placeOf).sort().join();
  const pids = await app.rendererOf(one);
  const mine = (await tree(one.pid)).filter((p) => pids.includes(p.pid));
  check(mine.length === 1 && mine[0].renderer, `renderers: ${json(mine)}`);
  const stopped = await win("kill", 0, `${mine[0].pid}:${mine[0].created}`);
  check(stopped.length === 1, "the renderer was not stopped");
  await app.reconnect(one);
  await until("the windows back", async () => (await nativeWindows(one)).length === 2);
  check(json((await windowsOf(one)).map((w) => [w.id, w.tabs])) === json(before), "the windows are other ones");
  check((await nativeWindows(one)).map(placeOf).sort().join() === places, "the windows moved");
  for (const [id, [tab]] of before) {
    const there = await app.windowOf(one, id);
    await app.running(one, [tab]);
    await hears(there, tab, />/);
    await click(there, middle(await paneOf(there, tab)));
    await keyboardOn(there, tab);
    await line(there, "set /a 6*7*1000");
    await hears(there, tab, /42000/);
  }
  await gone(await app.quit(one));
}

async function webviewParts(dir) {
  const { one, ids: [, b] } = await setUp(dir, 2);
  const there = await moveOut(one, b);
  await keyboardOn(there, b);
  const found = await app.evaluate(there, `(async () => {
    const state = async (name) => (await navigator.permissions.query({ name })).state;
    // Whether it can be read, never what it holds.
    const read = await navigator.clipboard.readText().then(() => "read", (e) => String(e));
    return { read, reads: await state("clipboard-read"), writes: await state("clipboard-write"), focus: document.hasFocus(),
      visible: document.visibilityState, fonts: document.fonts?.status, secure: isSecureContext,
      cell: (() => { const s = document.querySelector(".terminal .xterm-screen").getBoundingClientRect(); return [s.width, s.height]; })() };
  })()`);
  await there.page.send("Input.imeSetComposition", { text: "にほ", selectionStart: 2, selectionEnd: 2 });
  await insert(there, "日本");
  await hears(there, b, /日本/);
  check(!/にほ/.test(await textOf(there, b)), "the composition itself was sent");
  check(found.read === "read" && found.fonts === "loaded" && found.focus, json(found));
  check(!(await boxOf(there, ".menu")), "a menu");
  await chord(there, "Escape");
  await gone(await app.quit(one));
  return json(found);
}

// Drags between windows. There is no real pointer: the page hears the moves of the debugging
// protocol, also outside itself, and the backend is told where they are by them.

/** Where what a window shows begins, on the screen. */
const originOf = async (hwnd) => {
  const [x, y] = await win("client", hwnd);
  return { x, y };
};

/** A point of the screen as the window with that handle has it, in CSS pixels. */
async function pointOf(hwnd, screen) {
  const origin = await originOf(hwnd);
  return { x: screen.x - origin.x, y: screen.y - origin.y };
}

/** A point of what `target` shows, as the window `source` has it. */
async function across(source, target, point) {
  const origin = await originOf(target);
  return pointOf(source, { x: origin.x + point.x, y: origin.y + point.y });
}

/** Presses on `from` and moves out to `to`, holding the button. */
async function lift(one, from, to, more = {}) {
  await mouse(one, "mouseMoved", from);
  await mouse(one, "mousePressed", from, { buttons: 1, ...more });
  await mouse(one, "mouseMoved", { x: from.x + 10, y: from.y }, { buttons: 1, ...more });
  await move(one, to, more);
}
async function move(one, to, more = {}) {
  await mouse(one, "mouseMoved", to, { buttons: 1, ...more });
  await sleep(250);
}
async function letGo(one, at, more = {}) {
  await mouse(one, "mouseReleased", at, more);
  await sleep(250);
}

const noteOf = (one) => app.evaluate(one, "document.querySelector('.drag-note')?.textContent ?? null");
const zonesIn = (...pages) => Promise.all(pages.map((p) => boxOf(p, ".zone").then((box) => !!box)));

/** The two windows side by side, so that a point is over one of them only. */
async function apart(one, main, other) {
  await win("place", main, "0,0,900,640");
  await win("place", other, "920,0,700,520");
  await sleep(300);
}

/** Of the empty desktop, under the windows of `apart`. */
const DESKTOP = { x: 1000, y: 700 };

async function draggedBetween(dir) {
  const { one, ids: [a, b, c] } = await setUp(dir, 3);
  const main = one.window.hwnd;
  await win("place", main, "0,0,900,640");
  await sleep(300);
  await clickOn(one, barTab(b));
  await keyboardOn(one, b);
  const pane = await paneOf(one, b);
  const source = await handle(one, barTab(b));
  const outside = await pointOf(main, { x: 1100, y: 300 });
  await lift(one, source, outside);
  check((await noteOf(one)) === "New window", `the note: ${await noteOf(one)}`);
  await letGo(one, outside);
  const made = await until("the window in the state", async () => (await windowsOf(one))[0]);
  check(json(made.tabs) === json([b]), `tabs: ${json(made.tabs)}`);
  const there = await app.windowOf(one, made.id);
  await keyboardOn(there, b);
  const [window] = await until("the window", async () => {
    const found = await nativeWindows(one);
    return found.length === 1 && found;
  });
  check(Math.abs(window.x + 80 - 1100) <= 4 && Math.abs(window.y + 15 - 300) <= 4, `it is at ${placeOf(window)}`);
  const size = await paneOf(there, b);
  check(Math.abs(size.width - pane.width) <= 2 && Math.abs(size.height - pane.height) <= 2, `${json(size)}, was ${json(pane)}`);
  check((await noteOf(one)) === null, "the note stayed");

  // A tab of the main bar onto the lower part of the pane there.
  await apart(one, main, window.hwnd);
  await hears(there, b, />/);
  const under = async () => across(main, window.hwnd, at(await paneOf(there, b), 0.5, 0.92));
  let point = await under();
  await lift(one, await handle(one, barTab(c)), point);
  check(json(await zonesIn(there, one)) === json([true, false]), `zones: ${json(await zonesIn(there, one))}`);
  await letGo(one, point);
  await until("two panes there", async () => Object.keys((await layoutOf(there)).headers).length === 2);
  check(json((await windowsOf(one))[0].tabs) === json([b, c]), "not both there");
  await keyboardOn(there, c);
  check(!(await boxOf(there, ".zone")), "the zone stayed");

  // Its header back onto the panes of the main window, at the right.
  const back = await across(window.hwnd, main, at(await boxOf(one, "[data-pane-area]"), 0.95, 0.5));
  await lift(there, await handle(there, header(c)), back);
  check(json(await zonesIn(there, one)) === json([false, true]), `zones: ${json(await zonesIn(there, one))}`);
  await letGo(there, back);
  await until("the tab in the main window", async () => (await windowsOf(one))[0]?.tabs.length === 1);
  await until("two panes here", async () => Object.keys((await layoutOf(one)).headers).length === 2);
  await keyboardOn(one, c);

  // And into the bar there, before the tab that is in it.
  const first = await across(main, window.hwnd, at(await boxOf(there, `.bar [data-row="tab:${b}"]`), 0.2, 0.5));
  await lift(one, await handle(one, barTab(a)), first);
  check(await boxOf(there, ".drop-line"), "no line in the other bar");
  await letGo(one, first);
  await until("the order", async () => json((await windowsOf(one))[0].tabs) === json([a, b]));
  check(!(await boxOf(there, ".drop-line")), "the line stayed");
  await gone(await app.quit(one));
}

async function aloneAndEscape(dir) {
  const { one, ids: [, b, c] } = await setUp(dir, 3);
  const main = one.window.hwnd;
  const there = await moveOut(one, b);
  const [window] = await nativeWindows(one);
  await apart(one, main, window.hwnd);
  const [{ id }] = await windowsOf(one);

  // Alone in it: the window goes where the tab is let go.
  const away = await pointOf(window.hwnd, DESKTOP);
  await lift(there, await handle(there, barTab(b)), away);
  check((await noteOf(there)) === "Move window", `the note: ${await noteOf(there)}`);
  await letGo(there, away);
  await until("the window moved", async () => {
    const [now] = await nativeWindows(one);
    return Math.abs(now.x + 80 - DESKTOP.x) <= 4;
  });
  check(json((await windowsOf(one)).map((w) => w.id)) === json([id]), "another window");

  await apart(one, main, window.hwnd);
  const over = await across(main, window.hwnd, at(await paneOf(there, b), 0.5, 0.92));
  await lift(one, await handle(one, barTab(c)), over);
  check(await boxOf(there, ".zone"), "no zone");
  await chord(one, "Escape");
  await sleep(200);
  check(json(await zonesIn(there, one)) === json([false, false]), "a zone stayed");
  await letGo(one, over);
  check(json((await windowsOf(one))[0].tabs) === json([b]), "it was dropped all the same");

  // A tab that is closed while it is held.
  await lift(one, await handle(one, barTab(c)), over);
  check(await boxOf(there, ".zone"), "no zone");
  await app.command(one, "tabClose", c);
  await sleep(300);
  check(!(await boxOf(there, ".zone")), "the zone of a closed tab stayed");
  await letGo(one, over);
  await gone(await app.quit(one));
}

/** A real OLE loop, begun in `source` and ending at a point of `target`, the windows' own. */
async function outwardTo(one, source, from, target, point) {
  const armed = await app.evaluate(
    one,
    `window.__TAURI_INTERNALS__.invoke("e2e_drag_pointer", { id: ${json(target.id ?? null)},
       x: Math.round(${point.x} * devicePixelRatio), y: Math.round(${point.y} * devicePixelRatio),
       holdMs: 1500, escape: false })`,
  );
  if (!armed) return false;
  // Outside its own window, which makes a file of it.
  await lift(source, from, { x: -200, y: from.y });
  await sleep(2200);
  await mouse(source, "mouseMoved", from);
  return true;
}

/** A path typed into a terminal, which may have wrapped in a narrow one. */
const typed = (where, tab, name) =>
  until(`${name} in the terminal`, async () => (await textOf(where, tab)).replaceAll("\n", "").includes(name));

async function filesBetween(dir) {
  const { one, path, ids: [, b, c] } = await setUp(dir, 3);
  writeFileSync(join(path, "notes.txt"), "notes\n");
  writeFileSync(join(path, "other.txt"), "other\n");
  const main = one.window.hwnd;
  const there = await moveOut(one, b);
  const [window] = await nativeWindows(one);
  await apart(one, main, window.hwnd);
  await hears(there, b, />/);

  // From outside, onto the second window.
  const dropped = join(dir, "from outside.txt");
  writeFileSync(dropped, "text\n");
  const real = realpathSync.native(dropped);
  const fileDrag = (phase, p) =>
    app.evaluate(
      one,
      `window.__TAURI_INTERNALS__.invoke("e2e_drag", { id: ${json(there.id)}, phase: "${phase}", paths: ${json([real])},
         x: Math.round(${p.x} * devicePixelRatio), y: Math.round(${p.y} * devicePixelRatio) })
        .catch((error) => String(error))`,
    );
  const inPane = middle(await paneOf(there, b));
  const taken = await fileDrag("enter", inPane);
  check(taken === true, `the window would not take it: ${taken}`);
  await until("the hint there", () => boxOf(there, ".drop-target"));
  check(!(await boxOf(one, ".drop-target")), "a hint in the main window");
  await fileDrag("drop", inPane);
  await typed(there, b, "from outside.txt");
  await chord(there, "Escape");

  // A file tab of the second window, out of it and onto the terminal of the main one.
  await app.evaluate(one, `__dogear.openFile(${json(join(path, "other.txt"))})`);
  // It opens where the keyboard is, which is the second window.
  const file = await until("the file tab", async () =>
    (await app.ui(one)).snapshot.projects[0].tabs.find((t) => t.file)?.id);
  await app.command(one, "tabToWindow", file, { window: there.id });
  await until("the file there", () => boxOf(there, barTab(file)));
  await clickOn(one, barTab(c));
  await keyboardOn(one, c);
  await apart(one, main, window.hwnd);
  const fileTab = await handle(there, barTab(file));
  const onMain = middle(await paneOf(one, c));
  if (!(await outwardTo(one, there, fileTab, one, onMain))) {
    await gone(await app.quit(one));
    return "SKIPPED in part: there is a real pointer here; run it on a desktop that takes no input";
  }
  await typed(one, c, "other.txt");

  // A row of the tree onto the terminal of the second window. The loop looks at the corner of the
  // screen, so the main window is out of the way of it.
  await win("place", main, "900,100,900,640");
  await win("place", window.hwnd, "0,0,700,520");
  await sleep(300);
  await clickOn(there, barTab(b));
  await keyboardOn(there, b);
  const row = await until("the file in the tree", () =>
    app.evaluate(
      one,
      `(() => { const row = [...document.querySelectorAll(".files [data-index]")]
                  .find((r) => r.querySelector(".name")?.textContent === "notes.txt");
                const r = row?.getBoundingClientRect();
                return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; })()`,
    ));
  check(await outwardTo(one, one, row, there, middle(await paneOf(there, b))), "not armed");
  await typed(there, b, "notes.txt");
  await gone(await app.quit(one));
  return "from outside, a file tab from a second window, a row of the tree onto it";
}

export default [
  ["windows: a flooding terminal there and back", onScreen(flood)],
  ["windows: a program with the mouse", onScreen(withMouse)],
  ["windows: typing in several, and closing them", onScreen(typing)],
  ["windows: a file with unsaved text", onScreen(unsavedFile)],
  ["windows: remembered over a restart", onScreen(remembered)],
  ["windows: after a reload, one size each", onScreen(reloaded)],
  ["windows: closed while the page hangs", onScreen(hanging)],
  ["windows: back and forth between them", onScreen(backAndForth)],
  ["windows: back after the page is lost", onScreen(rendererLost)],
  ["windows: clipboard, composition, fonts and focus", onScreen(webviewParts)],
  ["windows: tabs dragged out and between windows", onScreen(draggedBetween)],
  ["windows: a lone tab moves its window; Escape and a tab closed", onScreen(aloneAndEscape)],
  ["windows: files dropped and dragged across windows", onScreen(filesBetween)],
];

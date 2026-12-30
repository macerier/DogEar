// Closing the application with secondary windows open: one question in the main window, nothing
// changed by "Cancel", all windows gone at once, and back at the next start.
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import * as app from "../lib/app.mjs";
import { check, dialogWindow, gone, onScreen, sleep, tree, until, waitExit, win } from "../lib/harness.mjs";
import { barTab, boxOf, choose, click, hears, line, middle, openMenu, paneOf } from "../lib/panes.mjs";
import { keyboardOn, moveOut, nativeWindows, placeOf, setUp, windowsOf } from "./windows.mjs";

const json = JSON.stringify;

const saved = (state) => JSON.parse(readFileSync(join(state, "state.json"), "utf8"));
/** What has to come back: each window with its tabs, and where it was. */
const kept = (windows) => json(windows.map(({ id, tabs, bounds }) => [id, tabs, bounds]));
/** Without the places, of which the page does not hear. */
const listed = (windows) => json(windows.map(({ id, tabs }) => [id, tabs]));

const dialogOf = async (one) => (await app.ui(one)).dialog;
const question = (one) =>
  until("the question", async () => {
    const asked = await dialogOf(one);
    return asked?.type === "closeApp" && asked;
  });
const press = (one, label) =>
  app.evaluate(one, `void [...document.querySelectorAll("dialog button")].find((b) => b.textContent.trim() === ${json(label)}).click()`);
const cancelled = async (one) => {
  await press(one, "Cancel");
  await until("the question to go", async () => !(await dialogOf(one)));
};
/** Asks every window to close, one right after the other, as "Close all windows" does. */
const closeAll = (...hwnds) => win("close-all", 0, hwnds.join(","));

const ping = async (where, tab) => {
  await click(where, middle(await paneOf(where, tab)));
  await keyboardOn(where, tab);
  await line(where, "ping -n 600 127.0.0.1");
  await hears(where, tab, /127\.0\.0\.1: bytes/);
};

/** Tabs b and c in windows of their own, that of c maximised; something runs in b. */
async function two(dir) {
  const all = await setUp(dir, 3);
  const { one, ids: [, b, c] } = all;
  const first = await moveOut(one, b);
  await win("place", (await nativeWindows(one))[0].hwnd, "300,200,820,560");
  const known = (await nativeWindows(one)).map((w) => w.hwnd);
  const second = await moveOut(one, c);
  const large = (await nativeWindows(one)).find((w) => !known.includes(w.hwnd));
  await win("maximize", large.hwnd);
  await ping(first, b);
  const file = join(all.state, "state.json");
  await until("the places in the state", () => {
    const windows = existsSync(file) ? saved(all.state).windows : [];
    return windows.length === 2 && windows.some((w) => w.bounds.maximized) && windows.some((w) => w.bounds.x === 300);
  });
  return { ...all, first, second, hwnds: (await nativeWindows(one)).map((w) => w.hwnd) };
}

async function confirmed(one, act = () => press(one, "Close")) {
  app.checkPage(one);
  const all = await tree(one.pid);
  await act();
  check((await waitExit(one)) === 0, `exit code ${one.exitCode}`);
  await gone(all);
}

async function comeBack(state, before, places) {
  const one = await app.start(state);
  await until("both windows", async () => (await nativeWindows(one)).length === 2);
  check(kept(await windowsOf(one)) === before, `came back as ${kept(await windowsOf(one))}, was ${before}`);
  const now = await nativeWindows(one);
  check(now.filter((w) => w.zoomed).length === 1, "not one of them maximised");
  if (places) check(json(now.filter((w) => !w.zoomed).map(placeOf)) === json(places), `at ${now.map(placeOf)}`);
  for (const { id, tabs: [tab] } of await windowsOf(one)) {
    await app.running(one, [tab]);
    await hears(await app.windowOf(one, id), tab, />/);
  }
  return one;
}

async function closedAndBack(dir) {
  const { one, state, first, ids: [a, b] } = await two(dir);
  const before = kept(saved(state).windows);
  // Does not leave when its console closes, so the process outlives its windows by two seconds.
  await click(one, middle(await paneOf(one, a)));
  await keyboardOn(one, a);
  await line(one, `node -e "process.on('SIGHUP',()=>{});setInterval(()=>{},9e3);console.log('STAYS'+1)"`);
  await hears(one, a, /STAYS1/);
  const places = (await nativeWindows(one)).filter((w) => !w.zoomed).map(placeOf);
  await win("minimize", one.window.hwnd);
  await app.askToClose(one);
  const asked = await question(one);
  check(asked.items.length === 2 && /ping/i.test(asked.items.map((i) => i.processes).join()), json(asked.items));
  check((await boxOf(one, "dialog[open]")) && !(await boxOf(first, "dialog")), "the question is not in the main window");
  await until("the main window restored", async () =>
    (await win("windows", one.pid)).some((w) => w.hwnd === one.window.hwnd && !w.iconic));
  // Out of the tree by itself, so that the first look is at all of them.
  await app.evaluate(one, `void setTimeout(() => __dogear.confirmDialog(), 2500)`);
  app.checkPage(one);
  const all = await tree(one.pid);
  const seen = await win("vanish", one.pid, " - DogEar$|^DogEar$");
  check(one.exitCode === null, `a window stayed until the process ended: ${json(seen)}`);
  check((await waitExit(one)) === 0, `exit code ${one.exitCode}`);
  await gone(all);
  check(seen[0].count === 3 && seen.at(-1).count === 0, `windows over time: ${json(seen)}`);
  const took = seen.at(-1).at - (seen[1]?.at ?? 0);
  check(took < 200, `they went one after the other: ${json(seen)}`);
  check(kept(saved(state).windows) === before, `saved ${kept(saved(state).windows)}, was ${before}`);
  const again = await comeBack(state, before, places);
  check((await app.ui(again)).snapshot.projects[0].tabs.some((t) => t.id === b), "a tab is gone");
  await gone(await app.quit(again));
  return `gone within ${took} ms of each other`;
}

async function cancelChangesNothing(dir) {
  const { one, state, first, hwnds, ids: [, b] } = await two(dir);
  const before = kept(saved(state).windows);
  const there = listed(await windowsOf(one));
  const look = async () => json((await nativeWindows(one)).map((w) => [w.hwnd, w.zoomed, placeOf(w)]).sort());
  const places = await look();
  const shells = (await app.shells(one)).length;
  await app.askToClose(one);
  await question(one);
  // The X of another window while the question is open: the answer decides about that one too.
  await win("close", hwnds[0]);
  await sleep(800);
  check(listed(await windowsOf(one)) === there && (await dialogOf(one)), "the X took a window out of the question");
  await cancelled(one);
  await sleep(500);
  check((await look()) === places, `now ${await look()}, was ${places}`);
  check(listed(await windowsOf(one)) === there && kept(saved(state).windows) === before, "the state changed");
  check((await app.shells(one)).length === shells, "a terminal ended");
  await app.press(first, "c", "KeyC", 67, { modifiers: 2 });
  await click(first, middle(await paneOf(first, b)));
  await app.press(first, "c", "KeyC", 67, { modifiers: 2 });
  await line(first, "set /a 6*7*1000");
  await hears(first, b, /42000/);
  // And by itself it closes as ever, its tab back in the main window.
  for (const hwnd of hwnds) await win("close", hwnd);
  await until("the windows to go", async () => !(await nativeWindows(one)).length && !(await windowsOf(one)).length);
  check(!(await dialogOf(one)), "asked about closing a window");
  await gone(await app.quit(one));
}

async function closeAllWindows(dir) {
  const { one, state, hwnds } = await two(dir);
  const before = kept(saved(state).windows);
  const there = listed(await windowsOf(one));
  const main = one.window.hwnd;
  for (const order of [[...hwnds, main], [main, ...hwnds], [hwnds[0], main, hwnds[1]]]) {
    await closeAll(...order);
    await question(one);
    await sleep(700);
    check(listed(await windowsOf(one)) === there && (await nativeWindows(one)).length === 2, "a window went before the answer");
    await cancelled(one);
    await sleep(400);
    check(listed(await windowsOf(one)) === there && (await nativeWindows(one)).length === 2, "Cancel did not bring back all");
  }
  await closeAll(...hwnds, main);
  await question(one);
  await confirmed(one);
  check(kept(saved(state).windows) === before, `saved ${kept(saved(state).windows)}, was ${before}`);
  // With nothing to ask about.
  const again = await comeBack(state, before);
  const others = (await nativeWindows(again)).map((w) => w.hwnd);
  await confirmed(again, () => closeAll(...others, again.window.hwnd));
  check(kept(saved(state).windows) === before, `saved ${kept(saved(state).windows)} with nothing to ask, was ${before}`);
}

/** Keeps the application on its way out: the state cannot be written, which is asked about. */
async function heldExit(one, state) {
  const file = join(state, "state.json");
  await until("the first save", () => existsSync(file));
  rmSync(file);
  mkdirSync(join(file, "in-the-way"), { recursive: true });
  await app.command(one, "projectRename", (await app.ui(one)).snapshot.activeProjectId, "renamed");
  await app.askToClose(one);
  const native = await dialogWindow(one);
  return async () => {
    const all = await tree(one.pid);
    rmSync(file, { recursive: true });
    // Dismissing it tries again.
    await win("close", native.hwnd);
    check((await waitExit(one)) === 0, `exit code ${one.exitCode}`);
    await gone(all);
  };
}

async function duringTheExit(dir) {
  const { one, state, ids: [, b, c] } = await setUp(dir, 3);
  await moveOut(one, b);
  await moveOut(one, c);
  const before = kept(await windowsOf(one));
  const finish = await heldExit(one, state);
  const [x, y] = await nativeWindows(one);
  await win("close", x.hwnd);
  await win("place", y.hwnd, "40,40,640,480");
  await sleep(900);
  check(kept(await windowsOf(one)) === before, "the page lost a window");
  await finish();
  check(kept(saved(state).windows) === before, `saved ${kept(saved(state).windows)}, was ${before}`);
}

async function whileOneOpens(dir) {
  const { one, state, ids: [, b, c] } = await setUp(dir, 3);
  await moveOut(one, c);
  // It gets as far as asking to be shown, and waits there.
  await app.evaluate(
    one,
    `(() => { const { backend } = __dogear; const real = backend.windowReady; window.__asked = 0;
       backend.windowReady = async (...a) => { __asked++; await new Promise((r) => (window.__go = r));
         return real(...a).then((size) => (window.__shown = size), (e) => { window.__refused = String(e); throw e; }); }; })()`,
  );
  await openMenu(one, barTab(b));
  await choose(one, "Move to new window");
  await until("the window on its way", () => app.evaluate(one, "__asked > 0"));
  const before = kept(await windowsOf(one));
  check((await windowsOf(one)).length === 2, "not in the state");
  const finish = await heldExit(one, state);
  await app.evaluate(one, "__go(), 0");
  await until("the refusal", () => app.evaluate(one, "window.__refused"));
  // It is tried again, and then given up, which is not to reach the state.
  await sleep(2500);
  check(!(await app.evaluate(one, "window.__shown")), "it was shown");
  check((await nativeWindows(one)).length === 1, "a window came up while the application closed");
  await finish();
  check(kept(saved(state).windows) === before, `saved ${kept(saved(state).windows)}, was ${before}`);
  const again = await app.start(state);
  await until("both windows", async () => (await nativeWindows(again)).length === 2);
  await gone(await app.quit(again));
}

async function hangingPage(dir) {
  const { one, state, hwnds } = await two(dir);
  const before = kept(saved(state).windows);
  const there = listed(await windowsOf(one));
  await app.evaluate(one, "void setTimeout(() => { const end = Date.now() + 14000; while (Date.now() < end); })");
  await sleep(200);
  await closeAll(...hwnds, one.window.hwnd);
  const native = await dialogWindow(one);
  check((await nativeWindows(one)).length === 2, "a window went before the answer");
  await win("close", native.hwnd);
  await until("the page again", async () => app.evaluate(one, "true"), 20_000);
  // The page heard of the request late, and shows its own question.
  await question(one);
  await cancelled(one);
  check(listed(await windowsOf(one)) === there && (await nativeWindows(one)).length === 2, "Cancel did not keep all");
  await app.askToClose(one);
  await question(one);
  await confirmed(one);
  check(kept(saved(state).windows) === before, "not saved as they were");
}

export default [
  ["closing: two windows, one maximised, and both back at the next start", onScreen(closedAndBack)],
  ["closing: Cancel leaves every window as it was", onScreen(cancelChangesNothing)],
  ["closing: all windows from the taskbar, both answers", onScreen(closeAllWindows)],
  ["closing: the X of a window while the application exits", onScreen(duringTheExit)],
  ["closing: while a window is opening", onScreen(whileOneOpens)],
  ["closing: all windows while the page hangs", onScreen(hangingPage)],
];

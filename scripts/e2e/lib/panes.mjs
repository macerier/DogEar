// What the pane scenarios share: what the page shows by tab, and real input aimed at it.
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import * as app from "./app.mjs";
import { check, sleep, until } from "./harness.mjs";
import { node } from "./terminal.mjs";

const json = JSON.stringify;

export const activeProject = async (one) => {
  const { snapshot } = await app.ui(one);
  return snapshot.projects.find((p) => p.id === snapshot.activeProjectId);
};

/** The tree of the active project, as `a`, `row(a,column(b,c))`, with the tabs named by `names`. */
export async function treeOf(one, names) {
  const write = (node) =>
    !node ? "-" : node.tab ? (names[node.tab] ?? "?") : `${node.split}(${node.children.map(write).join(",")})`;
  return write((await activeProject(one)).panes);
}

export const shows = (one, names, wanted, what = "the panes") => {
  let last;
  return until(`${what} to be ${wanted}`, async () => (last = await treeOf(one, names)) === wanted, 8000).catch(() => {
    throw new Error(`${what}: ${last}, not ${wanted}`);
  });
};

export const sizesOf = async (one) => (await activeProject(one)).panes?.sizes ?? null;

/** What is on screen, by tab, in CSS pixels. */
export const layoutOf = (one) =>
  app.evaluate(
    one,
    `(() => {
      const plain = (e) => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; };
      const terminals = {};
      for (const e of document.querySelectorAll(".host > .terminal")) {
        if (getComputedStyle(e).display === "none") continue;
        const t = e.__terminal;
        terminals[e.dataset.tab] = { ...plain(e), screen: plain(e.querySelector(".xterm-screen")), cols: t.cols, rows: t.rows };
      }
      const editors = {};
      for (const e of document.querySelectorAll(".editing:not(.off)")) editors[e.dataset.tab] = plain(e);
      const headers = {};
      for (const e of document.querySelectorAll(".frame[data-pane]:not([hidden])")) headers[e.dataset.pane] = plain(e);
      const separators = [...document.querySelectorAll("[role=separator]")].map(plain);
      const keys = document.activeElement;
      return { area: plain(document.querySelector("[data-pane-area]")), terminals, editors, headers, separators,
        keyboard: keys?.closest("[data-tab]")?.dataset.tab ?? null,
        header: keys?.closest("[data-pane-header]")?.dataset.paneHeader ?? null };
    })()`,
  );

/** The content of the pane of a tab, header not included. */
export async function paneOf(one, tab) {
  const now = await layoutOf(one);
  const box = now.terminals[tab] ?? now.editors[tab];
  check(box, `the tab is in no pane on screen`);
  return box;
}

export const boxOf = (one, selector) =>
  app.evaluate(
    one,
    `(() => { const e = document.querySelector(${json(selector)}); if (!e) return null;
      const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; })()`,
  );

export const middle = (box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
/** A point of a box by shares of its sides. */
export const at = (box, across, down) => ({ x: box.x + box.width * across, y: box.y + box.height * down });

export const barTab = (id) => `.bar [data-row="tab:${id}"] [role=tab]`;
export const treeTab = (id) => `[data-drop-zone="projects"] [data-row="tab:${id}"]`;
export const header = (id) => `[data-pane-header="${id}"] .title`;

export const mouse = (one, type, { x, y }, more = {}) =>
  one.page.send("Input.dispatchMouseEvent", {
    type,
    x,
    y,
    button: type === "mouseMoved" && !more.buttons ? "none" : "left",
    clickCount: 1,
    ...more,
  });

export async function click(one, point, more = {}) {
  await mouse(one, "mouseMoved", point, { modifiers: more.modifiers });
  await mouse(one, "mousePressed", point, { buttons: 1, ...more });
  await mouse(one, "mouseReleased", point, more);
}

const found = async (one, selector) => {
  const box = await until(selector, () => boxOf(one, selector), 8000);
  return box;
};

export async function clickOn(one, selector, more) {
  await click(one, middle(await found(one, selector)), more);
}

export async function doubleClick(one, selector) {
  const point = middle(await found(one, selector));
  await click(one, point);
  await click(one, point, { clickCount: 2 });
}

/** A click in the middle of the pane of a tab, which gives it the keyboard. */
export async function focusPane(one, tab) {
  await click(one, middle(await paneOf(one, tab)));
  await until("the pane to have the focus", async () => (await activeProject(one)).activeTabId === tab);
  await until("the pane to have the keyboard", async () => (await layoutOf(one)).keyboard === tab);
}

/** Presses on `from`, moves to `to` and lets go, unless `during` says otherwise. */
export async function drag(one, from, to, { during, release = true } = {}) {
  await mouse(one, "mouseMoved", from);
  await mouse(one, "mousePressed", from, { buttons: 1 });
  for (let i = 1; i <= 8; i++) {
    await mouse(one, "mouseMoved", { x: from.x + ((to.x - from.x) * i) / 8, y: from.y + ((to.y - from.y) * i) / 8 }, { buttons: 1 });
  }
  await during?.();
  if (release) await mouse(one, "mouseReleased", to);
  await sleep(150);
}

export const zoneBox = (one) => boxOf(one, ".zone");

/** From the start of a tab, clear of its close button. */
export async function handle(one, selector) {
  const box = await found(one, selector);
  return { x: box.x + Math.min(30, box.width / 2), y: box.y + box.height / 2 };
}

const MODIFIERS = { Alt: 1, Ctrl: 2, Shift: 8 };
const NAMED = {
  Left: ["ArrowLeft", 37],
  Up: ["ArrowUp", 38],
  Right: ["ArrowRight", 39],
  Down: ["ArrowDown", 40],
  Tab: ["Tab", 9],
  Enter: ["Enter", 13],
  Escape: ["Escape", 27],
  F6: ["F6", 117],
  Home: ["Home", 36],
};

/** `chord(one, "Ctrl+Alt+Left")`. */
export async function chord(one, words) {
  const parts = words.split("+");
  const name = parts.pop();
  const modifiers = parts.reduce((sum, part) => sum | MODIFIERS[part], 0);
  const [key, vk] = NAMED[name] ?? [name.toLowerCase(), name.charCodeAt(0)];
  const code = NAMED[name]?.[0] ?? `Key${name}`;
  const text = name === "Enter" ? "\r" : undefined;
  await app.press(one, key, code, vk, { modifiers, text });
}

export const insert = (one, text) => one.page.send("Input.insertText", { text });

/** A line typed to whoever has the keyboard now. */
export async function line(one, text) {
  await insert(one, text);
  await chord(one, "Enter");
}

export const textOf = (one, tab) =>
  app.evaluate(
    one,
    `(() => { const b = document.querySelector('.terminal[data-tab="${tab}"]')?.__terminal.buffer.active;
      return b ? Array.from({ length: b.length }, (_, i) => b.getLine(i).translateToString(true)).join("\\n") : ""; })()`,
  );

export const hears = (one, tab, pattern, timeout = 8000) =>
  until(`${pattern} in that pane`, async () => pattern.test(await textOf(one, tab)), timeout);

/** The items of the menu that is open. */
export const menuItems = (one) =>
  app.evaluate(
    one,
    `[...document.querySelectorAll("[role=menu] [role=menuitem]")].map((b) =>
      ({ label: b.querySelector(".label")?.textContent.trim() ?? b.textContent.trim(), disabled: b.disabled, title: b.title }))`,
  );

export async function openMenu(one, selector) {
  const point = await handle(one, selector);
  await mouse(one, "mouseMoved", point);
  await mouse(one, "mousePressed", point, { button: "right", buttons: 2 });
  await mouse(one, "mouseReleased", point, { button: "right" });
  await until("the menu", async () => (await menuItems(one)).length, 5000);
}

export async function choose(one, label) {
  const point = await until(`the item ${label}`, () =>
    app.evaluate(
      one,
      `(() => { const b = [...document.querySelectorAll("[role=menu] [role=menuitem]")]
          .find((b) => (b.querySelector(".label") ?? b).textContent.trim() === ${json(label)} && !b.disabled);
        if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
    ), 5000);
  await click(one, point);
}

/** The size the program in a pane is told, which must be the one on screen. */
export async function told(one, dir, tab) {
  await sleep(300);
  const file = join(dir, `size-${tab.slice(0, 8)}.json`);
  rmSync(file, { force: true });
  await focusPane(one, tab);
  await line(one, node("size.mjs", `"${file}"`));
  const size = await until("the size of the program", () => existsSync(file) && JSON.parse(readFileSync(file, "utf8")));
  const { cols, rows } = await paneOf(one, tab);
  check(size.cols === cols && size.rows === rows, `program ${size.cols}x${size.rows}, terminal ${cols}x${rows}`);
  return `${cols}x${rows}`;
}

/** Keeps every size the programs are told from now on. */
export const countResizes = (one) =>
  app.evaluate(
    one,
    `(() => { const counting = !!window.__resized; window.__resized = []; window.__sizes = [];
      if (counting) return 0;
      const real = __dogear.backend.ptyResize;
      __dogear.backend.ptyResize = (ref, cols, rows) => (__resized.push(ref.tabId), __sizes.push(cols + "x" + rows), real(ref, cols, rows)); return 0; })()`,
  );
export const resized = (one) => app.evaluate(one, "__resized.splice(0)");
/** The sizes told so far, in order, as `COLSxROWS`. */
export const sizesTold = (one) => app.evaluate(one, "__sizes.splice(0)");

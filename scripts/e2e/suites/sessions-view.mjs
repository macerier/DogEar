// The Sessions view: the Claude sessions of every project in one list, jumped to and closed from
// it. The sessions are the stand-in's; their states are put into the page by hand.
import * as app from "../lib/app.mjs";
import { claudeSetup, quit, starts, startWith } from "../lib/claude.mjs";
import { check, sleep, tree, until } from "../lib/harness.mjs";
import { addProject } from "./basic.mjs";

const SHIFT = 8;

/** Two projects, `work` and `other`, with a Claude tab for each letter. */
export async function setup(dir) {
  const folder = claudeSetup(dir);
  const one = await startWith(folder);
  // Nobody is looking, so that no wait counts as seen.
  await app.windowFocus(one, false);
  const ids = {};
  const projects = {};
  for (const [path, letters] of [[folder.work, ["a", "b", "c"]], [folder.other, ["d", "e"]]]) {
    const project = await addProject(one, path, 0);
    projects[project.name] = project.id;
    for (const letter of letters) {
      const snapshot = await app.command(one, "tabCreate", project.id, "claude", null);
      ids[letter] = snapshot.projects.find((p) => p.id === project.id).activeTabId;
      await app.command(one, "tabRename", ids[letter], `session ${letter}`);
    }
  }
  await started(one, folder, Object.values(ids));
  return { one, folder, ids, projects };
}

/** Until each of these tabs has a Claude at its prompt, and has said so. */
async function started(one, folder, tabs, after = 0) {
  await app.running(one, tabs);
  await until("the sessions to start", () => {
    const seen = starts(folder).slice(after).map((s) => s.tab);
    return tabs.every((t) => seen.includes(t));
  }, 30_000);
  // What the hooks of the start report must not arrive after the states set here.
  await sleep(1500);
}

export const state = (one, tabId, name, hours = 0, more = {}) =>
  app.evaluate(
    one,
    `__dogear.applyStatus({ tabId: "${tabId}", state: "${name}", attention: false, background: false,
      since: Date.now() - ${Math.round(hours * 3_600_000) + 30_000}, ...${JSON.stringify(more)} })`,
  );

const BUTTON = ".sidebar button.sessions";
const row = (id) => `.sessions tbody tr[data-id="${id}"]`;
const closeOf = (id) => `${row(id)} td.end button`;
const boxOf = (id) => `${row(id)} td.pick input`;
const IDLE = ".sessions .by-time button";
const SELECTED = ".sessions .tools > button";

export async function click(one, selector, modifiers = 0) {
  const at = await until(`${selector} to click`, () =>
    app.evaluate(
      one,
      `(() => { const e = document.querySelector(${JSON.stringify(selector)});
        if (!e || e.disabled) return null;
        const r = e.getBoundingClientRect(); return [r.x + Math.min(r.width / 2, 60), r.y + r.height / 2]; })()`,
    ),
  );
  const [x, y] = at;
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
    await one.page.send("Input.dispatchMouseEvent", {
      ...{ type, x, y, modifiers, clickCount: 1 },
      button: type === "mouseMoved" ? "none" : "left",
      buttons: type === "mousePressed" ? 1 : 0,
    });
  }
}

const shortcut = (one) => app.press(one, "A", "KeyA", 65, { modifiers: 2 | SHIFT });
const escape = (one) => app.press(one, "Escape", "Escape", 27);
const arrowDown = (one) => app.press(one, "ArrowDown", "ArrowDown", 40);

const text = (one, selector) =>
  app.evaluate(one, `document.querySelector(${JSON.stringify(selector)})?.textContent.replace(/\\s+/g, " ").trim() ?? null`);
export const listed = (one) =>
  app.evaluate(one, `[...document.querySelectorAll(".sessions tbody tr")].map((r) => r.dataset.id)`);
const focusedRow = (one) => app.evaluate(one, `document.activeElement?.dataset.id ?? null`);
const open = (one) => until("the view", async () => (await app.ui(one)).sessionsOpen);
const shut = (one) => until("the view to close", async () => !(await app.ui(one)).sessionsOpen);
export const letters = (ids, list) => list.map((id) => Object.keys(ids).find((k) => ids[k] === id)).join(" ");

async function inOrder(one, ids, expected) {
  await until(`the order ${expected}`, async () => letters(ids, await listed(one)) === expected, 5000).catch(
    async (error) => {
      throw new Error(`${error.message}; got ${letters(ids, await listed(one))}`);
    },
  );
}

async function listsAndJumps(dir) {
  let { one, folder, ids, projects } = await setup(dir);
  const { a, b, c, d } = ids;
  // After a restart only the project on screen runs.
  await app.command(one, "projectActivate", projects.work);
  await quit(one);
  const after = starts(folder).length;
  one = await startWith(folder);
  await app.windowFocus(one, false);
  await started(one, folder, [a, b, c], after);
  await state(one, a, "waiting", 5);
  await state(one, b, "working");
  await state(one, c, "waiting", 0.2, { attention: true });
  // "a" has waited too long to be counted; "c", which asks, is on screen, so the list opens.
  await until("the count", () =>
    app.evaluate(one, `document.querySelector("${BUTTON} [role=img]")?.getAttribute("aria-label") ===
      "1 working, 1 waiting for you (1 needs your answer)"`));

  const size = await app.size(one);
  const screen = await app.screen(one);
  await click(one, BUTTON);
  await open(one);
  await inOrder(one, ids, "c");
  await click(one, ".sessions .filter button:first-child");
  await inOrder(one, ids, "c a b d e");
  check(/Idle ?session a ?work ?5h/.test(await text(one, row(a))), await text(one, row(a)));
  check((await text(one, row(d))).startsWith("Not started"), await text(one, row(d)));
  await click(one, BUTTON);
  await shut(one);

  await shortcut(one);
  await open(one);
  await escape(one);
  await shut(one);
  await shortcut(one);
  await open(one);
  check((await focusedRow(one)) === c, "the first row has not the focus");
  await sleep(500);
  check(JSON.stringify(await app.size(one)) === JSON.stringify(size), "the terminal was resized");
  check((await app.screen(one)) === screen, "a key of the view reached the terminal");

  // A narrow window: nothing sticks out, the group column is left out.
  await one.page.send("Emulation.setDeviceMetricsOverride", { width: 620, height: 600, deviceScaleFactor: 1, mobile: false });
  await sleep(500);
  const narrow = await app.evaluate(
    one,
    `(() => { const s = document.querySelector(".sessions .scroll");
      return { over: s.scrollWidth - s.clientWidth,
        group: getComputedStyle(document.querySelector(".sessions th.group")).display }; })()`,
  );
  check(narrow.over <= 0 && narrow.group === "none", JSON.stringify(narrow));
  await one.page.send("Emulation.clearDeviceMetricsOverride");

  // By keyboard to a session of the project that has not been shown.
  await app.evaluate(one, `document.querySelector('${row(c)}').focus()`);
  for (let i = 0; i < 3; i++) await arrowDown(one);
  check((await focusedRow(one)) === d, "the arrows did not arrive");
  await app.press(one, "Enter", "Enter", 13, { text: "\r" });
  await shut(one);
  await until("the other project", async () => {
    const { snapshot } = await app.ui(one);
    return snapshot.activeProjectId === projects.other;
  });
  await app.running(one, [d]);
  await quit(one);
}

async function closesOne(dir) {
  const { one, ids } = await setup(dir);
  const { a, b } = ids;
  await state(one, a, "waiting", 0.1);
  await state(one, b, "working");
  await shortcut(one);
  await open(one);
  const nodes = async () => (await tree(one.pid)).filter((p) => p.name.toLowerCase() === "node.exe");
  const before = await nodes();

  // It waits: gone at once, its Claude with it, and the view stays.
  await click(one, closeOf(a));
  await until("the session to close", async () => !(await listed(one)).includes(a));
  check(!(await app.ui(one)).dialog, "a question for a session that only waits");
  await until("its Claude to end", async () => (await nodes()).length === before.length - 1);
  check((await app.ui(one)).sessionsOpen, "the view closed");

  await click(one, closeOf(b));
  const dialog = await until("the question", async () => (await app.ui(one)).dialog);
  check(dialog.type === "closeTab", dialog.type);
  await click(one, "dialog button[data-default]");
  await until("the dialog to go", async () => !(await app.ui(one)).dialog);
  check((await listed(one)).includes(b), "cancel closed it");
  await until("the focus back in the view", () =>
    app.evaluate(one, `!!document.activeElement.closest(".sessions")`));

  await click(one, closeOf(b));
  await until("the question", async () => (await app.ui(one)).dialog);
  await click(one, "dialog button.primary");
  await until("the session to close", async () => !(await listed(one)).includes(b));
  await quit(one);
}

async function closesSeveral(dir) {
  const { one, ids } = await setup(dir);
  const { a, b, c, d, e } = ids;
  await state(one, a, "waiting", 6);
  await state(one, b, "waiting", 8);
  await state(one, c, "waiting", 0.5);
  await state(one, d, "working", 9);
  await state(one, e, "working", 10, { background: true });
  await shortcut(one);
  await open(one);
  await inOrder(one, ids, "b a c e d");

  check((await text(one, IDLE)) === "Close idle (2)", await text(one, IDLE));
  await click(one, IDLE);
  let dialog = await until("the question", async () => (await app.ui(one)).dialog);
  check(dialog.type === "closeSessions" && dialog.hours === 4, JSON.stringify(dialog));
  check(dialog.items.map((i) => i.name).join() === "session b,session a", "not what is idle");
  check(dialog.items.every((i) => i.project === "work" && /^[68]h$/.test(i.idle)), JSON.stringify(dialog.items));
  // One of them goes back to work while the question is on screen.
  await state(one, a, "working");
  const work = await tree(one.pid);
  await click(one, "dialog button.primary");
  await until("the idle one to close", async () => !(await listed(one)).includes(b));
  check((await listed(one)).includes(a), "the one that went to work was closed");
  check((await text(one, ".sessions .note")).includes("session a in work (Working)"), await text(one, ".sessions .note"));
  await until("its processes to end", async () => (await tree(one.pid)).length < work.length);

  // By hand: a range with Shift, and the question names the busy ones.
  await inOrder(one, ids, "c e d a");
  await click(one, boxOf(c));
  await click(one, boxOf(d), SHIFT);
  check((await text(one, SELECTED)) === "Close selected (3)", await text(one, SELECTED));
  await click(one, SELECTED);
  dialog = await until("the question", async () => (await app.ui(one)).dialog);
  check(dialog.items.map((i) => i.id).join() === [c, e, d].join(), "not what was selected");
  check((await text(one, "dialog .warning")).startsWith("2 of them"), await text(one, "dialog .warning"));
  await click(one, "dialog button.primary");
  await inOrder(one, ids, "a");
  await quit(one);
}

export default [
  ["sessions view: lists every session and jumps to it", listsAndJumps],
  ["sessions view: a waiting session closes at a click, a working one asks", closesOne],
  ["sessions view: closes several, leaving what changed meanwhile", closesSeveral],
];

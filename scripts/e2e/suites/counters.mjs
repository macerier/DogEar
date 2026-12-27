// What waits and what works, counted on the rows of the tree, on the group labels, at the head of
// the sidebar and in the window title. The states are put into the page by hand.
import * as app from "../lib/app.mjs";
import { quit } from "../lib/claude.mjs";
import { check, MAIN_TITLE, sleep, until, win } from "../lib/harness.mjs";
import { click, letters, listed, setup, state } from "./sessions-view.mjs";

const HEAD = ".sidebar button.sessions";
const ASKS = { attention: true };

const said = (found) => `${found}?.querySelector("[role=img]:not(.status)")?.getAttribute("aria-label") ?? ""`;
/** The words of the marks on a row of the tree, a group label of the bar and the head. */
const treeRow = (name) =>
  `[...document.querySelectorAll(".sidebar [role=treeitem]")].find((r) => r.querySelector(".name").textContent === ${JSON.stringify(name)})`;
const label = (name) =>
  `[...document.querySelectorAll(".bar .label button")].find((b) => b.querySelector(".name").textContent === ${JSON.stringify(name)})`;

async function marks(one, expected) {
  const read = () =>
    app.evaluate(
      one,
      `({ work: ${said(treeRow("work"))}, group: ${said(treeRow("Checkout"))}, other: ${said(treeRow("other"))},
          label: ${said(label("Checkout"))}, head: ${said(`document.querySelector("${HEAD}")`)} })`,
    );
  const matches = async () => Object.entries(await read()).every(([place, words]) => expected[place] === words);
  await until("the marks", matches, 5000).catch(async () => {
    throw new Error(`marks ${JSON.stringify(await read())}, wanted ${JSON.stringify(expected)}`);
  });
}

const titleOf = async (one) => (await win("windows", one.pid)).find((w) => w.visible && MAIN_TITLE.test(w.title))?.title;
const titled = (one, expected, timeout = 10_000) =>
  until(`the title ${expected}`, async () => (await titleOf(one)) === expected, timeout, 500);

/**
 * `work` is on screen with a group of `a` and `b` beside `c`; `other` has `d` and `e`. None of
 * them counts until a test says so: the stand-ins start out waiting at their prompt.
 */
async function grouped(dir) {
  const built = await setup(dir);
  const { one, ids, projects } = built;
  await app.command(one, "projectActivate", projects.work);
  await app.command(one, "groupCreate", projects.work, "Checkout", "#6c95e0", [ids.a, ids.b]);
  for (const id of Object.values(ids)) await state(one, id, "ended");
  return built;
}

async function counted(dir) {
  const { one, ids } = await grouped(dir);
  const { a, b, c, d, e } = ids;
  await titled(one, "DogEar");
  await state(one, a, "waiting");
  await state(one, b, "working");
  await state(one, c, "waiting", 0, ASKS);
  await state(one, d, "waiting", 0.5);
  await state(one, e, "waiting", 2);
  const all = {
    work: "1 working, 2 waiting for you (1 needs your answer)",
    group: "1 working, 1 waiting for you",
    // Not the active project, and without the one that is idle.
    other: "1 waiting for you",
    label: "1 working, 1 waiting for you",
    head: "1 working, 3 waiting for you (1 needs your answer)",
  };
  await marks(one, all);
  await titled(one, "(3) DogEar");
  const idle = await app.evaluate(one, `${treeRow("session e")}.title`);
  check(/Idle for 2h/.test(idle), idle);

  const snapshot = (await app.ui(one)).snapshot;
  await app.command(one, "groupUpdate", app.project(snapshot, "work").groups[0].id, { collapsed: true });
  await marks(one, all);
  await app.evaluate(
    one,
    `(${treeRow("work")}.querySelector(".chevron").click(), ${treeRow("other")}.querySelector(".chevron").click())`,
  );
  await until("the projects to fold", () => app.evaluate(one, `!${treeRow("session d")} && !${treeRow("Checkout")}`));
  await marks(one, { ...all, group: "" });

  // The number goes down to nothing, and the title with it.
  for (const id of [a, c, d]) await state(one, id, "working");
  await titled(one, "DogEar");
  await marks(one, { work: "3 working", group: "", other: "1 working", label: "2 working", head: "4 working" });
  await quit(one);
}

async function passes(dir) {
  const { one, ids } = await grouped(dir);
  const { a, d } = ids;
  // A few seconds short of the hour.
  await state(one, d, "waiting", 0, { since: Date.now() - 3_590_000 });
  await state(one, a, "waiting", 2, ASKS);
  await titled(one, "(2) DogEar");
  // Nothing happens but the time.
  await titled(one, "(1) DogEar", 40_000);
  const rest = { group: "1 waiting for you (1 needs your answer)", label: "1 waiting for you (1 needs your answer)" };
  await marks(one, { work: rest.group, other: "", head: rest.group, ...rest });

  // The threshold is a setting, applied at once; an open question is not touched by it.
  const settings = (await app.ui(one)).settings;
  check(settings.idleAfterMinutes === 60, `default ${settings.idleAfterMinutes}`);
  await app.evaluate(one, `__dogear.saveSettings({ ...__ui().settings, idleAfterMinutes: 180 })`);
  await titled(one, "(2) DogEar");
  await app.evaluate(one, `__dogear.saveSettings({ ...__ui().settings, idleAfterMinutes: 1 })`);
  await titled(one, "(1) DogEar");
  await quit(one);
}

async function filtered(dir) {
  const { one, ids, projects } = await grouped(dir);
  const { a, b, c, d } = ids;
  const view = async () => {
    const { sessionsOpen, sessionsFilter, snapshot } = await app.ui(one);
    const project = snapshot.projects.find((p) => p.id === snapshot.activeProjectId);
    return { open: sessionsOpen, filter: sessionsFilter, project: project.id, tab: project.activeTabId };
  };
  const press = (name) =>
    app.evaluate(one, `[...document.querySelectorAll(".sessions .filter button")].find((b) => b.textContent.trim().startsWith("${name}")).click()`);
  const shows = (expected) =>
    until(`the list ${expected}`, async () => letters(ids, await listed(one)) === expected, 5000);

  // One waits, in the other project: straight to it.
  await state(one, d, "waiting", 0.1);
  await state(one, b, "working");
  await sleep(200);
  await click(one, HEAD);
  await until("its tab", async () => (await view()).tab === d);
  check(!(await view()).open && (await view()).project === projects.other, JSON.stringify(await view()));
  // It is on screen now, so the next click lists it.
  await click(one, HEAD);
  await until("the view", async () => (await view()).open);
  check((await view()).filter === "waiting", (await view()).filter);
  await shows("d");
  await click(one, HEAD);
  await until("the view to close", async () => !(await view()).open);

  await state(one, a, "waiting", 0.5);
  await state(one, c, "waiting", 0.2, ASKS);
  await sleep(200);
  await click(one, HEAD);
  await until("the view", async () => (await view()).open);
  await shows("c a d");
  await press("Working");
  await shows("b");
  await press("All");
  await until("all five", async () => (await listed(one)).length === 5);
  await press("Waiting");
  for (const id of [a, c, d]) await state(one, id, "working");
  await until("nothing left", () =>
    app.evaluate(one, `document.querySelector(".sessions .none")?.textContent.includes("No session is waiting")`));
  await app.evaluate(one, `document.querySelector(".sessions .none button").click()`);
  await until("all five", async () => (await listed(one)).length === 5);
  await quit(one);
}

const dot = (name) => `${treeRow(name)}.querySelector(".status").classList`;
const marked = (one, name, kind) =>
  until(`${name} marked ${kind}`, () => app.evaluate(one, `${dot(name)}.contains("${kind}")`), 5000);

async function seen(dir) {
  const { one, ids, projects } = await grouped(dir);
  const { a, b, c } = ids;
  const activate = (id) => app.evaluate(one, `__dogear.activateTab("${id}")`);
  const unread = () =>
    app.evaluate(
      one,
      `(${treeRow("session a")}.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 60, clientY: 60 })),
        new Promise((r) => setTimeout(r, 50)).then(() => {
          const item = [...document.querySelectorAll("[role=menu] button")].find((e) => e.textContent.trim() === "Mark as unread");
          item?.click();
          return !!item;
        }))`,
    );
  await app.command(one, "projectActivate", projects.work);
  await activate(c);
  await state(one, a, "waiting");
  await state(one, b, "waiting", 0, ASKS);
  await titled(one, "(2) DogEar");

  // Without the focus a tab on screen stays counted; passing over it does not count as a look.
  await activate(a);
  await sleep(1500);
  await titled(one, "(2) DogEar");
  await activate(c);
  await app.windowFocus(one, true);
  await activate(a);
  await sleep(300);
  await activate(c);
  await sleep(1500);
  await marked(one, "session a", "waiting");

  await activate(a);
  await marked(one, "session a", "seen");
  await activate(b);
  await titled(one, "DogEar");
  // Seen, and still marked as a question.
  await marked(one, "session b", "attention");
  await marks(one, { work: "", group: "", other: "", label: "", head: "" });
  await app.evaluate(one, `__dogear.showSessions("waiting")`);
  await until("the two seen", async () => (await listed(one)).length === 2);
  const labels = await app.evaluate(one, `[...document.querySelectorAll(".sessions tbody .label")].map((e) => e.textContent)`);
  check(labels.join() === "Needs your answer (seen),Waiting for you (seen)", labels.join());
  await app.evaluate(one, `__dogear.hideSessions()`);

  // The tab on screen stays unread until it has been left.
  await activate(a);
  check(await unread(), "no menu item on a seen tab");
  await titled(one, "(1) DogEar");
  await sleep(1500);
  await marked(one, "session a", "waiting");
  check(!(await unread()), "the menu item on an unseen tab");
  await app.evaluate(one, `document.body.click()`);
  await activate(c);
  await activate(a);
  await titled(one, "DogEar");

  // What finishes under the user's eyes is never counted.
  await state(one, a, "working", 0, { since: Date.now() });
  await state(one, a, "waiting", 0, { since: Date.now() + 100 });
  await marked(one, "session a", "seen");
  const counted = await app.evaluate(one, `${treeRow("work")}.querySelector("[role=img]:not(.status)")?.getAttribute("aria-label") ?? ""`);
  check(!counted, counted);
  await quit(one);
}

export default [
  ["counters: a session that was looked at leaves the numbers, shown as seen", seen],
  ["counters: groups and projects count what waits and works, folded or open", counted],
  ["counters: a session that waits too long leaves the numbers by itself", passes],
  ["counters: the head of the sidebar leads to what waits", filtered],
];

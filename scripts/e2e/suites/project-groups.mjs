// Groups of projects in the tree: made, filled and emptied by menu, drag and keyboard, collapsed
// with their marks, counted by Ctrl+digits, deleted, and all of it after a restart. And the filter
// that finds a project from a terminal, also in a collapsed group and from a second window.
import * as app from "../lib/app.mjs";
import { claudeSetup, newClaudeTab, quit, startWith } from "../lib/claude.mjs";
import { check, until } from "../lib/harness.mjs";
import { addProject, folders } from "./basic.mjs";
import { state } from "./sessions-view.mjs";
import { moveOut } from "./windows.mjs";

const CTRL = 2;
const SHIFT = 8;
const row = (kind, id) => `.tree [data-row="${kind}:${id}"]`;

const box = (one, selector) =>
  app.evaluate(
    one,
    `(() => { const e = document.querySelector(${JSON.stringify(selector)});
      e.scrollIntoView({ block: "nearest" });
      const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`,
  );

const mouse = (one, type, x, y, button = "left") =>
  one.page.send("Input.dispatchMouseEvent", {
    ...{ type, x, y, button, clickCount: 1 },
    buttons: type === "mouseReleased" ? 0 : button === "left" ? 1 : 2,
  });

async function click(one, selector, button = "left") {
  const r = await box(one, selector);
  const [x, y] = [r.x + r.width / 2, r.y + r.height / 2];
  await mouse(one, "mouseMoved", x, y, "none");
  await mouse(one, "mousePressed", x, y, button);
  await mouse(one, "mouseReleased", x, y, button);
}

/** Presses on `from` and releases at the share `part` of the height of `to`. */
async function drag(one, from, to, part) {
  const a = await box(one, from);
  const b = await box(one, to);
  const [x, y] = [a.x + a.width / 2, a.y + a.height / 2];
  const ty = b.y + b.height * part;
  await mouse(one, "mousePressed", x, y);
  for (const step of [0.3, 0.7, 1]) await mouse(one, "mouseMoved", x, y + (ty - y) * step);
  check(
    await app.evaluate(one, `!!document.querySelector(".drop-into, .drop-line:not([hidden])")`),
    `no drop position shown for ${from} -> ${to}`,
  );
  await mouse(one, "mouseReleased", x, ty);
  check(
    await app.evaluate(one, `!document.querySelector(".drop-line, .drop-into, .dragging")`),
    "a mark of the drag stayed",
  );
}

/** Presses on the middle of a row and releases at its left edge, without leaving it. */
async function dragAside(one, selector) {
  const r = await box(one, selector);
  const [x, y] = [r.x + r.width / 2, r.y + r.height / 2];
  await mouse(one, "mousePressed", x, y);
  for (const to of [x / 2, r.x + 4]) await mouse(one, "mouseMoved", to, y);
  check(await app.evaluate(one, `!!document.querySelector(".drop-line:not([hidden])")`), "no line beside the row");
  await mouse(one, "mouseReleased", r.x + 4, y);
}

async function menuItem(one, label) {
  const find = `[...document.querySelectorAll("[role=menu] button")].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
  await until(`menu item ${label}`, () => app.evaluate(one, `!!(${find})`));
  await app.evaluate(one, `(${find}).click()`);
}

async function arrows(one, selector, key, vk) {
  await app.evaluate(one, `document.querySelector(${JSON.stringify(`${selector} [role=treeitem]`)}).focus()`);
  await app.press(one, key, key, vk, { modifiers: CTRL | SHIFT });
}
const up = (one, selector) => arrows(one, selector, "ArrowUp", 38);

const digit = (one, n) => app.press(one, String(n), `Digit${n}`, 48 + n, { modifiers: CTRL });

const snapshot = async (one) => (await app.ui(one)).snapshot;

/** The projects in order, a `*` before those in a group. */
const order = async (one) =>
  (await snapshot(one)).projects.map((p) => (p.projectGroupId ? "*" : "") + p.name).join(" ");

const ordered = (one, expected) =>
  until(`the order ${expected}`, async () => (await order(one)) === expected, 5000).catch(async (error) => {
    throw new Error(`${error.message}; got ${await order(one)}`);
  });

const activeIs = (one, id) =>
  until("the project on screen", async () => (await snapshot(one)).activeProjectId === id, 5000);

const inTree = (one) =>
  app.evaluate(
    one,
    `[...document.querySelectorAll(".tree [data-row^=project]")].map((e) => e.querySelector(".name").textContent).join(" ")`,
  );
const seen = (one, expected) =>
  until(`the rows ${expected}`, async () => (await inTree(one)) === expected, 5000).catch(async (error) => {
    throw new Error(`${error.message}; got ${await inTree(one)}`);
  });

async function grouped(dir) {
  const folder = claudeSetup(dir);
  let one = await startWith(folder);
  const ids = {};
  for (const path of folders(dir, "alpha", "beta", "gamma", "delta")) {
    const project = await addProject(one, path, 0);
    ids[project.name] = project.id;
  }
  await app.command(one, "projectActivate", ids.beta);
  const { tab } = await newClaudeTab(one, folder, { id: ids.beta });
  await app.command(one, "projectActivate", ids.alpha);
  await app.windowFocus(one, false);

  await click(one, row("project", ids.beta), "right");
  await menuItem(one, "New project group");
  await until("the name field", () => app.evaluate(one, `document.activeElement?.tagName === "INPUT"`));
  await one.page.send("Input.insertText", { text: "Harbour" });
  await app.press(one, "Enter", "Enter", 13, { text: "\r" });
  await until("the group", async () => (await snapshot(one)).projectGroups[0]?.name === "Harbour");
  const group = (await snapshot(one)).projectGroups[0];
  check(group.color, "a new project group has no colour");
  await ordered(one, "alpha *beta gamma delta");

  await click(one, row("project", ids.gamma), "right");
  await menuItem(one, "Move to project group...");
  await menuItem(one, "Harbour");
  await ordered(one, "alpha *beta *gamma delta");

  const head = row("projectGroup", group.id);
  await drag(one, row("project", ids.delta), head, 0.7);
  await ordered(one, "alpha *delta *beta *gamma");
  await drag(one, row("project", ids.delta), row("project", ids.alpha), 0.2);
  await ordered(one, "delta alpha *beta *gamma");

  // Sideways out of the group, without changing its place, and back in by keys.
  await dragAside(one, row("project", ids.gamma));
  await ordered(one, "delta alpha *beta gamma");
  await up(one, row("project", ids.gamma));
  await ordered(one, "delta alpha *beta *gamma");

  await click(one, row("project", ids.gamma), "right");
  await menuItem(one, "Move to project group...");
  await menuItem(one, "No project group");
  await ordered(one, "delta alpha *beta gamma");
  await up(one, row("project", ids.gamma));
  await ordered(one, "delta alpha *beta *gamma");

  await app.command(one, "projectMove", ids.delta, null, null);
  await app.command(one, "projectActivate", ids.alpha);
  await click(one, head);
  await seen(one, "alpha Harbour delta");
  await state(one, tab, "working");
  await until("the marks on the collapsed group", () =>
    app.evaluate(
      one,
      `document.querySelector('${head} .marks')?.getAttribute("aria-label") === "1 working"`,
    ),
  );

  await digit(one, 2);
  await activeIs(one, ids.delta);
  // Activated from elsewhere: it shows, and the group stays collapsed.
  await app.command(one, "projectActivate", ids.gamma);
  await seen(one, "alpha Harbour gamma delta");
  check((await snapshot(one)).projectGroups[0].collapsed, "activating a project expanded its group");
  await digit(one, 1);
  await activeIs(one, ids.alpha);
  await seen(one, "alpha Harbour delta");

  await up(one, head);
  await ordered(one, "*beta *gamma alpha delta");

  const kept = JSON.stringify([(await snapshot(one)).projectGroups, await order(one)]);
  await quit(one);
  one = await startWith(folder);
  check(
    JSON.stringify([(await snapshot(one)).projectGroups, await order(one)]) === kept,
    "the project groups after the restart",
  );
  await seen(one, "Harbour alpha delta");

  await click(one, head, "right");
  await menuItem(one, "Delete project group");
  await until("no group", async () => (await snapshot(one)).projectGroups.length === 0);
  await ordered(one, "beta gamma alpha delta");
  const beta = (await snapshot(one)).projects.find((p) => p.name === "beta");
  check(beta.tabs.some((t) => t.id === tab), "deleting a project group closed a tab");
  await quit(one);
}

const filterKey = (one) => app.press(one, "F", "KeyF", 70, { modifiers: CTRL | SHIFT });
const inField = (one) =>
  until("the keyboard in the filter", () =>
    app.evaluate(one, `document.activeElement?.getAttribute("aria-label") === "Filter projects"`),
  );
const inTerminal = (one) =>
  until("the keyboard in a terminal", () => app.evaluate(one, `!!document.activeElement?.closest(".terminal")`));
const escape = (one) => app.press(one, "Escape", "Escape", 27);
const typed = (one, text) => one.page.send("Input.insertText", { text });

async function filtered(dir) {
  const folder = claudeSetup(dir);
  const one = await startWith(folder);
  const ids = {};
  const tabs = {};
  for (const path of folders(dir, "alpha", "beta", "gamma")) {
    const project = await addProject(one, path, 1);
    ids[project.name] = project.id;
    tabs[project.name] = project.tabs[0].id;
  }
  await app.command(one, "projectGroupCreate", "Harbour", "#6c95e0", [ids.gamma]);
  const [group] = (await snapshot(one)).projectGroups;
  await app.command(one, "projectGroupUpdate", group.id, { collapsed: true });
  await app.command(one, "projectActivate", ids.alpha);
  await app.evaluate(one, "__dogear.focusTerminal()");
  await inTerminal(one);
  await seen(one, "alpha beta Harbour");

  await filterKey(one);
  await inField(one);
  await typed(one, "gam");
  await seen(one, "Harbour gamma");
  check((await snapshot(one)).activeProjectId === ids.alpha, "typing activated a project");
  check((await snapshot(one)).projectGroups[0].collapsed, "the filter unfolded the group for good");
  await app.press(one, "Enter", "Enter", 13, { text: "\r" });
  await activeIs(one, ids.gamma);
  await inTerminal(one);
  await seen(one, "alpha beta Harbour gamma");

  await filterKey(one);
  await inField(one);
  await typed(one, "bet");
  await seen(one, "beta");
  await escape(one);
  await seen(one, "alpha beta Harbour gamma");
  await inField(one);
  await escape(one);
  await inTerminal(one);

  await app.command(one, "projectActivate", ids.alpha);
  const there = await moveOut(one, tabs.alpha);
  await filterKey(there);
  await inField(one);
  await typed(one, "beta");
  await app.press(one, "Enter", "Enter", 13, { text: "\r" });
  await activeIs(one, ids.beta);
  await inTerminal(one);
  await quit(one);
}

export default [
  ["project groups: filled by menu, drag and keys, collapsed, deleted and kept", grouped],
  ["project filter: by key from a terminal, Enter, Escape, a collapsed group, a second window", filtered],
];

// Tab groups in the tree and in the tab bar, driven with the mouse and the keyboard.
import * as app from "../lib/app.mjs";
import { check, gone, sleep, tree, until } from "../lib/harness.mjs";
import { addProject, cmdState, folders } from "./basic.mjs";

const inTree = (key) => `.tree [data-row="${key}"]`;
const inBar = (key) => `.bar [data-row="${key}"]`;

const box = (one, selector) =>
  app.evaluate(
    one,
    `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`,
  );

const mouse = (one, type, x, y, button = "left") =>
  one.page.send("Input.dispatchMouseEvent", {
    ...{ type, x, y, button, clickCount: 1 },
    buttons: type === "mouseReleased" ? 0 : button === "left" ? 1 : 2,
  });

/** The middle of the element, or the share `part` of it along its view. */
async function point(one, selector, part = 0.5, across) {
  const r = await box(one, selector);
  const vertical = selector.startsWith(".tree");
  const x = vertical ? (across ?? r.x + r.width / 2) : r.x + r.width * part;
  return [x, vertical ? r.y + r.height * part : r.y + r.height / 2];
}

async function click(one, selector, button = "left") {
  const [x, y] = await point(one, selector);
  await mouse(one, "mouseMoved", x, y, "none");
  await mouse(one, "mousePressed", x, y, button);
  await mouse(one, "mouseReleased", x, y, button);
}

/** Presses on `from` and releases at the share `part` of `to`; `across` sets x in the tree. */
async function drag(one, from, to, part = 0.5, across) {
  const [x, y] = await point(one, from, 0.4);
  const [tx, ty] = await point(one, to, part, across);
  await mouse(one, "mousePressed", x, y);
  for (const step of [0.3, 0.7, 1]) {
    await mouse(one, "mouseMoved", x + (tx - x) * step, y + (ty - y) * step);
  }
  const shown = await app.evaluate(
    one,
    `!!document.querySelector(".drop-into, .drop-line:not([hidden])")`,
  );
  check(shown, `no drop position shown for ${from} -> ${to}`);
  await mouse(one, "mouseReleased", tx, ty);
  check(
    await app.evaluate(one, `!document.querySelector(".drop-line, .drop-into, .dragging")`),
    "a mark of the drag stayed",
  );
}

const menuItem = async (one, label) => {
  const find = `[...document.querySelectorAll("[role=menu] button")].find((b) => b.textContent.trim() === ${JSON.stringify(label)} || b.ariaLabel === ${JSON.stringify(label)})`;
  await until(`menu item ${label}`, () => app.evaluate(one, `!!(${find})`));
  await app.evaluate(one, `(${find}).click()`);
};

/** Types into the name field that is open and confirms. */
async function rename(one, name) {
  await until("the name field", () =>
    app.evaluate(one, `document.activeElement?.tagName === "INPUT"`));
  await one.page.send("Input.insertText", { text: name });
  await app.press(one, "Enter", "Enter", 13, { text: "\r" });
}

const active = async (one) => {
  const { snapshot } = await app.ui(one);
  return snapshot.projects.find((p) => p.id === snapshot.activeProjectId);
};

/** `a g1:b c` for the tabs in order, by the letters given to their ids. */
async function order(one, letters) {
  const project = await active(one);
  const group = (id) => project.groups.findIndex((g) => g.id === id) + 1;
  return project.tabs
    .map((t) => (t.groupId ? `${group(t.groupId)}` : "") + letters[t.id])
    .join(" ");
}

const ordered = (one, letters, expected) =>
  until(`the order ${expected}`, async () => (await order(one, letters)) === expected, 5000).catch(
    async (error) => {
      throw new Error(`${error.message}; got ${await order(one, letters)}`);
    },
  );

/** The rows of the active project as the two views show them. */
const views = (one) =>
  app.evaluate(
    one,
    `(() => {
      const id = __ui().snapshot.activeProjectId;
      const rows = [...document.querySelectorAll(".tree [data-row]")];
      const from = rows.findIndex((r) => r.dataset.row === "project:" + id);
      const rest = rows.slice(from + 1);
      const end = rest.findIndex((r) => r.dataset.row.startsWith("project:"));
      const text = (e) => e.dataset.row + " " + (e.querySelector(".name, .text")?.textContent ?? "");
      return {
        tree: rest.slice(0, end < 0 ? undefined : end).map(text),
        bar: [...document.querySelectorAll(".bar [data-row]")].map(text),
      };
    })()`,
  );

async function agree(one, when) {
  const { tree: rows, bar } = await views(one);
  check(JSON.stringify(rows) === JSON.stringify(bar), `${when}: tree ${rows} / bar ${bar}`);
}

async function setup(dir, tabs) {
  const state = cmdState(dir);
  const [a] = folders(dir, "alpha");
  const one = await app.start(state);
  const project = await addProject(one, a, tabs);
  const ids = project.tabs.map((t) => t.id);
  const letters = Object.fromEntries(ids.map((id, i) => [id, "abcdefgh"[i]]));
  return { one, state, ids, letters, project: project.id };
}

async function createAndClose(dir) {
  const { one, ids, letters } = await setup(dir, 4);
  const [a, b, c, d] = ids;

  await click(one, inBar(`tab:${b}`), "right");
  await menuItem(one, "New group with this tab");
  await rename(one, "Checkout");
  await until("the name", async () => (await active(one)).groups[0]?.name === "Checkout");
  const group = (await active(one)).groups[0];
  check(group.color, "a new group has no colour");

  await click(one, inTree(`tab:${c}`), "right");
  await menuItem(one, "Move to Checkout");
  await ordered(one, letters, "a 1b 1c d");
  await click(one, `.bar [data-row="group:${group.id}"] button`, "right");
  await menuItem(one, "Teal");
  await until("the colour", async () => (await active(one)).groups[0].color !== group.color);
  await agree(one, "after grouping");

  // A process in one of the group's terminals.
  await app.command(one, "tabActivate", c);
  await app.type(one, "ping -n 200 127.0.0.1");
  await app.sees(one, /127\.0\.0\.1: bytes/);

  await app.command(one, "tabActivate", a);
  // The button of the label has its room already: the pointer moves no tab.
  const places = () => Promise.all([a, d].map((id) => box(one, inBar(`tab:${id}`))));
  await mouse(one, "mouseMoved", 1, 1);
  const still = JSON.stringify(await places());
  await mouse(one, "mouseMoved", ...(await point(one, `${inBar(`group:${group.id}`)} button`)));
  await sleep(100);
  check(JSON.stringify(await places()) === still, "the tabs moved under the pointer");

  await click(one, `.bar [data-row="group:${group.id}"] button`);
  await until("the group to collapse", async () => (await active(one)).groups[0].collapsed);
  await agree(one, "collapsed");
  check((await views(one)).bar.length === 3, "a collapsed group still shows its tabs");
  const tab = { key: "Tab", code: "Tab", vk: 9 };
  await app.press(one, tab.key, tab.code, tab.vk, { modifiers: 2 });
  await until("Ctrl+Tab past the group", async () => (await active(one)).activeTabId === d);

  await click(one, `.bar [data-row="group:${group.id}"] button`, "right");
  const before = await tree(one.pid);
  await menuItem(one, "Close all tabs");
  const dialog = await until("the dialog", async () => (await app.ui(one)).dialog);
  check(dialog.type === "closeGroup" && dialog.tabs === 2, JSON.stringify(dialog));
  check(dialog.kinds.some((k) => k.kind === "processes" && k.rows.some((r) => /ping/i.test(r.detail))), "ping is not listed");
  await app.evaluate(one, "__dogear.confirmDialog()");
  await ordered(one, letters, "a d");
  check((await active(one)).groups.length === 0, "the group stayed");
  await gone(before.filter((p) => /^ping\.exe$/i.test(p.name)));
  await agree(one, "closed");

  // By keyboard: into a group made from the project, and out of it again.
  await click(one, `.tree [data-row="project:${(await active(one)).id}"] .item`, "right");
  await menuItem(one, "New group");
  await rename(one, "Later");
  await until("the empty group", async () => (await active(one)).groups[0]?.name === "Later");
  await agree(one, "with an empty group");
  const empty = (await active(one)).groups[0].id;
  await app.command(one, "tabMove", d, empty, null);
  await ordered(one, letters, "a 1d");
  await app.evaluate(one, `document.querySelector('.tree [data-key="tab:${d}"]').focus()`);
  await app.press(one, "ArrowUp", "ArrowUp", 38, { modifiers: 10 });
  await ordered(one, letters, "a d");
  await app.press(one, "ArrowUp", "ArrowUp", 38, { modifiers: 10 });
  await ordered(one, letters, "d a");
  await gone(await app.quit(one));
}

async function dragBoth(dir) {
  const { one, ids, letters, project } = await setup(dir, 5);
  const [a, b, c, d, e] = ids;
  let snapshot = await app.command(one, "groupCreate", project, "One", "#6c95e0", [b, c]);
  snapshot = await app.command(one, "groupCreate", project, "Two", null, []);
  const [g1, g2] = app.project(snapshot, "alpha").groups.map((g) => g.id);
  const chosen = (await active(one)).activeTabId;
  await ordered(one, letters, "a 1b 1c d e");

  // The bar.
  await drag(one, inBar(`tab:${e}`), inBar(`group:${g1}`), 0.7);
  await ordered(one, letters, "a 1e 1b 1c d");
  check((await active(one)).activeTabId === chosen, "a drag chose a tab");
  await drag(one, inBar(`tab:${e}`), inBar(`tab:${d}`), 0.8);
  await ordered(one, letters, "a 1b 1c d e");
  await drag(one, inBar(`group:${g1}`), inBar(`tab:${a}`), 0.2);
  await ordered(one, letters, "1b 1c a d e");
  await drag(one, inBar(`tab:${a}`), inBar(`group:${g2}`));
  await ordered(one, letters, "1b 1c d e 2a");
  await agree(one, "after dragging in the bar");

  // The tree.
  await drag(one, inTree(`tab:${d}`), inTree(`tab:${b}`), 0.8);
  await ordered(one, letters, "1b 1d 1c e 2a");
  const left = (await box(one, inTree(`tab:${c}`))).x + 8;
  await drag(one, inTree(`tab:${d}`), inTree(`tab:${c}`), 0.8, left);
  await ordered(one, letters, "1b 1c d e 2a");
  await drag(one, inTree(`group:${g1}`), inTree(`tab:${e}`), 0.8);
  await ordered(one, letters, "d e 1b 1c 2a");
  await drag(one, inTree(`tab:${a}`), inTree(`tab:${d}`), 0.2);
  await ordered(one, letters, "a d e 1b 1c");
  await agree(one, "after dragging in the tree");

  // Escape leaves everything where it was, and does not reach the terminal.
  const [x, y] = await point(one, inBar(`tab:${a}`));
  const [tx, ty] = await point(one, inBar(`tab:${e}`), 0.8);
  await mouse(one, "mousePressed", x, y);
  await mouse(one, "mouseMoved", tx, ty);
  await app.press(one, "Escape", "Escape", 27);
  await mouse(one, "mouseReleased", tx, ty);
  await sleep(500);
  await ordered(one, letters, "a d e 1b 1c");

  // Another project takes nothing.
  const [other] = folders(dir, "beta");
  const beta = await addProject(one, other, 1);
  await app.command(one, "projectActivate", project);
  const [bx, by] = await point(one, inTree(`tab:${beta.tabs[0].id}`), 0.8);
  const [sx, sy] = await point(one, inTree(`tab:${a}`));
  await mouse(one, "mousePressed", sx, sy);
  await mouse(one, "mouseMoved", bx, by);
  await mouse(one, "mouseReleased", bx, by);
  await sleep(500);
  await ordered(one, letters, "a d e 1b 1c");

  // A click on a tab of another project brings up both.
  await click(one, inTree(`tab:${beta.tabs[0].id}`));
  await until("the other project", async () => (await active(one)).activeTabId === beta.tabs[0].id);
  await gone(await app.quit(one));
}

async function comesBack(dir) {
  let { one, state, ids, letters, project } = await setup(dir, 4);
  const [a, b, c, d] = ids;
  await app.command(one, "groupCreate", project, "Kept and collapsed", "#8cb369", [b, c]);
  let snapshot = await app.command(one, "groupCreate", project, "No colour", null, [d]);
  snapshot = await app.command(one, "groupCreate", project, "Empty", "#cf7fb4", []);
  const groups = app.project(snapshot, "alpha").groups;
  await app.command(one, "groupUpdate", groups[0].id, { collapsed: true });
  await app.command(one, "tabActivate", a);
  const before = { views: await views(one), order: await order(one, letters) };
  const saved = (await active(one)).groups;
  await gone(await app.quit(one));

  one = await app.start(state);
  await app.running(one, [a, d]);
  const after = { views: await views(one), order: await order(one, letters) };
  check(JSON.stringify((await active(one)).groups) === JSON.stringify(saved), "groups differ");
  check(JSON.stringify(after) === JSON.stringify(before), `${JSON.stringify(after)} / ${JSON.stringify(before)}`);
  await agree(one, "after the restart");
  await gone(await app.quit(one));
}

export default [
  ["groups: made, collapsed and closed", createAndClose],
  ["groups: dragged in the bar and in the tree", dragBoth],
  ["groups: found again after a restart", comesBack],
];

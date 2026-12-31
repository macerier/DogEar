// The sections of the sidebar: moving, collapsing, hiding, resizing, and all of it after a restart.
import * as app from "../lib/app.mjs";
import { check, until } from "../lib/harness.mjs";
import { addProject, cmdState, folders } from "./basic.mjs";

const head = (id) => `[data-section="${id}"] [data-section-head]`;
const grip = (id) => `[data-section="${id}"] [role=slider]`;

const box = (one, selector) =>
  app.evaluate(
    one,
    `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height, bottom: r.bottom }; })()`,
  );

const mouse = (one, type, x, y) =>
  one.page.send("Input.dispatchMouseEvent", {
    ...{ type, x, y, button: "left", clickCount: 1 },
    buttons: type === "mouseReleased" ? 0 : 1,
  });

/** From the middle of `selector` to the height `to`. */
async function drag(one, selector, to) {
  const r = await box(one, selector);
  const [x, y] = [r.x + r.width / 2, r.y + r.height / 2];
  await mouse(one, "mousePressed", x, y);
  for (const step of [0.3, 0.7, 1]) await mouse(one, "mouseMoved", x, y + (to - y) * step);
  await mouse(one, "mouseReleased", x, to);
  // The page takes the click of a release for the drag's own until a timer of it has run.
  await app.evaluate(one, "new Promise((r) => setTimeout(r, 0))");
}

const context = (one, selector) =>
  app.evaluate(
    one,
    `void document.querySelector(${JSON.stringify(selector)}).dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }))`,
  );

async function menuItem(one, label) {
  const find = `[...document.querySelectorAll("[role=menu] button")].find((b) => b.querySelector(".label")?.textContent === ${JSON.stringify(label)})`;
  await until(`menu item ${label}`, () => app.evaluate(one, `!!(${find})`));
  await app.evaluate(one, `(${find}).click()`);
}

const click = (one, selector) =>
  app.evaluate(one, `document.querySelector(${JSON.stringify(selector)}).click()`);

const drawn = (one) =>
  app.evaluate(one, `[...document.querySelectorAll("[data-section]")].map((e) => e.dataset.section).join(" ")`);

const shown = (one, expected) =>
  until(`the sections ${expected}`, async () => (await drawn(one)) === expected, 5000);

/** What the backend holds. */
const sections = async (one) => (await app.ui(one)).snapshot.panels.sections;

const saved = (one, what, test) =>
  until(`saved: ${what}`, async () => test(await sections(one)), 5000);

/** Every heading lies within the sidebar. */
async function headingsVisible(one, when) {
  const side = await box(one, ".sidebar");
  for (const id of (await drawn(one)).split(" ")) {
    const r = await box(one, head(id));
    check(r.height > 0 && r.y >= side.y && r.bottom <= side.bottom + 1, `${when}: the heading of ${id} is out of sight`);
  }
}

async function arranged(dir) {
  const state = cmdState(dir);
  const [work] = folders(dir, "work");
  let one = await app.start(state);
  await addProject(one, work, 1);
  await shown(one, "projects past files");

  await context(one, head("files"));
  await menuItem(one, "Move up");
  await shown(one, "projects files past");
  await drag(one, head("past"), (await box(one, ".sidebar")).y + 40);
  await shown(one, "past projects files");
  check(
    await app.evaluate(one, `!document.querySelector(".drop-line, .section.dragging")`),
    "a mark of the drag stayed",
  );

  await click(one, head("projects"));
  await until("the projects to collapse", () => app.evaluate(one, `!document.querySelector(".sidebar .tree")`));
  await click(one, head("projects"));

  await context(one, head("files"));
  await menuItem(one, "Hide");
  await shown(one, "past projects");
  await context(one, ".sidebar .version");
  await menuItem(one, "Files");
  await shown(one, "past projects files");

  await click(one, head("past"));
  const before = (await box(one, '[data-section="files"]')).height;
  const edge = await box(one, grip("files"));
  await drag(one, grip("files"), edge.y - 60);
  await saved(one, "the height of the files", (s) => s.find((x) => x.id === "files").height > before + 40);
  // Above the projects, the separator of the past is below it.
  const past = await box(one, grip("past"));
  await drag(one, grip("past"), past.y - 40);
  await saved(one, "the height of the past", (s) => s.find((x) => x.id === "past").height < 200);
  await headingsVisible(one, "after resizing");

  await click(one, head("projects"));
  await context(one, head("past"));
  await menuItem(one, "Hide");
  await shown(one, "projects files");
  await saved(one, "all of it", (s) =>
    s.map((x) => x.id).join() === "past,projects,files" && s[0].hidden && s[1].collapsed);
  const kept = JSON.stringify(await sections(one));
  await app.quit(one);

  one = await app.start(state);
  check(JSON.stringify(await sections(one)) === kept, "the sections after the restart");
  await shown(one, "projects files");
  check(
    await app.evaluate(one, `document.querySelector('${head("projects")}').getAttribute("aria-expanded") === "false"`),
    "the projects are not collapsed after the restart",
  );
  await context(one, ".sidebar .version");
  await menuItem(one, "Past sessions");
  await shown(one, "past projects files");
  await headingsVisible(one, "after the restart");
  await app.quit(one);
}

/** The legend of the marks: from the menu of the gear, in the smallest window, and back. */
async function legend(dir) {
  const one = await app.start(cmdState(dir));
  await app.evaluate(one, `document.querySelector(".gear").focus()`);
  await context(one, ".gear");
  await menuItem(one, "What the marks mean");
  await until("the legend", () => app.evaluate(one, `!!document.querySelector("dialog.legend:modal")`));
  const r = await box(one, "dialog.legend");
  const [width, height] = await app.evaluate(one, "[innerWidth, innerHeight]");
  check(r.x >= 0 && r.y >= 0 && r.x + r.width <= width && r.bottom <= height, "the legend is out of the window");
  for (const type of ["keyDown", "keyUp"]) {
    await one.page.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  }
  await until("the legend closed", () => app.evaluate(one, `!document.querySelector("dialog.legend")`));
  check(await app.evaluate(one, `document.activeElement.classList.contains("gear")`), "the gear has no focus");
  await app.quit(one);
}

export default [
  ["sections: arranged, hidden, resized and kept over a restart", arranged],
  ["sections: the legend of the marks opens from the gear and closes with Escape", legend],
];

// Files dragged over the window, and Ctrl+click on a link while the program has the mouse.
//
// The drags start at the drop target the web view of Tauri registered on the window: it is called
// with the data object the shell makes for real files (`src-tauri/src/e2e_drag.rs`). Not covered:
// Explorer's own drag loop and the choice of the window under a real pointer.
//
// The outward drags run the real OLE loop, which gets posted messages for a mouse; only where
// there is no real pointer, and in a window shown as usual, on the screen.
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as app from "../lib/app.mjs";
import { check, gone, onScreen, sleep, until } from "../lib/harness.mjs";
import { hex, hexProgram } from "../lib/terminal.mjs";
import { addProject, folders } from "./basic.mjs";
import { startOne } from "./input.mjs";

const evaluate = app.evaluate;
const hint = (one) => evaluate(one, "document.querySelector('.drop-target')?.textContent.trim() ?? null");
export const says = (one, text) => until(`the target to say ${text}`, async () => (await hint(one)) === text);

/** The middle of an element, near its top when it is tall, in CSS pixels. */
const middle = (selector) =>
  `(() => { const r = document.querySelector('${selector}').getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + Math.min(r.height / 2, 60) }; })()`;

const zoneOf = (zone) => middle(`[data-drop-zone="${zone}"]`);

/** A row of the file tree, by its name. */
const rowOf = (name) =>
  `(() => { const row = [...document.querySelectorAll(".files [data-index]")]
              .find((r) => r.querySelector(".name")?.textContent === ${JSON.stringify(name)});
            const r = row?.getBoundingClientRect();
            return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; })()`;

/** Below the last row of the tree. */
const emptyTree = `(() => { const r = document.querySelector(".files .scroller").getBoundingClientRect();
                            return { x: r.left + r.width / 2, y: r.bottom - 40 }; })()`;

/** `drag(one, "enter", zone, paths)`: resolves with whether the target would copy. */
export const drag = async (one, phase, zone, paths = [], point = zoneOf(zone)) => {
  const answer = await evaluate(
    one,
    `(() => {
       const p = ${point};
       const at = (v) => Math.round(v * devicePixelRatio);
       return window.__TAURI_INTERNALS__.invoke("e2e_drag", {
         phase: "${phase}", paths: ${JSON.stringify(paths)}, x: at(p.x), y: at(p.y),
       }).catch((error) => String(error));
     })()`,
  );
  check(typeof answer === "boolean", `${phase} on ${zone}: ${answer}`);
  return answer;
};

async function dropOn(one, zone, paths) {
  await drag(one, "enter", zone, paths);
  await drag(one, "over", zone);
  await drag(one, "drop", zone, paths);
}

const active = async (one) => {
  const { snapshot } = await app.ui(one);
  const project = snapshot.projects.find((p) => p.id === snapshot.activeProjectId);
  return { snapshot, project, tab: project.tabs.find((t) => t.id === project.activeTabId) };
};

function files(dir) {
  const spaced = join(dir, "from outside", "a picture.png");
  mkdirSync(join(dir, "from outside"), { recursive: true });
  writeFileSync(spaced, "png");
  const plain = join(dir, "plain.txt");
  writeFileSync(plain, "text\n");
  return { spaced: realpathSync.native(spaced), plain: realpathSync.native(plain) };
}

async function onTheWindow(dir) {
  const one = await startOne(dir);
  const { spaced, plain } = files(dir);
  const [extra] = folders(dir, "beta folder");

  // Straight after a cold start, with the window created hidden.
  check(await drag(one, "enter", "content", [plain]), "the target would not copy");
  await says(one, "Insert path");
  await drag(one, "leave", "content");
  await says(one, null);
  await drag(one, "enter", "content", [plain, spaced]);
  await says(one, "Insert paths");
  await evaluate(one, "void window.dispatchEvent(new Event('blur'))");
  await says(one, null);
  await drag(one, "leave", "content");

  const out = join(dir, "hex.txt");
  const program = await hexProgram(one, out, true);
  await dropOn(one, "content", [spaced, plain]);
  const pasted = hex(`\x1b[200~"${spaced}" ${plain}\x1b[201~`);
  const got = await program.next();
  check(got === pasted, `the program got ${Buffer.from(got, "hex")}`);
  check(!(await app.ui(one)).dialog, "a question for dropped paths");

  // Without a project's file under the pointer nothing is offered; a dialog leaves no target.
  await evaluate(one, "void __dogear.confirmDelete('C:\\\\nothing', 'file')");
  await drag(one, "enter", "projects", [extra]);
  await sleep(200);
  check((await hint(one)) === null, "a target under a dialog");
  await drag(one, "leave", "projects");
  await evaluate(one, "__dogear.cancelDialog()");
  check((await program.next(300, false)) === "", "something else reached the program");
  await program.end();

  // A pointer drag of a tab whose release never came ends when files arrive.
  const point = await evaluate(
    one,
    `(() => { const r = document.querySelector('.bar .tab').getBoundingClientRect();
              return { x: r.x + 30, y: r.y + r.height / 2 }; })()`,
  );
  const mouse = (type, x) =>
    one.page.send("Input.dispatchMouseEvent", { type, x, y: point.y, button: "left", buttons: 1, clickCount: 1 });
  await mouse("mousePressed", point.x);
  await mouse("mouseMoved", point.x + 40);
  const dragging = () => evaluate(one, "document.body.classList.contains('dragging-item')");
  await until("the tab to be dragged", dragging);
  await drag(one, "enter", "content", [plain]);
  await until("the tab drag to end", async () => !(await dragging()));
  await drag(one, "leave", "content");
  await mouse("mouseReleased", point.x + 40);

  // Folders on the list of projects; a file is refused while it is still in the air.
  await drag(one, "enter", "projects", [plain]);
  await says(one, "Only folders can be added");
  await drag(one, "leave", "projects");
  await dropOn(one, "projects", [plain]);
  await says(one, "Only folders can be added");
  await dropOn(one, "projects", [realpathSync.native(extra)]);
  await until("the question", async () => (await app.ui(one)).dialog?.type === "addProjects");
  const before = (await active(one)).project.id;
  await evaluate(one, "__dogear.confirmDialog()");
  await until("the project", async () => (await app.ui(one)).snapshot.projects.length === 2);
  check((await active(one)).project.id === before, "adding by a drop switched projects");

  // A terminal whose program ended says so and takes nothing.
  await app.type(one, "exit 1");
  await app.sees(one, /press Enter to restart/);
  await dropOn(one, "content", [plain]);
  await says(one, "Terminal not running");

  // Files on the tab bar become file tabs; a folder does not.
  await drag(one, "enter", "tabs", [realpathSync.native(extra)]);
  await says(one, "Only files can be opened");
  await drag(one, "drop", "tabs", [realpathSync.native(extra)]);
  await dropOn(one, "tabs", [plain]);
  await until("the file tab", async () => (await active(one)).tab.file?.path === plain);
  await drag(one, "enter", "content", [spaced]);
  await says(one, "Open");
  await drag(one, "drop", "content", [spaced]);
  await until("the second file tab", async () => (await active(one)).tab.file?.path === spaced);
  check(existsSync(spaced) && existsSync(plain), "a dropped file is gone from disk");

  await gone(await app.quit(one));
  return "terminal, dialog, pointer drag, projects, ended terminal, file tabs, refusals before the drop";
}

async function intoTheTree(dir) {
  const one = await startOne(dir);
  const { plain, spaced } = files(dir);
  const { project } = await active(one);
  const root = realpathSync.native(project.path);
  mkdirSync(join(root, "sub"));
  writeFileSync(join(root, "kept.txt"), "kept\n");
  await until("the folder in the tree", () => evaluate(one, rowOf("sub")));

  // On a closed folder: said, and opened after a moment.
  await drag(one, "enter", "tree", [plain], rowOf("sub"));
  await drag(one, "over", "tree", [], rowOf("sub"));
  await says(one, "Copy to sub");
  await until("the folder to open", () =>
    evaluate(one, `!!document.querySelector('.files [aria-expanded="true"]')`),
  );
  await drag(one, "drop", "tree", [plain], rowOf("sub"));
  const copied = join(root, "sub", "plain.txt");
  await until("the copy", () => existsSync(copied));
  await until("the copy in the tree", () => evaluate(one, rowOf("plain.txt")));
  check(existsSync(plain), "the dropped file is gone");
  check(!(await app.ui(one)).dialog, "a question with no name taken");

  // The name is taken: one question, skip keeps and replace replaces.
  writeFileSync(plain, "newer\n");
  const asked = async () => {
    await drag(one, "enter", "tree", [plain], rowOf("plain.txt"));
    await drag(one, "drop", "tree", [plain], rowOf("plain.txt"));
    await until("the question", async () => (await app.ui(one)).dialog?.type === "copyInto");
  };
  await asked();
  await evaluate(one, "__dogear.confirmDialog(true)");
  await sleep(300);
  check(readFileSync(copied, "utf8") === "text\n", "skip replaced the file");
  await asked();
  await evaluate(one, "__dogear.confirmDialog()");
  await until("the replacement", () => readFileSync(copied, "utf8") === "newer\n");

  // Empty space is the root; a folder goes whole.
  await drag(one, "enter", "tree", [join(spaced, "..")], emptyTree);
  await says(one, `Copy to ${project.name}`);
  await drag(one, "drop", "tree", [join(spaced, "..")], emptyTree);
  await until("the folder", () => existsSync(join(root, "from outside", "a picture.png")));

  // Nothing is written outside a project.
  const refused = await evaluate(
    one,
    `window.__TAURI_INTERNALS__.invoke("copy_into", { dir: ${JSON.stringify(realpathSync.native(dir))},
       sources: ${JSON.stringify([plain])}, onConflict: "replace", conflicts: [] }).then(() => "copied", String)`,
  );
  check(refused.includes("not a folder of an open project"), `outside a project: ${refused}`);
  await gone(await app.quit(one));
  return "closed folder, empty space, taken names, outside a project refused";
}

/** The highest number the loop of the terminal has printed. */
const tick = (one) =>
  app.onTerminal(
    one,
    `const b = terminal.buffer.active;
     let high = 0;
     for (let i = 0; i < b.length; i++) {
       const found = /^tick (\\d+)/.exec(b.getLine(i).translateToString(true));
       if (found) high = Math.max(high, Number(found[1]));
     }
     return high;`,
  );

/**
 * Drags with a real OLE loop from `from` to `to`, both expressions for a point: the page's pointer
 * starts it, and the loop gets posted messages instead of a mouse. `during` runs while it holds.
 */
export async function outward(one, from, to, { through = [], hold = 1500, escape = false, during, modifiers = 0 } = {}) {
  const start = await evaluate(one, from);
  const target = await evaluate(one, to);
  check(start && target, "nothing to drag or to drop on");
  const armed = await evaluate(
    one,
    `window.__TAURI_INTERNALS__.invoke("e2e_drag_pointer", {
       x: Math.round(${target.x} * devicePixelRatio), y: Math.round(${target.y} * devicePixelRatio),
       holdMs: ${hold}, escape: ${escape} })`,
  );
  if (!armed) return false;
  const mouse = (type, x, y) =>
    one.page.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: 1, clickCount: 1, modifiers });
  await mouse("mousePressed", start.x, start.y);
  for (const point of [{ x: start.x + 8, y: start.y }, ...through]) await mouse("mouseMoved", point.x, point.y);
  await during?.();
  await sleep(hold + 700);
  // As the next real movement would, with no button: the page never got the release, and a
  // release sent now would be a click.
  await one.page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: start.x, y: start.y });
  return true;
}

async function outOfTheWindow(dir) {
  const one = await startOne(dir);
  const { project, tab } = await active(one);
  writeFileSync(join(tab.cwd, "inside.txt"), "inside\n");
  writeFileSync(join(tab.cwd, "other.txt"), "other\n");
  await until("the file in the tree", () => evaluate(one, rowOf("inside.txt")));

  const refused = await evaluate(
    one,
    `window.__TAURI_INTERNALS__.invoke("drag_out", { paths: [${JSON.stringify(process.execPath)}] })
       .then(String, String)`,
  );
  check(refused.includes("not part of an open project"), `a file outside: ${refused}`);

  // A row onto a terminal that is printing: its output goes on while the loop holds.
  await app.type(one, "for /l %i in (1,1,600) do @(echo tick %i & ping -n 1 127.0.0.1 >nul)");
  await until("the loop", async () => (await tick(one)) > 2);
  const seen = new Set();
  let said = null;
  const driven = await outward(one, rowOf("inside.txt"), zoneOf("content"), {
    hold: 2500,
    async during() {
      for (let i = 0; i < 18; i++) {
        seen.add(await tick(one));
        said ??= await hint(one);
        await sleep(100);
      }
    },
  });
  if (!driven) {
    await gone(await app.quit(one));
    return "SKIPPED: there is a real pointer here; run it on a desktop that takes no input";
  }
  check(seen.size > 8, `the terminal stood still during the drag: ${[...seen]}`);
  check(said === "Insert path", `during the drag the target said ${said}`);
  await app.sees(one, />inside\.txt/, 60_000);

  // Given up with Escape: nothing arrives anywhere.
  await outward(one, rowOf("other.txt"), zoneOf("content"), { escape: true });
  await sleep(300);
  check(!(await app.screen(one)).includes("other.txt"), "an escaped drag pasted");
  check(!(await evaluate(one, "document.body.classList.contains('dragging-item')")), "still dragging");

  // A row onto the tab bar opens it; back onto the tree it does nothing.
  await outward(one, rowOf("other.txt"), emptyTree);
  check(!existsSync(join(tab.cwd, "other - Copy.txt")), "moved inside the tree");
  await outward(one, rowOf("other.txt"), zoneOf("tabs"));
  await until("the file tab", async () => (await active(one)).tab.file?.path.endsWith("other.txt"));

  // A file tab off the tab bar, onto the terminal: the bar is left downwards on the way.
  await evaluate(one, `__dogear.activateTab(${JSON.stringify(tab.id)})`);
  const fileTab = middle(".bar .tab.file");
  const at = await evaluate(one, fileTab);
  // Over the panes a tab is shown there; with Ctrl it is its file.
  await outward(one, fileTab, zoneOf("content"), { through: [{ x: at.x, y: at.y + 60 }], modifiers: 2 });
  // Nothing ran: it lands behind the path that is still on the line.
  await app.sees(one, />inside\.txtother\.txt/);
  const after = (await active(one)).project;
  check(after.tabs.map((t) => t.id).join() === [...project.tabs.map((t) => t.id), after.tabs[1].id].join(), "tabs moved");
  await gone(await app.quit(one));
  return "row and tab into a terminal, output flowing, Escape, tree, tab bar, outside refused";
}

/** Presses and releases over the text of the line that starts with `text`; returns what arrived. */
async function click(one, program, text, modifiers) {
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
  await sleep(400);
  // The reports of the moves are not what is measured.
  await program.next(200, false);
  await mouse("mousePressed", { button: "left", buttons: 1, clickCount: 1 });
  await mouse("mouseReleased", { button: "left", clickCount: 1 });
  return Buffer.from(await program.next(300, false), "hex").toString();
}

async function linksWithTheMouse(dir) {
  const one = await startOne(dir);
  await evaluate(
    one,
    `window.__opened = []; __dogear.backend.openUrl = async (url) => { __opened.push(url); };
     __dogear.openFile = async (path) => { __opened.push(path); }; 0`,
  );
  const { tab } = await active(one);
  writeFileSync(join(tab.cwd, "seen.txt"), "");
  const out = join(dir, "hex.txt");
  const program = await hexProgram(one, out, false, true, "http://example.com/plain|seen.txt|no link here");
  const opened = () => evaluate(one, "__opened.splice(0)");
  const report = (code) => new RegExp(`^\\x1b\\[<${code};\\d+;\\d+M\\x1b\\[<${code};\\d+;\\d+m$`);
  for (const text of ["http://", "seen.txt"]) {
    const kept = await click(one, program, text, 2);
    check(kept === "", `Ctrl+click on ${text} sent ${JSON.stringify(kept)}`);
    check((await opened()).length === 1, `Ctrl+click on ${text} did not open once`);
    const passed = await click(one, program, text, 0);
    check(report(0).test(passed), `a click on ${text} sent ${JSON.stringify(passed)}`);
    check((await opened()).length === 0, `a plain click opened ${text}`);
  }
  const elsewhere = await click(one, program, "no link", 2);
  check(report(16).test(elsewhere), `Ctrl+click elsewhere sent ${JSON.stringify(elsewhere)}`);
  await program.end();
  await gone(await app.quit(one));
  return "URL and file path: Ctrl+click opens once and sends nothing; the rest reaches the program";
}

/** Shown as a user's window is, by `show` after it was created hidden. */
async function shownAsUsual(dir) {
  const one = await startOne(dir);
  const { plain } = files(dir);
  check(await drag(one, "enter", "content", [plain]), "the target would not copy");
  await says(one, "Insert path");
  await drag(one, "leave", "content");
  await gone(await app.quit(one));
  return "the drop target answers after a cold start";
}

export default [
  ["drop: a window shown as usual takes files", onScreen(shownAsUsual)],
  ["drop: files dragged over the window", onTheWindow],
  ["drop: files dropped on the tree are copied", intoTheTree],
  ["drop: a row and a file tab dragged out through a real OLE loop", onScreen(outOfTheWindow)],
  ["drop: Ctrl+click on a link while the program has the mouse", linksWithTheMouse],
];

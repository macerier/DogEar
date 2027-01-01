// The light editor in the real application: file tabs, the tree, the Ctrl+P box, paths in the
// terminal, changes on disk, restarts and closing with unsaved text.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as app from "../lib/app.mjs";
import { click } from "../lib/claude.mjs";
import { check, gone, sleep, tree, until, waitExit } from "../lib/harness.mjs";
import { hexProgram } from "../lib/terminal.mjs";
import { addProject, cmdState, folders } from "./basic.mjs";

const json = JSON.stringify;
const SIZE = join(dirname(fileURLToPath(import.meta.url)), "../programs/size.mjs");
const TREE = `document.querySelector('[role=tree][aria-label="Files of the project"]')`;

const phpLines = ["<?php", "", "function total(array $items): int", "{", "    $sum = 0;", "    // TYPE HERE", "    return $sum;", "}", ""];
for (let i = 1; i <= 90; i++) phpLines.push(`$value_${i} = "line ${i}";`);
const PHP = phpLines.join("\r\n") + "\r\n";
const LEGACY = Buffer.from("Caf\xe9 \x93quoted\x94 \x80 5\r\nsecond\r\n", "latin1");
const MIXED = Buffer.from("one\r\ntwo\nthree\r\nfour\rfive\r\nsix\n");

function put(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

/** A project of invented files and a state folder whose terminals run `cmd`. */
function setUp(dir) {
  const state = cmdState(dir);
  const [project, bin] = folders(dir, "shop", "recycled");
  const at = (...parts) => join(project, ...parts);
  put(at("src", "x.php"), PHP);
  put(at("legacy.php"), LEGACY);
  put(at("mixed.txt"), MIXED);
  for (const name of ["a.txt", "b.txt", "c.txt"]) put(at(name), `${name}\n`);
  put(at("extra", "old.txt"), "old\n");
  return { state, project, bin, at };
}

const start = ({ state, bin }) => app.start(state, { env: { DOGEAR_E2E_BIN: bin } });

const js = (one, expression) => app.evaluate(one, expression);
const allTabs = async (one) => (await app.ui(one)).snapshot.projects.flatMap((p) => p.tabs);
const activeTab = async (one) => {
  const { snapshot } = await app.ui(one);
  const project = snapshot.projects.find((p) => p.id === snapshot.activeProjectId);
  return project.tabs.find((t) => t.id === project.activeTabId);
};
const tabOfFile = async (one, path) => (await allTabs(one)).find((t) => t.file?.path.toLowerCase() === path.toLowerCase());
const info = (one, id) =>
  js(one, `(() => { let s; __dogear.workspace.state.subscribe((v) => (s = v))(); return s.files[${json(id)}] ?? null; })()`);
const text = (one, id) => js(one, `__dogear.workspace.document(${json(id)})?.text() ?? null`);
const pane = (one) => js(one, `document.querySelector(".pane")?.innerText ?? ""`);
const says = (one, pattern, timeout = 8000) =>
  until(`the editor to say ${pattern}`, async () => pattern.test(await pane(one)), timeout);
const dialog = async (one) => (await app.ui(one)).dialog;
const asked = (one, type) => until(`the ${type} question`, async () => (await dialog(one))?.type === type);
const answer = (one, label) => click(one, label, `document.querySelector("dialog")`);

const bar = (one, label) => click(one, label, `document.querySelector(".pane")`);
const insert = (one, value) => one.page.send("Input.insertText", { text: value });
const focusEditor = (one) => js(one, `document.querySelector(".cm-content").focus()`);
const ctrl = (one, letter, more = 0) =>
  app.press(one, letter, `Key${letter.toUpperCase()}`, letter.toUpperCase().charCodeAt(0), { modifiers: 2 | more });
const key = (one, name, vk, options) => app.press(one, name, name, vk, options);
const enter = (one) => key(one, "Enter", 13, { text: "\r" });
const escape = (one) => key(one, "Escape", 27);

const mouse = (one, type, x, y, extra = {}) => one.page.send("Input.dispatchMouseEvent", { type, x, y, ...extra });
async function pointAndClick(one, { x, y }, modifiers = 0) {
  await mouse(one, "mouseMoved", x, y, { modifiers });
  await mouse(one, "mousePressed", x, y, { button: "left", clickCount: 1, modifiers });
  await mouse(one, "mouseReleased", x, y, { button: "left", clickCount: 1, modifiers });
}

const row = (name) =>
  `[...${TREE}.querySelectorAll("[role=treeitem]")].find((e) => e.querySelector(".name")?.textContent.trim() === ${json(name)})`;
const rowShown = (one, name) => until(`${name} in the tree`, () => js(one, `!!${row(name)}`));
async function clickRow(one, name) {
  await rowShown(one, name);
  await js(one, `${row(name)}.click()`);
}

/** The editor shows the file of the active tab and can be typed in. */
async function shown(one, path) {
  return until(`the editor on ${path}`, async () => {
    const tab = await activeTab(one);
    if (tab?.file?.path.toLowerCase() !== path.toLowerCase()) return false;
    const found = await info(one, tab.id);
    return found?.status === "text" && (await js(one, `!!document.querySelector(".cm-content")`)) && tab.id;
  });
}

async function open(one, path) {
  await js(one, `void __dogear.openFile(${json(path)})`);
  return shown(one, path);
}

async function typeAtStart(one, id, value) {
  await focusEditor(one);
  await app.press(one, "Home", "Home", 36, { modifiers: 2 });
  await insert(one, value);
  await until("the file to be unsaved", async () => (await info(one, id)).dirty);
}

async function save(one, id) {
  await focusEditor(one);
  await ctrl(one, "s");
  await until("the save", async () => !(await info(one, id)).dirty);
}

const same = (path, expected) => {
  const found = readFileSync(path);
  check(found.equals(Buffer.from(expected)), `${path}: ${found.length} bytes instead of ${Buffer.from(expected).length}: ${found.subarray(0, 60).toString("hex")}`);
};

/** Closes with nothing to ask: no dialog, no left-overs, no console or CSP errors. */
const quit = async (one) => gone(await app.quit(one));

/** Closes with unsaved text, choosing `label`. */
async function quitChoosing(one, label) {
  app.checkPage(one);
  const all = await tree(one.pid);
  await app.askToClose(one);
  await asked(one, "closeApp");
  await answer(one, label);
  check((await waitExit(one)) === 0, `exit code ${one.exitCode}`);
  await gone(all);
}

async function filesAndSaving(dir) {
  const world = setUp(dir);
  const { at } = world;
  const one = await start(world);
  await addProject(one, world.project, 0);

  await clickRow(one, "src");
  await clickRow(one, "x.php");
  const php = await shown(one, at("src", "x.php"));
  await until("colours", async () =>
    (await js(one, `new Set([...document.querySelectorAll(".cm-content .cm-line span")].map((e) => getComputedStyle(e).color)).size`)) >= 3);

  const spot = await js(one, `(() => { const l = [...document.querySelectorAll(".cm-line")].find((e) => e.textContent.includes("TYPE HERE")).getBoundingClientRect(); return { x: l.right - 3, y: l.top + l.height / 2 }; })()`);
  await pointAndClick(one, spot);
  await key(one, "End", 35);
  await enter(one);
  for (const c of "ret") await app.press(one, c, `Key${c.toUpperCase()}`, c.toUpperCase().charCodeAt(0), { text: c });
  await until("the completion popup", () => js(one, `!!document.querySelector(".cm-tooltip-autocomplete")`), 5000, 20);
  await escape(one);
  await save(one, php);
  same(at("src", "x.php"), PHP.replace("// TYPE HERE\r\n", "// TYPE HERE\r\n    ret\r\n"));
  const written = statSync(at("src", "x.php")).mtimeMs;
  await ctrl(one, "s");
  await sleep(500);
  check(statSync(at("src", "x.php")).mtimeMs === written, "a save without a change rewrote the file");

  for (const [name, bytes] of [["legacy.php", LEGACY], ["mixed.txt", MIXED]]) {
    await clickRow(one, name);
    const id = await shown(one, at(name));
    await typeAtStart(one, id, "X");
    await save(one, id);
    same(at(name), Buffer.concat([Buffer.from("X"), bytes]));
  }

  // A file that is open is shown again, not opened a second time.
  const count = (await allTabs(one)).length;
  await clickRow(one, "x.php");
  check((await shown(one, at("src", "x.php"))) === php, "another tab for the same file");
  await js(one, `__dogear.openFile(${json(at("LEGACY.PHP"))})`);
  await shown(one, at("legacy.php"));
  check((await allTabs(one)).length === count, `${(await allTabs(one)).length} tabs instead of ${count}`);

  // Changes made by others.
  const a = await open(one, at("a.txt"));
  writeFileSync(at("a.txt"), "outside 1\n");
  await until("the reload", async () => (await text(one, a)) === "outside 1\n");
  check(!(await info(one, a)).dirty, "unsaved after a reload");
  await typeAtStart(one, a, "mine ");
  writeFileSync(at("a.txt"), "outside 2\n");
  await says(one, /changed on disk/);
  await bar(one, "Keep mine");
  await until("the bar to go", async () => !(await info(one, a)).conflict);
  await save(one, a);
  same(at("a.txt"), "mine outside 1\n");
  await typeAtStart(one, a, "again ");
  writeFileSync(at("a.txt"), "outside 3\n");
  await says(one, /changed on disk/);
  await bar(one, "Reload from disk");
  await until("the text of the disk", async () => (await text(one, a)) === "outside 3\n");

  // A file tab is no terminal.
  const { runtime, statuses, busy } = await app.ui(one);
  for (const tab of await allTabs(one)) {
    check(!runtime[tab.id] && !statuses[tab.id] && !busy[tab.id], `a file tab has a terminal state: ${tab.file.path}`);
    check(await js(one, `!__dogear.terminals.get(${json(tab.id)})`), "a file tab has a terminal view");
  }
  check((await app.shells(one)).length === 0, "a shell runs for a file tab");
  check(await js(one, `!document.querySelector(".host > div.terminal")`), "a terminal was made");
  await quit(one);
}

async function fromTheTerminal(dir) {
  const world = setUp(dir);
  const { at } = world;
  const one = await start(world);
  const project = await addProject(one, world.project, 1);
  const terminal = project.activeTabId;
  await app.sees(one, />/);
  const box = () => js(one, `!!document.querySelector("[role=combobox]")`);

  // Ctrl+X, then Ctrl+P: both belong to the program.
  const program = await hexProgram(one, join(dir, "keys.txt"));
  await js(one, "__dogear.focusTerminal()");
  await sleep(100);
  await ctrl(one, "x");
  await ctrl(one, "p");
  const got = await program.next();
  check(got === "1810", `the program got ${got || "nothing"} for Ctrl+X Ctrl+P`);
  check(!(await box()), "the box opened after Ctrl+X");

  // Ctrl+P alone opens the box and the program hears nothing.
  await ctrl(one, "p");
  await until("the Ctrl+P box", box);
  check((await program.next(300, false)) === "", "Ctrl+P also reached the program");
  await escape(one);
  await until("the box to close", async () => !(await box()));
  await program.end();

  await ctrl(one, "p");
  await until("the Ctrl+P box from the shell", box);
  await js(one, `document.querySelector("[role=combobox]").focus()`);
  await insert(one, "x.php");
  await until("the match", () => js(one, `(document.querySelector("[role=option][aria-selected=true]")?.textContent ?? "").includes("x.php")`));
  await enter(one);
  const php = await shown(one, at("src", "x.php"));

  // Ctrl+click on a path that a real shell printed.
  await app.command(one, "tabActivate", terminal);
  await app.type(one, "cls");
  await app.type(one, "echo Error in src/x.php:42 while testing");
  await app.sees(one, /^Error in src\/x\.php:42/m);
  const spot = await app.onTerminal(
    one,
    `const b = terminal.buffer.active;
     const r = element.querySelector(".xterm-screen").getBoundingClientRect();
     for (let y = 0; y < b.length; y++) {
       const line = b.getLine(y).translateToString();
       if (line.startsWith("Error in ")) return { x: r.left + 12.5 * r.width / terminal.cols, y: r.top + (y - b.viewportY + 0.5) * r.height / terminal.rows };
     }`,
  );
  await mouse(one, "mouseMoved", spot.x, spot.y, { modifiers: 2 });
  await until("the hover title", () => app.onTerminal(one, `return element.title.startsWith("Ctrl+click to open")`), 5000);
  await pointAndClick(one, spot, 2);
  check((await shown(one, at("src", "x.php"))) === php, "another tab for the file that was open");
  await says(one, /Ln 42,/);
  check((await allTabs(one)).length === 2, "the file was opened twice");
  await quit(one);
}

async function projectsAndTabs(dir) {
  const world = setUp(dir);
  const [other] = folders(dir, "notebook");
  put(join(other, "page.txt"), "page\n");
  const one = await start(world);
  const notebook = await addProject(one, other, 1);
  const far = notebook.activeTabId;
  await js(one, `__dogear.renameTab(${json(far)}, "shop server")`);
  const shop = await addProject(one, world.project, 1);
  await app.sees(one, />/);

  const chosen = () => js(one, `document.querySelector("[role=option][aria-selected=true]")?.textContent ?? ""`);
  const groups = () => js(one, `[...document.querySelectorAll("#quick-open-list [role=group]")].map((g) => g.getAttribute("aria-label"))`);
  const project = async () => (await app.ui(one)).snapshot.activeProjectId;
  const box = async (typed) => {
    await ctrl(one, "p");
    await until("the Ctrl+P box", () => js(one, `document.activeElement?.getAttribute("role") === "combobox"`));
    if (typed) await insert(one, typed);
  };

  // Nothing typed: only the files.
  await box();
  await until("the files", async () => /\.(txt|php)/.test(await chosen()));
  check(json(await groups()) === json(["Files"]), `with nothing typed: ${json(await groups())}`);

  // The best file stays first; Tab jumps to the projects.
  await insert(one, "o");
  await until("the projects under the files", async () => (await groups()).includes("Projects"));
  await until("the file", async () => (await chosen()).includes("old.txt"));
  await key(one, "Tab", 9);
  await until("the jump", async () => (await chosen()).includes("notebook"));
  await escape(one);

  // A tab of the other project, by its name; Enter goes there.
  await box("shop server");
  await until("the tab of the other project", async () => (await chosen()).includes("shop server"));
  await enter(one);
  await until("that tab", async () => (await project()) === notebook.id && (await activeTab(one)).id === far);

  // A project by its name, from the terminal of another one.
  await app.sees(one, />/);
  await box("shop");
  await until("the projects", async () => (await groups()).includes("Projects"));
  await js(one, `[...document.querySelectorAll("[role=group][aria-label=Projects] [role=option]")][0].click()`);
  await until("the project", async () => (await project()) === shop.id);

  // And back, with the keyboard only.
  await box("notebook");
  await until("the other project", async () => (await chosen()).includes("notebook"));
  await enter(one);
  await until("the other project to be active", async () => (await project()) === notebook.id);
  await quit(one);
}

async function restart(dir) {
  const world = setUp(dir);
  const { at } = world;
  let one = await start(world);
  await addProject(one, world.project, 0);
  const plain = await open(one, at("a.txt"));
  const php = await open(one, at("src", "x.php"));
  await focusEditor(one);
  await app.press(one, "End", "End", 35, { modifiers: 2 });
  for (let i = 0; i < 20; i++) await key(one, "ArrowUp", 38);
  await key(one, "ArrowRight", 39);
  await sleep(300);
  const view = () => js(one, `({ at: document.querySelector(".pane footer span").textContent, top: document.querySelector(".cm-scroller").scrollTop })`);
  const before = await view();
  check(before.top > 500, `not scrolled: ${json(before)}`);

  const b = await open(one, at("b.txt"));
  await typeAtStart(one, b, "unsaved ș ");
  const kept = await text(one, b);
  await js(one, `__dogear.activateTab(${json(php)})`);
  await shown(one, at("src", "x.php"));
  const sameView = async (when) => {
    await until("the cursor and the scroll", async () => {
      const now = await view();
      return now.at === before.at && Math.abs(now.top - before.top) < 30;
    }).catch(async () => check(false, `view ${when}: ${json(await view())} instead of ${json(before)}`));
  };
  // Kept after a file that had to be read took the pane.
  await sameView("after another file");
  const order = (await allTabs(one)).map((t) => t.id);
  await quitChoosing(one, "Close and keep for next time");
  same(at("b.txt"), "b.txt\n");

  one = await start(world);
  check(json((await allTabs(one)).map((t) => t.id)) === json(order), "the file tabs differ");
  check((await shown(one, at("src", "x.php"))) === php, "another tab is active");
  await sameView("after the restart");
  await js(one, `__dogear.activateTab(${json(b)})`);
  await shown(one, at("b.txt"));
  check((await text(one, b)) === kept && (await info(one, b)).dirty, "the unsaved text did not come back");
  same(at("b.txt"), "b.txt\n");

  // Closing the app: Cancel keeps it, Save all writes and closes.
  await app.askToClose(one);
  await asked(one, "closeApp");
  await answer(one, "Cancel");
  await sleep(500);
  check(one.exitCode === null && (await info(one, b)).dirty, "Cancel did not keep the app");
  await quitChoosing(one, "Save all and close");
  same(at("b.txt"), "unsaved ș b.txt\n");

  // Nothing unsaved: closes without a question, file tabs and all.
  one = await start(world);
  await js(one, `__dogear.activateTab(${json(plain)})`);
  await shown(one, at("a.txt"));
  await quit(one);
}

async function closingAndGroups(dir) {
  const world = setUp(dir);
  const { at } = world;
  const one = await start(world);
  const project = await addProject(one, world.project, 0);
  const exists = async (id) => (await allTabs(one)).some((t) => t.id === id);
  const unsaved = async (name) => {
    const id = await open(one, at(name));
    await typeAtStart(one, id, "edit ");
    return id;
  };
  const closeKey = async () => {
    await focusEditor(one);
    await ctrl(one, "w", 8);
    await asked(one, "closeTab");
  };

  const a = await unsaved("a.txt");
  await closeKey();
  await answer(one, "Cancel");
  check((await exists(a)) && (await info(one, a)).dirty, "Cancel did not keep the tab");
  await closeKey();
  await answer(one, "Don't save");
  await until("the tab to close", async () => !(await exists(a)));
  same(at("a.txt"), "a.txt\n");
  const again = await unsaved("a.txt");
  await closeKey();
  await answer(one, "Save");
  await until("the tab to close", async () => !(await exists(again)));
  same(at("a.txt"), "edit a.txt\n");

  // A file tab in a group.
  const group = async () => {
    const ids = [await unsaved("b.txt"), await open(one, at("c.txt"))];
    const snapshot = await app.command(one, "groupCreate", project.id, "Notes", null, ids);
    const made = snapshot.projects[0].groups.at(-1);
    check(snapshot.projects[0].tabs.filter((t) => t.groupId === made.id).length === 2, "not in the group");
    await js(one, `__dogear.activateTab(${json(ids[0])})`);
    await shown(one, at("b.txt"));
    check(await js(one, `document.querySelector('[role=tablist]').textContent.includes("Notes")`), "no group in the bar");
    return { ids, group: made.id };
  };
  let made = await group();
  await js(one, `void __dogear.closeGroup(${json(made.group)})`);
  await asked(one, "closeGroup");
  await answer(one, "Cancel");
  check((await exists(made.ids[0])) && (await exists(made.ids[1])), "Cancel did not keep the group");
  await js(one, `void __dogear.closeGroup(${json(made.group)})`);
  await asked(one, "closeGroup");
  await answer(one, "Don't save");
  await until("the group to close", async () => (await allTabs(one)).length === 0);
  same(at("b.txt"), "b.txt\n");
  made = await group();
  await js(one, `void __dogear.closeGroup(${json(made.group)})`);
  await asked(one, "closeGroup");
  await answer(one, "Save");
  await until("the group to close", async () => (await allTabs(one)).length === 0);
  same(at("b.txt"), "edit b.txt\n");
  await quit(one);
}

async function throughTheTree(dir) {
  const world = setUp(dir);
  const { at, bin } = world;
  let one = await start(world);
  await addProject(one, world.project, 0);
  const a = await open(one, at("a.txt"));
  await typeAtStart(one, a, "kept ");

  const treeKey = async (name, pressed, vk) => {
    await rowShown(one, name);
    await js(one, `__dogear.tree.select(${json(at(name))})`);
    await js(one, `${TREE}.focus()`);
    await key(one, pressed, vk);
  };
  await treeKey("a.txt", "F2", 113);
  await until("the name field", () => js(one, `!!${TREE}.querySelector("input")`));
  await js(one, `(() => { const i = ${TREE}.querySelector("input"); i.focus(); i.select(); })()`);
  await insert(one, "renamed.txt");
  await enter(one);
  await until("the new name", () => existsSync(at("renamed.txt")) && !existsSync(at("a.txt")));
  await until("the tab to follow", async () => (await info(one, a)).path === at("renamed.txt"));
  check((await tabOfFile(one, at("renamed.txt")))?.id === a, "the saved path of the tab did not follow");
  const moved = await info(one, a);
  check(moved.dirty && !moved.deleted && !moved.conflict, `after the rename: ${json(moved)}`);
  await shown(one, at("renamed.txt"));
  await save(one, a);
  same(at("renamed.txt"), "kept a.txt\n");

  await treeKey("renamed.txt", "Delete", 46);
  await asked(one, "deletePath");
  await answer(one, "Delete");
  await until("the file to go", () => !existsSync(at("renamed.txt")));
  check(existsSync(join(bin, "renamed.txt")), "not in the test's bin");
  await says(one, /was deleted/);
  check((await text(one, a)) === "kept a.txt\n", "the text of the deleted file is gone");

  // "Open terminal here", then the folder is gone at the next start.
  await clickRow(one, "extra");
  await rowShown(one, "old.txt");
  await js(one, `${row("extra")}.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 60, clientY: 300 }))`);
  await click(one, "Open terminal here", `document.querySelector('[role=menu]')`);
  const made = await until("the terminal tab", async () => (await allTabs(one)).find((t) => !t.file));
  check(made.cwd.toLowerCase() === at("extra").toLowerCase(), `folder ${made.cwd}`);
  await app.running(one, [made.id]);
  await app.sees(one, /shop\\extra>/);
  // The file was saved, so its deletion leaves nothing unsaved: no question.
  await quit(one);

  rmSync(at("extra"), { recursive: true });
  one = await start(world);
  await app.running(one, [made.id]);
  await app.sees(one, /shop>/);
  await js(one, `__dogear.activateTab(${json(a)})`);
  await says(one, /was deleted/);
  check((await text(one, a)) === "kept a.txt\n" && !existsSync(at("renamed.txt")), "the text did not come back");
  await quit(one);
}

/** A terminal that starts behind a file is told its real size from the beginning. */
async function sizeBehindAFile(dir) {
  const world = setUp(dir);
  let one = await start(world);
  const project = await addProject(one, world.project, 1);
  const terminal = project.activeTabId;
  await open(one, world.at("a.txt"));
  await quit(one);

  one = await start(world);
  await app.running(one, [terminal]);
  const file = join(dir, "size.json");
  // Asked while the tab has never been on screen: showing it would resize it first.
  await js(one, `__dogear.terminals.get(${json(terminal)}).input(${json(`node "${SIZE}" "${file}"\r`)})`);
  const told = await until("the size in the shell", () => existsSync(file) && JSON.parse(readFileSync(file, "utf8")), 30_000);
  check((await activeTab(one)).file, "the terminal came to the front");
  await app.command(one, "tabActivate", terminal);
  const shownAs = await app.onTerminal(one, `return { cols: terminal.cols, rows: terminal.rows }`);
  check(shownAs.cols !== 80 || shownAs.rows !== 24, "the window gives 80x24, which would prove nothing");
  check(told.cols === shownAs.cols && told.rows === shownAs.rows, `the program saw ${json(told)}, the terminal is ${json(shownAs)}`);
  await quit(one);
}

/** A file that was never edited and is deleted leaves nothing to ask or to save. */
async function deletedUnedited(dir) {
  const world = setUp(dir);
  const { at } = world;
  let one = await start(world);
  await addProject(one, world.project, 0);
  const a = await open(one, at("a.txt"));
  rmSync(at("a.txt"));
  await says(one, /was deleted/);
  const found = await info(one, a);
  check(found.deleted && !found.dirty, json(found));
  await quit(one);
  check(!existsSync(at("a.txt")), "the file was made again");

  one = await start(world);
  await says(one, /was deleted/);
  check((await text(one, a)) === "a.txt\n" && !(await info(one, a)).dirty, "the text was not kept");
  await js(one, `void __dogear.closeTab(${json(a)})`);
  await until("the tab to close", async () => (await allTabs(one)).length === 0);
  check(!(await dialog(one)), "a question was asked");
  check(!existsSync(at("a.txt")), "the file was made again");
  await quit(one);
}

/** A file where the drafts folder belongs: nothing can be written there. */
async function draftsNotWritable(dir) {
  const world = setUp(dir);
  const { at } = world;
  let one = await start(world);
  await addProject(one, world.project, 0);
  const a = await open(one, at("a.txt"));
  const drafts = join(world.state, "drafts");
  rmSync(drafts, { recursive: true, force: true });
  writeFileSync(drafts, "");
  await typeAtStart(one, a, "edit ");
  const all = await tree(one.pid);
  await app.askToClose(one);
  await asked(one, "closeApp");
  const found = await dialog(one);
  check(found.keep === "lost", json(found));
  check(await js(one, `document.querySelector("dialog").textContent.includes("closing without saving loses it")`), "the loss is not said");
  await answer(one, "Close without saving");
  check((await waitExit(one)) === 0, `exit code ${one.exitCode}`);
  await gone(all);
  same(at("a.txt"), "a.txt\n");
}

/** A group with a deleted, unedited file: its tab holds the only copy. */
async function deletedInGroup(dir) {
  const world = setUp(dir);
  const { at } = world;
  const one = await start(world);
  const project = await addProject(one, world.project, 0);
  const ids = [await open(one, at("a.txt")), await open(one, at("b.txt"))];
  const snapshot = await app.command(one, "groupCreate", project.id, "Notes", null, ids);
  const group = snapshot.projects[0].groups.at(-1).id;
  rmSync(at("a.txt"));
  await until("the deletion to be seen", async () => (await info(one, ids[0])).deleted);
  const close = async () => {
    await js(one, `void __dogear.closeGroup(${json(group)})`);
    await asked(one, "closeGroup");
  };
  await close();
  check((await dialog(one)).kinds.find((k) => k.kind === "gone")?.rows.length === 1, json(await dialog(one)));
  check(await js(one, `document.querySelector("dialog").textContent.includes("was deleted on disk. Its text exists only here")`), "not said");
  await answer(one, "Cancel");
  check((await allTabs(one)).length === 2 && (await text(one, ids[0])) === "a.txt\n", "Cancel did not keep the text");
  await close();
  await answer(one, "Close group");
  await until("the group to close", async () => (await allTabs(one)).length === 0);
  check(!existsSync(at("a.txt")), "the file was made again");
  await quit(one);
}

/** What 0.1.1 saved is read whole, and kept before the first write. */
async function upgradeFrom011(dir) {
  const world = setUp(dir);
  const tab = "bbbbbbbb-0000-4000-8000-000000000011";
  const state = {
    version: 2,
    activeProjectId: "bbbbbbbb-0000-4000-8000-000000000001",
    projects: [{
      id: "bbbbbbbb-0000-4000-8000-000000000001",
      name: "shop",
      path: world.project,
      activeTabId: tab,
      tabs: [{ id: tab, profileId: "shell", cwd: world.project, title: "build", claudeSessionId: null, sessionTitle: null, hadConversation: false, groupId: null, seen: null }],
      groups: [],
      lastClaudeProfileId: null,
    }],
    window: null,
    panels: { sidebarWidth: 260, bottomVisible: false, bottomHeight: 220 },
  };
  const path = join(world.state, "state.json");
  const old = `${JSON.stringify(state, null, 4)}\r\n`;
  writeFileSync(path, old);
  let one = await start(world);
  const { snapshot } = await app.ui(one);
  check(snapshot.version === 3, `state version ${snapshot.version}`);
  const [read] = snapshot.projects[0].tabs;
  check(read.id === tab && read.title === "build" && !read.file, json(read));
  await app.running(one, [tab]);
  await open(one, world.at("a.txt"));
  await quit(one);
  same(join(world.state, "state.v2.json"), old);
  check(JSON.parse(readFileSync(path, "utf8")).version === 3, "not saved as version 3");
  one = await start(world);
  check((await allTabs(one)).length === 2, "tabs were lost");
  await quit(one);
  same(join(world.state, "state.v2.json"), old);
}

export default [
  ["editor: open from the tree, completion, save byte for byte, changes on disk", filesAndSaving],
  ["editor: Ctrl+P and Ctrl+click from a real shell", fromTheTerminal],
  ["editor: Ctrl+P goes to a project or a tab", projectsAndTabs],
  ["editor: file tabs, view and unsaved text across restarts", restart],
  ["editor: closing tabs and groups with unsaved text", closingAndGroups],
  ["editor: rename, delete and terminals from the tree", throughTheTree],
  ["editor: upgrade from 0.1.1", upgradeFrom011],
  ["editor: a terminal behind a file starts at the size it is shown at", sizeBehindAFile],
  ["editor: a deleted file that was not edited is not unsaved", deletedUnedited],
  ["editor: closing without saving works when drafts cannot be written", draftsNotWritable],
  ["editor: a group asks before the only copy of a deleted file goes", deletedInGroup],
];

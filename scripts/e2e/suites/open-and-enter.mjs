// "Open in default app", which this build only records, and what Enter does in questions.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as app from "../lib/app.mjs";
import { click } from "../lib/claude.mjs";
import { check, E2E_EXE, gone, sleep, until } from "../lib/harness.mjs";
import { addProject, cmdState, folders } from "./basic.mjs";

const MENU = `document.querySelector('[role="menu"]')`;
const DIALOG = `document.querySelector("dialog")`;
const TREE = `document.querySelector('[role=tree][aria-label="Files of the project"]')`;
const OPEN = "Open in default app";

const js = (one, expression) => app.evaluate(one, expression);
const dialog = async (one) => (await app.ui(one)).dialog;
const asked = (one, type) => until(`the ${type} question`, async () => (await dialog(one))?.type === type);
const answered = (one) => until("the question to go", async () => !(await dialog(one)));
const focused = (one) => js(one, `document.activeElement.textContent.trim()`);
const escape = (one) => app.press(one, "Escape", "Escape", 27);
/** Past the moment in which a question takes no Enter. */
const settled = () => sleep(500);
const ENTER = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: 0 };
const enter = async (one) => {
  await settled();
  await app.press(one, "Enter", "Enter", 13, { text: "\r" });
};

const row = (name) =>
  `[...${TREE}.querySelectorAll("[role=treeitem]")].find((e) => e.querySelector(".name")?.textContent.trim() === ${JSON.stringify(name)})`;

async function menuOn(one, element) {
  await until("the element", () => js(one, `!!(${element})`));
  await js(one, `(${element}).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 60, clientY: 200 }))`);
  await until("the menu", () => js(one, `!!${MENU}`));
  return js(one, `[...${MENU}.querySelectorAll("button")].map((b) => b.textContent.trim())`);
}

async function openInDefault(one, element) {
  const items = await menuOn(one, element);
  check(items.indexOf(OPEN) >= 0 && items[items.indexOf(OPEN) + 1] === "Reveal in Explorer", `menu: ${items}`);
  await click(one, OPEN, MENU);
}

/** Only the test build records; any other one would really open the files. */
const records = () => readFileSync(E2E_EXE).includes("DOGEAR_E2E_OPENED");

async function defaultApp(dir) {
  check(records(), `${E2E_EXE} does not record openings: run npm run app:e2e`);
  const state = cmdState(dir);
  const [project] = folders(dir, "shop");
  folders(project, "sub");
  const text = join(project, "a.txt");
  const script = join(project, "b.cmd");
  writeFileSync(text, "a\n");
  writeFileSync(script, "@echo off\r\n");
  const log = join(dir, "opened.log");
  const opened = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []);
  const line = (path) => `default\t${path}`.toLowerCase();
  const recorded = (count) => until(`${count} recorded`, () => opened().length === count);

  const one = await app.start(state, { env: { DOGEAR_E2E_OPENED: log } });
  await addProject(one, project, 0);

  const onFolder = await menuOn(one, row("sub"));
  check(!onFolder.includes(OPEN), `on a folder: ${onFolder}`);
  await escape(one);

  await openInDefault(one, row("a.txt"));
  await recorded(1);
  check(opened()[0].toLowerCase() === line(text), opened()[0]);
  check(!(await dialog(one)), "a question for a text file");

  await openInDefault(one, row("b.cmd"));
  await asked(one, "runFile");
  check((await focused(one)) === "Cancel", "Cancel is not focused");
  await enter(one);
  await answered(one);
  check(opened().length === 1, "Enter ran the file");

  await openInDefault(one, row("b.cmd"));
  await asked(one, "runFile");
  await click(one, "Run", DIALOG);
  await recorded(2);
  check(opened()[1].toLowerCase() === line(script), opened()[1]);

  // A tab whose file is gone says so.
  await js(one, `void __dogear.openFile(${JSON.stringify(text)})`);
  const tab = `document.querySelector('[role=tab][aria-selected=true]')`;
  await until("the file tab", () => js(one, `${tab}?.textContent.includes("a.txt")`));
  rmSync(text);
  await openInDefault(one, tab);
  await until("the notice", async () =>
    (await app.ui(one)).notices.some((n) => n.message === "a.txt does not exist anymore."));
  check(opened().length === 2, "a missing file was opened");
  await gone(await app.quit(one));
}

async function enterAndRunning(dir) {
  const state = cmdState(dir);
  const [project] = folders(dir, "shop");
  const one = await app.start(state);
  const added = await addProject(one, project, 2);
  const [first, second] = added.tabs.map((t) => t.id);
  const tabs = async () => (await app.ui(one)).snapshot.projects[0].tabs.map((t) => t.id);
  await app.type(one, "ping -t 127.0.0.1");
  await app.sees(one, /127\.0\.0\.1: bytes/);
  const close = async () => {
    await js(one, `void __dogear.closeTab(${JSON.stringify(second)})`);
    await asked(one, "closeTab");
  };

  await close();
  check((await focused(one)) === "Close terminal", await focused(one));
  await escape(one);
  await answered(one);
  check((await tabs()).includes(second), "Esc closed it");

  // An Enter held since before the question: repeats, then the release.
  await close();
  await settled();
  await one.page.send("Input.dispatchKeyEvent", { type: "keyDown", text: "\r", autoRepeat: true, ...ENTER });
  await one.page.send("Input.dispatchKeyEvent", { type: "keyUp", ...ENTER });
  await sleep(300);
  check((await dialog(one))?.type === "closeTab", "a held Enter answered");

  await enter(one);
  await answered(one);
  await until("the tab to close", async () => (await tabs()).join() === first);
  await gone(await app.quit(one));
}

export default [
  ["open in default app: menus, a text file, a script, a file that is gone", defaultApp],
  ["enter: closes a tab with a running program, Esc keeps it, a held one does nothing", enterAndRunning],
];

// Past sessions and deleting them, a Claude started by hand and a profile added through the form.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as app from "../lib/app.mjs";
import {
  claudeProfile, claudeSetup, click, fill, followed, holds, installHook, nextStart, notices, projectsFolder, quit,
  restart, say, starts, startWith, tabOf, titleShown,
} from "../lib/claude.mjs";
import { check, sleep, until } from "../lib/harness.mjs";
import { node } from "../lib/terminal.mjs";
import { addProject } from "./basic.mjs";

const two = (claude) => [
  claudeProfile(claude, "claude", "Claude", ["--model", "alpha"]),
  claudeProfile(claude, "beta", "Beta", ["--model", "beta"]),
];

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** An invented transcript of one exchange on the `day` of January 2026. */
function fixture(folder, n, day, text, { entrypoint = "cli", title } = {}) {
  const transcripts = projectsFolder(folder.claude, folder.work);
  mkdirSync(transcripts, { recursive: true });
  const line = (type, content) => ({
    type, message: { role: type, content }, cwd: folder.work, entrypoint,
    timestamp: `2026-01-0${day}T10:00:00.000Z`, sessionId: id(n),
  });
  const lines = [line("user", text), line("assistant", "ok"), ...(title ? [title] : [])];
  writeFileSync(join(transcripts, `${id(n)}.jsonl`), lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
}

const SECTION = `document.querySelector('section[aria-label="Past sessions"]')`;

const rows = (one, expected) =>
  until(`the past sessions ${expected.join(", ")}`, async () => {
    const titles = await app.evaluate(one, `[...${SECTION}.querySelectorAll("li .title")].map((t) => t.textContent)`);
    if (titles.join("|") === expected.join("|")) return true;
    throw new Error(`listed: ${titles.join(", ")}`);
  });

// The section is kept open over a restart, so a click would close it then.
const openPast = (one) =>
  app.evaluate(one, `void ${SECTION}.querySelector("h2 button[aria-expanded=false]")?.click()`);

const openRow = (one, title) =>
  app.evaluate(
    one,
    `[...${SECTION}.querySelectorAll("li button")].find((b) => b.querySelector(".title").textContent === ${JSON.stringify(title)}).click()`,
  );

const openWith = (one) => app.evaluate(one, `${SECTION}.querySelector("select").value`);

const projectOf = async (one) => app.project((await app.ui(one)).snapshot, "work");

async function byHandAndPast(dir) {
  const folder = claudeSetup(dir, two);
  fixture(folder, 1, 1, "prompt only");
  fixture(folder, 2, 3, "renamed one", { title: { type: "custom-title", customTitle: "Custom name" } });
  fixture(folder, 3, 2, "generated one", { title: { type: "ai-title", aiTitle: "Generated title" } });
  fixture(folder, 4, 4, "a run of the SDK", { entrypoint: "sdk-cli" });
  let one = await startWith(folder);
  const project = await addProject(one, folder.work, 0);
  await installHook(one);

  // Claude typed into a shell tab.
  const snapshot = await app.command(one, "tabCreate", project.id, "shell");
  const shell = app.project(snapshot, "work").activeTabId;
  await app.running(one, [shell]);
  await app.type(one, `set "FAKE_CLAUDE_DIR=${folder.claude}"&& ${node("claude.mjs")}`);
  const typed = await nextStart(folder, shell, 0);
  await app.sees(one, /claude> /, 30_000);
  await app.type(one, "typed by hand");
  await app.sees(one, /reply: typed by hand/);

  let count = starts(folder).length;
  one = await restart(one, folder);
  await app.running(one, [shell]);
  await app.type(one, "echo plain-shell");
  await app.sees(one, /^plain-shell/m);
  await sleep(2000);
  check(starts(folder).length === count, "a shell tab started a session");
  check((await tabOf(one, shell)).profileId === "shell", "not a shell tab");

  await openPast(one);
  const listed = ["typed by hand", "Custom name", "Generated title", "prompt only"];
  await rows(one, listed);
  check((await openWith(one)) === "claude", "default before any Claude tab");
  await app.evaluate(
    one,
    `(() => { const s = ${SECTION}.querySelector("select"); s.value = "beta"; s.dispatchEvent(new Event("change", { bubbles: true })); })()`,
  );
  await openRow(one, "Custom name");
  await until("the new tab", async () => (await projectOf(one)).tabs.length === 2);
  const tab = (await projectOf(one)).activeTabId;
  const opened = await nextStart(folder, tab, count);
  check(opened.args.join(" ") === `--model beta --resume ${id(2)}`, opened.args.join(" "));
  await app.sees(one, new RegExp(`session ${id(2)} resumed`), 30_000);
  await titleShown(one, "Custom name");

  // A second click only shows the tab that holds it.
  await app.command(one, "tabActivate", shell);
  count = starts(folder).length;
  await openRow(one, "Custom name");
  await until("the tab to be shown", async () => (await projectOf(one)).activeTabId === tab);
  await sleep(2000);
  check((await projectOf(one)).tabs.length === 2 && starts(folder).length === count, "a second tab");

  one = await restart(one, folder);
  await app.running(one, [shell, tab]);
  const resumed = await nextStart(folder, tab, count);
  check(resumed.args.join(" ") === `--model beta --resume ${id(2)}`, resumed.args.join(" "));
  check((await projectOf(one)).lastClaudeProfileId === "beta", "the last profile was forgotten");
  await openPast(one);
  await rows(one, listed);
  check((await openWith(one)) === "beta", "Open with does not default to the last profile");
  await openRow(one, "typed by hand");
  await until("the third tab", async () => (await projectOf(one)).tabs.length === 3);
  const third = await nextStart(folder, (await projectOf(one)).activeTabId, count);
  check(third.id === typed.id && third.args.includes("beta"), JSON.stringify(third));
  check((await notices(one)).length === 0, "unexpected notices");
  await quit(one);
}

async function newFromMenu(one, name) {
  await click(one, "New terminal");
  await click(one, name, `document.querySelector('[role="menu"]')`);
}

async function addedProfile(dir) {
  const folder = claudeSetup(dir);
  let one = await startWith(folder);
  await addProject(one, folder.work, 0);

  await click(one, "Settings");
  await click(one, "+ Add profile");
  await fill(one, "Name", "Gamma");
  // The form has no environment variables, so the command sets the stand-in's folder.
  await fill(one, "Command", `set "FAKE_CLAUDE_DIR=${folder.claude}"&& ${node("claude.mjs", "--model", "gamma")}`);
  await app.evaluate(one, `document.querySelector('form input[type="checkbox"]').click()`);
  await until("the Advanced part, closed", () => app.evaluate(one, `document.querySelector("form details")?.open === false`));
  await click(one, "Save profile");
  await until("the profile", () => app.evaluate(one, `!document.querySelector('form[aria-label="New profile"]')`));
  await app.evaluate(one, "__dogear.closeSettings()");

  await newFromMenu(one, "Gamma");
  await until("the tab", async () => (await projectOf(one)).tabs.length === 1);
  const tab = (await projectOf(one)).activeTabId;
  const started = await nextStart(folder, tab, 0);
  check(started.args.join(" ") === "--model gamma", started.args.join(" "));
  await app.sees(one, /claude> /, 30_000);
  await say(one, tab, "from gamma");
  await holds(one, tab, "claudeSessionId", started.id);
  await titleShown(one, "Gamma");

  const count = starts(folder).length;
  one = await restart(one, folder);
  await app.running(one, [tab]);
  const resumed = await nextStart(folder, tab, count);
  check(resumed.args.join(" ") === `--model gamma --resume ${started.id}`, resumed.args.join(" "));
  const saved = JSON.parse(readFileSync(join(folder.state, "settings.json"), "utf8"));
  const gamma = saved.profiles.find((p) => p.name === "Gamma");
  check(gamma?.kind === "claude", "not in settings.json");
  check(!gamma.launchTemplate && !gamma.resumeTemplate, `the default templates were written: ${JSON.stringify(gamma)}`);
  check(followed(folder, resumed), `resumed without the plugin: ${JSON.stringify(resumed)}`);
  await titleShown(one, "Gamma");
  await newFromMenu(one, "Gamma");
  await until("the second tab", async () => (await projectOf(one)).tabs.length === 2);
  const again = await nextStart(folder, (await projectOf(one)).activeTabId, count);
  check(again.args.join(" ") === "--model gamma", again.args.join(" "));
  await quit(one);
}

const inRow = (title, event) =>
  `[...${SECTION}.querySelectorAll("li button")].find((b) => b.querySelector(".title").textContent === ${JSON.stringify(title)})` +
  `.dispatchEvent(new MouseEvent(${JSON.stringify(event)}, { bubbles: true, cancelable: true }))`;

const MENU = `document.querySelector('[role="menu"]')`;
const DIALOG = `document.querySelector("dialog")`;

async function menuOf(one, title) {
  await app.evaluate(one, inRow(title, "contextmenu"));
  await until("the menu", () => app.evaluate(one, `!!${MENU}`));
  return app.evaluate(one, `[...${MENU}.querySelectorAll("button")].map((b) => b.textContent.trim() + (b.disabled ? " (off)" : ""))`);
}

async function confirmDeletion(one, title) {
  await menuOf(one, title);
  await click(one, "Delete session…", MENU);
  await until("the question", () => app.evaluate(one, `!!${DIALOG}`));
  const text = await app.evaluate(one, `${DIALOG}.textContent`);
  check(text.includes("Recycle Bin") && text.includes(".jsonl"), text);
  check(await app.evaluate(one, `document.activeElement.textContent.trim() === "Cancel"`), "Cancel is not focused");
  return text;
}

/** The test build moves to the folder of `DOGEAR_E2E_BIN` what would go to the Recycle Bin. */
async function deleting(dir) {
  const folder = claudeSetup(dir);
  const bin = join(dir, "recycled");
  mkdirSync(bin);
  fixture(folder, 1, 1, "old one");
  fixture(folder, 2, 2, "held one");
  fixture(folder, 3, 3, "busy elsewhere");
  const history = join(folder.claude, "history.jsonl");
  writeFileSync(history, "{}\n");
  const companion = join(folder.claude, "file-history", id(1));
  mkdirSync(companion, { recursive: true });
  writeFileSync(join(companion, "a@v1"), "x");
  mkdirSync(join(folder.claude, "sessions"), { recursive: true });
  // This process stands for a Claude that runs outside the application.
  writeFileSync(
    join(folder.claude, "sessions", `${process.pid}.json`),
    JSON.stringify({ pid: process.pid, sessionId: id(3), startedAt: Date.now() }),
  );
  let one = await startWith(folder, { DOGEAR_E2E_BIN: bin });
  const project = await addProject(one, folder.work, 0);
  await openPast(one);
  await rows(one, ["busy elsewhere", "held one", "old one"]);

  const elsewhere = await menuOf(one, "busy elsewhere");
  check(elsewhere.at(-1) === "Delete session… (off)", elsewhere.join(", "));
  check(!elsewhere.includes("Go to its tab"), "a tab for a session that has none");
  await app.evaluate(one, `window.__copied = []; navigator.clipboard.writeText = async (text) => { __copied.push(text); }; 0`);
  await click(one, "Copy session ID", MENU);
  check((await app.evaluate(one, `__copied.join()`)) === id(3), "the id was not copied");

  const count = starts(folder).length;
  await openRow(one, "held one");
  await until("the tab", async () => (await projectOf(one)).tabs.length === 1);
  const tab = (await projectOf(one)).activeTabId;
  await nextStart(folder, tab, count);
  await app.sees(one, /claude> /, 30_000);
  const running = await menuOf(one, "held one");
  check(running.includes("Go to its tab") && running.at(-1) === "Delete session… (off)", running.join(", "));
  await app.evaluate(one, `${MENU}.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);

  await confirmDeletion(one, "old one");
  await click(one, "Delete session", DIALOG);
  await rows(one, ["busy elsewhere", "held one"]);
  check(existsSync(join(bin, `${id(1)}.jsonl`)) && existsSync(join(bin, id(1))), "not moved to the bin");
  check(!existsSync(companion) && existsSync(history), "the wrong files");

  // A tab that only holds the session does not keep it.
  // Gone without a word, so the tab keeps its session.
  await app.type(one, "!die");
  await until("Claude to be gone", async () => (await menuOf(one, "held one")).at(-1) === "Delete session…", 30_000);
  await app.evaluate(one, `${MENU}.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
  const text = await confirmDeletion(one, "held one");
  check(text.includes("A tab still holds it"), text);
  await click(one, "Delete session", DIALOG);
  await rows(one, ["busy elsewhere"]);

  const after = starts(folder).length;
  one = await restart(one, folder);
  await app.running(one, [tab]);
  const fresh = await nextStart(folder, tab, after);
  check(!fresh.args.includes("--resume"), fresh.args.join(" "));
  await until("the notice", async () => (await notices(one)).some((n) => n.code === "session_missing"), 30_000);
  check(app.project((await app.ui(one)).snapshot, project.name).tabs.length === 1, "the tab is gone");
  await quit(one);
}

export default [
  ["past sessions are deleted from their menu, with what keeps them", deleting],
  ["a Claude typed by hand, then Past sessions lists, opens and remembers", byHandAndPast],
  ["a profile added through the form is used and survives a restart", addedProfile],
];

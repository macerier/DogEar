// The settings screen and F6: what is changed there is used, and is still there after a restart.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as app from "../lib/app.mjs";
import {
  claudeSetup, click, fill, newClaudeTab, nextStart, notices, quit, restart, say, starts, startWith, tabOf,
} from "../lib/claude.mjs";
import { check, sleep, until, onScreen } from "../lib/harness.mjs";
import { hex, hexProgram, node } from "../lib/terminal.mjs";
import { addProject, cmdState, folders } from "./basic.mjs";

const settingsFile = (state) => JSON.parse(readFileSync(join(state, "settings.json"), "utf8"));

/** Sets the select of the settings form that has this label. */
const choose = (one, label, value) =>
  app.evaluate(
    one,
    `(() => {
      const select = [...document.querySelectorAll("form label")]
        .find((l) => l.querySelector("span")?.textContent === ${JSON.stringify(label)}).querySelector("select");
      select.value = ${JSON.stringify(value)};
      select.dispatchEvent(new Event("change", { bubbles: true }));
    })()`,
  );

const formClosed = (one) => until("the form to be saved", () => app.evaluate(one, `!document.querySelector('form[aria-label^="Profile "]')`));
const closeSettings = (one) => app.evaluate(one, "__dogear.closeSettings()");

const tabColor = (one) =>
  app.evaluate(one, `getComputedStyle(document.querySelector(".bar .tab")).borderTopColor`);

async function menuLabels(one) {
  await click(one, "New terminal");
  const labels = await until("the menu", () =>
    app.evaluate(one, `[...document.querySelectorAll('[role="menuitem"]')].map((b) => b.textContent.trim()).join("|")`),
  );
  await app.press(one, "Escape", "Escape", 27);
  return labels;
}

async function editedProfile(dir) {
  const folder = claudeSetup(dir);
  let one = await startWith(folder);
  const work = await addProject(one, folder.work, 0);
  const { tab, id } = await newClaudeTab(one, folder, work);
  await say(one, tab, "before the edit");

  await click(one, "Settings");
  await click(one, "Edit Claude");
  const command = node("claude.mjs", "--model", "edited");
  await fill(one, "Command", command);
  // Leaving Settings loses nothing.
  await closeSettings(one);
  await click(one, "Settings");
  check(
    (await app.evaluate(one, `[...document.querySelectorAll(".settings form input")].map((i) => i.value).join("\\n")`)).includes(command),
    "the typed command was lost",
  );
  await app.evaluate(one, `document.querySelector('input[type="radio"][aria-label="Green"]').click()`);
  await click(one, "Save profile");
  await formClosed(one);
  await click(one, "Move Claude up");
  await until("the new order", () => settingsFile(folder.state).profiles[0].id === "claude");
  await closeSettings(one);
  check((await menuLabels(one)) === "Claude|Shell|Settings...", "the menu keeps the old order");
  check((await tabColor(one)) === "rgb(95, 191, 135)", `tab colour ${await tabColor(one)}`);

  const count = starts(folder).length;
  one = await restart(one, folder);
  await app.running(one, [tab]);
  const resumed = await nextStart(folder, tab, count);
  check(resumed.args.join(" ") === `--model edited --resume ${id}`, resumed.args.join(" "));
  check((await menuLabels(one)) === "Claude|Shell|Settings...", "the order did not survive");
  check((await tabColor(one)) === "rgb(95, 191, 135)", "the colour did not survive");
  const saved = settingsFile(folder.state).profiles[0];
  check(saved.color === "#5fbf87" && saved.command === command, JSON.stringify(saved));
  await quit(one);
}

async function deletedProfile(dir) {
  const folder = claudeSetup(dir);
  let one = await startWith(folder);
  const work = await addProject(one, folder.work, 0);
  const { tab } = await newClaudeTab(one, folder, work);
  await say(one, tab, "soon without a profile");

  await click(one, "Settings");
  await click(one, "Delete Claude");
  const question = await until("the question", () =>
    app.evaluate(one, `[...document.querySelectorAll("dialog")].find((d) => d.textContent.includes("Delete this profile?"))?.textContent`),
  );
  check(/1 open tab uses it\./.test(question) && /comes back as Shell/.test(question), question);
  await click(one, "Delete profile");
  await until("the profile to go", () => settingsFile(folder.state).profiles.length === 1);
  await closeSettings(one);
  // It keeps running as it is.
  await say(one, tab, "still claude");

  const count = starts(folder).length;
  one = await restart(one, folder);
  await app.running(one, [tab]);
  await until("the notice", async () => (await notices(one)).some((n) => n.code === "profile_missing" && n.tabId === tab));
  await app.type(one, "echo plain-shell");
  await app.sees(one, /^plain-shell/m);
  await sleep(1500);
  check(starts(folder).length === count, "a Claude was started");
  check((await tabOf(one, tab)).profileId === "claude", "the stored profile id was changed");
  await quit(one);
}

const POWERSHELL = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");

const kept = (one) =>
  app.onTerminal(one, "return { scrollback: terminal.options.scrollback, lines: terminal.buffer.active.length, rows: terminal.rows };");

async function shellAndScrollback(dir) {
  const state = cmdState(dir);
  const [work] = folders(dir, "work");
  let one = await app.start(state);
  const project = await addProject(one, work, 1);
  const first = project.activeTabId;
  await app.type(one, node("lines.mjs", "600"));
  await app.sees(one, /END-OF-LINES/);

  await click(one, "Settings");
  await choose(one, "Default shell", "path");
  await fill(one, "Path of the shell", POWERSHELL);
  await fill(one, "Scrollback lines", "100");
  await click(one, "Save");
  await until("the file", () => settingsFile(state).scrollback === 100);
  check(settingsFile(state).shell === POWERSHELL, `shell ${settingsFile(state).shell}`);
  await closeSettings(one);
  const trimmed = await kept(one);
  check(trimmed.scrollback === 100 && trimmed.lines <= 100 + trimmed.rows, `at once: ${JSON.stringify(trimmed)}`);
  // The open terminal keeps its shell.
  check((await app.shells(one)).length === 1 && (await app.shells(one, "powershell.exe")).length === 0, "shells before");

  const snapshot = await app.command(one, "tabCreate", project.id, null);
  const second = app.project(snapshot, "work").activeTabId;
  await app.running(one, [second]);
  await app.sees(one, /PS .*work>/, 30_000);
  check((await app.shells(one, "powershell.exe")).length === 1, "the new terminal is not PowerShell");
  check((await kept(one)).scrollback === 100, "the new terminal has another scrollback");

  await app.askToClose(one);
  await until("the exit", () => one.exitCode !== null);
  one = await app.start(state);
  await app.running(one, [first, second]);
  await until("two PowerShells", async () => (await app.shells(one, "powershell.exe")).length === 2);
  check((await app.shells(one)).length === 0, "a cmd is left");
  check((await kept(one)).scrollback === 100, "scrollback after the restart");
  await app.quit(one);
}

const focused = (one) =>
  app.evaluate(
    one,
    `(() => {
      const e = document.activeElement;
      if (e.closest(".terminal")) return "terminal";
      if (e.closest("dialog")) return "settings";
      return e.matches(".sidebar .project[aria-current='true']") && e.matches(":focus-visible") ? "project" : e.outerHTML.slice(0, 80);
    })()`,
  );

async function f6(dir) {
  const state = cmdState(dir);
  const [work] = folders(dir, "work");
  const one = await app.start(state);
  await addProject(one, work, 1);
  const input = await hexProgram(one, join(dir, "input.hex"));
  const key = (modifiers = 0) => app.press(one, "F6", "F6", 117, { modifiers });
  const is = (where) => until(`the focus on the ${where}`, async () => (await focused(one)) === where).catch(async () => {
    throw new Error(`focus: ${await focused(one)}, expected ${where}`);
  });

  await is("terminal");
  await key();
  await is("project");
  await key();
  await is("terminal");
  check((await input.next(500, false)) === "", "F6 reached the program");
  await app.press(one, "a", "KeyA", 65, { text: "a" });
  check((await input.next()) === hex("a"), "the terminal does not type after F6");

  await key(8);
  check((await input.next()) === hex("\x1b[17;2~"), "Shift+F6");
  await key(2);
  check((await input.next()) === hex("\x1b[17;5~"), "Ctrl+F6");
  await is("terminal");

  await click(one, "Settings");
  await key();
  await sleep(300);
  await is("settings");
  await closeSettings(one);
  await is("terminal");
  await input.end();
  await app.quit(one);
}

/** Types into a multi-line field of the profile form. */
const write = (one, label, value) =>
  app.evaluate(
    one,
    `(() => {
      const area = [...document.querySelectorAll("form label")]
        .find((l) => l.querySelector("span")?.textContent === ${JSON.stringify(label)}).querySelector("textarea");
      area.value = ${JSON.stringify(value)};
      area.dispatchEvent(new Event("input", { bubbles: true }));
    })()`,
  );

const previewText = (one) => app.evaluate(one, `document.querySelector('[aria-label="Preview"]')?.textContent ?? ""`);
const startLine = (one) => app.evaluate(one, `document.querySelector('[aria-label="Start command"]')?.textContent ?? ""`);

async function profileWithFields(dir) {
  const folder = claudeSetup(dir);
  let one = await startWith(folder);
  await click(one, "Settings");
  await click(one, "+ Add profile");
  await fill(one, "Name", "Lead");
  await app.evaluate(
    one,
    `[...document.querySelectorAll("form label")].find((l) => l.textContent.includes("This starts Claude Code")).querySelector("input").click()`,
  );
  // The paragraphs of the form keep their indentation in the settings view.
  const setUp = (which) =>
    app.evaluate(
      one,
      `[...document.querySelectorAll("form label")].find((l) => l.textContent.trim() === "${which}").querySelector("input").click()`,
    );
  await setUp("Use my own command");
  const margins = await app.evaluate(
    one,
    `[...document.querySelectorAll("form details p.indent")].map((p) => getComputedStyle(p).marginLeft).join()`,
  );
  check(margins === "128px,128px", `the help under Advanced is indented by ${margins}`);
  await setUp("Set it up here");
  await fill(one, "Model", "haiku");
  await write(one, "Added to the system prompt", "Answer briefly.\nIn \"plain\" words.");
  await write(one, "Extra settings (JSON)", '{ "env": { "INSIDE": "not-to-be-seen" } }');
  await click(one, "+ Add variable");
  await app.evaluate(
    one,
    `(() => {
      for (const [label, value] of [["Name of variable 1", "OUTSIDE"], ["Value of variable 1", "kept-hidden"]]) {
        const input = document.querySelector('[aria-label="' + label + '"]');
        input.value = value;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
    })()`,
  );
  await until("the command in the preview", async () => (await startLine(one)).includes("--model"));
  const shown = await previewText(one);
  check(shown.includes("OUTSIDE=••••") && !shown.includes("kept-hidden") && !shown.includes("not-to-be-seen"), shown);
  await click(one, "Show values");
  const all = await previewText(one);
  check(all.includes("kept-hidden") && all.includes("not-to-be-seen"), all);
  await click(one, "Save profile");
  await until("the profile to be saved", () => settingsFile(folder.state).profiles.length === 3);
  const saved = settingsFile(folder.state).profiles[2];
  check(saved.command === "claude" && saved.kind === "claude", JSON.stringify(saved));
  check(saved.claudeOptions.model === "haiku", "the model was not saved");
  check(saved.claudeOptions.appendSystemPrompt === 'Answer briefly.\nIn "plain" words.', "the prompt changed");

  await quit(one);
  one = await startWith(folder);
  await click(one, "Settings");
  await click(one, "Edit Lead");
  await until("the preview again", async () => (await startLine(one)).includes("--model"));
  check(!(await previewText(one)).includes("kept-hidden"), "the values stayed shown");
  await click(one, "Save profile");
  await until("the form to close", () => app.evaluate(one, `!document.querySelector('form[aria-label="Profile Lead"]')`));
  check(JSON.stringify(settingsFile(folder.state).profiles[2]) === JSON.stringify(saved), "an untouched profile changed");

  // The dialogs of Windows are not driven; what they would answer is put in their place.
  await app.evaluate(
    one,
    `void Object.assign(__dogear.backend, {
      profilesExport: async (...args) => ((window.__exported = args), "C:\\\\elsewhere.json"),
      profilesImportRead: async () => ({
        profiles: [{ id: "brought", name: "Review", command: "claude", kind: "claude", launchTemplate: null,
          resumeTemplate: null, color: null, icon: null, env: {} }],
        notes: ["A note from the file."],
      }),
    })`,
  );
  await click(one, "Export Lead");
  await click(one, "Leave them out");
  const exported = await until("the export", () => app.evaluate(one, "window.__exported"));
  check(exported[0].join() === saved.id && exported[1] === false, JSON.stringify(exported));
  await click(one, "Import…");
  await until("the list to add", () =>
    app.evaluate(one, `[...document.querySelectorAll("dialog")].some((d) => d.textContent.includes("A note from the file."))`),
  );
  check(settingsFile(folder.state).profiles.length === 3, "saved before it was confirmed");
  await click(one, "Add 1 profile");
  await until("the imported profile", () => settingsFile(folder.state).profiles[3]?.name === "Review");
  await quit(one);
}

export default [
  ["a profile set up with fields is previewed, saved, exported and joined by an imported one", profileWithFields],
  ["an edited profile is used at restart; order and colour persist", editedProfile],
  ["a deleted profile in use comes back as Shell", deletedProfile],
  ["shell and scrollback set in Settings take effect", shellAndScrollback],
  ["F6 moves between the terminal and the project list while a program runs", onScreen(f6)],
];

// The text of shell tabs across restarts of the application.
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as app from "../lib/app.mjs";
import { claudeSetup, newClaudeTab, say, startWith, writeSettings, quit } from "../lib/claude.mjs";
import { check, gone, sleep, tree, until, waitExit } from "../lib/harness.mjs";
import { node } from "../lib/terminal.mjs";
import { addProject, cmdState, folders } from "./basic.mjs";

const file = (state, tab) => join(state, "history", `${tab}.ans`);
const files = (state) => (existsSync(join(state, "history")) ? readdirSync(join(state, "history")).sort() : []);
const text = (state, tab) => (existsSync(file(state, tab)) ? readFileSync(file(state, tab), "utf8") : "");
const count = (all, pattern) => (all.match(pattern) ?? []).length;
const SEPARATOR = /----- session ended \d{4}-\d\d-\d\d \d\d:\d\d -----/g;

/** Idle shells: the application closes without a question. Returns how long it took. */
async function close(one) {
  app.checkPage(one);
  const all = await tree(one.pid);
  const start = Date.now();
  await app.askToClose(one);
  check((await waitExit(one)) === 0, `exit code ${one.exitCode}`);
  const took = Date.now() - start;
  await gone(all);
  return took;
}

async function startOne(dir, tabs = 1) {
  const state = cmdState(dir);
  const [a] = folders(dir, "alpha");
  const one = await app.start(state);
  const project = await addProject(one, a, tabs);
  return { one, state, project, tab: project.activeTabId, a };
}

async function again(state, tab) {
  const one = await app.start(state);
  await app.running(one, [tab]);
  // The restored text comes before the shell; its prompt comes after. A narrow window wraps the
  // prompt anywhere in the path, so rows are not enough.
  await until("the new prompt", async () => /alpha>\s*$/.test((await app.logicalLines(one)).join("\n")));
  return one;
}

/** The rows on screen. */
const viewport = (one) =>
  app.onTerminal(
    one,
    `const b = terminal.buffer.active;
     return Array.from({ length: terminal.rows }, (_, i) => b.getLine(b.baseY + i)?.translateToString(true) ?? "").join("\\n");`,
  );

/** Makes the terminal that many pixels wide and high; 0 is what the window gives it. */
const box = async (one, width, height) => {
  await app.evaluate(
    one,
    // The margins of 8 and 6 belong to the area.
    `(() => { const area = document.querySelector(".area"); Object.assign(area.style, { width: "${width ? `${width + 8}px` : ""}", height: "${height ? `${height + 6}px` : ""}", flex: "${width || height ? "none" : ""}" }); })()`,
  );
  await sleep(500);
};

/** The old rows, the separator and what was run since are all there once, each on its own row. */
async function intact(one, step, old, words) {
  const lines = await app.logicalLines(one);
  for (const line of old) check(lines.filter((l) => l === line).length === 1, `${step}: an old row was lost or doubled`);
  check(lines.filter((l) => l.startsWith("----- session ended")).length === 1, `${step}: the separator`);
  for (const word of words) check(lines.filter((l) => l === word).length === 1, `${step}: ${word} is not on its own row`);
}

/** Right after a restore the terminal changes size; ConPTY knows nothing of the old rows. */
async function resizedAfterRestore(dir, shell) {
  const [state, a] = folders(dir, "state", "alpha");
  writeFileSync(join(state, "settings.json"), JSON.stringify({ version: 1, shell }));
  let one = await app.start(state);
  const project = await addProject(one, a, 1);
  const tab = project.activeTabId;
  const print = shell === "cmd" ? (w) => `echo ${w}` : (w) => `'${w}'`;
  const run = async (word) => {
    await app.type(one, print(word));
    await app.sees(one, new RegExp(`^${word}\\s*$`, "m"));
    await sleep(300);
  };
  // Longer than the narrow width, so that they wrap anew; few enough to leave the screen unfilled.
  const old = ["first", "second", "third"].map((w) => `${w}-${"0123456789".repeat(9)}`);
  await app.sees(one, />\s*$/, 30_000);
  for (const line of old) await run(line);
  await close(one);
  one = await app.start(state);
  await app.running(one, [tab]);
  await app.sees(one, /session ended[\s\S]*>\s*$/, 30_000);
  await sleep(1000);
  await box(one, 500, 0);
  await intact(one, "narrower", old, []);
  await run("typed-narrow");
  await intact(one, "typed while narrow", old, ["typed-narrow"]);
  await box(one, 0, 0);
  await box(one, 0, 250);
  await box(one, 0, 0);
  await intact(one, "wider, lower and higher", old, ["typed-narrow"]);
  // Nothing of the answer to ConPTY's question reached the shell.
  check(!/\d+;\d+R/.test(await app.screen(one)), "the cursor report was typed into the shell");
  await run("typed-last");
  await intact(one, "typed afterwards", old, ["typed-narrow", "typed-last"]);
  await close(one);
}

/** A tab nobody looks at answers ConPTY too, and so does the page that replaces a reloaded one. */
async function hiddenAndReloaded(dir) {
  const { state, project, ...first } = await startOne(dir, 2);
  let one = first.one;
  const ids = project.tabs.map((t) => t.id);
  for (const id of ids) {
    await app.command(one, "tabActivate", id);
    await app.type(one, "echo mine-before");
    await app.sees(one, /^mine-before/m);
  }
  await close(one);
  const shown = async () => {
    for (const id of ids) {
      await app.running(one, [id]);
      await app.command(one, "tabActivate", id);
      await app.sees(one, /mine-before[\s\S]*session ended[\s\S]*alpha>\s*$/);
      await app.type(one, "echo answered");
      await app.sees(one, /^answered/m);
    }
  };
  one = await app.start(state);
  await shown();
  await app.evaluate(one, "__dogear.terminals.saveHistory()");
  await one.page.send("Page.enable");
  await one.page.send("Page.reload");
  await sleep(1000);
  await app.ready(one);
  await shown();
  await close(one);
}

/** The foreground colour of the first cell of the line that holds `word`. */
const colorOf = (one, word) =>
  app.onTerminal(
    one,
    `const b = terminal.buffer.active;
     for (let i = 0; i < b.length; i++) {
       const line = b.getLine(i);
       const at = line.translateToString(true).indexOf(${JSON.stringify(word)});
       if (at >= 0) { const c = line.getCell(at); return c.isFgDefault() ? -1 : c.getFgColor(); }
     }
     return null;`,
  );

async function normalClose(dir) {
  const { state, tab, ...first } = await startOne(dir);
  let one = first.one;
  await app.type(one, node("colors.mjs"));
  await app.sees(one, /COLORS-DONE/);
  await app.type(one, "echo before-the-restart");
  await app.sees(one, /^before-the-restart/m);
  const took = await close(one);
  check(text(state, tab).includes("before-the-restart"), "not saved at the close");

  one = await again(state, tab);
  let screen = await app.screen(one);
  check(count(screen, SEPARATOR) === 1, `separators: ${count(screen, SEPARATOR)}`);
  check(/before-the-restart[\s\S]*session ended[\s\S]*alpha>\s*$/.test(screen), "order of old text, separator, prompt");
  check(count(screen, /^before-the-restart/gm) === 1, "the last screen is doubled");
  // Seen without scrolling, above the new prompt.
  check(/before-the-restart[\s\S]*session ended[\s\S]*alpha>\s*$/.test(await viewport(one)), "the old text is not on screen");
  check((await colorOf(one, "modified:")) === 1 && (await colorOf(one, "new file:")) === 2, "colours lost");

  // Nothing is run: neither separators nor blank rows may pile up.
  const saved = text(state, tab);
  for (let i = 0; i < 2; i++) {
    await close(one);
    one = await again(state, tab);
  }
  check(text(state, tab) === saved, "an untouched session changed the file");
  check(count(await app.screen(one), SEPARATOR) === 1, "separators piled up");

  for (let i = 1; i <= 3; i++) {
    await app.type(one, `echo round-${i}`);
    await app.sees(one, new RegExp(`^round-${i}`, "m"));
    await close(one);
    one = await again(state, tab);
  }
  screen = await app.screen(one);
  check(count(screen, SEPARATOR) === 4, `separators after three rounds: ${count(screen, SEPARATOR)}`);
  check(!/\n\s*\n\s*\n\s*\n/.test(screen.trim()), "blank rows piled up");
  for (const line of [/^before-the-restart/gm, /^round-1/gm, /^round-3/gm]) {
    check(count(screen, line) === 1, `${line}: ${count(screen, line)}`);
  }
  // A restart of the shell in the same tab keeps one copy of everything.
  await app.type(one, "exit 3");
  await app.sees(one, /press Enter to restart/);
  await app.type(one, "");
  await app.sees(one, /restarted[\s\S]*alpha>\s*$/);
  await close(one);
  one = await again(state, tab);
  screen = await app.screen(one);
  check(count(screen, /^round-3/gm) === 1 && count(screen, /restarted/g) === 1, "doubled after a shell restart");
  await close(one);
  return `close took ${took} ms, file ${text(state, tab).length} characters`;
}

async function killed(dir) {
  const { state, tab, ...first } = await startOne(dir);
  let one = first.one;
  await app.type(one, "echo survives-a-kill");
  await until("the periodic save", () => text(state, tab).includes("survives-a-kill"), 25_000);
  const all = await tree(one.pid);
  one.child.kill("SIGKILL");
  await gone(all);
  one = await again(state, tab);
  const screen = await app.screen(one);
  check(/survives-a-kill[\s\S]*session ended/.test(screen), "not restored after a kill");
  await close(one);
}

async function narrower(dir) {
  const { state, tab, ...first } = await startOne(dir);
  let one = first.one;
  const long = "abcdefghij".repeat(30);
  await app.type(one, `echo ${long}`);
  await app.sees(one, /abcdefghij\s*\n[\s\S]*alpha>\s*$/);
  const wide = await app.size(one);
  const snapshot = (await app.ui(one)).snapshot;
  await app.command(one, "panelsSet", { ...snapshot.panels, sidebarWidth: 600 });
  await close(one);
  one = await again(state, tab);
  const narrow = await app.size(one);
  check(narrow.cols < wide.cols, `not narrower: ${wide.cols} and ${narrow.cols}`);
  const lines = await app.logicalLines(one);
  check(lines.filter((l) => l === long).length === 1, "the long line did not wrap anew");
  await close(one);
  return `${wide.cols} -> ${narrow.cols} columns`;
}

/** The time of one reading of the history and the longest the page was held by it. */
const timeReading = (one, tab) =>
  app.evaluate(
    one,
    `(async () => {
      const view = __dogear.terminals.get("${tab}").view;
      let longest = 0, last = performance.now(), reading = true;
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        const now = performance.now();
        longest = Math.max(longest, now - last);
        last = now;
        if (reading) channel.port2.postMessage(0);
      };
      channel.port2.postMessage(0);
      await new Promise((r) => setTimeout(r, 20));
      longest = 0;
      const start = last = performance.now();
      const text = await view.history();
      const total = performance.now() - start;
      reading = false;
      return { total: Math.round(total), longest: Math.round(longest), chars: text.length };
    })()`,
  );

const memory = async (one) => (await tree(one.pid)).reduce((sum, p) => sum + p.memory, 0) / 1e6;

async function fullTabs(dir) {
  const TABS = 4;
  const { state, project, ...first } = await startOne(dir, TABS);
  let one = first.one;
  const ids = project.tabs.map((t) => t.id);
  const fill = async (id) => {
    await app.command(one, "tabActivate", id);
    await app.type(one, node("fill.mjs", 5100));
    await app.sees(one, /END-OF-FILL[\s\S]*alpha>\s*$/, 60_000);
  };
  for (const id of ids) await fill(id);
  const times = [];
  for (let i = 0; i < 3; i++) times.push(await timeReading(one, ids[0]));
  const collect = async () => {
    await one.page.send("HeapProfiler.collectGarbage");
    await sleep(1500);
    return memory(one);
  };
  const before = await collect();
  await app.evaluate(one, "__dogear.terminals.saveHistory()");
  const peak = await memory(one);
  const after = await collect();
  // Output that runs while the history is read is neither lost nor reordered.
  await app.command(one, "tabActivate", ids[0]);
  await app.type(one, node("lines.mjs", 3000, 40, 5));
  await app.sees(one, /L00100 row/);
  for (let i = 0; i < 5; i++) await timeReading(one, ids[0]);
  await app.sees(one, /END-OF-LINES/, 60_000);
  const marks = (await app.logicalLines(one)).flatMap((l) => l.match(/^L\d{5}/) ?? []);
  check(marks.length === 3000 && new Set(marks).size === 3000, `lines while reading: ${marks.length}`);
  // Every tab has news when the application is asked to close.
  for (const id of ids) {
    await app.command(one, "tabActivate", id);
    await app.type(one, "echo last-words");
    await app.sees(one, /^last-words/m);
  }
  const took = await close(one);
  for (const id of ids) check(text(state, id).includes("last-words"), "a full tab was not saved at the close");
  const sizes = ids.map((id) => Math.round(readFileSync(file(state, id)).length / 1024));

  const start = Date.now();
  one = await again(state, ids[0]);
  const loaded = Date.now() - start;
  check(/F05099 /.test(await app.screen(one)) || /L03000 row/.test(await app.screen(one)), "not restored");
  await app.command(one, "settingsSave", { ...(await app.ui(one)).settings, saveTerminalHistory: false }).catch(() => {});
  const bare = await close(one);
  return `reading ${times.map((t) => `${t.total} ms (longest hold ${t.longest})`).join(", ")}; files ${sizes.join("/")} KB; close ${took} ms with ${TABS} full tabs, ${bare} ms without history; memory ${Math.round(before)} MB, ${Math.round(peak)} right after saving, ${Math.round(after)} after a collection; restart to prompt ${loaded} ms`;
}

async function closedTabs(dir) {
  const { state, one, project } = await startOne(dir, 4);
  const [a, b, c, d] = project.tabs.map((t) => t.id);
  for (const id of [a, b, c, d]) {
    await app.command(one, "tabActivate", id);
    await app.type(one, "echo something");
    await app.sees(one, /^something/m);
  }
  await app.evaluate(one, "__dogear.terminals.saveHistory()");
  check(files(state).length === 4, `files: ${files(state)}`);
  await app.command(one, "tabClose", a);
  await until("the file of the closed tab to go", () => !existsSync(file(state, a)));
  await app.command(one, "groupCreate", project.id, "g", null, [b]);
  const group = (await app.ui(one)).snapshot.projects[0].groups[0].id;
  await app.command(one, "groupClose", group, [b]);
  await until("the file of the closed group to go", () => !existsSync(file(state, b)));
  await app.command(one, "tabsClose", [c]);
  await until("the file of the tab closed with others to go", () => !existsSync(file(state, c)));
  // A shell that ends by `exit` closes its tab.
  const [other] = folders(dir, "beta");
  const beta = await addProject(one, other, 1);
  await app.type(one, "echo beta");
  await app.sees(one, /^beta/m);
  await app.evaluate(one, "__dogear.terminals.saveHistory()");
  await app.command(one, "projectRemove", beta.id);
  await until("the file of the removed project to go", () => !existsSync(file(state, beta.activeTabId)));
  await app.command(one, "tabActivate", d);
  await app.type(one, "exit");
  await until("the file of the ended shell to go", () => files(state).length === 0);
  await close(one);
  // What no tab owns goes at the next start.
  const orphan = file(state, "00000000-0000-4000-8000-000000000000");
  writeFileSync(orphan, "left over");
  const next = await app.start(state);
  check(!existsSync(orphan), "an orphan stayed");
  await close(next);
}

const openSettings = (one) => app.evaluate(one, "__dogear.openSettings()");
const button = (one, label) =>
  until(`the button ${label}`, () =>
    app.evaluate(
      one,
      `(() => { const b = [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === ${JSON.stringify(label)} && !b.disabled); b?.click(); return !!b; })()`,
    ),
  );
const toggle = async (one) => {
  await openSettings(one);
  await app.evaluate(
    one,
    `[...document.querySelectorAll("label")].find((l) => l.textContent.includes("Keep the text of tabs that do not run Claude")).querySelector("input").click()`,
  );
  await app.evaluate(one, `document.querySelector("form[aria-labelledby=general-title] button[type=submit]").click()`);
  await until("the settings to be saved", async () => (await app.evaluate(one, "document.body.textContent.includes('Saved.')")));
  await app.evaluate(one, "__dogear.closeSettings()");
};

async function switchedOff(dir) {
  const { state, tab, ...first } = await startOne(dir);
  let one = first.one;
  await app.type(one, "echo private-words");
  await app.sees(one, /^private-words/m);
  await app.evaluate(one, "__dogear.terminals.saveHistory()");
  check(files(state).length === 1, "not saved");
  await toggle(one);
  await until("the files to go", () => files(state).length === 0);
  await app.type(one, "echo still-private");
  await app.sees(one, /^still-private/m);
  await sleep(11_000);
  await close(one);
  check(files(state).length === 0, "written although switched off");

  one = await again(state, tab);
  check(!(await app.screen(one)).includes("private"), "restored although switched off");
  await app.type(one, "echo on-again");
  await app.sees(one, /^on-again/m);
  await toggle(one);
  await close(one);
  check(text(state, tab).includes("on-again"), "not saved after switching on again");
}

async function cleared(dir) {
  const { state, project, ...first } = await startOne(dir, 2);
  let one = first.one;
  const [a, b] = project.tabs.map((t) => t.id);
  for (const id of [a, b]) {
    await app.command(one, "tabActivate", id);
    await app.type(one, "echo token-to-forget");
    await app.sees(one, /^token-to-forget/m);
  }
  await app.evaluate(one, "__dogear.terminals.saveHistory()");
  await openSettings(one);
  await button(one, "Clear saved terminal history");
  await until("the confirmation", () => app.evaluate(one, "document.body.textContent.includes('Saved terminal history cleared.')"));
  check(files(state).length === 0, `left after clearing: ${files(state)}`);
  await app.evaluate(one, "__dogear.closeSettings()");
  await app.type(one, "cls");
  await sleep(500);
  await app.type(one, "echo after-clearing");
  await app.sees(one, /^after-clearing/m);
  await close(one);
  check(!text(state, a).length, "a tab without news was saved again");
  const kept = text(state, b);
  check(kept.includes("after-clearing") && !kept.includes("token-to-forget"), "the cleared text came back");
}

async function fullScreen(dir) {
  const { state, tab, ...first } = await startOne(dir);
  let one = first.one;
  await app.type(one, "echo below-the-program");
  await app.sees(one, /^below-the-program/m);
  await app.type(one, node("fullscreen.mjs"));
  await app.sees(one, /FULL-SCREEN-PROGRAM/);
  await quit(one);
  const saved = text(state, tab);
  check(saved.includes("below-the-program") && !saved.includes("FULL-SCREEN-PROGRAM"), "the wrong screen was saved");
  one = await again(state, tab);
  check(/below-the-program[\s\S]*session ended[\s\S]*alpha>\s*$/.test(await app.screen(one)), "not restored");
  check(await app.onTerminal(one, "return terminal.buffer.active.type === 'normal';"), "the alternate screen came back");
  await close(one);
}

async function frozenAtExit(dir) {
  const { one } = await startOne(dir);
  app.checkPage(one);
  // The page can not answer while this runs.
  one.page.send("Runtime.evaluate", { expression: "const end = Date.now() + 25000; while (Date.now() < end);" }).catch(() => {});
  await sleep(200);
  const start = Date.now();
  await app.askToClose(one);
  await waitExit(one);
  const took = Date.now() - start;
  check(took < 5000, `the exit took ${took} ms`);
  return `exit after ${took} ms with a frozen page`;
}

async function refusedResume(dir) {
  const folder = claudeSetup(dir);
  let one = await startWith(folder);
  const project = await addProject(one, folder.work, 0);
  const { tab, id } = await newClaudeTab(one, folder, project);
  await say(one, tab, "hello");
  await quit(one);
  const refuse = join(folder.claude, "refuse-resume");
  writeFileSync(refuse, id);
  const refused = async () => {
    one = await startWith(folder);
    await app.running(one, [tab]);
    await until("the notice", async () => (await app.ui(one)).notices.some((n) => n.code === "resume_failed"), 40_000);
  };
  await refused();
  await app.type(one, "echo in-the-fallback-shell");
  await app.sees(one, /^in-the-fallback-shell/m);
  await quit(one);
  check(text(folder.state, tab).includes("in-the-fallback-shell"), "the fallback shell was not saved");

  // Refused again, with nothing typed this time: the text is shown and stays saved.
  await refused();
  await app.sees(one, /in-the-fallback-shell[\s\S]*session ended[\s\S]*No conversation found/);
  await quit(one);
  check(text(folder.state, tab).includes("in-the-fallback-shell"), "lost at the second refusal");

  rmSync(refuse);
  one = await startWith(folder);
  await app.running(one, [tab]);
  await until("the file to be spent", () => files(folder.state).length === 0);
  await app.sees(one, new RegExp(`session ${id} resumed`), 30_000);
  await quit(one);
  check(files(folder.state).length === 0, "a resumed Claude tab was saved");
}

async function claudeTabs(dir) {
  const folder = claudeSetup(dir);
  let one = await startWith(folder);
  const project = await addProject(one, folder.work, 0);
  const { tab } = await newClaudeTab(one, folder, project);
  await say(one, tab, "hello");
  await app.evaluate(one, "__dogear.terminals.saveHistory()");
  await quit(one);
  check(files(folder.state).length === 0, `a Claude tab was saved: ${files(folder.state)}`);

  // Its profile gone, the tab is a shell: that one is saved, and shown at the next start.
  writeSettings(folder.state, []);
  one = await startWith(folder);
  await app.running(one, [tab]);
  await app.type(one, "echo fallen-back");
  await app.sees(one, /^fallen-back/m);
  await close(one);
  check(text(folder.state, tab).includes("fallen-back"), "the shell of a Claude tab was not saved");
  one = await startWith(folder);
  await app.running(one, [tab]);
  await app.sees(one, /fallen-back[\s\S]*session ended/);
  await close(one);
}

export default [
  ["history is restored after a close, several times over", normalClose],
  ["history is restored after the application was killed", killed],
  ["history wraps anew in a narrower window", narrower],
  ["history stays intact when resized after a restore with cmd", (dir) => resizedAfterRestore(dir, "cmd")],
  ["history stays intact when resized after a restore with pwsh", (dir) => resizedAfterRestore(dir, "pwsh")],
  ["history stays intact when resized after a restore with powershell", (dir) => resizedAfterRestore(dir, "powershell")],
  ["history reaches hidden tabs and a reloaded page", hiddenAndReloaded],
  ["history of full tabs: time, size, close", fullTabs],
  ["history goes with the closed tab", closedTabs],
  ["history switched off", switchedOff],
  ["history cleared", cleared],
  ["history with a full screen program at the close", fullScreen],
  ["history of Claude tabs", claudeTabs],
  ["history of a Claude tab whose resume is refused", refusedResume],
  ["history does not hold up the exit of a frozen page", frozenAtExit],
];

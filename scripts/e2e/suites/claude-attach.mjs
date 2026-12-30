// A session that runs as a background session: the tab asks before anything is started, closing
// asks what to do with it, and nothing is stopped that the user did not say to stop.
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as app from "../lib/app.mjs";
import {
  claudeProfile, claudeSetup, click, holds, newClaudeTab, nextStart, notices, quit, restart, say, starts, startWith, tabOf,
} from "../lib/claude.mjs";
import { check, gone, onScreen, sleep, tree, until, waitExit } from "../lib/harness.mjs";
import { boxOf, click as clickAt, clickOn, layoutOf, middle } from "../lib/panes.mjs";
import { addProject } from "./basic.mjs";

/** The test process stands for the service that keeps the background sessions. */
const setup = (dir) =>
  claudeSetup(dir, (claude) => [
    claudeProfile(claude, "claude", "Claude", [], {
      env: { FAKE_CLAUDE_DIR: claude, FAKE_CLAUDE_SERVICE: String(process.pid) },
    }),
  ]);

const read = (file) => readFileSync(file, "utf8").trim();
const logged = ({ claude }) => {
  const file = join(claude, "stopped.log");
  return existsSync(file) ? read(file).split("\n").map((line) => JSON.parse(line).job) : [];
};
const running = ({ claude }) => {
  const dir = join(claude, "sessions");
  return existsSync(dir) ? readdirSync(dir).map((name) => JSON.parse(read(join(dir, name)))) : [];
};
const jobOf = (folder, id) => running(folder).find((s) => s.sessionId === id)?.jobId;

const state = (one) => app.ui(one);
const question = (one) =>
  app.evaluate(one, `document.querySelector(".question")?.textContent.replace(/\\s+/g, " ") ?? ""`);
const asks = (one, pattern) => until(`the question ${pattern}`, async () => pattern.test(await question(one)), 30_000);
const dialog = (one, type) =>
  until(`the ${type} dialog`, async () => {
    const found = (await state(one)).dialog;
    return found?.type === type && found;
  });
const choose = (one, label) =>
  until(`the choice "${label}"`, () =>
    app.evaluate(
      one,
      `(() => {
        const found = [...document.querySelectorAll("dialog fieldset label")]
          .find((l) => l.textContent.replace(/\\s+/g, " ").trim().startsWith(${JSON.stringify(label)}));
        found?.querySelector("input").click();
        return !!found;
      })()`,
    ),
  );
const confirm = (one) => app.evaluate(one, "__dogear.confirmDialog(); 0");

/** Closes the window and waits for the question. */
async function askToQuit(one) {
  await app.askToClose(one);
  return dialog(one, "closeApp");
}

async function exits(one, act) {
  app.checkPage(one);
  const all = await tree(one.pid);
  await act().catch(() => {});
  check((await waitExit(one)) === 0, `exit code ${one.exitCode}`);
  await gone(all);
}

/** Moves the session of the tab on screen with the left arrow or `/bg`. */
async function move(one, folder, tab, how) {
  const count = starts(folder).length;
  await app.type(one, how);
  const copy = await until("the copy", () => starts(folder).slice(count).find((s) => s.source === "fork" && s.tab === tab));
  await holds(one, tab, "claudeSessionId", copy.id);
  await until("the copy to be seen as running", () => jobOf(folder, copy.id));
  return copy.id;
}

const marked = (one, tab, activity) =>
  until(`the mark "${activity}"`, async () => (await state(one)).behind[tab]?.activity === activity);

async function leftAndBack(dir) {
  const folder = setup(dir);
  let one = await startWith(folder);
  const work = await addProject(one, folder.work, 0);
  const a = await newClaudeTab(one, folder, work);
  await say(one, a.tab, "from a");
  const moved = await move(one, folder, a.tab, "!left");
  await say(one, a.tab, "after the move");
  const job = jobOf(folder, moved);
  await marked(one, a.tab, "waiting");
  check((await state(one)).behind[a.tab].attached, "the window on it is not seen");
  const past = await app.evaluate(one, `__dogear.backend.sessionsList(${JSON.stringify(work.id)})`);
  check(past.find((s) => s.id === moved)?.background === "waiting", `past sessions: ${JSON.stringify(past)}`);
  check(past.find((s) => s.id === a.id)?.background === null, "the original is marked too");
  // Waiting for the next message: nothing is asked about it.
  await quit(one);

  let count = starts(folder).length;
  one = await startWith(folder);
  await asks(one, /is waiting for you now.*claude attach .* not those of this profile.*claude stop .* is lost/);
  check((await question(one)).includes(job), "the job is not named");
  check(starts(folder).length === count, "Claude was started without an answer");
  check((await state(one)).behind[a.tab].attached === false, "shown as attached");
  await app.evaluate(one, `document.querySelector(".tabs .behind") !== null`).then((there) => check(there, "no mark on the tab"));
  check((await notices(one)).length === 0, "unexpected notices");

  await click(one, "Open it");
  const opened = await nextStart(folder, a.tab, count);
  check(opened.source === "attach" && opened.id === moved, JSON.stringify(opened));
  await until("the question to go", async () => !(await question(one)));
  await until("the window on it", async () => (await state(one)).behind[a.tab]?.attached);
  await app.sees(one, /claude> /);
  await app.type(one, "!turn 600000");
  await until("the tab to work", async () => (await state(one)).statuses[a.tab]?.state === "working");
  await marked(one, a.tab, "working");

  const asked = await askToQuit(one);
  check(asked.behind.items.length === 1 && asked.behind.items[0].activity === "working", JSON.stringify(asked.behind));
  check(asked.items.length === 0, `said to be stopped: ${JSON.stringify(asked.items)}`);
  check(asked.behind.stop === false, "stopping is not the default");
  await exits(one, () => confirm(one));
  check(logged(folder).length === 0 && jobOf(folder, moved) === job, "the session was stopped");

  count = starts(folder).length;
  one = await startWith(folder);
  await asks(one, /is working now/);
  await click(one, "Stop it and resume here");
  const back = await nextStart(folder, a.tab, count, 40_000);
  check(back.source === "resume" && back.id === moved, JSON.stringify(back));
  check(logged(folder).join() === job && !jobOf(folder, moved), "not stopped");
  await until("the question to go", async () => !(await question(one)));
  await until("the mark to go", async () => !(await state(one)).behind[a.tab]);
  await say(one, a.tab, "here again");
  await quit(one);
}

async function withoutATurn(dir) {
  const folder = setup(dir);
  let one = await startWith(folder);
  const work = await addProject(one, folder.work, 0);
  const a = await newClaudeTab(one, folder, work);
  await say(one, a.tab, "from a");
  const moved = await move(one, folder, a.tab, "/bg");
  await app.sees(one, /backgrounded/);
  await until("the tab to be away", async () => (await state(one)).behind[a.tab]?.attached === false);
  await sleep(3000);
  check((await state(one)).behind[a.tab] !== undefined, "the mark went");
  const [plan] = await app.evaluate(one, `__dogear.backend.sessionsDeletePlan([${JSON.stringify(a.id)}])`);
  check(plan.blocked !== null, "the original of a copy without a transcript may be deleted");

  // Opened by hand in the shell that was left.
  await app.type(one, `claude attach ${jobOf(folder, moved)}`);
  await app.sees(one, /attached/);
  await until("the window on it", async () => (await state(one)).behind[a.tab]?.attached);
  await app.type(one, "!detach");
  await until("the tab to be away again", async () => (await state(one)).behind[a.tab]?.attached === false);
  await quit(one);

  const count = starts(folder).length;
  one = await startWith(folder);
  await asks(one, /runs as a background session/);
  await click(one, "Stop it and resume here");
  const back = await nextStart(folder, a.tab, count, 40_000);
  check(back.source === "resume" && back.id === a.id, `not the session it was moved from: ${JSON.stringify(back)}`);
  await holds(one, a.tab, "claudeSessionId", a.id);
  await say(one, a.tab, "the original");
  await quit(one);
}

async function meanwhileAndFailures(dir) {
  const folder = setup(dir);
  let one = await startWith(folder);
  const work = await addProject(one, folder.work, 0);
  const a = await newClaudeTab(one, folder, work);
  await say(one, a.tab, "from a");
  await quit(one);

  // It goes to the background between the look and the start: Claude Code refuses.
  writeFileSync(join(folder.claude, "goes-behind"), a.id);
  one = await startWith(folder);
  await asks(one, /runs as a background session/);
  check(!(await notices(one)).some((n) => n.code === "resume_failed"), "the general message too");
  rmSync(join(folder.claude, "goes-behind"));

  writeFileSync(join(folder.claude, "refuse-stop"), "");
  await click(one, "Stop it and resume here");
  await until("the failure", async () => (await notices(one)).some((n) => n.code === "resume_stop_failed" && /refuse/.test(n.message)));
  await asks(one, /Stop it and resume here/);
  rmSync(join(folder.claude, "refuse-stop"));

  writeFileSync(join(folder.claude, "refuse-attach"), "");
  await click(one, "Open it");
  await until("the failure", async () => (await notices(one)).some((n) => n.code === "attach_failed"), 40_000);
  await asks(one, /Open it/);
  check((await tabOf(one, a.tab)).claudeSessionId === a.id, "the link was lost");

  // It ends while the question is open.
  rmSync(join(folder.claude, "sessions"), { recursive: true });
  await asks(one, /has ended/);
  const count = starts(folder).length;
  await click(one, "Resume");
  const back = await nextStart(folder, a.tab, count);
  check(back.source === "resume" && back.id === a.id, JSON.stringify(back));
  await quit(one);
}

const away = (one, tab) =>
  until("the tab to be away", async () => (await state(one)).behind[tab]?.attached === false);
const noticed = async (one, code) => (await notices(one)).some((n) => n.code === code);
const questioned = (one) => app.evaluate(one, `!!document.querySelector(".question")`);

/** What runs in the shell beside the background session is an ordinary program. */
async function otherPrograms(dir) {
  const folder = setup(dir);
  let one = await startWith(folder);
  const work = await addProject(one, folder.work, 0);
  const a = await behind(one, folder, work, "one", "/bg");
  const tabs = () => state(one).then((s) => s.snapshot.projects.flatMap((p) => p.tabs.map((t) => t.id)));

  // A server of Node's own, not the window on the session.
  await app.type(one, `node -e "require('net').createServer().listen(0)"`);
  await until("the server", async () => {
    const busy = await app.evaluate(one, `__dogear.backend.ptyBusy([${JSON.stringify(a.tab)}])`);
    return busy[0]?.processes.includes("node.exe");
  });
  await sleep(3000);
  check((await state(one)).behind[a.tab].attached === false, "the server is taken for the window");
  await app.evaluate(one, `void __dogear.closeTab(${JSON.stringify(a.tab)})`);
  const asked = await dialog(one, "closeTab");
  check(asked.items[0]?.processes.includes("node.exe"), `not asked about the server: ${JSON.stringify(asked.items)}`);
  await app.evaluate(one, "__dogear.cancelDialog()");
  await quit(one).catch(() => {});

  // With the question shown, it neither takes the question away nor is replaced.
  one = await startWith(folder);
  await asks(one, /is waiting for you now/);
  await app.type(one, `node -e "require('net').createServer().listen(0)"`);
  await sleep(3000);
  check(await questioned(one), "the question went");
  await click(one, "Open it");
  await until("the refusal", async () => (await notices(one)).some((n) => /Something is running/.test(n.message)));
  check((await tabs()).includes(a.tab) && logged(folder).length === 0, "something was ended");
  await app.press(one, "c", "KeyC", 67, { modifiers: 2 });
}

/** Leaving the window on a session is not a failure of it, and `exit` says what goes on. */
async function leavingAndExit(dir) {
  const folder = setup(dir);
  let one = await startWith(folder);
  const work = await addProject(one, folder.work, 0);
  const a = await behind(one, folder, work, "one", "/bg busy");
  const tabs = () => state(one).then((s) => s.snapshot.projects.flatMap((p) => p.tabs.map((t) => t.id)));
  await quit(one).catch(() => {});

  one = await startWith(folder);
  await asks(one, /is working now/);
  await click(one, "Open it");
  await until("the window on it", async () => (await state(one)).behind[a.tab]?.attached);
  await app.sees(one, /attached/);
  // As long as a person takes: the client has been seen by then.
  await sleep(2000);
  await app.type(one, "!detach");
  await away(one, a.tab);
  await sleep(5000);
  check(!(await noticed(one, "attach_failed")), `leaving is taken for a failure: ${JSON.stringify(await notices(one))}`);
  check(!(await questioned(one)), `asked again after leaving: ${await question(one)}`);

  await app.type(one, "exit");
  await until("the tab to close", async () => !(await tabs()).includes(a.tab));
  await until("the notice", async () =>
    (await notices(one)).some((n) => /goes on as a background session/.test(n.message)));
  check(running(folder).some((s) => s.jobId === a.job), "stopped");
  await quit(one);
}

/** At a dialog it waits for the user, and closing counts it; unreadable files stop nothing unsaid. */
async function dialogAndUnreadable(dir) {
  const folder = setup(dir);
  let one = await startWith(folder);
  const work = await addProject(one, folder.work, 0);
  const a = await behind(one, folder, work, "one", "/bg waiting");
  const tabs = () => state(one).then((s) => s.snapshot.projects.flatMap((p) => p.tabs.map((t) => t.id)));
  await marked(one, a.tab, "asking");
  check(
    await app.evaluate(one, `document.querySelector(".tabs .behind").title === "Background session, waiting for you"`),
    "not said to wait for the user",
  );
  // The dialog was there before DogEar was, so no event of it comes.
  one = await restart(one, folder);
  await asks(one, /is waiting for you now/);
  await click(one, "Open it");
  await until("the tab to need an answer", async () => {
    const status = (await state(one)).statuses[a.tab];
    return status?.state === "waiting" && status.attention;
  });
  await app.type(one, "!detach");
  await until("the tab to be away", async () => (await state(one)).behind[a.tab]?.attached === false);
  await app.evaluate(one, `void __dogear.closeTab(${JSON.stringify(a.tab)})`);
  await dialog(one, "closeTab");
  await choose(one, "Stop it");
  // Half written, by a process that is there.
  rmSync(join(folder.claude, "sessions", `${a.job}.json`));
  const half = join(folder.claude, "sessions", `${process.pid}.json`);
  writeFileSync(half, "{");
  await confirm(one);
  await until("the failure", () => noticed(one, "stop_failed"));
  const said = (await notices(one)).find((n) => n.code === "stop_failed").message;
  check(/could not be read/.test(said) && !/Likely causes/.test(said), said);
  check((await tabs()).includes(a.tab), "closed although nothing is known");
  check((await state(one)).behind[a.tab] !== undefined, "an unreadable file is taken for the end");
  rmSync(half);
  await until("the mark to go", async () => !(await state(one)).behind[a.tab]);
  await quit(one);
}

/** A tab whose session was moved with `/bg`, at work or waiting. */
async function behind(one, folder, project, text, how) {
  const tab = await newClaudeTab(one, folder, project);
  await say(one, tab.tab, text);
  const id = await move(one, folder, tab.tab, how);
  await app.sees(one, /backgrounded/);
  await until("the tab to be away", async () => (await state(one)).behind[tab.tab]?.attached === false);
  return { tab: tab.tab, job: jobOf(folder, id) };
}

async function closingTabs(dir) {
  const folder = setup(dir);
  const one = await startWith(folder);
  const work = await addProject(one, folder.work, 0);
  const tabs = () => state(one).then((s) => s.snapshot.projects.flatMap((p) => p.tabs.map((t) => t.id)));
  const left = await behind(one, folder, work, "one", "/bg busy");
  const stopped = await behind(one, folder, work, "two", "/bg busy");
  const idle = await behind(one, folder, work, "three", "/bg");
  const close = (id) => app.evaluate(one, `void __dogear.closeTab(${JSON.stringify(id)})`);

  await close(idle.tab);
  await until("the idle one to close unasked", async () => !(await tabs()).includes(idle.tab));
  check(logged(folder).length === 0, "something was stopped");

  await close(left.tab);
  await dialog(one, "closeTab");
  await app.evaluate(one, "__dogear.cancelDialog()");
  check((await tabs()).includes(left.tab), "closed after Cancel");
  await close(left.tab);
  await dialog(one, "closeTab");
  await confirm(one);
  await until("the tab to close", async () => !(await tabs()).includes(left.tab));
  check(logged(folder).length === 0 && running(folder).some((s) => s.jobId === left.job), "left, yet stopped");

  writeFileSync(join(folder.claude, "refuse-stop"), "");
  await close(stopped.tab);
  await dialog(one, "closeTab");
  await choose(one, "Stop it");
  await confirm(one);
  await until("the failure", async () => (await notices(one)).some((n) => n.code === "stop_failed"));
  check((await tabs()).includes(stopped.tab), "closed although the session was not stopped");
  rmSync(join(folder.claude, "refuse-stop"));
  await close(stopped.tab);
  await dialog(one, "closeTab");
  await choose(one, "Stop it");
  await confirm(one);
  await until("the tab to close", async () => !(await tabs()).includes(stopped.tab));
  check(logged(folder).at(-1) === stopped.job && !running(folder).some((s) => s.jobId === stopped.job), "not stopped");

  // A project with three sessions, two of them at work.
  const other = await addProject(one, folder.other, 0);
  const three = [];
  for (const [text, how] of [["four", "/bg busy"], ["five", "/bg busy"], ["six", "/bg"]]) {
    three.push(await behind(one, folder, other, text, how));
  }
  const before = logged(folder).length;
  await app.evaluate(one, `void __dogear.removeProject(${JSON.stringify(other.id)})`);
  const asked = await dialog(one, "removeProject");
  const activities = asked.behind.items.map((i) => i.activity).sort();
  check(activities.join() === "waiting,working,working", `listed: ${activities}`);
  await choose(one, "Stop them");
  await confirm(one);
  await until("the project to go", async () => (await state(one)).snapshot.projects.length === 1);
  const now = logged(folder).slice(before).sort();
  check(now.join() === three.map((t) => t.job).sort().join(), `stopped: ${now}`);
  await quit(one);
}

/** Each pane and each window asks for itself, and closing asks about all of them once. */
async function inPanesAndWindows(dir) {
  const folder = setup(dir);
  let one = await startWith(folder);
  const work = await addProject(one, folder.work, 0);
  const a = await behind(one, folder, work, "one", "/bg");
  const b = await behind(one, folder, work, "two", "/bg busy");
  const c = await behind(one, folder, work, "three", "/bg busy");
  await app.command(one, "tabToWindow", c.tab, null);
  await app.command(one, "tabActivate", a.tab);
  await app.command(one, "paneSplit", a.tab, "right", b.tab);
  await until("the window", async () => (await state(one)).snapshot.windows.length === 1);
  const mark = (where, selector) => until(`the mark in ${selector}`, () => boxOf(where, `${selector} .behind`));
  await mark(one, `[data-pane-header="${a.tab}"]`);
  await mark(one, `[data-pane-header="${b.tab}"]`);
  await askToQuit(one);
  await exits(one, () => confirm(one));

  one = await startWith(folder);
  const asked = (tab) => `.asking .question[data-tab="${tab}"]`;
  await until("both questions", async () => (await boxOf(one, asked(a.tab))) && (await boxOf(one, asked(b.tab))));
  const [window] = (await state(one)).snapshot.windows;
  const there = await app.windowOf(one, window.id);
  await asks(there, /is working now/);
  await mark(there, `.bar [data-row="tab:${c.tab}"]`);
  // The terminal begins where the question ends, and has all the room below it.
  await until("the terminals below the questions", async () => {
    const { terminals, headers } = await layoutOf(one);
    for (const { tab } of [a, b]) {
      const box = await boxOf(one, `.asking:has([data-tab="${tab}"])`);
      const top = headers[tab].y + headers[tab].height;
      if (Math.abs(box.y - top) > 1 || terminals[tab].y < box.y + box.height - 1 || terminals[tab].cols < 5) return false;
    }
    return true;
  });
  check(!(await app.evaluate(one, `!!document.activeElement.closest(".question")`)), "a question has the keyboard");
  for (const { tab } of [b, a]) {
    await clickAt(one, middle(await boxOf(one, `${asked(tab)} p`)));
    await until("the pane to be the active one, with the keyboard", async () =>
      (await state(one)).snapshot.projects[0].activeTabId === tab && (await layoutOf(one)).keyboard === tab &&
      !(await app.evaluate(one, `!!document.activeElement.closest(".question")`)));
  }

  // Answered in one pane: that one has its room back, the other still asks.
  let count = starts(folder).length;
  await clickOn(one, `${asked(b.tab)} button`);
  const opened = await nextStart(folder, b.tab, count);
  check(opened.source === "attach", JSON.stringify(opened));
  await until("one question", async () => !(await boxOf(one, asked(b.tab))) && !!(await boxOf(one, asked(a.tab))));

  // In the other window: closing it asks there, and stops what it is told to.
  // An invisible desktop has no foreground window, so the windows are not told which one that is.
  for (const [where, focused] of [[one, false], [there, false], [there, true]]) await app.windowFocus(where, focused);
  await clickOn(there, `.tab .close`);
  await until("the question about closing there", () => boxOf(there, "dialog[open]"));
  check(!(await boxOf(one, "dialog")), "it is in the main window");
  await app.evaluate(one, "__dogear.cancelDialog()");
  count = starts(folder).length;
  await click(there, "Stop it and resume here");
  const back = await nextStart(folder, c.tab, count, 40_000);
  check(back.source === "resume" && logged(folder).join() === c.job, JSON.stringify([back, logged(folder)]));
  await until("the question there to go", async () => !(await question(there)));

  // For the application, one question: b goes on, unless told otherwise; c is a session like any other.
  const last = await askToQuit(one);
  check(last.behind.items.length === 2 && last.items.length === 1, JSON.stringify(last));
  writeFileSync(join(folder.claude, "refuse-stop"), "");
  await choose(one, "Stop them");
  await confirm(one);
  await until("the failure", async () => (await notices(one)).some((n) => n.code === "stop_failed"), 40_000);
  check((await state(one)).snapshot.windows.length === 1 && one.exitCode === null, "something was closed");
  rmSync(join(folder.claude, "refuse-stop"));
  await askToQuit(one);
  await choose(one, "Stop them");
  await exits(one, () => confirm(one));
  // The refused stops are logged too.
  check([...new Set(logged(folder))].sort().join() === [a.job, b.job, c.job].sort().join(), `stopped: ${logged(folder)}`);
  check(running(folder).length === 0, "a session still runs");
  check(JSON.parse(read(join(folder.state, "state.json"))).windows.length === 1, "the window is not in the state");
}

export default [
  ["a session moved with the left arrow is asked about at the next start, opened, left and then stopped", leftAndBack],
  ["a background copy without a turn can be attached by hand, and stopping it brings the original back", withoutATurn],
  ["a session that goes to the background late, a stop and an attach that fail, one that ends", meanwhileAndFailures],
  ["closing tabs and a project leaves or stops background sessions as told", closingTabs],
  ["a program in the shell beside a background session is asked about as any other", otherPrograms],
  ["leaving an attached session is no failure, and exit says that the session goes on", leavingAndExit],
  ["a background session at a dialog waits for the user, and an unreadable file stops nothing unsaid", dialogAndUnreadable],
  ["background sessions are asked about in their panes and in another window", onScreen(inPanesAndWindows)],
];

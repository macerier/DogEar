// What the page is told each session does, with the stand-in firing Claude Code's hooks.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as app from "../lib/app.mjs";
import {
  claudeSetup, newClaudeTab, nextStart, projectsFolder, quit, say, starts, startWith,
} from "../lib/claude.mjs";
import { check, sleep, until } from "../lib/harness.mjs";
import { addProject } from "./basic.mjs";

const named = (status) => {
  if (!status) return "unknown";
  if (status.attention) return status.background ? "attention+background" : "attention";
  return status.background ? "background" : status.state;
};

/** Keeps every status the page is sent, with the moment it arrived. */
const listen = (one) =>
  app.evaluate(
    one,
    `(window.__told = [], __dogear.backend.onTabStatus((s) => __told.push({ ...s, received: Date.now() })).then(() => 0))`,
  );
const told = async (one, tab, from = 0) => (await app.evaluate(one, "window.__told")).slice(from).filter((s) => s.tabId === tab);
const mark = (one) => app.evaluate(one, "window.__told.length");

const status = async (one, tab) => (await app.ui(one)).statuses[tab];
const reads = (one, tab, wanted, timeout = 10_000) =>
  until(`the session to read "${wanted}"`, async () => named(await status(one, tab)) === wanted, timeout, 50);

/** Waits for the last of `wanted` and checks that nothing but these was said since `from`. */
async function passes(one, tab, from, ...wanted) {
  let seen = [];
  await until(`the statuses ${wanted.join(", ")} (seen: ${seen.join(", ")})`, async () => {
    seen = (await told(one, tab, from)).map(named);
    return seen.length >= wanted.length;
  }, 12_000, 50).catch((error) => {
    throw new Error(`${error.message}; seen: ${seen.join(", ") || "nothing"}`);
  });
  await sleep(500);
  seen = (await told(one, tab, from)).map(named);
  check(seen.join() === wanted.join(), `wanted ${wanted.join(", ")}; seen ${seen.join(", ")}`);
}

async function focus(one) {
  await app.evaluate(one, "__dogear.focusTerminal(); new Promise((r) => setTimeout(r, 50))");
}
const keys = {
  1: ["1", "Digit1", 49, { text: "1" }],
  3: ["3", "Digit3", 51, { text: "3" }],
  enter: ["Enter", "Enter", 13, { text: "\r" }],
  esc: ["Escape", "Escape", 27],
};
async function key(one, name) {
  await focus(one);
  await app.press(one, ...keys[name]);
}

async function throughASession(dir) {
  const folder = claudeSetup(dir);
  const one = await startWith(folder);
  await listen(one);
  const project = await addProject(one, folder.work, 0);
  const { tab } = await newClaudeTab(one, folder, project);
  await passes(one, tab, 0, "waiting");

  /** Types a line, or presses a key, and expects these statuses from then on. */
  const step = async (action, ...wanted) => {
    const from = await mark(one);
    await action();
    await passes(one, tab, from, ...wanted);
  };
  const type = (text) => () => app.type(one, text);
  const press = (name) => () => key(one, name);
  /** A dialog on screen, then the answer. */
  const dialog = async (answer, ...wanted) => {
    await step(type("!ask 1500"), "working", "attention");
    await step(press(answer), ...wanted);
  };

  await step(type("!turn 800"), "working", "waiting");

  // A queued message: the first turn's end leaves the session working.
  await step(async () => {
    await app.type(one, "!turn 1500");
    await reads(one, tab, "working");
    await app.type(one, "one more");
  }, "working", "waiting");
  await app.sees(one, /turn done[\s\S]*turn done/);

  // A message taken into the turn: one Stop for both, and the transcript says so.
  const merged = (ms) => async () => {
    await app.type(one, `!merged ${ms}`);
    await reads(one, tab, "working");
    await app.type(one, "one more");
  };
  await step(merged(1500), "working", "waiting");
  await step(merged(60000), "working");
  await step(press("esc"), "waiting");

  await step(type("!turn 60000"), "working");
  await step(press("esc"), "waiting");

  // Nothing fires when a permission is given: the key itself says it.
  await step(type("!ask 4000"), "working", "attention");
  const from = await mark(one);
  const pressed = Date.now();
  await key(one, "1");
  await reads(one, tab, "working");
  const answered = Date.now() - pressed;
  check(answered < 2000, `working only after ${answered} ms`);
  await passes(one, tab, from, "working", "waiting");

  await dialog("enter", "working", "waiting");
  await dialog("3", "waiting");
  await dialog("esc", "waiting");

  await step(type("!agent 1500"), "working", "background", "waiting", "working", "waiting");

  // The same with a message from another session taken late into the turn.
  await step(type("!agentpeer 2500"), "working", "background", "waiting", "working", "waiting");

  // The subagent ends its run while its shell runs: background until its second run.
  await step(type("!agentshell 1500"), "working", "background", "working", "background", "waiting", "working", "waiting");

  await step(type("!agentask 1200"), "working", "background", "attention+background");
  // The answer, the agent's end, the session waking by itself.
  await step(press("1"), "background", "waiting", "working", "waiting");

  await step(type("!fail"), "working", "waiting");

  // Compaction changes nothing; /clear starts over.
  const before = await status(one, tab);
  await step(type("/compact"));
  await app.sees(one, /session \S+ started/);
  check((await status(one, tab)).since === before.since, "/compact restarted the idle time");
  const count = starts(folder).length;
  await step(type("/clear"), "waiting");
  const cleared = (await nextStart(folder, tab, count)).id;
  check((await status(one, tab)).since > before.since, "/clear kept the old idle time");
  check(cleared, "no new session");
  await step(type("!turn 800"), "working", "waiting");

  await step(type("/exit"), "ended");

  // From the hook's start to the page. Changes made by a key have no hook.
  const delays = (await told(one, tab)).filter((s) => s.since !== null).map((s) => s.received - s.since);
  const worst = Math.max(...delays);
  const median = delays.sort((a, b) => a - b)[delays.length >> 1];
  check(worst < 600, `an event took ${worst} ms to reach the page`);
  await quit(one);
  return `hook to page: median ${median} ms, worst ${worst} ms of ${delays.length}`;
}

async function goneAndClosed(dir) {
  const folder = claudeSetup(dir);
  let one = await startWith(folder);
  const project = await addProject(one, folder.work, 0);
  const { tab } = await newClaudeTab(one, folder, project);
  const other = await newClaudeTab(one, folder, project);
  await reads(one, other.tab, "waiting");
  await app.command(one, "tabActivate", tab);
  await app.type(one, "!turn 60000");
  await reads(one, tab, "working");
  await app.type(one, "!die");
  const died = Date.now();
  await reads(one, tab, "ended");
  const noticed = Date.now() - died;

  const files = (id) => ["json", "events"].map((kind) => join(folder.state, "sessions", `${id}.${kind}`));
  check(files(other.tab).every((file) => existsSync(file)), "no record or events of the tab");
  await app.command(one, "tabClose", other.tab);
  await until("the files of the closed tab to go", () => !files(other.tab).some((file) => existsSync(file)));
  check((await status(one, other.tab)) === undefined, "a status of a closed tab");

  // Left behind by a tab that is gone.
  const orphan = join(folder.state, "sessions", "0f8fad5b-d9cb-469f-a165-70867728950e.events");
  writeFileSync(orphan, "");
  await quit(one);
  one = await startWith(folder);
  check(!existsSync(orphan), "the events of an unknown tab were kept");
  await app.running(one, [tab]);
  await quit(one);
  return `a killed Claude read as ended after ${noticed} ms`;
}

async function acrossARestart(dir) {
  const folder = claudeSetup(dir);
  let one = await startWith(folder);
  const other = await addProject(one, folder.other, 0);
  const far = await newClaudeTab(one, folder, other);
  const work = await addProject(one, folder.work, 0);
  const { tab, id } = await newClaudeTab(one, folder, work);
  await say(one, tab, "before the restart");
  await reads(one, tab, "waiting");
  await quit(one);

  const transcript = readFileSync(join(projectsFolder(folder.claude, folder.work), `${id}.jsonl`), "utf8");
  const lastActivity = Date.parse(JSON.parse(transcript.trim().split("\n").at(-1)).timestamp);
  await sleep(1500);
  one = await startWith(folder);
  await app.running(one, [tab]);
  await reads(one, tab, "waiting", 30_000);
  const resumed = await status(one, tab);
  check(resumed.since === lastActivity, `since ${resumed.since}, last activity ${lastActivity}`);
  // Its terminal has not started.
  check((await status(one, far.tab)) === undefined, "a status for a tab that has not started");
  await quit(one);
}

const counted = (one) =>
  app.evaluate(one, `document.querySelector(".sidebar button.sessions [role=img]:not(.status)")?.getAttribute("aria-label") ?? ""`);

async function seenAcrossARestart(dir) {
  const folder = claudeSetup(dir);
  let one = await startWith(folder);
  await app.windowFocus(one, false);
  const project = await addProject(one, folder.work, 0);
  const looked = await newClaudeTab(one, folder, project);
  const unseen = await newClaudeTab(one, folder, project);
  const last = await newClaudeTab(one, folder, project);
  for (const { tab } of [looked, unseen, last]) {
    await app.command(one, "tabActivate", tab);
    await say(one, tab, "before the restart");
    await reads(one, tab, "waiting");
  }
  await app.windowFocus(one, true);
  for (const tab of [looked.tab, last.tab]) {
    await app.command(one, "tabActivate", tab);
    await until("the wait to be seen", async () => !!(await app.ui(one)).seen[tab], 5000);
  }
  await until("one left to count", async () => (await counted(one)) === "1 waiting for you", 5000);
  await quit(one);
  const saved = JSON.parse(readFileSync(join(folder.state, "state.json"), "utf8")).projects[0].tabs;
  const mark = saved.find((t) => t.id === looked.tab).seen;
  check(mark?.sessionId === looked.id && mark.at > 0, JSON.stringify(mark));

  one = await startWith(folder);
  await app.windowFocus(one, false);
  await app.running(one, [looked.tab, unseen.tab, last.tab]);
  for (const { tab } of [looked, unseen, last]) await reads(one, tab, "waiting", 30_000);
  await sleep(1500);
  const words = await counted(one);
  check(words === "1 waiting for you", `after the restart: ${words}`);
  await quit(one);
}

/** A version that would drop a whole plugin over an unknown event gets the one without. */
async function anOlderClaude(dir) {
  const folder = claudeSetup(dir);
  const one = await startWith(folder, { FAKE_CLAUDE_VERSION: "2.1.250" });
  const project = await addProject(one, folder.work, 0);
  const { tab, started } = await newClaudeTab(one, folder, project);
  check(started.plugins.length === 1 && /claude-plugin$/.test(started.plugins[0]), JSON.stringify(started.plugins));
  await reads(one, tab, "waiting");
  await app.type(one, "!turn 2000");
  await reads(one, tab, "working");
  await reads(one, tab, "waiting");
  await quit(one);
}

export default [
  ["the page follows a session through turns, dialogs, Esc, subagents, /clear and /exit", throughASession],
  ["a killed Claude reads as ended, and a closed tab leaves no files", goneAndClosed],
  ["after a restart a resumed session waits since its last activity", acrossARestart],
  ["after a restart a seen wait stays seen and an unseen one unseen", seenAcrossARestart],
  ["an older Claude is followed with the smaller plugin", anOlderClaude],
];

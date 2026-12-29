// Sessions moved to the background. Claude Code runs them all under one service, whose hooks carry
// the tab id of whoever started it: here always the first tab's.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as app from "../lib/app.mjs";
import {
  claudeProfile, claudeSetup, holds, newClaudeTab, nextStart, notices, projectsFolder, quit, restart, savedState, say, starts,
  startWith, tabOf,
} from "../lib/claude.mjs";
import { check, until } from "../lib/harness.mjs";
import { node } from "../lib/terminal.mjs";
import { addProject } from "./basic.mjs";

const recordFile = ({ state }, tab) => join(state, "sessions", `${tab}.json`);
const readRecord = (folder, tab) => JSON.parse(readFileSync(recordFile(folder, tab), "utf8"));

/** Types what moves the session of the tab on screen, and returns the copy's id. */
async function move(one, folder, tab, how) {
  const count = starts(folder).length;
  await app.type(one, how);
  const copy = await nextStart(folder, tab, count);
  check(copy.source === "fork", `moved: ${JSON.stringify(copy)}`);
  await holds(one, tab, "claudeSessionId", copy.id);
  return copy.id;
}

async function twoTabs(dir) {
  const folder = claudeSetup(dir);
  let one = await startWith(folder);
  const work = await addProject(one, folder.work, 0);
  const a = await newClaudeTab(one, folder, work);
  await say(one, a.tab, "from a");
  const other = await addProject(one, folder.other, 0);
  const b = await newClaudeTab(one, folder, other);
  await say(one, b.tab, "from b");

  // The first one starts the service.
  await app.command(one, "projectActivate", work.id);
  const movedA = await move(one, folder, a.tab, "/bg");
  await app.sees(one, /backgrounded/);
  await app.command(one, "projectActivate", other.id);
  const movedB = await move(one, folder, b.tab, "!left");
  await say(one, b.tab, "after the move");
  check((await tabOf(one, a.tab)).claudeSessionId === movedA, "the first tab took the session of the second");
  check(!existsSync(join(projectsFolder(folder.claude, folder.work), `${movedA}.jsonl`)), "the copy has a transcript already");

  // Attached again in the shell that was left, the tab follows its session.
  await app.command(one, "projectActivate", work.id);
  await app.type(one, node("claude.mjs", "attach", movedA.slice(0, 8)));
  await app.sees(one, /attached/);
  const before = starts(folder).length;
  await app.type(one, "/clear");
  const cleared = await until("the session after /clear", () => starts(folder).slice(before).find((s) => s.source === "clear"));
  await holds(one, a.tab, "claudeSessionId", cleared.id);
  check((await tabOf(one, b.tab)).claudeSessionId === movedB, "the second tab lost its session");
  await say(one, a.tab, "cleared");

  // A third one, moved and left without a turn: its conversation is still under the old id.
  const c = await newClaudeTab(one, folder, work);
  await say(one, c.tab, "from c");
  const movedC = await move(one, folder, c.tab, "/bg");

  const count = starts(folder).length;
  one = await restart(one, folder);
  const saved = Object.fromEntries(savedState(folder).projects.flatMap((p) => p.tabs).map((t) => [t.id, t.claudeSessionId]));
  check(saved[a.tab] === cleared.id && saved[b.tab] === movedB, JSON.stringify(saved));
  check([movedC, c.id].includes(saved[c.tab]), JSON.stringify(saved));
  for (const [project, tab, id] of [[work, a.tab, cleared.id], [work, c.tab, c.id], [other, b.tab, movedB]]) {
    await app.command(one, "projectActivate", project.id);
    await app.command(one, "tabActivate", tab);
    const back = await nextStart(folder, tab, count);
    check(back.source === "resume" && back.id === id, `${tab} came back to ${JSON.stringify(back)}, not to ${id}`);
    await holds(one, tab, "claudeSessionId", id);
  }
  check((await notices(one)).length === 0, "unexpected notices");
  await quit(one);
}

/** Back at the session before the copy, the tab shows that one also until its hook says so. */
async function backBeforeTheHook(dir) {
  const folder = claudeSetup(dir, (claude) => [
    claudeProfile(claude, "claude", "Claude", [], { env: { FAKE_CLAUDE_DIR: claude, FAKE_CLAUDE_RESUMES_SLOWLY: "3000" } }),
  ]);
  let one = await startWith(folder);
  const work = await addProject(one, folder.work, 0);
  const a = await newClaudeTab(one, folder, work);
  await say(one, a.tab, "from a");
  await move(one, folder, a.tab, "/bg");
  const count = starts(folder).length;
  one = await restart(one, folder);
  const back = await nextStart(folder, a.tab, count);
  check(back.source === "resume" && back.id === a.id, JSON.stringify(back));
  const shown = [];
  await until("the hook of the resumed session", async () => {
    const { source } = readRecord(folder, a.tab);
    shown.push((await tabOf(one, a.tab)).claudeSessionId);
    return source === "resume";
  });
  check(shown.length > 3 && shown.every((id) => id === a.id), `shown before the hook: ${shown}, not ${a.id}`);
  await quit(one);
}

/** What 0.2.1 could leave: the first tab's record names the session of a tab of another project. */
async function afterTheOldRule(dir) {
  const folder = claudeSetup(dir);
  let one = await startWith(folder);
  const work = await addProject(one, folder.work, 0);
  const a = await newClaudeTab(one, folder, work);
  await say(one, a.tab, "from a");
  const other = await addProject(one, folder.other, 0);
  const b = await newClaudeTab(one, folder, other);
  await say(one, b.tab, "from b");
  const moved = await move(one, folder, b.tab, "!left");
  await say(one, b.tab, "after the move");
  await quit(one);
  const { version, sessionId, transcriptPath, cwd, event, source, at } = readRecord(folder, b.tab);
  const old = JSON.stringify({ version, sessionId, transcriptPath, cwd, event, source, at });
  check(sessionId === moved, "the record of the second tab");
  for (const tab of [a.tab, b.tab]) writeFileSync(recordFile(folder, tab), old);

  const count = starts(folder).length;
  one = await startWith(folder);
  const back = await nextStart(folder, b.tab, count);
  check(back.id === moved && back.source === "resume", `the tab whose it is: ${JSON.stringify(back)}`);
  await app.command(one, "projectActivate", work.id);
  await app.running(one, [a.tab]);
  const said = await until("the notice", async () => (await notices(one)).find((n) => n.code === "session_foreign"));
  check(said.tabId === a.tab && said.message.includes(folder.other), JSON.stringify(said));
  await app.type(one, "echo a-plain-shell");
  await app.sees(one, /^a-plain-shell/m);
  check(!starts(folder).slice(count).some((s) => s.tab === a.tab), "a session was started in the tab");
  check((await tabOf(one, a.tab)).claudeSessionId === null, "the link stayed");
  await quit(one);
}

/** The same record, for a tab that is not started: closing does not take it for the tab's. */
async function notStartedAfterTheOldRule(dir) {
  const folder = claudeSetup(dir, (claude) => [
    claudeProfile(claude, "claude", "Claude", [], {
      env: { FAKE_CLAUDE_DIR: claude, FAKE_CLAUDE_SERVICE: String(process.pid) },
    }),
  ]);
  let one = await startWith(folder);
  const work = await addProject(one, folder.work, 0);
  const a = await newClaudeTab(one, folder, work);
  await say(one, a.tab, "from a");
  const other = await addProject(one, folder.other, 0);
  const b = await newClaudeTab(one, folder, other);
  await say(one, b.tab, "from b");
  const moved = await move(one, folder, b.tab, "!left");
  await say(one, b.tab, "after the move");
  await quit(one);
  const { version, sessionId, transcriptPath, cwd, event, source, at } = readRecord(folder, b.tab);
  check(sessionId === moved, "the record of the second tab");
  writeFileSync(recordFile(folder, a.tab), JSON.stringify({ version, sessionId, transcriptPath, cwd, event, source, at }));

  one = await startWith(folder);
  const listed = await app.evaluate(one, `__dogear.backend.backgroundSessions([${JSON.stringify(a.tab)}])`);
  check(listed.length === 0, `listed as the tab's: ${JSON.stringify(listed)}`);
  const failed = await app.evaluate(one, `__dogear.backend.backgroundStop([${JSON.stringify(a.tab)}])`);
  check(failed.length === 0 && !existsSync(join(folder.claude, "stopped.log")), "the other project's session was stopped");
  await quit(one);
}

export default [
  ["Claude sessions moved to the background stay with their tabs, also after a restart", twoTabs],
  ["a tab back at the session before its copy does not name the copy again", backBeforeTheHook],
  ["a background session of another project in a tab's record is not resumed", afterTheOldRule],
  ["nor listed or stopped for a tab that was not started", notStartedAfterTheOldRule],
];

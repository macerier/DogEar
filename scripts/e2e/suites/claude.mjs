// A Claude tab and its session: what the tab follows while it runs and what comes back.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as app from "../lib/app.mjs";
import {
  claudeSetup, followed, holds, newClaudeTab, nextStart, notices, say, savedState, starts,
  startWith, tabOf, titleShown, quit, restart,
} from "../lib/claude.mjs";
import { check, gone, tree, until, waitExit } from "../lib/harness.mjs";
import { addProject } from "./basic.mjs";

async function resumeAfterRestart(dir) {
  const folder = claudeSetup(dir);
  const settingsFile = join(folder.claude, "settings.json");
  const original = '{\n  "model": "kept"\n}\n';
  writeFileSync(settingsFile, original);

  let one = await startWith(folder);
  const project = await addProject(one, folder.work, 0);
  const { tab, id, started } = await newClaudeTab(one, folder, project);
  check(followed(folder, started), `not given the plugin: ${JSON.stringify(started)}`);
  check(existsSync(join(folder.state, "hook", "dogear-hook.exe")), "no hook program");
  await holds(one, tab, "claudeSessionId", id);
  await say(one, tab, "hello there");
  await app.type(one, "/rename Night shift");
  await holds(one, tab, "sessionTitle", "Night shift");
  await titleShown(one, "Night shift");
  check((await notices(one)).length === 0, "unexpected notices");
  await quit(one);
  const saved = savedState(folder).projects[0].tabs[0];
  check(saved.claudeSessionId === id && saved.sessionTitle === "Night shift", `saved ${JSON.stringify(saved)}`);

  one = await startWith(folder);
  await app.running(one, [tab]);
  const again = await nextStart(folder, tab, 1);
  check(again.id === id && again.source === "resume" && again.args.join(" ") === `--resume ${id}`, JSON.stringify(again));
  await app.sees(one, new RegExp(`session ${id} resumed`), 30_000);
  await titleShown(one, "Night shift");
  check((await tabOf(one, tab)).claudeSessionId === id, "another session id");
  check((await notices(one)).length === 0, "unexpected notices");
  const [sessions] = readdirSync(join(folder.claude, "projects"));
  check(readdirSync(join(folder.claude, "projects", sessions)).length === 1, "a second transcript");
  check(followed(folder, again), `resumed without the plugin: ${JSON.stringify(again)}`);
  await quit(one);
  check(readFileSync(settingsFile, "utf8") === original, "Claude's settings.json was changed");
}

async function followsTheSession(dir) {
  const folder = claudeSetup(dir);
  let one = await startWith(folder);
  const project = await addProject(one, folder.work, 0);
  const { tab, id: first } = await newClaudeTab(one, folder, project);
  await say(one, tab, "one");
  await app.type(one, "/rename Left behind");
  await titleShown(one, "Left behind");

  // /exit: a shell in the project folder, under the profile's name.
  await app.type(one, "/exit");
  await holds(one, tab, "claudeSessionId", null);
  await titleShown(one, "Claude");
  await app.sees(one, />\s*$/);
  await app.type(one, "cd");
  await until("the project folder in the shell", async () =>
    (await app.logicalLines(one)).some((l) => l.toLowerCase() === folder.work.toLowerCase()),
  );

  let count = starts(folder).length;
  one = await restart(one, folder);
  await app.running(one, [tab]);
  const fresh = await nextStart(folder, tab, count);
  check(fresh.source === "startup" && fresh.id !== first && !fresh.args.includes("--resume"), `after /exit: ${JSON.stringify(fresh)}`);
  await holds(one, tab, "claudeSessionId", fresh.id);
  await app.sees(one, /claude> /, 30_000);
  await say(one, tab, "two");

  // /clear: the new session is the one that comes back.
  count = starts(folder).length;
  await app.type(one, "/clear");
  const cleared = (await nextStart(folder, tab, count)).id;
  check(cleared !== fresh.id, "/clear kept the id");
  await holds(one, tab, "claudeSessionId", cleared);
  await say(one, tab, "three");
  count = starts(folder).length;
  one = await restart(one, folder);
  await app.running(one, [tab]);
  let started = await nextStart(folder, tab, count);
  check(started.id === cleared && started.source === "resume", `after /clear: ${JSON.stringify(started)}`);
  await app.sees(one, /claude> /, 30_000);

  // /compact keeps the id.
  count = starts(folder).length;
  await app.type(one, "/compact");
  check((await nextStart(folder, tab, count)).id === cleared, "/compact changed the id");
  count = starts(folder).length;
  one = await restart(one, folder);
  await app.running(one, [tab]);
  started = await nextStart(folder, tab, count);
  check(started.id === cleared && started.source === "resume", `after /compact: ${JSON.stringify(started)}`);
  await app.sees(one, /claude> /, 30_000);

  // Names: /rename twice, then the app's own name, which wins until it is cleared.
  for (const name of ["First name", "Second name"]) {
    await app.type(one, `/rename ${name}`);
    await titleShown(one, name);
  }
  await app.command(one, "tabRename", tab, "Mine");
  await titleShown(one, "Mine");
  await app.type(one, "/rename Third name");
  await holds(one, tab, "sessionTitle", "Third name");
  await titleShown(one, "Mine");
  await app.command(one, "tabRename", tab, null);
  await titleShown(one, "Third name");

  // Killed right after /clear: only the hook's record knows the new id.
  count = starts(folder).length;
  await app.type(one, "/clear");
  const last = (await nextStart(folder, tab, count)).id;
  const all = await tree(one.pid);
  app.checkPage(one);
  one.child.kill("SIGKILL");
  await waitExit(one);
  await gone(all);
  // The stand-in writes a transcript with the first message only, and there was none yet.
  writeFileSync(join(folder.claude, "projects", folder.work.replace(/[^A-Za-z0-9]/g, "-"), `${last}.jsonl`), "{}\n");
  count = starts(folder).length;
  one = await startWith(folder);
  await app.running(one, [tab]);
  started = await nextStart(folder, tab, count);
  check(started.id === last && started.source === "resume", `after the kill: ${JSON.stringify(started)}`);
  check((await notices(one)).length === 0, "unexpected notices");
  await quit(one);
  check(!existsSync(join(folder.claude, "settings.json")), "Claude's settings.json was created");
}

export default [
  ["a Claude tab comes back in the same session after a restart", resumeAfterRestart],
  ["a Claude tab follows /exit, /clear, /compact, /rename and a kill", followsTheSession],
];

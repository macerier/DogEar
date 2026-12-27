// Several Claude tabs across a restart, and what happens when one can not come back.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as app from "../lib/app.mjs";
import {
  claudeProfile, claudeSetup, holds, newClaudeTab, nextStart, notices, projectsFolder,
  quit, restart, savedState, say, starts, startWith, tabOf, writeSettings,
} from "../lib/claude.mjs";
import { check, sleep, until } from "../lib/harness.mjs";
import { addProject } from "./basic.mjs";

const two = (claude) => [
  claudeProfile(claude, "claude", "Claude", ["--model", "alpha"]),
  claudeProfile(claude, "beta", "Beta", ["--model", "beta"], {
    resumeTemplate: "{command} --resume {session_id} --tag from-beta {claude_args}",
  }),
];

async function severalTabs(dir) {
  const folder = claudeSetup(dir, two);
  let one = await startWith(folder);
  const other = await addProject(one, folder.other, 0);
  const far = await newClaudeTab(one, folder, other, "beta");
  await say(one, far.tab, "far away");
  const work = await addProject(one, folder.work, 0);
  const a = await newClaudeTab(one, folder, work, "claude");
  await say(one, a.tab, "from a");
  const b = await newClaudeTab(one, folder, work, "beta");
  await say(one, b.tab, "from b");

  let count = starts(folder).length;
  one = await restart(one, folder);
  await app.running(one, [a.tab, b.tab]);
  const resumedA = await nextStart(folder, a.tab, count);
  const resumedB = await nextStart(folder, b.tab, count);
  check(resumedA.args.join(" ") === `--model alpha --resume ${a.id}`, `a: ${resumedA.args.join(" ")}`);
  check(resumedB.args.join(" ") === `--model beta --resume ${b.id} --tag from-beta`, `b: ${resumedB.args.join(" ")}`);
  await sleep(2500);
  check(!starts(folder).slice(count).some((s) => s.tab === far.tab), "the hidden project's tab was started");
  await app.command(one, "projectActivate", other.id);
  const resumedFar = await nextStart(folder, far.tab, count);
  check(resumedFar.args.join(" ") === `--model beta --resume ${far.id} --tag from-beta`, `far: ${resumedFar.args.join(" ")}`);
  check(resumedFar.cwd.toLowerCase() === folder.other.toLowerCase(), resumedFar.cwd);
  check((await notices(one)).length === 0, "unexpected notices");
  await quit(one);
}

async function whatCannotComeBack(dir) {
  const folder = claudeSetup(dir, two);
  let one = await startWith(folder);
  const work = await addProject(one, folder.work, 0);
  const lost = await newClaudeTab(one, folder, work);
  await say(one, lost.tab, "to be lost");
  const silent = await newClaudeTab(one, folder, work);
  const moved = await newClaudeTab(one, folder, work);
  await say(one, moved.tab, "moved away");
  const refused = await newClaudeTab(one, folder, work);
  await say(one, refused.tab, "refused once");
  const orphan = await newClaudeTab(one, folder, work, "beta");
  await say(one, orphan.tab, "orphan");
  await holds(one, silent.tab, "claudeSessionId", silent.id);
  await quit(one);

  const transcripts = projectsFolder(folder.claude, folder.work);
  rmSync(join(transcripts, `${lost.id}.jsonl`));
  // The session of `moved` ran in another folder: its record and transcript say so.
  const elsewhere = projectsFolder(folder.claude, folder.other);
  mkdirSync(elsewhere, { recursive: true });
  renameSync(join(transcripts, `${moved.id}.jsonl`), join(elsewhere, `${moved.id}.jsonl`));
  const recordFile = join(folder.state, "sessions", `${moved.tab}.json`);
  const record = JSON.parse(readFileSync(recordFile, "utf8"));
  writeFileSync(recordFile, JSON.stringify({ ...record, cwd: folder.other, transcriptPath: join(elsewhere, `${moved.id}.jsonl`) }));
  writeSettings(folder.state, [two(folder.claude)[0]]);
  // The stand-in refuses this one session.
  writeFileSync(join(folder.claude, "refuse-resume"), refused.id);

  let count = starts(folder).length;
  one = await startWith(folder);
  await app.running(one, [lost.tab, silent.tab, moved.tab, refused.tab, orphan.tab]);
  const newLost = await nextStart(folder, lost.tab, count);
  check(newLost.source === "startup" && newLost.id !== lost.id, `lost: ${JSON.stringify(newLost)}`);
  const newSilent = await nextStart(folder, silent.tab, count);
  check(newSilent.source === "startup" && newSilent.id !== silent.id, `silent: ${JSON.stringify(newSilent)}`);
  const back = await nextStart(folder, moved.tab, count);
  check(back.id === moved.id && back.source === "resume", `moved: ${JSON.stringify(back)}`);
  check(back.cwd.toLowerCase() === folder.other.toLowerCase(), `moved started in ${back.cwd}`);
  check((await tabOf(one, moved.tab)).cwd.toLowerCase() === folder.work.toLowerCase(), "the tab's folder changed");

  await until("the three notices", async () => (await notices(one)).length >= 3, 40_000);
  const said = await notices(one);
  const codes = Object.fromEntries(said.map((n) => [n.code, n.tabId]));
  check(said.length === 3, `notices ${JSON.stringify(codes)}`);
  check(codes.session_missing === lost.tab && codes.resume_failed === refused.tab && codes.profile_missing === orphan.tab, JSON.stringify(codes));
  check(said.find((n) => n.code === "resume_failed").message.startsWith('work, tab "Claude'), "the notice does not name the tab");
  check(!starts(folder).slice(count).some((s) => s.tab === refused.tab || s.tab === orphan.tab), "a session where none should be");
  await app.command(one, "tabActivate", orphan.tab);
  await app.type(one, "echo still-a-shell");
  await app.sees(one, /^still-a-shell/m);
  await app.command(one, "tabActivate", refused.tab);
  await app.sees(one, /No conversation found/);
  await app.type(one, "echo still-here");
  await app.sees(one, /^still-here/m);
  await quit(one);
  const saved = savedState(folder).projects[0].tabs.find((t) => t.id === refused.tab);
  check(saved.claudeSessionId === refused.id, "the id of the refused session was dropped");

  rmSync(join(folder.claude, "refuse-resume"));
  count = starts(folder).length;
  one = await startWith(folder);
  await app.command(one, "tabActivate", refused.tab);
  const retried = await nextStart(folder, refused.tab, count);
  check(retried.id === refused.id && retried.source === "resume", `retry: ${JSON.stringify(retried)}`);
  await app.sees(one, new RegExp(`session ${refused.id} resumed`), 30_000);
  check(!(await notices(one)).some((n) => n.code === "resume_failed"), "resume_failed again");
  await quit(one);
}

export default [
  ["Claude tabs of two profiles and two projects come back", severalTabs],
  ["a lost, silent, moved, refused or profile-less session after a restart", whatCannotComeBack],
];

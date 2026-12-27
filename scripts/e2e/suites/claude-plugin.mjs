// Sessions followed with nothing installed: the application's plugin and what must not break it.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as app from "../lib/app.mjs";
import {
  claudeProfile, claudeSetup, click, followed, holds, installHook, newClaudeTab, nextStart, notices,
  pageSays, projectsFolder, quit, say, starts, startWith, tabOf, writeSettings,
} from "../lib/claude.mjs";
import { check, sleep } from "../lib/harness.mjs";
import { node } from "../lib/terminal.mjs";
import { addProject, folders } from "./basic.mjs";

const PLUGIN_FILES = [
  ["claude-plugin", ".claude-plugin", "plugin.json"],
  ["claude-plugin", "hooks", "hooks.json"],
  ["claude-plugin-interrupt", ".claude-plugin", "plugin.json"],
  ["claude-plugin-interrupt", "hooks", "hooks.json"],
  ["hook", "dogear-hook.exe"],
];

const nothingInstalled = ({ claude }) =>
  check(!existsSync(join(claude, "settings.json")), "Claude's settings.json was created");

/** Starts the application and waits for the tab to be resumed in its session, with the plugin. */
async function resumes(folder, tab, id) {
  const count = starts(folder).length;
  const one = await startWith(folder);
  await app.running(one, [tab]);
  const started = await nextStart(folder, tab, count);
  check(started.id === id && started.source === "resume", `not resumed: ${JSON.stringify(started)}`);
  check(followed(folder, started), `not given the plugin: ${JSON.stringify(started)}`);
  await app.sees(one, /claude> /, 30_000);
  return one;
}

async function repairedFiles(dir) {
  const folder = claudeSetup(dir);
  let one = await startWith(folder);
  const project = await addProject(one, folder.work, 0);
  const { tab, id } = await newClaudeTab(one, folder, project);
  await say(one, tab, "before the damage");
  await quit(one);

  const files = PLUGIN_FILES.map((parts) => join(folder.state, ...parts));
  const [manifest, hooksFile, , , exe] = files;
  const originals = files.map((file) => readFileSync(file));
  const { hooks } = JSON.parse(readFileSync(hooksFile));
  for (const event of ["SessionStart", "SessionEnd"]) {
    const [entry] = hooks[event][0].hooks;
    check(
      entry.command.toLowerCase().endsWith("dogear-hook.exe") && entry.args.join() === "--plugin" && entry.timeout === 5,
      JSON.stringify(entry),
    );
  }
  const same = () => files.every((file, i) => existsSync(file) && readFileSync(file).equals(originals[i]));

  rmSync(join(folder.state, "claude-plugin"), { recursive: true });
  rmSync(join(folder.state, "claude-plugin-interrupt"), { recursive: true });
  rmSync(exe);
  one = await resumes(folder, tab, id);
  check(same(), "the deleted files were not written again");
  await quit(one);

  writeFileSync(manifest, "{oops");
  writeFileSync(hooksFile, '{ "hooks": {} }');
  writeFileSync(exe, "not a program");
  one = await resumes(folder, tab, id);
  check(same(), "the altered files were not repaired");
  check((await notices(one)).length === 0, "unexpected notices");
  await quit(one);
  nothingInstalled(folder);
}

async function spaceInTheStateDir(dir) {
  const folder = claudeSetup(dir, undefined, "state with a space");
  let one = await startWith(folder);
  const project = await addProject(one, folder.work, 0);
  const { tab, id, started } = await newClaudeTab(one, folder, project);
  check(followed(folder, started), `the path was split: ${JSON.stringify(started)}`);
  await holds(one, tab, "claudeSessionId", id);
  await say(one, tab, "with a space");
  await quit(one);
  one = await resumes(folder, tab, id);
  check((await notices(one)).length === 0, "unexpected notices");
  await quit(one);
  nothingInstalled(folder);
}

async function powershellAndAQuote(dir) {
  const folder = claudeSetup(dir, undefined, "state of o'brien");
  // PowerShell runs a quoted program only after the call operator.
  writeSettings(
    folder.state,
    [claudeProfile(folder.claude, "claude", "Claude", [], { command: `& ${node("claude.mjs")}` })],
    "pwsh",
  );
  let one = await startWith(folder);
  const project = await addProject(one, folder.work, 0);
  const { tab, id, started } = await newClaudeTab(one, folder, project);
  check(followed(folder, started), `the path was changed: ${JSON.stringify(started)}`);
  await holds(one, tab, "claudeSessionId", id);
  await say(one, tab, "quoted for PowerShell");
  await quit(one);
  one = await resumes(folder, tab, id);
  check((await notices(one)).length === 0, "unexpected notices");
  await quit(one);
  nothingInstalled(folder);
}

async function globalHookAsWell(dir) {
  const folder = claudeSetup(dir);
  let one = await startWith(folder);
  const project = await addProject(one, folder.work, 0);
  await installHook(one);
  const { tab, id, started } = await newClaudeTab(one, folder, project);
  check(followed(folder, started), JSON.stringify(started));
  await holds(one, tab, "claudeSessionId", id);
  await say(one, tab, "recorded by both");
  const record = JSON.parse(readFileSync(join(folder.state, "sessions", `${tab}.json`), "utf8"));
  check(record.sessionId === id, `record ${JSON.stringify(record)}`);
  check((await notices(one)).length === 0, "unexpected notices");
  await quit(one);
  one = await resumes(folder, tab, id);

  await click(one, "Settings");
  await click(one, "Uninstall");
  await click(one, "Confirm removal");
  await pageSays(one, "The hook was removed.");
  await app.evaluate(one, "__dogear.closeSettings()");
  check(!readFileSync(join(folder.claude, "settings.json"), "utf8").includes("dogear-hook"), "still installed");
  check(existsSync(join(folder.state, "hook", "dogear-hook.exe")), "uninstall deleted the program the plugin uses");

  // Tracking goes on through the plugin alone.
  const count = starts(folder).length;
  await app.type(one, "/clear");
  const cleared = (await nextStart(folder, tab, count)).id;
  await holds(one, tab, "claudeSessionId", cleared);
  await say(one, tab, "after the removal");
  await quit(one);
  one = await resumes(folder, tab, cleared);
  await sleep(1500);
  check((await notices(one)).length === 0, "unexpected notices");
  await quit(one);
}

async function ownConfigDir(dir) {
  const [own] = folders(dir, "own-claude");
  const folder = claudeSetup(dir, (claude) => [
    claudeProfile(claude, "claude", "Claude", [], { env: { FAKE_CLAUDE_DIR: own, CLAUDE_CONFIG_DIR: own } }),
  ]);
  // The stand-in logs in the folder of its profile.
  const logged = { ...folder, claude: own };
  let one = await startWith(folder);
  const project = await addProject(one, folder.work, 0);
  const { tab, id, started } = await newClaudeTab(one, logged, project);
  check(followed(folder, started), JSON.stringify(started));
  await holds(one, tab, "claudeSessionId", id);
  await say(one, tab, "elsewhere");
  check(existsSync(join(projectsFolder(own, folder.work), `${id}.jsonl`)), "no transcript in the profile's folder");
  await quit(one);

  const count = starts(logged).length;
  one = await startWith(folder);
  await app.running(one, [tab]);
  const resumed = await nextStart(logged, tab, count);
  check(resumed.id === id && resumed.source === "resume", `not resumed: ${JSON.stringify(resumed)}`);
  await app.sees(one, /claude> /, 30_000);
  check((await tabOf(one, tab)).claudeSessionId === id, "another session id");
  check((await notices(one)).length === 0, "unexpected notices");
  await quit(one);
  nothingInstalled(logged);
}

export default [
  ["the application's Claude files are repaired at a start after being deleted or altered", repairedFiles],
  ["sessions are followed from a state folder with a space in its name", spaceInTheStateDir],
  ["a PowerShell tab is followed from a state folder with a space and an apostrophe", powershellAndAQuote],
  ["with the global hook installed too a tab has one session, and uninstalling keeps it", globalHookAsWell],
  ["a profile with its own CLAUDE_CONFIG_DIR is recorded and resumed", ownConfigDir],
];

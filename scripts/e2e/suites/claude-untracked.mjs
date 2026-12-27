// Claude tabs that can not be followed: what still works and what is said about it.
import { join } from "node:path";
import * as app from "../lib/app.mjs";
import {
  claudeProfile, claudeSetup, followed, holds, installHook, launcher, newClaudeTab, nextStart, notices,
  quit, starts, startWith, writeSettings,
} from "../lib/claude.mjs";
import { check, sleep, until } from "../lib/harness.mjs";
import { node } from "../lib/terminal.mjs";
import { addProject } from "./basic.mjs";

/** The notice that says a tab is not recorded; it comes about half a minute after the start. */
const untracked = (one, tab) =>
  until(
    "the notice about the tab",
    async () => (await notices(one)).find((n) => n.code === "session_untracked" && n.tabId === tab),
    45_000,
  );

async function argumentsNotPassed(dir) {
  const folder = claudeSetup(dir);
  writeSettings(folder.state, [
    claudeProfile(folder.claude, "forward", "Forward", [], { command: launcher(join(folder.bin, "forward.cmd"), true) }),
    claudeProfile(folder.claude, "drop", "Drop", [], { command: launcher(join(folder.bin, "drop.cmd"), false) }),
    claudeProfile(folder.claude, "plain", "Plain", [], { launchTemplate: "{command}" }),
  ]);
  const one = await startWith(folder);
  const project = await addProject(one, folder.work, 0);
  const forwarded = await newClaudeTab(one, folder, project, "forward");
  check(followed(folder, forwarded.started), `the launcher lost the plugin: ${JSON.stringify(forwarded.started)}`);
  await holds(one, forwarded.tab, "claudeSessionId", forwarded.id);
  const dropped = await newClaudeTab(one, folder, project, "drop");
  const plain = await newClaudeTab(one, folder, project, "plain");
  check(dropped.started.plugins.length === 0 && plain.started.plugins.length === 0, "a plugin was passed");

  const launcherSaid = await untracked(one, dropped.tab);
  check(launcherSaid.message.includes("launcher"), launcherSaid.message);
  const noArgsSaid = await untracked(one, plain.tab);
  check(noArgsSaid.message.includes("{claude_args}") && noArgsSaid.offersSettings, JSON.stringify(noArgsSaid));
  check((await notices(one)).length === 2, `notices ${JSON.stringify(await notices(one))}`);

  // A Claude typed by hand is followed once the global hook is there, and the notice goes.
  await installHook(one);
  await app.command(one, "tabActivate", dropped.tab);
  const count = starts(folder).length;
  await app.type(one, "/exit");
  // The stand-in's own prompt looks like the shell's: wait for it to be gone.
  await until("the stand-in to end", async () =>
    (await app.evaluate(one, `__dogear.backend.ptyBusy(${JSON.stringify([dropped.tab])})`)).length === 0,
  );
  await app.type(one, node("claude.mjs"));
  const again = await nextStart(folder, dropped.tab, count);
  await holds(one, dropped.tab, "claudeSessionId", again.id);
  await until("the notice to go", async () => !(await notices(one)).some((n) => n.tabId === dropped.tab));
  await quit(one);
}

async function oldClaude(dir) {
  const folder = claudeSetup(dir);
  const one = await startWith(folder, { FAKE_CLAUDE_VERSION: "2.0.14" });
  const project = await addProject(one, folder.work, 0);
  // It would exit on the argument, so a prompt means none was passed.
  const first = await newClaudeTab(one, folder, project);
  const second = await newClaudeTab(one, folder, project);
  check(first.started.plugins.length === 0 && second.started.plugins.length === 0, "a plugin was passed");
  await app.type(one, "works anyway");
  await app.sees(one, /reply: works anyway/);
  await until("the notice", async () => (await notices(one)).some((n) => n.code === "claude_outdated"));
  await sleep(1000);
  const said = await notices(one);
  check(said.length === 1 && said[0].tabId === undefined && said[0].message.includes("2.0.14"), JSON.stringify(said));
  const about = await untracked(one, first.tab);
  check(about.message.includes("2.1.139"), about.message);
  await quit(one);
}

export default [
  ["a launcher that drops its arguments, or a command without the marker, is told per tab", argumentsNotPassed],
  ["an old Claude Code runs without the argument and is said to be too old", oldClaude],
];

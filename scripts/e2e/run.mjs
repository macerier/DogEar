// End-to-end tests of the release build. Build first: `npm run app` and `npm run app:e2e`.
//   node scripts/e2e/run.mjs [part of a test name ...]
import { check, E2E_EXE, RELEASE_EXE, run } from "./lib/harness.mjs";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import about from "./suites/about.mjs";
import appearance from "./suites/appearance.mjs";
import basic from "./suites/basic.mjs";
import claude from "./suites/claude.mjs";
import claudeAttach from "./suites/claude-attach.mjs";
import claudeBackground from "./suites/claude-background.mjs";
import claudeHook from "./suites/claude-hook.mjs";
import claudeOptions from "./suites/claude-options.mjs";
import claudePast from "./suites/claude-past.mjs";
import claudePlugin from "./suites/claude-plugin.mjs";
import claudeRestart from "./suites/claude-restart.mjs";
import claudeSessions from "./suites/claude-sessions.mjs";
import claudeStatus from "./suites/claude-status.mjs";
import claudeUntracked from "./suites/claude-untracked.mjs";
import closeConsole from "./suites/close-console.mjs";
import closing from "./suites/closing.mjs";
import closingWindows from "./suites/closing-windows.mjs";
import counters from "./suites/counters.mjs";
import drop from "./suites/drop.mjs";
import editor from "./suites/editor.mjs";
import openAndEnter from "./suites/open-and-enter.mjs";
import tabGroups from "./suites/groups.mjs";
import history from "./suites/history.mjs";
import images from "./suites/images.mjs";
import input from "./suites/input.mjs";
import instances from "./suites/instances.mjs";
import marks from "./suites/marks.mjs";
import panes from "./suites/panes.mjs";
import platform from "./suites/platform.mjs";
import projectGroups from "./suites/project-groups.mjs";
import search from "./suites/search.mjs";
import sections from "./suites/sections.mjs";
import sessionsView from "./suites/sessions-view.mjs";
import settings from "./suites/settings.mjs";
import shellProfiles from "./suites/shells.mjs";
import terminal from "./suites/terminal.mjs";
import upgrade from "./suites/upgrade.mjs";
import windows from "./suites/windows.mjs";

// A run has four minutes, so the suite goes in parts, one after the other.
const PARTS = [[basic, closing, instances, platform], [terminal, input], [claude, claudeRestart], [claudeHook, claudePast], [search], [claudeSessions], [claudePlugin], [claudeUntracked], [claudeOptions], [claudeStatus], [settings], [shellProfiles], [tabGroups], [projectGroups], [sessionsView], [sections], [counters], [marks], [appearance], [history.slice(0, 8)], [history.slice(8)], [upgrade], [about], [editor], [images], [openAndEnter], [drop], [closeConsole], [claudeBackground], [claudeAttach.slice(0, 7)], [claudeAttach.slice(7)], [panes.slice(0, 5)], [panes.slice(5, 10)], [panes.slice(10)], [windows.slice(0, 4)], [windows.slice(4, 10)], [windows.slice(10)], [closingWindows.slice(0, 3)], [closingWindows.slice(3)]];

const wanted = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const part = process.argv.find((a) => a.startsWith("--part="));
for (const exe of [E2E_EXE, RELEASE_EXE]) check(existsSync(exe), `missing ${exe}`);
if (wanted.length || part) {
  const groups = part ? PARTS[Number(part.slice("--part=".length))] : PARTS.flat();
  await run(groups.flat().filter(([name]) => !wanted.length || wanted.some((w) => name.includes(w))));
} else {
  let failed = false;
  for (const i of PARTS.keys()) {
    const args = [fileURLToPath(import.meta.url), ...process.argv.slice(2), `--part=${i}`];
    failed = spawnSync(process.execPath, args, { stdio: "inherit" }).status !== 0 || failed;
  }
  process.exit(failed ? 1 : 0);
}

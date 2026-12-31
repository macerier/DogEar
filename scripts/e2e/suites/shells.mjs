// "Shell for commands" of a Claude profile, the profiles made for the shells of the machine,
// and tabs whose own shell is their profile's program.
// The test build looks only at the machine that DOGEAR_E2E_SHELLS describes.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import * as app from "../lib/app.mjs";
import {
  claudeSetup, click, launcher, newClaudeTab, notices, quit, startWith,
} from "../lib/claude.mjs";
import { check, until } from "../lib/harness.mjs";
import { addProject } from "./basic.mjs";

const settingsFile = (state) => JSON.parse(readFileSync(join(state, "settings.json"), "utf8"));
const EXTRA = '{"x":1,"env":{"A":"b"}}';
const TOOL = "CLAUDE_CODE_USE_POWERSHELL_TOOL";

/** A machine with Command Prompt, Git Bash and WSL, as empty files: none of them is started. */
function machine(dir) {
  const root = join(dir, "a machine");
  for (const file of [
    "Windows/System32/cmd.exe",
    "Windows/System32/wsl.exe",
    "Program Files/Git/bin/bash.exe",
    "Program Files/Git/cmd/git.exe",
  ]) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), "");
  }
  const said = {
    path: join(root, "Windows", "System32"),
    systemRoot: join(root, "Windows"),
    programFiles: [join(root, "Program Files")],
    wsl: ["Ubuntu", "docker-desktop"],
    wslDefault: "Ubuntu",
  };
  return { env: { DOGEAR_E2E_SHELLS: JSON.stringify(said) }, bash: join(root, "Program Files", "Git", "bin", "bash.exe") };
}

/** Sets "Shell for commands" in the open form. */
const choose = (one, value) =>
  app.evaluate(
    one,
    `(() => {
      const select = [...document.querySelectorAll("form label")]
        .find((l) => l.querySelector("span")?.textContent === "Shell for commands").querySelector("select");
      select.value = ${JSON.stringify(value)};
      select.dispatchEvent(new Event("change", { bubbles: true }));
    })()`,
  );

const shellForCommands = (value, version) => async (dir) => {
  const folder = claudeSetup(dir);
  const program = join(dir, "claude.cmd");
  launcher(program, true);
  const made = {
    id: "full", name: "full", kind: "claude", command: program,
    env: { FAKE_CLAUDE_DIR: folder.claude }, claudeOptions: { settings: EXTRA },
  };
  writeFileSync(
    join(folder.state, "settings.json"),
    JSON.stringify({ version: 3, shell: "cmd", profiles: [{ id: "shell", name: "Shell" }, made] }),
  );
  const one = await startWith(folder, version ? { FAKE_CLAUDE_VERSION: version } : {});
  const project = await addProject(one, folder.work, 0);
  await click(one, "Settings");
  await click(one, "Edit full");
  if (version) {
    await until("the field to be off", () =>
      app.evaluate(one, `document.querySelector("form").textContent.includes("starts without it")`),
    );
  } else {
    await choose(one, value);
    await until("the preview", () =>
      app.evaluate(one, `[...document.querySelectorAll(".preview pre")].some((p) => p.textContent.includes("defaultShell"))`),
    );
    await click(one, "Save profile");
    await until("the save", () => settingsFile(folder.state).profiles[1].claudeOptions.commandShell === value);
  }
  await app.evaluate(one, "__dogear.closeSettings()");

  const { started } = await newClaudeTab(one, folder, project, "full");
  const got = started.files["--settings"].content;
  if (version) check(got === EXTRA, got);
  else {
    const env = value === "powershell" ? { A: "b", [TOOL]: "1" } : { A: "b" };
    const settings = JSON.parse(got);
    check(settings.defaultShell === value && settings.x === 1, got);
    check(JSON.stringify(settings.env) === JSON.stringify(env), got);
  }
  check(started.args.filter((a) => a === "--settings").length === 1, JSON.stringify(started.args));
  await quit(one);
};

async function firstStart(dir) {
  const folder = claudeSetup(dir);
  rmSync(join(folder.state, "settings.json"));
  const { env, bash } = machine(dir);
  let one = await startWith(folder, env);
  const names = () => settingsFile(folder.state).profiles.map((p) => p.name);
  await until("the shells to be added", () => names().includes("Ubuntu"));
  check(names().join("|") === "Shell|Claude|Command Prompt|Git Bash|Ubuntu", names().join("|"));
  const git = settingsFile(folder.state).profiles[3];
  check(git.command.includes(bash) && git.command.endsWith(" --login -i"), git.command);
  await until("the page to have them", async () => (await app.ui(one)).settings.profiles.length === 5);
  check(settingsFile(folder.state).profiles.slice(2).every((p) => p.ownShell === true), "a shell is not the tab's own");
  check(!settingsFile(folder.state).profiles.slice(0, 2).some((p) => "ownShell" in p), "an old profile was changed");
  await quit(one);

  // Only the first start adds them.
  const settings = settingsFile(folder.state);
  settings.profiles = settings.profiles.slice(0, 2);
  writeFileSync(join(folder.state, "settings.json"), JSON.stringify(settings));
  one = await startWith(folder, env);
  await click(one, "Settings");
  check(names().length === 2, names().join("|"));
  await quit(one);
}

async function addedInSettings(dir) {
  const folder = claudeSetup(dir);
  const own = { id: "own", name: "Mine", kind: "command", command: "cmd /k prompt", env: {} };
  writeFileSync(
    join(folder.state, "settings.json"),
    JSON.stringify({ version: 3, profiles: [{ id: "shell", name: "Shell" }, own] }),
  );
  const { env } = machine(dir);
  const one = await startWith(folder, env);
  await click(one, "Settings");
  await click(one, "Find shells…");
  const list = '[aria-label="Shells on this machine"]';
  const rows = await until("the list", () =>
    app.evaluate(
      one,
      `[...document.querySelectorAll('${list} label')].map((l) => l.querySelector(".name").textContent + ":" + l.querySelector("input").disabled).join("|")`,
    ),
  );
  check(rows === "Command Prompt:true|Git Bash:false|Ubuntu:false", rows);
  const before = settingsFile(folder.state).profiles;
  await app.evaluate(one, `[...document.querySelectorAll('${list} label')].find((l) => l.textContent.includes("Git Bash")).querySelector("input").click()`);
  await click(one, "Add profiles");
  await until("the profile", () => settingsFile(folder.state).profiles.length === 3);
  const after = settingsFile(folder.state).profiles;
  check(JSON.stringify(after.slice(0, 2)) === JSON.stringify(before.slice(0, 2)), "a profile that was there changed");
  check(after[2].name === "Git Bash", JSON.stringify(after[2]));
  await quit(one);
}

const newTab = async (one, project, profile) => {
  const snapshot = await app.command(one, "tabCreate", project.id, profile);
  const tab = snapshot.projects.find((p) => p.id === project.id).activeTabId;
  return tab;
};
const tabIds = async (one, project) =>
  (await app.ui(one)).snapshot.projects.find((p) => p.id === project.id).tabs.map((t) => t.id);

async function ownShell(dir) {
  const folder = claudeSetup(dir);
  const made = (id, command) => ({ id, name: id, kind: "command", command, env: {}, ownShell: true });
  writeFileSync(
    join(folder.state, "settings.json"),
    JSON.stringify({
      version: 3,
      // Never used: the profiles name their own shell.
      shell: "no-such-shell",
      profiles: [{ id: "shell", name: "Shell" }, made("cmd", "cmd /K \"echo ready (1)\""), made("gone", "no-such-program -i")],
    }),
  );
  let one = await startWith(folder);
  const project = await addProject(one, folder.work, 0);
  const tab = await newTab(one, project, "cmd");
  await app.running(one, [tab]);
  await app.sees(one, /ready \(1\)/, 30_000);
  await app.type(one, "ping -n 30 127.0.0.1");
  // A reply, not the echo of the typed line: ping is running by then.
  await app.sees(one, /127\.0\.0\.1: bytes/, 30_000);
  await app.evaluate(one, `__dogear.closeTab(${JSON.stringify(tab)})`);
  await until("the question", () => app.evaluate(one, `__ui().dialog?.type === "closeTab"`));
  await app.evaluate(one, "__dogear.cancelDialog()");
  await app.ctrlC(one);
  await quit(one);

  // Restored: the same shell, with the text it showed before; free, so `exit` just ends the tab.
  one = await startWith(folder);
  await app.running(one, [tab]);
  await app.sees(one, /ping -n 30/, 30_000);
  await app.type(one, "exit 0");
  await until("the tab to close", async () => !(await tabIds(one, project)).includes(tab));

  const lost = await newTab(one, project, "gone");
  await app.sees(one, /the program no-such-program was not found/, 30_000);
  check((await notices(one)).every((n) => n.tabId !== lost || n.code !== "profile_missing"), "said the wrong thing");
  check((await app.ui(one)).snapshot.projects[0].tabs.find((t) => t.id === lost).profileId === "gone", "lost its profile");
  await quit(one);
}

export default [
  ["Bash as the shell for commands is written into the settings Claude gets", shellForCommands("bash")],
  ["PowerShell as the shell for commands also turns its tool on", shellForCommands("powershell")],
  ["a Claude Code older than the choice gets the settings as written", shellForCommands("powershell", "2.1.200")],
  ["the first start adds the shells found, and no later one does", firstStart],
  ["shells found from Settings are added when ticked, beside what is there", addedInSettings],
  ["a profile's program as the tab's shell behaves as a shell tab, and a missing one says so", ownShell],
];

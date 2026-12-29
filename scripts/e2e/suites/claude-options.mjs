// Claude profiles set up with fields: what reaches Claude through each shell, its files, and
// what happens when Claude Code cannot take an option.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as app from "../lib/app.mjs";
import {
  claudeSetup, followed, holds, launcher, newClaudeTab, nextStart, notices, quit, say, starts, startWith,
} from "../lib/claude.mjs";
import { check, sleep, until } from "../lib/harness.mjs";
import { addProject } from "./basic.mjs";

const PROMPT = `Line one with "double" and 'single' quotes.
Costs $5 and 100%, \`ticks\`, ăâîșț.
  Indented & <last> | line.`;
const SETTINGS = `{
  "note": "a \\"quoted\\" $value, 100% \`tick\` ăâîșț"
}`;
const TOOLS = ["Read", "Bash(git log:*)", "Edit(./a folder/**)"];

/** The stand-in behind a launcher in a folder with a space, named by its full path. */
const program = (folder) => join(folder.spaced, "claude.cmd");

const profile = (folder, id, options = {}) => ({
  id,
  name: id,
  kind: "claude",
  command: program(folder),
  env: { FAKE_CLAUDE_DIR: folder.claude },
  claudeOptions: options,
});

const everything = (folder) =>
  profile(folder, "full", {
    model: "opus",
    permissionMode: "plan",
    appendSystemPrompt: PROMPT,
    settings: SETTINGS,
    mcp: { mode: "none", file: null },
    chrome: false,
    allowedTools: TOOLS,
    disallowedTools: ["WebSearch"],
    addDirs: [folder.spaced],
    extraArgs: '--note "two words é"',
  });

function setUp(dir, shell, profiles) {
  const folder = claudeSetup(dir);
  folder.spaced = join(dir, "a folder");
  mkdirSync(folder.spaced);
  launcher(program(folder), true);
  const list = [{ id: "shell", name: "Shell" }, ...profiles(folder)];
  writeFileSync(join(folder.state, "settings.json"), JSON.stringify({ version: 3, shell, profiles: list }));
  return folder;
}

const profileFiles = (folder, id) => {
  const at = join(folder.state, "profiles", id);
  return existsSync(at) ? readdirSync(at).sort() : [];
};

function checkStart(folder, started, resumed) {
  const { args, files } = started;
  const has = (...wanted) => {
    const at = args.indexOf(wanted[0]);
    check(wanted.every((w, i) => args[at + i] === w), `${wanted.join(" ")} is missing: ${JSON.stringify(args)}`);
  };
  has("--model", "opus");
  has("--permission-mode", "plan");
  has("--strict-mcp-config");
  has("--no-chrome");
  for (const tool of TOOLS) has(`--allowedTools=${tool}`);
  has("--disallowedTools=WebSearch");
  has(`--add-dir=${folder.spaced}`);
  has("--note", "two words é");
  check(args.includes("--resume") === resumed, `resume: ${JSON.stringify(args)}`);
  check(followed(folder, started), `plugins ${JSON.stringify(started.plugins)}`);
  const prompt = files["--append-system-prompt-file"];
  check(prompt?.content === PROMPT, `the prompt arrived as ${JSON.stringify(prompt)}`);
  check(files["--settings"]?.content === SETTINGS, `the settings arrived as ${JSON.stringify(files["--settings"])}`);
  const mcp = args.find((a) => a.startsWith("--mcp-config="));
  check(mcp && readFileSync(mcp.slice(13), "utf8") === '{"mcpServers":{}}', `mcp ${mcp}`);
}

const startAndResume = (shell) => async (dir) => {
  const folder = setUp(dir, shell, (folder) => [everything(folder)]);
  let one = await startWith(folder);
  const project = await addProject(one, folder.work, 0);
  const { tab, id, started } = await newClaudeTab(one, folder, project, "full");
  checkStart(folder, started, false);
  await holds(one, tab, "claudeSessionId", id);
  await say(one, tab, "kept");
  await quit(one);

  const count = starts(folder).length;
  one = await startWith(folder);
  await app.running(one, [tab]);
  const again = await nextStart(folder, tab, count);
  check(again.source === "resume" && again.id === id, JSON.stringify(again));
  checkStart(folder, again, true);
  check((await notices(one)).length === 0, JSON.stringify(await notices(one)));
  await quit(one);
};

async function changedProfile(dir) {
  const folder = setUp(dir, "cmd", (folder) => [everything(folder)]);
  let one = await startWith(folder);
  const project = await addProject(one, folder.work, 0);
  const first = await newClaudeTab(one, folder, project, "full");
  const old = first.started.files["--append-system-prompt-file"].path;
  const before = profileFiles(folder, "full");

  const { settings } = await app.ui(one);
  const save = (change) => {
    const next = structuredClone(settings);
    change(next.profiles.find((p) => p.id === "full"));
    return app.evaluate(one, `__dogear.backend.settingsSave(${JSON.stringify(next)}).then(() => "", (e) => String(e))`);
  };
  const refused = await save((p) => (p.claudeOptions.settings = "[]"));
  check(refused.includes("full") && refused.includes("Extra settings (JSON):"), `saved or said nothing: ${refused}`);
  check((await save((p) => (p.claudeOptions.appendSystemPrompt = "another prompt"))) === "", "not saved");

  // The page takes the saved settings only through its own form, so the backend is asked.
  const second = await newClaudeTab(one, folder, project, "full");
  const now = second.started.files["--append-system-prompt-file"];
  check(now.path !== old && now.content === "another prompt", JSON.stringify(now));
  check(readFileSync(old, "utf8") === PROMPT, "the file of the running session changed");
  await quit(one);

  writeFileSync(join(folder.state, "profiles", "full", "notes.txt"), "not ours");
  one = await startWith(folder);
  await until("the old file to be removed", () => !existsSync(old));
  check(existsSync(now.path) && existsSync(join(folder.state, "profiles", "full", "notes.txt")), "too much was removed");
  check(profileFiles(folder, "full").length === before.length + 1, profileFiles(folder, "full").join());
  await quit(one);
}

const unsupported = (shell) => async (dir) => {
  const folder = setUp(dir, shell, (folder) => [profile(folder, "full", { chrome: true })]);
  const one = await startWith(folder, { FAKE_CLAUDE_WITHOUT: "--chrome" });
  const project = await addProject(one, folder.work, 0);
  const snapshot = await app.command(one, "tabCreate", project.id, "full");
  const tab = snapshot.projects.find((p) => p.id === project.id).activeTabId;
  await app.running(one, [tab]);
  const said = await until("the notice", async () =>
    (await notices(one)).find((n) => n.code === "claude_not_started" && n.tabId === tab),
  );
  check(said.message.includes("Claude in Chrome: Claude Code 2.1.358 does not have --chrome."), said.message);
  await sleep(1000);
  check(starts(folder).length === 0, `Claude was started: ${JSON.stringify(starts(folder))}`);
  // The tab is a shell.
  await app.type(one, "echo still-here");
  await app.sees(one, /^still-here/m, 30_000);
  await quit(one);
};

const interfaceChoice = (version) => async (dir) => {
  const chosen = (folder, id, choice, env = {}) => {
    const made = profile(folder, id, { interface: choice });
    return { ...made, env: { ...made.env, ...env } };
  };
  const folder = setUp(dir, "cmd", (folder) => [
    chosen(folder, "full", "fullscreen"),
    chosen(folder, "classic", "classic"),
    chosen(folder, "typed", "fullscreen", { CLAUDE_CODE_NO_FLICKER: "0" }),
    profile(folder, "plain"),
  ]);
  const env = version ? { FAKE_CLAUDE_VERSION: version } : {};
  let one = await startWith(folder, env);
  const project = await addProject(one, folder.work, 0);
  const wanted = version
    ? { full: undefined, classic: undefined, typed: "0", plain: undefined }
    : { full: "1", classic: "0", typed: "0", plain: undefined };
  const tabs = [];
  for (const [id, flicker] of Object.entries(wanted)) {
    const made = await newClaudeTab(one, folder, project, id);
    check(made.started.flicker === flicker, `${id}: ${made.started.flicker}`);
    await holds(one, made.tab, "claudeSessionId", made.id);
    await say(one, made.tab, "kept");
    tabs.push({ ...made, flicker, profileId: id });
  }
  const shown = await app.evaluate(one, `__dogear.backend.profilePreview(${JSON.stringify(chosen(folder, "draft", "classic"))})`);
  check(JSON.stringify(shown.variables) === JSON.stringify(version ? [] : ["CLAUDE_CODE_NO_FLICKER=0"]), JSON.stringify(shown));
  check((await notices(one)).length === 0, JSON.stringify(await notices(one)));
  await quit(one);

  // Restored tabs start when their project is shown.
  const count = starts(folder).length;
  one = await startWith(folder, env);
  await app.running(one, tabs.map((t) => t.tab));
  for (const t of tabs) {
    const again = await nextStart(folder, t.tab, count);
    check(again.source === "resume" && again.flicker === t.flicker, `${t.profileId}: ${again.source} ${again.flicker}`);
  }
  await quit(one);
};

async function preview(dir) {
  const folder = setUp(dir, "cmd", (folder) => [everything(folder)]);
  const one = await startWith(folder);
  const draft = { ...everything(folder), id: "draft" };
  const found = await app.evaluate(one, `__dogear.backend.profilePreview(${JSON.stringify(draft)})`);
  check(found.start.includes("--model") && !found.start.includes("--resume"), found.start);
  check(found.resume.includes("<session id>") && found.problems.length === 0, JSON.stringify(found));
  check(found.files.map((f) => f.content).includes(PROMPT), JSON.stringify(found.files));
  check(profileFiles(folder, "draft").length === 0, "a preview wrote files");
  const known = await app.evaluate(one, `__dogear.backend.claudeCapabilities(${JSON.stringify(program(folder))})`);
  check(known.version === "2.1.358" && known.permissionModes.includes("plan"), JSON.stringify(known));
  check(known.options.includes("--append-system-prompt-file"), JSON.stringify(known.options));
  await quit(one);
}

async function brokenFile(dir) {
  const folder = setUp(dir, "cmd", (folder) => [
    { ...profile(folder, "claude"), claudeOptions: undefined, command: `"${program(folder)}"` },
  ]);
  const file = join(folder.state, "settings.json");
  const good = readFileSync(file, "utf8");
  let one = await startWith(folder);
  const project = await addProject(one, folder.work, 0);
  const { tab, id } = await newClaudeTab(one, folder, project);
  await say(one, tab, "kept");
  await quit(one);

  const count = starts(folder).length;
  writeFileSync(file, `${good},`);
  one = await startWith(folder);
  await app.running(one, [tab]);
  const said = await until("the notice", async () =>
    (await notices(one)).find((n) => n.code === "claude_not_started" && n.tabId === tab),
  );
  check(said.message.includes("could not be understood"), said.message);
  await sleep(1000);
  check(starts(folder).length === count, `Claude was started: ${JSON.stringify(starts(folder))}`);
  await holds(one, tab, "claudeSessionId", id);
  await quit(one);

  writeFileSync(file, good);
  one = await startWith(folder);
  await app.running(one, [tab]);
  const again = await nextStart(folder, tab, count);
  check(again.source === "resume" && again.id === id, JSON.stringify(again));
  await quit(one);
}

async function oldFile(dir) {
  const folder = claudeSetup(dir);
  const file = join(folder.state, "settings.json");
  const written = JSON.stringify({
    version: 3,
    shell: "cmd",
    // Else the first start saves that it looked at Windows Terminal.
    appearanceImported: true,
    profiles: [{ id: "shell", name: "Shell" }, { id: "claude", name: "Claude", kind: "claude", command: "claude" }],
  });
  writeFileSync(file, written);
  const one = await startWith(folder);
  await quit(one);
  check(readFileSync(file, "utf8") === written, "the file was rewritten");
}

export default [
  ["a profile with fields starts and resumes with all of them, through cmd", startAndResume("cmd")],
  ["a profile with fields starts and resumes with all of them, through pwsh", startAndResume("pwsh")],
  ["a profile with fields starts and resumes with all of them, through Windows PowerShell", startAndResume("powershell")],
  ["a changed profile leaves the files of a running session, and old ones go at start", changedProfile],
  ["an option the installed Claude Code lacks leaves a shell that says so, in cmd", unsupported("cmd")],
  ["an option the installed Claude Code lacks leaves a shell that says so, in pwsh", unsupported("pwsh")],
  ["a preview shows both lines and the files and writes nothing", preview],
  ["the interface of a profile is a variable of its tabs, and a typed one wins", interfaceChoice()],
  ["a Claude Code older than the interface choice starts without the variable", interfaceChoice("2.1.200")],
  ["a settings file that cannot be understood starts no Claude and keeps the session", brokenFile],
  ["a settings file without fields stays byte for byte", oldFile],
];

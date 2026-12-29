// Closing tabs that run the real Claude Code in fullscreen, soon after they started. Claude Code
// counts such a start as failed when it was killed, and after a few turns fullscreen off. Run by
// hand only, never part of `npm run e2e`.
//
// It needs no account and touches no configuration of yours: every run gets an empty Claude folder
// and user folder of its own, an environment built from nothing, a made-up API key and a local
// server that answers in place of the API. Nothing is sent anywhere and nothing is spent.
//
//   node scripts/e2e/real-claude-close.mjs --project=DIR --mode=app|tabs|forced|measure
//     [--claude=PATH to claude.exe] [--slow-hook=MS] [--ignores=PATH to close_probe.exe]
//
// --project=DIR  a scratch git repository outside your user folder.
// app      three tabs restored and the application closed within seconds: no start counts.
// tabs     the same with the tabs closed.
//          Both fail about once in twenty runs: sessions that leave together can overwrite each
//          other's change in Claude Code's own file, and one start is then counted after all.
// forced   the control: the application is killed, so the starts do count.
// measure  how long the exit takes with eight tabs, and with one program that ignores the close.
//          Needs DOGEAR_E2E_TREE_MB=6000.
// --slow-hook adds a SessionEnd hook of that length to the run's own settings.
// Needs the e2e build (`npm run app:e2e`).
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import * as app from "./lib/app.mjs";
import { refusedConfigFolder } from "./lib/config-folder.mjs";
import { savedState, tabOf, writeSettings } from "./lib/claude.mjs";
import { check, gone, run, sleep, tree, until, waitExit } from "./lib/harness.mjs";
import { addProject, folders } from "./suites/basic.mjs";

const options = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, "").split(/=(.*)/s, 2)));
const project = resolve(options.project ?? "");
check(options.project && existsSync(join(project, ".git")), "--project= must be a git repository");
check(!project.toLowerCase().startsWith(`${homedir().toLowerCase()}\\`), "--project= must be outside your user folder");
const claudeExe = options.claude ?? String(execFileSync("where.exe", ["claude.exe"])).split(/\r?\n/)[0];
const KEY = `sk-ant-api03-made-up-for-a-local-server-${"0".repeat(24)}`;

const server = createServer((request, response) => {
  let body = "";
  request.on("data", (data) => (body += data));
  request.on("end", () => {
    if (request.method !== "POST" || !/^\/v1\/messages(\?|$)/.test(request.url)) return response.writeHead(404).end("{}");
    const asked = JSON.parse(body || "{}");
    const message = { id: "msg_stub", type: "message", role: "assistant", model: asked.model ?? "x", content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } };
    if (!asked.stream) {
      response.writeHead(200, { "content-type": "application/json" });
      return response.end(JSON.stringify({ ...message, content: [{ type: "text", text: "ok" }], stop_reason: "end_turn" }));
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    for (const event of [
      { type: "message_start", message },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "stub answer" } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } },
      { type: "message_stop" },
    ]) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    response.end();
  });
});
server.on("connect", (_, socket) => socket.end("HTTP/1.1 403 Forbidden\r\n\r\n"));
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const stub = `http://127.0.0.1:${server.address().port}`;

// Nothing of the calling shell reaches the application: what follows is all it gets.
const system = process.env.SystemRoot ?? "C:\\Windows";
const programs = process.env.ProgramFiles ?? "C:\\Program Files";
const clean = {
  SystemRoot: system, windir: system, SystemDrive: system.slice(0, 2), ComSpec: `${system}\\System32\\cmd.exe`,
  PATHEXT: ".COM;.EXE;.BAT;.CMD", ProgramFiles: programs, ProgramData: process.env.ProgramData,
  PATH: [`${system}\\System32`, system, `${programs}\\PowerShell\\7`, `${programs}\\Git\\cmd`, dirname(claudeExe)].join(";"),
  NUMBER_OF_PROCESSORS: process.env.NUMBER_OF_PROCESSORS,
};
const keep = { TEMP: process.env.TEMP, TMP: process.env.TMP, DOGEAR_E2E_BACKGROUND: "1" };
for (const name of Object.keys(process.env)) delete process.env[name];
Object.assign(process.env, clean, keep);

function setup(dir) {
  const [state, cfg, home, roaming, local, tmp] = folders(dir, "state", "cfg", "home", "roaming", "local", "tmp");
  const refused = refusedConfigFolder(cfg, {});
  check(!refused, `the run's Claude folder: ${refused}`);
  Object.assign(process.env, { USERPROFILE: home, HOME: home, HOMEDRIVE: home.slice(0, 2), HOMEPATH: home.slice(2), APPDATA: roaming, LOCALAPPDATA: local });
  const trusted = { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true };
  writeFileSync(join(cfg, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, theme: "dark", numStartups: 5, customApiKeyResponses: { approved: [KEY.slice(-20)], rejected: [] }, projects: { [project.replaceAll("\\", "/")]: trusted } }));
  const settings = { tui: "fullscreen" };
  if (options["slow-hook"]) {
    const note = (word) => `Add-Content -LiteralPath '${join(dir, "hook.log")}' ${word}`;
    const command = `pwsh -NoProfile -Command "${note("started")}; Start-Sleep -Milliseconds ${Number(options["slow-hook"])}; ${note("finished")}"`;
    settings.hooks = { SessionEnd: [{ hooks: [{ type: "command", command }] }] };
  }
  writeFileSync(join(cfg, "settings.json"), JSON.stringify(settings));
  const mcp = join(dir, "mcp.json");
  writeFileSync(mcp, JSON.stringify({ mcpServers: {} }));
  // DogEar keeps inherited CLAUDE* away from its tabs, and adds those of the registry: the
  // profile says what Claude gets.
  const env = {
    CLAUDE_CONFIG_DIR: cfg, CLAUDE_CODE_TMPDIR: tmp, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_AUTOUPDATER: "1", DISABLE_TELEMETRY: "1", DISABLE_ERROR_REPORTING: "1",
    ANTHROPIC_API_KEY: KEY, ANTHROPIC_BASE_URL: stub, HTTP_PROXY: stub, HTTPS_PROXY: stub, NO_PROXY: "127.0.0.1,localhost",
  };
  const command = `"${claudeExe}" --mcp-config "${mcp}" --strict-mcp-config`;
  writeSettings(state, [{ id: "claude", name: "Claude", kind: "claude", command, env }]);
  return { state, cfg };
}

const start = ({ state, cfg }) => app.start(state, { args: ["--claude-dir", cfg] });

/** How often the SessionEnd hook of --slow-hook got to its start and to its end. */
function hookRuns(dir) {
  const log = join(dir, "hook.log");
  const lines = existsSync(log) ? readFileSync(log, "utf8").split(/\r?\n/) : [];
  const count = (word) => lines.filter((line) => line === word).length;
  return `SessionEnd hooks: ${count("started")} started, ${count("finished")} finished`;
}

/** What Claude Code noted about starts that did not finish. */
function marks({ cfg }) {
  const config = JSON.parse(readFileSync(join(cfg, ".claude.json"), "utf8"));
  return Object.fromEntries(Object.entries(config).filter(([name]) => /^fullscreen(Boot|AutoDisabled)/.test(name)));
}
const failed = (found) => found.fullscreenBootStrikes || found.fullscreenAutoDisabled;
const pending = (folder) => Object.keys(marks(folder).fullscreenBootPending ?? {}).length;

const fullscreen = async (one) => {
  await app.sees(one, /❯/, 30_000);
  check((await app.onTerminal(one, "return terminal.buffer.active.type")) === "alternate", "Claude is not in fullscreen");
};

/** Tabs with a conversation each, left long enough for their starts to count as healthy. */
async function conversations(folder, count) {
  const one = await start(folder);
  const added = await addProject(one, project, 0);
  const tabs = [];
  for (let i = 0; i < count; i++) {
    const snapshot = await app.command(one, "tabCreate", added.id, "claude");
    const tab = snapshot.projects.find((p) => p.id === added.id).activeTabId;
    await app.running(one, [tab]);
    await fullscreen(one);
    await sleep(500);
    await app.evaluate(one, "__dogear.focusTerminal()");
    await one.page.send("Input.insertText", { text: `message ${i}` });
    await sleep(700);
    await app.press(one, "Enter", "Enter", 13, { text: "\r" });
    await app.sees(one, /stub answer/, 30_000);
    await until("the conversation to be seen", async () => (await tabOf(one, tab)).hadConversation);
    tabs.push({ tab, id: (await tabOf(one, tab)).claudeSessionId });
  }
  await sleep(12_000);
  return { one, tabs, added };
}

async function exit(one) {
  const all = await tree(one.pid);
  await app.askToClose(one);
  await until("the question", async () => one.exitCode !== null || (await app.ui(one)).dialog?.type === "closeApp");
  const asked = Date.now();
  if (one.exitCode === null) await app.evaluate(one, "__dogear.confirmDialog(); 0").catch(() => {});
  await one.exited;
  const took = Date.now() - asked;
  check(one.exitCode === 0, `exit code ${one.exitCode}`);
  await gone(all);
  return took;
}

/** Starts again and waits until the three are in the window in which a kill counts. */
async function restoredYoung(folder, tabs) {
  const one = await start(folder);
  const started = Date.now();
  await app.running(one, [tabs.at(-1).tab]);
  await until("the three to be starting", () => pending(folder) === 3, 15_000, 100);
  await sleep(1500);
  return { one, age: () => Date.now() - started };
}

/** The judgement is made at the next start, and a healthy one takes a single strike back. */
async function judged(folder, tabs) {
  const one = await start(folder);
  for (const { tab, id } of tabs) {
    await app.command(one, "tabActivate", tab);
    await app.running(one, [tab]);
    await app.sees(one, /stub answer/, 30_000);
    check((await tabOf(one, tab)).claudeSessionId === id, "the tab holds another session");
  }
  return { one, found: marks(folder) };
}

async function quickly(dir, how) {
  const folder = setup(dir);
  const made = await conversations(folder, 3);
  await exit(made.one);
  check(!failed(marks(folder)), `marked before the test: ${JSON.stringify(marks(folder))}`);
  const { one, age } = await restoredYoung(folder, made.tabs);
  const young = age();
  let took;
  let hooks = "";
  const before = options["slow-hook"] ? hookRuns(dir) : "";
  if (how === "app") took = await exit(one);
  if (options["slow-hook"]) hooks = `; before the close ${before}, after it ${hookRuns(dir)}`;
  if (how === "forced") {
    const all = await tree(one.pid);
    one.child.kill();
    await waitExit(one);
    await gone(all);
  }
  if (how === "tabs") {
    await app.command(one, "tabsClose", made.tabs.map((t) => t.tab));
    await sleep(3000);
    // The next start is a new tab's.
    const snapshot = await app.command(one, "tabCreate", made.added.id, "claude");
    await app.running(one, [snapshot.projects[0].activeTabId]);
    await app.sees(one, /❯/, 30_000);
    const found = marks(folder);
    check(!failed(found), `counted: ${JSON.stringify(found)}`);
    await sleep(12_000);
    await exit(one);
    return `closed ${young} ms after the start; nothing counted`;
  }
  const kept = savedState(folder).projects.flatMap((p) => p.tabs);
  for (const { tab, id } of made.tabs) check(kept.find((t) => t.id === tab)?.claudeSessionId === id, "a session id was lost");
  if (how === "forced") {
    const next = await start(folder);
    await until("the judgement", () => failed(marks(folder)), 20_000);
    const found = JSON.stringify(marks(folder));
    await sleep(12_000);
    await exit(next);
    return `killed ${young} ms after the start; counted: ${found}`;
  }
  const after = await judged(folder, made.tabs);
  check(!failed(after.found), `counted: ${JSON.stringify(after.found)}`);
  await sleep(12_000);
  await exit(after.one);
  return `closed ${young} ms after the start, gone ${took} ms after the answer; nothing counted, ids kept${hooks}`;
}

async function measure(dir) {
  const folder = setup(dir);
  const made = await conversations(folder, 8);
  const eight = await exit(made.one);
  check(!failed(marks(folder)), `counted: ${JSON.stringify(marks(folder))}`);
  let note = `8 tabs: ${eight} ms`;
  if (options.ignores) {
    const one = await start(folder);
    const added = one && (await app.ui(one)).snapshot.projects[0];
    const [probe] = folders(dir, "probe");
    const snapshot = await app.command(one, "tabCreate", added.id, "shell");
    const shell = snapshot.projects[0].activeTabId;
    await app.running(one, [shell]);
    await app.sees(one, />/);
    await app.type(one, `"${resolve(options.ignores)}" "${probe}" stay`);
    await until("the program", () => existsSync(join(probe, "ready")));
    await sleep(12_000);
    note += `; 8 tabs and a program that ignores the close: ${await exit(one)} ms`;
    check(existsSync(join(probe, "closed")), "the program was not told");
  }
  check(!failed(marks(folder)), `counted: ${JSON.stringify(marks(folder))}`);
  return note;
}

const mode = options.mode;
check(["app", "tabs", "forced", "measure"].includes(mode), "--mode= app, tabs, forced or measure");
await run([[`real Claude, ${mode}${options["slow-hook"] ? `, SessionEnd hook of ${options["slow-hook"]} ms` : ""}`, mode === "measure" ? measure : (dir) => quickly(dir, mode)]]);

// Sessions of the real Claude Code moved to the background from two tabs, and DogEar started again.
// Then one moved with the left arrow is asked about at the next start, opened with `claude attach`,
// left at work by closing DogEar, and stopped and resumed. Each tab has to keep its own
// conversation, and what Claude Code writes about its background
// sessions, which is not documented, has to look as DogEar reads it. Run by hand only, after an
// update of Claude Code; never part of `npm run e2e`.
//
// It needs no account and touches no configuration of yours: it gets an empty Claude folder and
// user folder of its own, an environment built from nothing, a made-up API key and a local server
// that answers in place of the API. The background service it starts belongs to that Claude folder
// and is stopped at the end.
//
//   node scripts/e2e/real-claude-background.mjs --project=DIR [--claude=PATH to claude.exe]
//
// --case=moves or --case=attach runs one of the two; without it both run, one after the other.
// --project=DIR  a scratch git repository outside your user folder.
// Needs the e2e build (`npm run app:e2e`).
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import * as app from "./lib/app.mjs";
import { refusedConfigFolder } from "./lib/config-folder.mjs";
import { click, holds, notices, quit, savedState, tabOf, writeSettings } from "./lib/claude.mjs";
import { check, run, sleep, until, waitExit } from "./lib/harness.mjs";
import { addProject, folders } from "./suites/basic.mjs";

const options = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, "").split(/=(.*)/s, 2)));
const CASES = ["moves", "attach"];
// Each case in a run of its own: a run has four minutes, and both together need more.
if (!options.case) {
  const statuses = CASES.map((name) =>
    spawnSync(process.execPath, [process.argv[1], ...process.argv.slice(2), `--case=${name}`], { stdio: "inherit" }).status);
  process.exit(statuses.some((status) => status !== 0) ? 1 : 0);
}
check(CASES.includes(options.case), `--case= must be ${CASES.join(" or ")}`);
const project = resolve(options.project ?? "");
check(options.project && existsSync(join(project, ".git")), "--project= must be a git repository");
check(!project.toLowerCase().startsWith(`${homedir().toLowerCase()}\\`), "--project= must be outside your user folder");
const claudeExe = options.claude ?? String(execFileSync("where.exe", ["claude.exe"])).split(/\r?\n/)[0];
const KEY = `sk-ant-api03-made-up-for-a-local-server-${"0".repeat(24)}`;

const SLOW = "take-your-time";
/** Answered with a tool that asks for permission. */
const ASKS = "write-a-file";
/** What was typed last in each request, for a failed run. */
const requests = [];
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
    // An answer that does not come keeps the session at work. What was typed last decides: Claude
    // Code puts blocks and messages of its own, in angle brackets, after it.
    const typed = (asked.messages ?? [])
      .flatMap((message) => (message.role === "user" ? [message.content].flat() : []))
      .map((block) => (typeof block === "string" ? block : String(block.text ?? "")).trim())
      .filter((text) => text && !text.startsWith("<"));
    response.writeHead(200, { "content-type": "text/event-stream" });
    requests.push(typed.at(-1)?.slice(0, 40));
    if (typed.at(-1) === SLOW) return;
    const answered = [asked.messages?.at(-1)?.content].flat().some((block) => block?.type === "tool_result");
    if (typed.at(-1) === ASKS && asked.tools?.length && !answered) {
      const input = JSON.stringify({ file_path: join(project, "never-written.txt"), content: "x" });
      for (const event of [
        { type: "message_start", message },
        { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_stub", name: "Write", input: {} } },
        { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: input } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 2 } },
        { type: "message_stop" },
      ]) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      return response.end();
    }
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
  PATH: [`${system}\\System32`, system, `${system}\\System32\\Wbem`, `${programs}\\PowerShell\\7`, `${programs}\\Git\\cmd`, dirname(claudeExe)].join(";"),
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
  writeFileSync(join(cfg, "settings.json"), JSON.stringify({ tui: "default" }));
  const mcp = join(dir, "mcp.json");
  writeFileSync(mcp, JSON.stringify({ mcpServers: {} }));
  const env = {
    CLAUDE_CONFIG_DIR: cfg, CLAUDE_CODE_TMPDIR: tmp, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_AUTOUPDATER: "1", DISABLE_TELEMETRY: "1", DISABLE_ERROR_REPORTING: "1",
    ANTHROPIC_API_KEY: KEY, ANTHROPIC_BASE_URL: stub, HTTP_PROXY: stub, HTTPS_PROXY: stub, NO_PROXY: "127.0.0.1,localhost",
  };
  const command = `"${claudeExe}" --model haiku --permission-mode default --mcp-config "${mcp}" --strict-mcp-config`;
  writeSettings(state, [{ id: "claude", name: "Claude", kind: "claude", command, env }]);
  return { state, cfg, env };
}

let open;
const start = async ({ state, cfg }) => (open = await app.start(state, { args: ["--claude-dir", cfg] }));
/** Runs the program with the run's own configuration, and nothing else. */
const claude = ({ env }, ...args) =>
  spawnSync(claudeExe, args, { env: { ...process.env, ...env }, cwd: project, encoding: "utf8", timeout: 20_000, windowsHide: true });

const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const listed = (dir) => (existsSync(dir) ? readdirSync(dir) : []);
const jobs = ({ cfg }) =>
  listed(join(cfg, "jobs")).filter((name) => existsSync(join(cfg, "jobs", name, "state.json")));
const live = ({ cfg }) =>
  listed(join(cfg, "sessions")).filter((name) => name.endsWith(".json")).map((name) => read(join(cfg, "sessions", name)));

async function type(one, text) {
  await app.evaluate(one, "__dogear.focusTerminal()");
  await one.page.send("Input.insertText", { text });
  await sleep(700);
  await app.press(one, "Enter", "Enter", 13, { text: "\r" });
}

async function talk(one, tab, text) {
  await type(one, text);
  await app.sees(one, new RegExp(`${text}[\\s\\S]*stub answer`), 30_000);
  await until("the conversation to be seen", async () => (await tabOf(one, tab)).hadConversation);
}

async function show(one, tab) {
  await app.command(one, "tabActivate", tab);
  await app.running(one, [tab]);
}

async function newTab(one, added, text) {
  const snapshot = await app.command(one, "tabCreate", added.id, "claude");
  const tab = snapshot.projects.find((p) => p.id === added.id).activeTabId;
  await app.running(one, [tab]);
  await app.sees(one, /❯/, 30_000);
  await sleep(1500);
  await talk(one, tab, text);
  return { tab, id: (await tabOf(one, tab)).claudeSessionId };
}

/** Moves the session on screen and checks what Claude Code wrote about the copy. */
async function move(one, folder, { tab, id }, how) {
  const before = jobs(folder);
  await how();
  const job = await until("the job", () => jobs(folder).find((name) => !before.includes(name)), 20_000);
  const state = read(join(folder.cfg, "jobs", job, "state.json"));
  check(state.movedFromSessionId === id, `state.json does not name the session it was moved from: ${Object.keys(state)}`);
  await holds(one, tab, "claudeSessionId", state.sessionId);
  const running = live(folder).find((s) => s.sessionId === state.sessionId);
  check(running?.kind === "bg" && running.jobId === job && ["idle", "busy"].includes(running.status), `sessions: ${JSON.stringify(running && [running.kind, running.jobId === job, running.status])}`);
  return state.sessionId;
}

/** Shorter than the run's own limit, which would leave the case where it hangs: the service has
 * to be stopped before the folders are removed. */
const CASE_MS = 180_000;
async function within(work) {
  let timer;
  const late = new Promise((_, fail) => {
    timer = setTimeout(() => fail(new Error(`the case took over ${CASE_MS / 1000} s`)), CASE_MS);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Ends the run's own background service. While DogEar has a tab attached, it does not stop. */
async function endService(folder) {
  if (open?.exitCode === null) await quit(open).catch(() => open.child.kill());
  let said;
  await until("the background service to stop", () => {
    for (const job of jobs(folder)) claude(folder, "stop", job);
    said = claude(folder, "daemon", "stop");
    return !live(folder).some((s) => s.kind === "bg");
  }, 20_000).catch((error) => {
    const left = live(folder).filter((s) => s.kind === "bg").map((s) => s.pid);
    console.log(`  ${error.message}: ${said.stdout}${said.stderr} left: ${left.join(", ")}`);
  });
}

/** What each tab shows and what the hook recorded for it, the jobs and the transcripts. */
async function tell(folder) {
  const brief = (id) => id?.slice(0, 8) ?? null;
  const shown = async () => (await app.ui(open)).snapshot.projects.flatMap((p) => p.tabs).map((t) => [brief(t.id), brief(t.claudeSessionId)]);
  const line = async (what, make) => console.log(`  ${what}: ${await Promise.race([make(), sleep(3000)]).then(JSON.stringify, String)}`);
  await line("tabs", shown);
  await line("records", async () => listed(join(folder.state, "sessions")).filter((name) => name.endsWith(".json")).map((name) => {
    const { sessionId, previousSessionId, event, source, at } = read(join(folder.state, "sessions", name));
    return [brief(name), brief(sessionId), "before", brief(previousSessionId), event, source, new Date(at).toISOString()];
  }));
  await line("jobs", async () => jobs(folder).map((name) => {
    const { sessionId, movedFromSessionId, state, createdAt } = read(join(folder.cfg, "jobs", name, "state.json"));
    return [brief(sessionId), "from", brief(movedFromSessionId), state, createdAt];
  }));
  await line("running", async () => live(folder).map((s) => [brief(s.sessionId), s.kind, s.status]));
  const projects = join(folder.cfg, "projects");
  await line("transcripts", async () => listed(projects).flatMap((name) => listed(join(projects, name))).filter((name) => name.endsWith(".jsonl")).map(brief));
  await sleep(2000);
  await line(`tabs 2 s later, ${new Date().toISOString()}`, shown);
}

async function twoTabs(dir) {
  const folder = setup(dir);
  try {
    return await within(scenario(folder));
  } catch (error) {
    if (open?.exitCode === null) await tell(folder);
    throw error;
  } finally {
    await endService(folder);
  }
}

async function scenario(folder) {
  let one = await start(folder);
  const added = await addProject(one, project, 0);
  const a = await newTab(one, added, "first");
  const b = await newTab(one, added, "second");
  await sleep(1500);

  await show(one, a.tab);
  const movedA = await move(one, folder, a, () => type(one, "/bg"));
  await app.sees(one, /backgrounded/);
  await show(one, b.tab);
  // The service has the environment of the first tab by now.
  const movedB = await move(one, folder, b, async () => {
    await app.evaluate(one, "__dogear.focusTerminal()");
    await app.press(one, "ArrowLeft", "ArrowLeft", 37);
  });
  await app.sees(one, /describe a task/, 15_000);
  await app.press(one, "Escape", "Escape", 27);
  await app.sees(one, /second[\s\S]*stub answer/, 15_000);
  await sleep(1000);
  await talk(one, b.tab, "third");
  const ids = async () => [(await tabOf(one, a.tab)).claudeSessionId, (await tabOf(one, b.tab)).claudeSessionId];
  const same = (found, wanted, when) => check(found.join() === wanted.join(), `${when}: the tabs hold ${found}, not ${wanted}`);
  same(await ids(), [movedA, movedB], "after the moves");
  await quit(one);
  const saved = savedState(folder).projects.flatMap((p) => p.tabs);
  same([a, b].map(({ tab }) => saved.find((t) => t.id === tab).claudeSessionId), [movedA, movedB], "saved");

  // They still run: the tabs ask, start nothing, and keep them.
  one = await start(folder);
  for (const { tab } of [a, b]) {
    await show(one, tab);
    await asks(one, /runs as a background session/);
  }
  same(await ids(), [movedA, movedB], "while they run");
  await quit(one);

  for (const job of jobs(folder)) claude(folder, "stop", job);
  await until("the sessions to stop", () => !live(folder).some((s) => s.kind === "bg"), 15_000);
  one = await start(folder);
  await show(one, a.tab);
  await app.sees(one, /first[\s\S]*stub answer/, 30_000);
  await show(one, b.tab);
  await app.sees(one, /second[\s\S]*third[\s\S]*stub answer/, 30_000);
  // The copy of the first one had no turn, so its conversation is under the old id.
  same(await ids(), [a.id, movedB], "resumed");
  check((await notices(one)).length === 0, "unexpected notices");
  await sleep(3000);
  await quit(one);
  return String(claude(folder, "--version").stdout).trim();
}

const question = (one) =>
  app.evaluate(one, `document.querySelector(".question")?.textContent.replace(/\\s+/g, " ") ?? ""`);
const asks = (one, pattern) => until(`the question ${pattern}`, async () => pattern.test(await question(one)), 30_000);
const behind = async (one, tab) => (await app.ui(one)).behind[tab];

async function attachAndStop(dir) {
  const folder = setup(dir);
  try {
    await within(asked(folder));
  } catch (error) {
    // What was on screen and what Claude Code said of itself then.
    if (open?.exitCode === null) {
      const seen = await Promise.race([Promise.all([app.screen(open), app.ui(open)]), sleep(5000)]).catch(() => null);
      if (seen) console.log(seen[0].split("\n").filter((line) => line.trim()).slice(-15).join("\n"), JSON.stringify([seen[1].statuses, seen[1].behind]));
    }
    console.log(JSON.stringify(live(folder).map((s) => [s.kind, s.status])), JSON.stringify(requests.slice(-6)));
    throw error;
  } finally {
    await endService(folder);
  }
}

/** Where the case is, for a run that fails or hangs. */
const step = (what) => console.log(`  ${new Date().toISOString().slice(11, 19)} ${what}`);

async function asked(folder) {
  let one = await start(folder);
  const added = await addProject(one, project, 0);
  const a = await newTab(one, added, "first");
  await sleep(1500);
  const moved = await move(one, folder, a, async () => {
    await app.evaluate(one, "__dogear.focusTerminal()");
    await app.press(one, "ArrowLeft", "ArrowLeft", 37);
  });
  await app.sees(one, /describe a task/, 15_000);
  await app.press(one, "Escape", "Escape", 27);
  await app.sees(one, /first[\s\S]*stub answer/, 15_000);
  await sleep(1000);
  await talk(one, a.tab, "second");
  step("moved, closing");
  await quit(one);

  step("starting again");
  one = await start(folder);
  await show(one, a.tab);
  await asks(one, /is waiting for you now/);
  step("asked, opening");
  await click(one, "Open it");
  await app.sees(one, /second[\s\S]*stub answer/, 30_000);
  await until("the window on it", async () => (await behind(one, a.tab))?.attached, 20_000);
  await sleep(2000);
  const job = (await behind(one, a.tab)).job;
  step("attached, leaving it");
  // Twice goes to the agent view, which twice more leaves.
  const interrupt = async () => {
    for (let i = 0; i < 2; i++) {
      await app.press(one, "c", "KeyC", 67, { modifiers: 2 });
      await sleep(300);
    }
  };
  await interrupt();
  await app.sees(one, /describe a task/, 15_000);
  await sleep(1000);
  await interrupt();
  await until("the tab to be away", async () => (await behind(one, a.tab))?.attached === false, 15_000);
  await sleep(5000);
  check((await notices(one)).length === 0 && !(await question(one)), "leaving is taken for a failure");
  check(claude(folder, "attach", "0badc0de").status !== 0, "a failed attach ends with code 0");
  step("attaching by hand, then a permission prompt");
  await type(one, `claude.exe attach ${job}`);
  await until("the window on it", async () => (await behind(one, a.tab))?.attached, 30_000);
  await sleep(3000);
  await type(one, ASKS);
  await until("the prompt to be known", async () => (await behind(one, a.tab))?.activity === "asking", 30_000);
  await app.askToClose(one);
  const asking = await until("the question about closing", async () => (await app.ui(one)).dialog);
  check(asking.behind?.items[0]?.activity === "asking" && !asking.items.length, JSON.stringify(asking));
  await app.evaluate(one, "__dogear.cancelDialog()");
  await app.evaluate(one, "__dogear.focusTerminal()");
  await app.press(one, "Escape", "Escape", 27);
  await until("the prompt to go", async () => (await behind(one, a.tab))?.activity === "waiting", 30_000);
  step("sending what is never answered");
  await type(one, SLOW);
  await until("the tab to work", async () => (await app.ui(one)).statuses[a.tab]?.state === "working", 20_000);
  await until("the mark to say so", async () => (await behind(one, a.tab))?.activity === "working", 20_000).catch(async (error) => {
    const files = live(folder).map((s) => [s.kind, s.status, s.sessionId === moved]);
    throw new Error(`${error.message}; sessions: ${JSON.stringify(files)}; page: ${JSON.stringify([await behind(one, a.tab), (await app.ui(one)).statuses[a.tab]])}`);
  });
  step("at work, closing");
  await app.askToClose(one);
  const dialog = await until("the question about closing", async () => {
    check(one.exitCode === null, "DogEar closed without asking");
    return (await app.ui(one)).dialog;
  });
  check(dialog.behind?.items[0]?.activity === "working" && !dialog.items.length, JSON.stringify(dialog));
  await app.evaluate(one, "__dogear.confirmDialog(); 0").catch(() => {});
  check((await waitExit(one)) === 0, `exit code ${one.exitCode}`);
  check(live(folder).some((s) => s.kind === "bg" && s.sessionId === moved), "closing stopped the session");

  step("left at work, starting again");
  one = await start(folder);
  await show(one, a.tab);
  await asks(one, /is working now/);
  step("asked, stopping");
  await click(one, "Stop it and resume here");
  await until("the session to stop", () => !live(folder).some((s) => s.kind === "bg" && s.sessionId === moved), 20_000);
  await app.sees(one, /first[\s\S]*second[\s\S]*stub answer/, 40_000);
  await sleep(3000);
  step("resumed");
  await talk(one, a.tab, "third");
  check((await tabOf(one, a.tab)).claudeSessionId === moved, "another session was resumed");
  check((await notices(one)).length === 0, "unexpected notices");
  await quit(one);
}

await run([
  options.case === "moves"
    ? ["real Claude, two tabs moved to the background", twoTabs]
    : ["real Claude, a background session opened, left at work, then stopped and resumed", attachAndStop],
]);

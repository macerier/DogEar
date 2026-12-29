// Session restore checked against the real Claude Code. Run by hand only, never part of
// `npm run e2e`: it spends tokens (on the cheapest model) and uses the given Claude folder.
//
// It never runs on your own configuration. --claude-dir is refused when it is ~/.claude, the folder
// CLAUDE_CONFIG_DIR names in the calling shell, a folder inside either, or your home folder. Claude
// Code gets CLAUDE_CONFIG_DIR set to that folder, and everything the script starts gets an empty
// temporary user folder, so what runs without the variable finds nothing of yours either.
//
//   node scripts/e2e/real-claude.mjs --probe=DIR --claude-dir=DIR --command=CMD --points=1,2
//     [--launchers=CMD_A,CMD_B] (point 9)  [--list=DIR] (point 10, a project that is only listed)
//     [--logger=PLUGIN_DIR] [--log=FILE]  a logging hook given to Claude as a plugin, and its log
//
// What to prepare, all of it outside this repository (there are no defaults):
// --probe=DIR       a scratch project folder that the runs may use freely.
// --claude-dir=DIR  a configuration folder used for nothing else. Start Claude Code once with
//                   CLAUDE_CONFIG_DIR set to it, in the probe folder: sign in (or set
//                   ANTHROPIC_API_KEY in the shell that runs this; never pass a key as an argument)
//                   and accept the question about trusting the folder.
// --command=CMD     what starts Claude Code, for example `claude`. Neither it nor a launcher of
//                   --launchers may set CLAUDE_CONFIG_DIR or a user folder of its own.
// A logging hook for that project, at least for SessionStart and SessionEnd, defined in the
// project's .claude/settings.local.json. For each event it appends one JSON line to hook-log.jsonl
// in the probe folder: { stdin, DOGEAR_TAB_ID, entrypoint }, where stdin is the text the hook got
// on its input, DOGEAR_TAB_ID is that environment variable and entrypoint is
// CLAUDE_CODE_ENTRYPOINT. Instead of editing the settings, the hook may come from a plugin:
// --logger=PLUGIN_DIR with --log=FILE, the file it appends to.
// The application's own hook must not be in the project's settings: its tabs get it as a plugin
// on the command line, which is part of what is checked.
// Also needed: pwsh, and the e2e build (`npm run app:e2e`).
import { execFile, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as app from "./lib/app.mjs";
import { refusedConfigFolder } from "./lib/config-folder.mjs";
import { holds, notices, projectsFolder, quit as quitApp, tabOf, titleShown } from "./lib/claude.mjs";
import { alive, check, sleep, tree, until, waitExit, win } from "./lib/harness.mjs";

const options = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, "").split(/=(.*)/s, 2)));
for (const name of ["probe", "claude-dir", "command", "points"]) check(options[name], `--${name}= is required`);
const probe = resolve(options.probe);
const claudeDir = resolve(options["claude-dir"]);
// Before the calling shell's CLAUDE* variables are dropped below.
const refused = refusedConfigFolder(claudeDir);
check(!refused, `--claude-dir: ${refused}. Give a folder used for nothing else.`);
// No MCP servers: they are not what is checked and each session would start its own set.
const noMcp = join(mkdtempSync(join(tmpdir(), "dogear-mcp-")), "mcp.json");
writeFileSync(noMcp, JSON.stringify({ mcpServers: {} }));
const logger = options.logger ? ` --plugin-dir "${resolve(options.logger)}"` : "";
const command = `${options.command} --model haiku --mcp-config "${noMcp}" --strict-mcp-config${logger}`;
const PROMPT = "Reply with OK only.";

// The window stays off screen and does not take the focus.
process.env.DOGEAR_E2E_BACKGROUND = "1";

// A session this script may be run from must not leak into what it starts.
for (const name of Object.keys(process.env)) {
  if (/^(CLAUDE|ENABLE_CLAUDEAI|AI_AGENT)/i.test(name)) delete process.env[name];
}
// For what this script runs itself. DogEar keeps CLAUDE* away from its tabs, so the profiles name
// the folder too, and the empty user folder covers what DogEar asks Claude outside a tab.
process.env.CLAUDE_CONFIG_DIR = claudeDir;
const home = mkdtempSync(join(tmpdir(), "dogear-home-"));
Object.assign(process.env, {
  USERPROFILE: home, HOME: home, HOMEDRIVE: home.slice(0, 2), HOMEPATH: home.slice(2),
});

const note = (text) => console.log(`  ${text}`);
const started = new Set();
const remember = async (one) => {
  for (const p of await tree(one.pid)) started.add(`${p.pid}:${p.created}`);
};

// --- what the logging hook and the transcripts say ---------------------------------------------

const LOG = options.log ? resolve(options.log) : join(probe, "hook-log.jsonl");
function events() {
  if (!existsSync(LOG)) return [];
  return readFileSync(LOG, "utf8").split("\n").filter(Boolean).map((line) => {
    const entry = JSON.parse(line);
    const payload = JSON.parse(entry.stdin);
    return {
      tab: entry.DOGEAR_TAB_ID, entrypoint: entry.entrypoint, event: payload.hook_event_name,
      source: payload.source, reason: payload.reason, id: payload.session_id, transcript: payload.transcript_path,
    };
  });
}
const mark = () => events().length;
const since = (from, tab) => events().slice(from).filter((e) => !tab || e.tab === tab);
const sessionStart = (from, tab, source, timeout = 45_000) =>
  until(`SessionStart${source ? ` (${source})` : ""} in the hook log`, () =>
    since(from, tab).find((e) => e.event === "SessionStart" && (!source || e.source === source) && !e.entrypoint?.startsWith("sdk")), timeout);

const transcriptOf = (id) => join(projectsFolder(claudeDir, probe), `${id}.jsonl`);
const lines = (file) =>
  !existsSync(file) ? [] : readFileSync(file, "utf8").split("\n").filter(Boolean).flatMap((l) => {
    try { return [JSON.parse(l)]; } catch { return []; }
  });
const answers = (id) => lines(transcriptOf(id)).filter((l) => l.type === "assistant" && l.message?.model !== "<synthetic>");
const models = (id) => [...new Set(answers(id).map((l) => l.message.model))];
function cheapOnly(id) {
  const used = models(id);
  check(used.every((m) => /haiku/i.test(m)), `session ${id} was answered by ${used.join(", ")}`);
  return used.join(",");
}

// --- the application ---------------------------------------------------------------------------

async function setup(profiles, shell) {
  const state = mkdtempSync(join(tmpdir(), "dogear-real-"));
  const list = profiles.map(([id, run]) => ({ id, name: id[0].toUpperCase() + id.slice(1), kind: "claude", command: run, env: { CLAUDE_CONFIG_DIR: claudeDir } }));
  writeFileSync(join(state, "settings.json"), JSON.stringify({ version: 2, ...(shell && { shell }), profiles: [{ id: "shell", name: "Shell" }, ...list] }));
  return { state };
}

let current = null;
async function open(folder) {
  const launched = Date.now();
  current = await app.start(folder.state, { args: ["--claude-dir", claudeDir] });
  current.launched = launched;
  await remember(current);
  return current;
}

async function close(one, busy = true) {
  await remember(one);
  if (!busy) return quitApp(one);
  app.checkPage(one);
  await app.askToClose(one);
  await until("the confirmation", async () => (await app.ui(one)).dialog?.type === "closeApp", 10_000);
  await app.evaluate(one, "__dogear.confirmDialog(); 0").catch(() => {});
  check((await waitExit(one)) === 0, `exit code ${one.exitCode}`);
  await ended();
}

const ended = () => until("everything the application started to end", async () => (await alive([...started].map(split))).length === 0, 30_000, 500);
const split = (key) => ({ pid: key.split(":")[0], created: key.split(":")[1] });

async function projectIn(one, path = probe) {
  const snapshot = await app.command(one, "projectAdd", path);
  return snapshot.projects.find((p) => p.id === snapshot.activeProjectId);
}

const prompt = (one, timeout = 60_000) => app.sees(one, /❯/, timeout);

async function newTab(one, project, profile = "claude") {
  const from = mark();
  const snapshot = await app.command(one, "tabCreate", project.id, profile);
  const tab = snapshot.projects.find((p) => p.id === project.id).activeTabId;
  await app.running(one, [tab]);
  const start = await sessionStart(from, tab);
  await prompt(one);
  await sleep(2000);
  await holds(one, tab, "claudeSessionId", start.id);
  return { tab, id: start.id, start };
}

async function enter(one) {
  await app.press(one, "Enter", "Enter", 13, { text: "\r" });
}

/** Types into Claude's prompt; Enter goes apart, so that it is not taken as part of a paste. */
async function send(one, text) {
  await app.evaluate(one, "__dogear.focusTerminal(); new Promise((r) => setTimeout(r, 100))");
  await one.page.send("Input.insertText", { text });
  await sleep(700);
  await enter(one);
}

const idle = (one) => until("Claude to be idle", async () => !/esc to interrupt/i.test(await app.screen(one)), 90_000, 500);

async function say(one, id, text = PROMPT) {
  const before = answers(id).length;
  await send(one, text);
  await until(`an answer in the transcript of ${id}`, () => answers(id).length > before, 90_000);
  await sleep(1500);
  await idle(one);
  cheapOnly(id);
}

/** A slash command; `after` is what shows that it ran. */
async function slash(one, text) {
  await send(one, text);
  await sleep(1500);
}

const codes = async (one) => (await notices(one)).map((n) => n.code);
const only = async (one, ...allowed) => {
  const extra = (await codes(one)).filter((c) => ![...allowed].includes(c));
  check(extra.length === 0, `unexpected notices: ${extra.join(", ")}`);
};

/** Starts the application again and waits for the tab's Claude. */
async function reopen(folder, tab, source) {
  const from = mark();
  const one = await open(folder);
  await app.running(one, [tab]);
  const start = await sessionStart(from, tab, source);
  await prompt(one);
  await sleep(3000);
  await remember(one);
  return { one, start, from };
}

const commandLines = (one) =>
  new Promise((done, fail) =>
    tree(one.pid).then((list) => {
      const ids = list.filter((p) => p.name.toLowerCase() === "claude.exe").map((p) => p.pid).join(",");
      execFile("pwsh", ["-NoProfile", "-NonInteractive", "-Command",
        `ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process | Where-Object { @(${ids || 0}) -contains $_.ProcessId } | ForEach-Object CommandLine)`],
        (error, out) => (error ? fail(error) : done(JSON.parse(out))));
    }, fail));

// --- the points --------------------------------------------------------------------------------

const TITLE = `probe-title-${Date.now().toString(36)}`;

const points = {
  async 1() {
    const folder = await setup([["claude", command]]);
    let one = await open(folder);
    const project = await projectIn(one);
    const { tab, id, start } = await newTab(one, project);
    check(/Haiku/i.test(await app.screen(one)), "the banner does not name Haiku");
    note(`new tab: id ${id}, SessionStart source=${start.source}, entrypoint=${start.entrypoint}`);
    await say(one, id);
    note(`model: ${cheapOnly(id)}; notices: ${(await codes(one)).join(",") || "none"}`);
    await send(one, `/rename ${TITLE}`);
    const renamed = Date.now();
    await titleShown(one, TITLE);
    note(`title in the tab bar ${Date.now() - renamed} ms after Enter`);
    check(lines(transcriptOf(id)).some((l) => l.type === "custom-title" && l.customTitle === TITLE), "no custom-title in the transcript");
    await sleep(1500);
    await close(one);
    const from = mark();
    one = await open(folder);
    await titleShown(one, TITLE);
    note(`title shown ${Date.now() - one.launched} ms after the launch (before the hook ran: ${!since(from, tab).length})`);
    await app.running(one, [tab]);
    const again = await sessionStart(from, tab, "resume");
    check(again.id === id, `resumed ${again.id}, expected ${id}`);
    await app.sees(one, /Reply with OK only/, 45_000);
    check((await tabOf(one, tab)).claudeSessionId === id, "the tab holds another id");
    await only(one);
    note(`restart: same id, source=resume, earlier message on screen; end events: ${events().filter((e) => e.tab === tab && e.event === "SessionEnd").map((e) => e.reason).join(",")}`);
    await close(one);
  },

  async 2() {
    const folder = await setup([["claude", command]]);
    let one = await open(folder);
    const project = await projectIn(one);
    const { tab, id } = await newTab(one, project);
    await say(one, id);
    let from = mark();
    await slash(one, "/clear");
    const cleared = await sessionStart(from, tab, "clear");
    check(cleared.id !== id, "/clear kept the id");
    await holds(one, tab, "claudeSessionId", cleared.id);
    await sleep(3000);
    note(`/clear: SessionEnd reason=${since(from, tab).find((e) => e.event === "SessionEnd")?.reason}, new id ${cleared.id}; transcript exists: ${existsSync(transcriptOf(cleared.id))}, lines ${lines(transcriptOf(cleared.id)).map((l) => l.type).join("/")}`);
    await close(one);
    note(`after the close the transcript exists: ${existsSync(transcriptOf(cleared.id))}, types ${lines(transcriptOf(cleared.id)).map((l) => l.type).join("/") || "-"}`);
    const hadTranscript = existsSync(transcriptOf(cleared.id));
    let back = await reopen(folder, tab);
    one = back.one;
    await sleep(8000);
    note(`restart without a message: source=${back.start.source}, id ${back.start.id === cleared.id ? "the cleared one" : "new"}; notices: ${(await codes(one)).join(",")}; old message on screen: ${/Reply with OK only/.test(await app.screen(one))}`);
    await only(one);
    check(hadTranscript ? back.start.id === cleared.id : back.start.id !== id, "unexpected session");
    await holds(one, tab, "claudeSessionId", back.start.id);
    from = mark();
    await slash(one, "/clear");
    const second = await sessionStart(from, tab, "clear");
    await holds(one, tab, "claudeSessionId", second.id);
    await prompt(one);
    await say(one, second.id, "Reply with OK only. (after clear)");
    await close(one);
    back = await reopen(folder, tab, "resume");
    one = back.one;
    check(back.start.id === second.id, `resumed ${back.start.id}, expected ${second.id}`);
    await app.sees(one, /after clear/, 30_000);
    await only(one);
    note(`/clear, message, restart: resumed ${second.id}`);
    await close(one);
  },

  async 3() {
    const folder = await setup([["claude", command]]);
    let one = await open(folder);
    const project = await projectIn(one);
    const { tab, id } = await newTab(one, project);
    await say(one, id);
    await say(one, id);
    const from = mark();
    await slash(one, "/compact");
    const compacted = await sessionStart(from, tab, "compact", 90_000);
    await sleep(3000);
    await idle(one);
    note(`/compact: SessionStart source=compact, same id: ${compacted.id === id}; end events: ${since(from, tab).filter((e) => e.event === "SessionEnd").length}`);
    await holds(one, tab, "claudeSessionId", compacted.id);
    await close(one);
    const back = await reopen(folder, tab, "resume");
    check(back.start.id === compacted.id, `resumed ${back.start.id}`);
    await only(back.one);
    note(`restart: resumed ${back.start.id === id ? "the same id" : back.start.id}`);
    await close(back.one);
  },

  async 4() {
    const folder = await setup([["claude", command]], "cmd");
    let one = await open(folder);
    const project = await projectIn(one);
    const { tab, id } = await newTab(one, project);
    await say(one, id);
    const from = mark();
    await slash(one, "/exit");
    const end = await until("SessionEnd", () => since(from, tab).find((e) => e.event === "SessionEnd"), 30_000);
    await holds(one, tab, "claudeSessionId", null);
    await sleep(1500);
    await app.type(one, "echo here=%CD%");
    await app.sees(one, new RegExp(`here=${probe.replace(/[.\\^$*+?()[\]{}|]/g, "\\$&")}`, "i"));
    note(`/exit: SessionEnd reason=${end.reason}, id gone from the tab, shell usable in the project folder`);
    await only(one);
    await close(one, false);
    const next = mark();
    const back = await reopen(folder, tab);
    check(back.start.source === "startup" && back.start.id !== id, `${back.start.source} ${back.start.id}`);
    await only(back.one);
    note(`restart: source=startup, new id ${back.start.id}; starts: ${since(next, tab).filter((e) => e.event === "SessionStart").length}`);
    await close(back.one);
  },

  async 5() {
    const folder = await setup([["claude", command]]);
    let one = await open(folder);
    const project = await projectIn(one);
    const { tab, id } = await newTab(one, project);
    await say(one, id);
    await sleep(2000);
    const kill = async () => {
      await remember(one);
      const from = mark();
      one.child.kill("SIGKILL");
      await waitExit(one);
      await ended();
      await sleep(2000);
      return since(from, tab).map((e) => `${e.event}:${e.reason ?? e.source}`).join(",") || "none";
    };
    note(`hard kill while idle: everything below ended; hook events: ${await kill()}`);
    let back = await reopen(folder, tab, "resume");
    one = back.one;
    check(back.start.id === id, `resumed ${back.start.id}`);
    await app.sees(one, /Reply with OK only/, 30_000);
    await only(one);
    note("restart: resumed the same id, message on screen");
    await send(one, "Count from 1 to 400, one number per line.");
    await app.sees(one, /esc to interrupt/i, 30_000);
    await sleep(1500);
    const state = await app.screen(one);
    note(`hard kill mid-answer (working: ${/esc to interrupt/i.test(state)}); hook events: ${await kill()}`);
    back = await reopen(folder, tab, "resume");
    one = back.one;
    check(back.start.id === id, `resumed ${back.start.id}`);
    await app.sees(one, /Count from 1 to 400/, 30_000);
    await only(one);
    note("restart: resumed the same id, the interrupted prompt on screen");
    cheapOnly(id);
    await close(one);
  },

  async 6() {
    const folder = await setup([["claude", command]]);
    let one = await open(folder);
    const project = await projectIn(one);
    const { tab, id } = await newTab(one, project);
    await sleep(3000);
    note(`never sent a message: transcript exists: ${existsSync(transcriptOf(id))}`);
    await close(one);
    const back = await reopen(folder, tab);
    one = back.one;
    await sleep(8000);
    note(`restart: source=${back.start.source}, id ${back.start.id === id ? "same" : "new"}; notices: ${(await codes(one)).join(",")}`);
    check(back.start.source === "startup" && back.start.id !== id, "expected a fresh session");
    await only(one);
    await close(one);
  },

  async 7() {
    const folder = await setup([["claude", command]]);
    let one = await open(folder);
    const project = await projectIn(one);
    const { tab, id, start } = await newTab(one, project);
    note(`outer session entrypoint=${start.entrypoint}`);
    const record = () => JSON.parse(readFileSync(join(folder.state, "sessions", `${tab}.json`), "utf8"));
    const nested = async (how, run) => {
      const from = mark();
      await run();
      const inner = await until(`the nested SessionEnd (${how})`, () => since(from).find((e) => e.event === "SessionEnd" && e.id !== id), 120_000);
      await sleep(4000);
      await idle(one);
      const seen = since(from).filter((e) => e.id === inner.id);
      note(`${how}: nested id ${inner.id}, entrypoint=${inner.entrypoint}, tab variable inherited: ${seen.every((e) => e.tab === tab)}, events ${seen.map((e) => e.event).join("+")}`);
      check((await tabOf(one, tab)).claudeSessionId === id, "the tab's id changed");
      check(record().sessionId === id, `the record changed: ${JSON.stringify(record())}`);
    };
    await nested("! prefix", async () => {
      await app.press(one, "!", "Digit1", 49, { modifiers: 8, text: "!" });
      await sleep(500);
      await send(one, 'claude -p "Reply OK" --model haiku');
    });
    await nested("shell tool", async () => {
      await send(one, 'Use your shell tool to run exactly: claude -p "Reply OK" --model haiku');
      // Without auto mode Claude asks first.
      const from = mark();
      await until("the permission question or the nested run", async () => {
        if (/Do you want to proceed\?/.test(await app.screen(one))) {
          await enter(one);
          return true;
        }
        return since(from).some((e) => e.entrypoint?.startsWith("sdk"));
      }, 45_000);
    });
    await only(one);
    cheapOnly(id);
    await close(one);
    const back = await reopen(folder, tab, "resume");
    check(back.start.id === id, `resumed ${back.start.id}`);
    note("restart: resumed the outer id");
    await close(back.one);
  },

  async 8() {
    const folder = await setup([["claude", command]]);
    let one = await open(folder);
    const project = await projectIn(one);
    const a = await newTab(one, project);
    await say(one, a.id, "Reply with OK only. (first tab)");
    const b = await newTab(one, project);
    await say(one, b.id, "Reply with OK only. (second tab)");
    const from = mark();
    await slash(one, `/resume ${a.id}`);
    const resumed = await sessionStart(from, b.tab, "resume");
    check(resumed.id === a.id, `/resume gave ${resumed.id}`);
    await holds(one, b.tab, "claudeSessionId", a.id);
    const label = await until("the mark on the second tab", () =>
      app.evaluate(one, `[...document.querySelectorAll(".tab .twin")].map((t) => t.getAttribute("aria-label")).join("|")`), 10_000);
    const marked = await app.evaluate(one, `[...document.querySelectorAll(".tab")].map((t) => !!t.querySelector(".twin")).join(",")`);
    note(`/resume: the tab id followed; marks per tab ${marked}; "${label}"`);
    await sleep(2000);
    await close(one);
    const next = mark();
    one = await open(folder);
    await app.running(one, [a.tab, b.tab]);
    check((await sessionStart(next, a.tab, "resume")).id === a.id, "the first tab resumed another id");
    await until("the notice", async () => (await codes(one)).includes("session_elsewhere"), 30_000);
    await sleep(6000);
    await remember(one);
    check(!since(next, b.tab).length, "Claude was started in the second tab");
    check((await tabOf(one, b.tab)).claudeSessionId === null, "the second tab still holds an id");
    const said = (await notices(one)).find((n) => n.code === "session_elsewhere");
    note(`restart: first tab resumed, second is a shell, notice on the second tab: ${said.tabId === b.tab}: "${said.message}"`);
    await app.command(one, "tabActivate", b.tab);
    await app.sees(one, /PS .*>/, 30_000);
    await only(one, "session_elsewhere");
    await close(one);
  },

  async 9() {
    const launchers = options.launchers?.split(",") ?? [];
    check(launchers.length === 2, "--launchers=A,B is required");
    const folder = await setup(launchers.map((run, i) => [`p${i}`, `${run} --model haiku${logger}`]));
    let one = await open(folder);
    const project = await projectIn(one);
    const tabs = [];
    for (const i of [0, 1]) {
      const made = await newTab(one, project, `p${i}`);
      const screen = await app.screen(one);
      // Nothing is sent to a model that is not the cheap one.
      check(/Haiku/i.test(screen) && !/Fable|Opus/.test(screen), `${launchers[i]} ignores --model haiku`);
      await say(one, made.id, `Reply with OK only. (${launchers[i]})`);
      tabs.push(made);
    }
    const flags = async () =>
      (await commandLines(one)).map((line) => ({
        line,
        summary: ["--model fable", "--model opus", "--model haiku", "--strict-mcp-config", "--chrome", "--append-system-prompt", "--resume", "--settings", "--plugin-dir"].filter((f) => line.includes(f)).join(" "),
      }));
    // The plugin is the one in this run's state folder, next to whatever the launcher passes itself.
    const plugin = join(folder.state, "claude-plugin");
    for (const f of await flags()) note(`running: ${f.summary}; our --plugin-dir: ${f.line.includes(plugin)}`);
    await close(one);
    const from = mark();
    one = await open(folder);
    await app.running(one, tabs.map((t) => t.tab));
    for (const [i, t] of tabs.entries()) {
      const again = await sessionStart(from, t.tab, "resume");
      check(again.id === t.id, `${launchers[i]}: resumed ${again.id}, expected ${t.id}`);
    }
    await sleep(5000);
    await remember(one);
    const running = await flags();
    for (const [i, t] of tabs.entries()) {
      const own = running.find((f) => f.line.includes(t.id));
      check(own, `no claude.exe resumes ${t.id}`);
      note(`${launchers[i]} resumed ${t.id} with: ${own.summary}`);
      check((await tabOf(one, t.tab)).claudeSessionId === t.id && (await tabOf(one, t.tab)).profileId === `p${i}`, "wrong tab");
      cheapOnly(t.id);
    }
    await only(one);
    await close(one);
  },

  async 10() {
    const folder = await setup([["claude", command]]);
    let one = await open(folder);
    const project = await projectIn(one);
    const listed = await app.evaluate(one, `__dogear.backend.sessionsList(${JSON.stringify(project.id)})`);
    const dir = projectsFolder(claudeDir, probe);
    const expected = readdirSync(dir).filter((f) => f.endsWith(".jsonl")).flatMap((file) => {
      const all = lines(join(dir, file));
      const messages = all.filter((l) => ["user", "assistant"].includes(l.type) && !l.isSidechain);
      // What a command such as /clear leaves behind is no conversation.
      const echo = (l) => l.isMeta || /^<(command-name|command-message|local-command-)/.test(l.message?.content);
      if (messages.every((l) => l.type === "user" && echo(l)) || messages.every((l) => l.entrypoint?.startsWith("sdk"))) return [];
      const last = (key, type) => all.filter((l) => l.type === type && l[key]).at(-1)?.[key];
      const title = last("customTitle", "custom-title") ?? last("aiTitle", "ai-title") ?? last("agentName", "agent-name") ?? last("lastPrompt", "last-prompt");
      const date = all.map((l) => l.timestamp).filter(Boolean).sort().at(-1);
      return [{ id: file.slice(0, -6), title, date }];
    }).sort((a, b) => b.date.localeCompare(a.date));
    note(`listed ${listed.length}, from the transcripts ${expected.length} (files ${readdirSync(dir).filter((f) => f.endsWith(".jsonl")).length})`);
    const ids = (l) => l.map((s) => s.id).join();
    const missing = expected.filter((e) => !listed.some((s) => s.id === e.id)).map((e) => e.id);
    const extra = listed.filter((s) => !expected.some((e) => e.id === s.id)).map((s) => s.id);
    note(`only in the transcripts: ${missing.join(",") || "none"}; only in the list: ${extra.join(",") || "none"}; same order: ${ids(listed) === ids(expected)}`);
    const flat = (t) => t?.replace(/\s+/g, " ").trim().slice(0, 200);
    const pairs = listed.map((s) => [s, expected.find((e) => e.id === s.id)]).filter(([, e]) => e);
    const titles = pairs.filter(([s, e]) => e.title && flat(s.title) !== flat(e.title));
    const dates = pairs.filter(([s, e]) => Date.parse(s.lastActivity) !== Date.parse(e.date));
    note(`titles differing: ${titles.length} ${titles.slice(0, 4).map(([s, e]) => `[${s.id.slice(0, 8)} "${flat(s.title)?.slice(0, 40)}" / "${flat(e.title)?.slice(0, 40)}"]`).join(" ")}; dates differing: ${dates.length} ${dates.slice(0, 3).map(([s, e]) => `[${s.id.slice(0, 8)} ${s.lastActivity} / ${e.date}]`).join(" ")}`);

    await app.evaluate(one, `document.querySelector('section[aria-label="Past sessions"] h2 button').click()`);
    const row = `document.querySelector('section[aria-label="Past sessions"] li button')`;
    await until("the rows", () => app.evaluate(one, `!!${row}`));
    const from = mark();
    await app.evaluate(one, `${row}.click()`);
    const opened = await sessionStart(from, null, "resume");
    check(opened.id === listed[0].id, `the click resumed ${opened.id}, the first row is ${listed[0].id}`);
    await holds(one, opened.tab, "claudeSessionId", listed[0].id);
    await prompt(one);
    note("a click on the first row resumed it in a new tab");
    await sleep(2000);

    if (options.list) {
      const big = await projectIn(one, resolve(options.list));
      const before = mark();
      const times = [];
      let count = 0;
      for (let i = 0; i < 3; i++) {
        const [ms, n] = await app.evaluate(one, `(async () => { const t = performance.now(); const r = await __dogear.backend.sessionsList(${JSON.stringify(big.id)}); return [performance.now() - t, r.length]; })()`);
        times.push(Math.round(ms));
        count = n;
      }
      const source = projectsFolder(claudeDir, resolve(options.list));
      const files = readdirSync(source).filter((f) => f.endsWith(".jsonl"));
      note(`the largest project: ${files.length} transcripts, ${count} listed, list in ${times.join("/")} ms (first/second/third)`);
      check(!since(before).some((e) => e.event === "SessionStart"), "something was started there");
    }
    await close(one);
  },

  async 11() {
    const debug = mkdtempSync(join(tmpdir(), "dogear-debug-"));
    // Starting the application once writes its plugin, which these runs are given.
    const folder = await setup([["claude", command]]);
    await close(await open(folder), false);
    const plugin = join(folder.state, "claude-plugin");
    let bad = 0;
    const found = new Set();
    const hooks = new Set();
    for (let i = 0; i < 10; i++) {
      const file = join(debug, `${i}.log`);
      const run = spawnSync(options.command, ["-p", PROMPT, "--model", "haiku", "--debug-file", file, "--output-format", "stream-json", "--verbose", "--include-hook-events", "--plugin-dir", plugin],
        { cwd: probe, input: "", encoding: "utf8", timeout: 120_000 });
      const out = `${run.stdout}\n${run.stderr}\n${existsSync(file) ? readFileSync(file, "utf8") : ""}`;
      for (const line of out.split("\n")) {
        if (/EPIPE|hook[^"]{0,80}(error|fail)|(error|fail)[^"]{0,40}hook/i.test(line)) found.add(line.replace(/^\S+Z /, "").slice(0, 220));
      }
      for (const line of run.stdout.split("\n").filter((l) => l.includes('"hook_response"'))) {
        const hook = JSON.parse(line);
        hooks.add(`${hook.hook_event}:${hook.outcome}:${hook.exit_code}:stderr=${hook.stderr?.length ?? 0}`);
      }
      if (run.status !== 0 || run.stderr.trim()) {
        bad += 1;
        note(`run ${i}: status ${run.status}, stderr ${run.stderr.trim().slice(0, 300)}`);
      }
    }
    note(`10 runs, ${bad} with an error status or stderr; hook responses: ${[...hooks].join(" ")}`);
    note(`suspicious lines: ${found.size ? [...found].slice(0, 8).join("\n    ") : "none"}`);
    note(`debug logs in ${debug}`);
  },

  async 12() {
    const folder = await setup([["claude", command]]);
    const one = await open(folder);
    const project = await projectIn(one);
    for (let i = 0; i < 2; i++) await newTab(one, project);
    await sleep(15_000);
    const read = async () => {
      const list = await tree(one.pid);
      const rows = await new Promise((done, fail) =>
        execFile("pwsh", ["-NoProfile", "-NonInteractive", "-Command",
          `$ids = @(${list.map((p) => p.pid)}); ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_PerfRawData_PerfProc_Process | Where-Object { $ids -contains $_.IDProcess } | ForEach-Object { @{ pid = [int]$_.IDProcess; ws = [long]$_.WorkingSetPrivate; bytes = [long]$_.PrivateBytes; cpu = [long]$_.PercentProcessorTime; at = [long]$_.Timestamp_Sys100NS } })`],
          (error, out) => (error ? fail(error) : done(JSON.parse(out)))));
      return rows.map((r) => ({ ...r, name: list.find((p) => p.pid === r.pid).name.toLowerCase() }));
    };
    const kind = (r) => (["dogear.exe", "msedgewebview2.exe"].includes(r.name) ? "app" : r.name === "claude.exe" ? "claude" : "shells and console hosts");
    const first = await read();
    await sleep(120_000);
    const second = await read();
    const seconds = (second[0].at - first[0].at) / 1e7;
    for (const group of ["app", "claude", "shells and console hosts"]) {
      const now = second.filter((r) => kind(r) === group);
      const cpu = now.reduce((sum, r) => sum + r.cpu - (first.find((f) => f.pid === r.pid)?.cpu ?? r.cpu), 0) / 1e7;
      const sum = (key) => Math.round(now.reduce((s, r) => s + r[key], 0) / 1e6);
      note(`${group}: ${now.length} processes, CPU ${cpu.toFixed(2)} s in ${seconds.toFixed(0)} s (${((cpu / seconds) * 100).toFixed(2)}% of one core), private WS ${sum("ws")} MB, private bytes ${sum("bytes")} MB`);
    }
    await close(one);
  },
};

let failed = 0;
for (const point of options.points.split(",")) {
  const from = Date.now();
  console.log(`point ${point}`);
  try {
    await points[point]();
    console.log(`PASS ${point} (${((Date.now() - from) / 1000).toFixed(0)}s)`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL ${point}: ${String(error.message).slice(0, 600)}`);
    if (current && current.exitCode === null) {
      const screen = await app.screen(current).catch(() => "");
      console.log(screen.split("\n").filter((l) => l.trim()).slice(-25).join("\n"));
      note(`notices: ${JSON.stringify(await notices(current).catch(() => []))}`);
    }
  }
  // Only what this run started, by process id and creation time.
  if (current && current.exitCode === null) await remember(current).catch(() => {});
  if (started.size) {
    const left = await win("kill", 0, [...started].join(","));
    if (left.length) note(`stopped left-overs: ${left.map((p) => p.name).join(", ")}`);
  }
  current = null;
}
const remaining = started.size ? await win("alive", 0, [...started].join(",")) : [];
console.log(`left running: ${remaining.length}`);
process.exit(failed ? 1 : 0);

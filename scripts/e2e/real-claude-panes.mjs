// Split panes and secondary windows with the real Claude Code, classic and fullscreen. It prints
// what it sees and takes pictures of it; it judges little by itself. Run by hand only, never part
// of `npm run e2e`.
//
// It needs no account and touches no configuration of yours: every run gets an empty Claude folder
// and user folder of its own, an environment built from nothing, a made-up API key and a local
// server that answers in place of the API. At most two sessions run at once. Nothing writes the
// clipboard: copy on select is off for Claude, and nothing is dragged over a terminal.
//
//   node scripts/e2e/real-claude-panes.mjs --project=DIR --shots=DIR [--case=NAME]
//     [--claude=PATH to claude.exe]
//
// --project=DIR  a scratch git repository outside your user folder.
// --case=        baseline-classic, split-classic, split-full, mouse, move-classic, move-full, restart or bg.
// Needs the e2e build (`npm run app:e2e`).
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import * as app from "./lib/app.mjs";
import { refusedConfigFolder } from "./lib/config-folder.mjs";
import { click as press, quit, savedState, tabOf, writeSettings } from "./lib/claude.mjs";
import { check, run, sleep, until, waitExit, win } from "./lib/harness.mjs";
import {
  barTab, choose, chord, click, countResizes, drag, insert, layoutOf, middle, mouse, openMenu, paneOf,
} from "./lib/panes.mjs";
import { addProject, folders } from "./suites/basic.mjs";

const options = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, "").split(/=(.*)/s, 2)));
const project = resolve(options.project ?? "");
check(options.project && existsSync(join(project, ".git")), "--project= must be a git repository");
check(!project.toLowerCase().startsWith(`${homedir().toLowerCase()}\\`), "--project= must be outside your user folder");
const shots = resolve(options.shots ?? "");
check(options.shots, "--shots= must be a folder for the pictures");
mkdirSync(shots, { recursive: true });
const claudeExe = options.claude ?? String(execFileSync("where.exe", ["claude.exe"])).split(/\r?\n/)[0];
const KEY = `sk-ant-api03-made-up-for-a-local-server-${"0".repeat(24)}`;
const json = JSON.stringify;
const say = (...words) => console.log(`  ${new Date().toISOString().slice(14, 19)} ${words.join(" ")}`);

// ---- the stand-in for the service ----

const WORDS = "alpha beta gamma delta epsilon zeta eta theta iota kappa";
const numbered = (tag, i) => `${tag}-${String(i).padStart(3, "0")} ${WORDS}`;
/** What each request of a main loop had last: the session and what was typed. */
const requests = [];
const server = createServer((request, response) => {
  let body = "";
  request.on("data", (data) => (body += data));
  request.on("end", async () => {
    if (request.method !== "POST" || !/^\/v1\/messages(\?|$)/.test(request.url)) return response.writeHead(404).end("{}");
    const asked = JSON.parse(body || "{}");
    const message = { id: `msg_stub${requests.length}`, type: "message", role: "assistant", model: asked.model ?? "x", content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } };
    if (!asked.stream) {
      response.writeHead(200, { "content-type": "application/json" });
      return response.end(json({ ...message, content: [{ type: "text", text: "ok" }], stop_reason: "end_turn" }));
    }
    const typed = (asked.messages ?? [])
      .flatMap((m) => (m.role === "user" ? [m.content].flat() : []))
      .map((block) => (typeof block === "string" ? block : String(block.text ?? "")).trim())
      .filter((text) => text && !text.startsWith("<"))
      .at(-1) ?? "";
    const main = !!asked.tools?.length;
    if (main) requests.push({ session: /session_?(?:id)?[^0-9a-f]+([0-9a-f]{8})/.exec(asked.metadata?.user_id ?? "")?.[1], typed: typed.slice(0, 40) });
    const send = (event) => response.write(`event: ${event.type}\ndata: ${json(event)}\n\n`);
    const end = (reason) => {
      send({ type: "message_delta", delta: { stop_reason: reason }, usage: { output_tokens: 2 } });
      send({ type: "message_stop" });
      response.end();
    };
    response.writeHead(200, { "content-type": "text/event-stream" });
    send({ type: "message_start", message });
    // Claude Code puts messages of its own after a tool's result: look at all since what was typed.
    const messages = asked.messages ?? [];
    const since = messages.findLastIndex((m) => [m.content].flat().some((c) => (c?.text ?? c)?.trim?.() === typed));
    const answered = messages.slice(since + 1).some((m) => [m.content].flat().some((c) => c?.type === "tool_result"));
    if (main && /^tool( |$)/.test(typed) && !answered) {
      send({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: `toolu_stub${requests.length}`, name: "Read", input: {} } });
      send({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: json({ file_path: join(project, "notes.txt") }) } });
      send({ type: "content_block_stop", index: 0 });
      return end("tool_use");
    }
    const block = (index, words) => {
      send({ type: "content_block_start", index, content_block: { type: "text", text: "" } });
      send({ type: "content_block_delta", index, delta: { type: "text_delta", text: words } });
      send({ type: "content_block_stop", index });
    };
    const [, how, tag, count] = (main && /^(lines|slow) (\w+) (\d+)/.exec(typed)) || [];
    if (how === "slow") {
      // Claude Code draws a block of text when it ends: each line is a block of its own.
      for (let i = 1; i <= Number(count) && !response.destroyed; i++) {
        block(i - 1, numbered(tag, i));
        await sleep(350);
      }
    } else if (how) {
      block(0, Array.from({ length: Number(count) }, (_, i) => numbered(tag, i + 1)).join("\n"));
    } else {
      block(0, "stub answer");
    }
    end("end_turn");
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

function setup(dir, full) {
  const [state, cfg, home, roaming, local, tmp] = folders(dir, "state", "cfg", "home", "roaming", "local", "tmp");
  const refused = refusedConfigFolder(cfg, {});
  check(!refused, `the run's Claude folder: ${refused}`);
  Object.assign(process.env, { USERPROFILE: home, HOME: home, HOMEDRIVE: home.slice(0, 2), HOMEPATH: home.slice(2), APPDATA: roaming, LOCALAPPDATA: local });
  const trusted = { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true };
  writeFileSync(join(cfg, ".claude.json"), json({ hasCompletedOnboarding: true, theme: "dark", numStartups: 5, copyOnSelect: false, customApiKeyResponses: { approved: [KEY.slice(-20)], rejected: [] }, projects: { [project.replaceAll("\\", "/")]: trusted } }));
  // The setting and not the variable: a start under the variable is never counted as failed.
  writeFileSync(join(project, "notes.txt"), Array.from({ length: 40 }, (_, i) => `note line ${i + 1}`).join("\n"));
  writeFileSync(join(cfg, "settings.json"), json({ tui: full ? "fullscreen" : "default" }));
  const mcp = join(dir, "mcp.json");
  writeFileSync(mcp, json({ mcpServers: {} }));
  const env = {
    CLAUDE_CONFIG_DIR: cfg, CLAUDE_CODE_TMPDIR: tmp, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_AUTOUPDATER: "1", DISABLE_TELEMETRY: "1", DISABLE_ERROR_REPORTING: "1",
    ANTHROPIC_API_KEY: KEY, ANTHROPIC_BASE_URL: stub, HTTP_PROXY: stub, HTTPS_PROXY: stub, NO_PROXY: "127.0.0.1,localhost",
  };
  const command = `"${claudeExe}" --model haiku --permission-mode default --mcp-config "${mcp}" --strict-mcp-config`;
  writeSettings(state, [{ id: "claude", name: "Claude", kind: "claude", command, env }]);
  return { state, cfg, env, full };
}

let open;
const start = async ({ state, cfg }) => {
  open = await app.start(state, { args: ["--claude-dir", cfg] });
  await spy(open);
  return open;
};

// ---- what the page does ----

/** Keeps what is written to the programs and the sizes they are told. */
async function spy(one) {
  await countResizes(one);
  await app.evaluate(
    one,
    `(() => { window.__written = [];
      const real = __dogear.backend.ptyWrite;
      __dogear.backend.ptyWrite = (ref, data) => { __written.push([ref.tabId, new TextDecoder().decode(data)]); return real(ref, data); }; return 0; })()`,
  );
}

const written = (one) => app.evaluate(one, "__written.splice(0)");
/** What was sent to each tab since the last call, without the reports of focus. */
async function sent(one, names) {
  const by = {};
  for (const [tab, data] of await written(one)) {
    const rest = data.replace(/\x1b\[[IO]/g, "");
    if (rest) by[names[tab] ?? "?"] = (by[names[tab] ?? "?"] ?? "") + rest;
  }
  return by;
}

const sizesTold = async (one, names) => {
  const [tabs, sizes] = await app.evaluate(one, "[__resized.splice(0), __sizes.splice(0)]");
  const by = {};
  tabs.forEach((tab, i) => (by[names[tab] ?? "?"] ??= []).push(sizes[i]));
  return by;
};

const terminal = (where, tab, body) =>
  app.evaluate(where, `(() => { const e = document.querySelector('.terminal[data-tab="${tab}"]'); if (!e) return null; const terminal = e.__terminal; ${body} })()`);

/** Counts what a terminal is given: bytes, screens and scrollbacks erased, frames. */
const watch = (where, tab) =>
  terminal(where, tab, `
    if (terminal.__count) return 0;
    const count = (terminal.__count = { bytes: 0, erase2: 0, erase3: 0, frames: 0 });
    const real = terminal.write.bind(terminal);
    terminal.write = (data, done) => {
      const text = typeof data === "string" ? data : new TextDecoder("latin1").decode(data);
      count.bytes += text.length;
      count.erase2 += text.split("\\x1b[2J").length - 1;
      count.erase3 += text.split("\\x1b[3J").length - 1;
      count.frames += text.split("\\x1b[?2026h").length - 1;
      return real(data, done);
    };
    return 0;`);
const counted = (where, tab) => terminal(where, tab, "const c = { ...terminal.__count }; for (const k in terminal.__count) terminal.__count[k] = 0; return c;");

/** The rows on screen. */
const view = (where, tab) =>
  terminal(where, tab, `const b = terminal.buffer.active; return Array.from({ length: terminal.rows }, (_, i) => b.getLine(b.viewportY + i)?.translateToString(true) ?? "");`);
/** Every row, scrollback included. */
const rows = (where, tab) =>
  terminal(where, tab, `const b = terminal.buffer.active; return Array.from({ length: b.length }, (_, i) => b.getLine(i).translateToString(true));`);
const shows = (where, tab, pattern, timeout = 30_000) =>
  until(`${pattern} in that terminal`, async () => pattern.test((await rows(where, tab))?.join("\n") ?? ""), timeout);
const info = (where, tab) =>
  terminal(where, tab, "return { size: terminal.cols + 'x' + terminal.rows, buffer: terminal.buffer.active.type, mouse: terminal.modes.mouseTrackingMode, up: terminal.buffer.active.baseY - terminal.buffer.active.viewportY };");

/** Numbered lines of a tag in the whole buffer: how many rows, distinct and repeated. */
async function marks(where, tab, tag) {
  const found = (await rows(where, tab)).flatMap((l) => l.match(new RegExp(`${tag}-\\d{3}`, "g")) ?? []);
  const distinct = new Set(found).size;
  return { distinct, repeated: found.length - distinct };
}

async function picture(where, name) {
  await sleep(400);
  const { data } = await where.page.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(shots, `${name}.png`), Buffer.from(data, "base64"));
}

/** The middle of the first cell of a match on screen, or `shift` cells to its right. */
async function cell(where, tab, pattern, shift = 0) {
  const lines = await until(`${pattern} on screen`, async () => {
    const now = await view(where, tab);
    return now.some((l) => pattern.test(l)) && now;
  }, 10_000);
  const row = lines.findLastIndex((l) => pattern.test(l));
  const column = lines[row].search(pattern) + shift;
  const { screen, cols, rows: height } = (await layoutOf(where)).terminals[tab];
  return { x: screen.x + ((column + 0.5) * screen.width) / cols, y: screen.y + ((row + 0.5) * screen.height) / height };
}

const wheel = async (where, point, deltaY, times = 3) => {
  for (let i = 0; i < times; i++) {
    await where.page.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: point.x, y: point.y, deltaX: 0, deltaY });
    await sleep(120);
  }
  await sleep(700);
};

/** A paste as it arrives, without the clipboard and without moving the focus first. */
const paste = (where, text) =>
  app.evaluate(
    where,
    `(() => { const data = new DataTransfer(); data.setData("text/plain", ${json(text)});
      document.activeElement.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true })); return 0; })()`,
  );

const activeTab = async (one) => {
  const { snapshot } = await app.ui(one);
  return snapshot.projects.find((p) => p.id === snapshot.activeProjectId).activeTabId;
};

async function line(where, tab, text) {
  await insert(where, text);
  await sleep(700);
  await chord(where, "Enter");
}

async function talk(one, tab, text, wait = /stub answer/) {
  await line(one, tab, text);
  await shows(one, tab, wait);
  await until("the conversation to be seen", async () => (await tabOf(one, tab)).hadConversation);
  await sleep(800);
}

async function newTab(one, added, profile) {
  const snapshot = await app.command(one, "tabCreate", added.id, profile);
  const tab = snapshot.projects.find((p) => p.id === added.id).activeTabId;
  await app.running(one, [tab]);
  await shows(one, tab, profile === "claude" ? /❯/ : />/);
  await watch(one, tab);
  if (profile === "claude") await sleep(1500);
  return tab;
}

const idOf = async (one, tab) => (await tabOf(one, tab)).claudeSessionId;

/** A click in a pane that leaves the pointer nowhere a program cares about: its last row. */
async function focus(where, tab) {
  const box = await paneOf(where, tab);
  await click(where, { x: box.x + box.width - 14, y: box.y + box.height - 6 });
  await until("the pane to have the keyboard", async () => (await layoutOf(where)).keyboard === tab);
}

// ---- cases 1, 2, 5: two sessions in two panes ----

async function split(dir, full) {
  const folder = setup(dir, full);
  const tag = full ? "full" : "classic";
  let one = await start(folder);
  const added = await addProject(one, project, 0);
  const a = await newTab(one, added, "claude");
  await talk(one, a, "lines A 45", /A-045/);
  const b = await newTab(one, added, "claude");
  await talk(one, b, "lines B 45", /B-045/);
  const names = { [a]: "A", [b]: "B" };
  say("one pane", json(await info(one, a)), json(await info(one, b)));
  await sent(one, names);
  await sizesTold(one, names);
  await counted(one, a);
  await counted(one, b);

  const state = async (what) => {
    await sleep(2500);
    say(what);
    say("   told", json(await sizesTold(one, names)));
    for (const [tab, t] of [[a, "A"], [b, "B"]]) {
      const seen = await info(one, tab);
      say(`   ${t} ${json(seen)} drawn ${json(await counted(one, tab))} lines ${json(await marks(one, tab, t))}`);
    }
  };
  await chord(one, "Ctrl+Shift+E");
  await until("two panes", async () => Object.keys((await layoutOf(one)).headers).length === 2);
  await state("after the split");
  await picture(one, `${tag}-1-split`);

  const separator = async () => middle((await layoutOf(one)).separators[0]);
  const slow = async (dx) => {
    const from = await separator();
    await mouse(one, "mouseMoved", from);
    await mouse(one, "mousePressed", from, { buttons: 1 });
    for (let i = 1; i <= 30; i++) {
      await mouse(one, "mouseMoved", { x: from.x + (dx * i) / 30, y: from.y }, { buttons: 1 });
      await sleep(50);
    }
    await mouse(one, "mouseReleased", { x: from.x + dx, y: from.y });
  };
  await slow(150);
  await state("separator dragged 150 px slowly");
  const from = await separator();
  await drag(one, from, { x: from.x - 150, y: from.y });
  await state("separator dragged back, fast");
  await picture(one, `${tag}-1-dragged`);

  const window = async () => (await win("windows", one.pid)).find((w) => w.hwnd === one.window.hwnd);
  const { width, height } = await window();
  await win("sizes", one.window.hwnd, `${width + 150}x${height}`);
  await state("window 150 px wider, once");
  await win("sizes", one.window.hwnd, `${width}x${height}`);
  await state("window back, once");
  for (const [tab, t] of [[a, "A"], [b, "B"]]) writeFileSync(join(shots, `${tag}-1-buffer-${t}.txt`), (await rows(one, tab)).join("\n"));

  // Case 2.
  const promptOf = async (tab) => (await view(one, tab)).filter((l) => l.trim()).slice(-7).join(" | ");
  await focus(one, b);
  await sleep(500);
  await sent(one, names);
  await insert(one, "bee");
  await chord(one, "Shift+Enter");
  await insert(one, "two");
  await sleep(1000);
  say("typed with Shift+Enter in B:", json(await sent(one, names)), "prompt B:", await promptOf(b));
  await chord(one, "Up");
  await sleep(300);
  await insert(one, "X");
  await sleep(1000);
  say("Up then X:", json(await sent(one, names)), "prompt B:", await promptOf(b));
  await picture(one, `${tag}-2-typed`);
  await chord(one, "Escape");
  await sleep(500);
  say("Escape once, B:", await promptOf(b), "|| A:", await promptOf(a));
  await chord(one, "Escape");
  await sleep(1000);
  say("Escape twice:", json(await sent(one, names)), "prompt B:", await promptOf(b));
  // Right after a click, and right after Ctrl+Alt+arrow, with no wait.
  const boxA = await paneOf(one, a);
  await click(one, { x: boxA.x + boxA.width - 14, y: boxA.y + boxA.height - 6 });
  await paste(one, "pasted-one\npasted-two");
  await sleep(1200);
  say("paste right after a click in A:", json(await sent(one, names)), "prompt A:", await promptOf(a));
  await chord(one, "Ctrl+Alt+Left");
  await paste(one, "pasted-left");
  await insert(one, "+typed-left");
  await sleep(1200);
  say("paste and type right after Ctrl+Alt+Left:", json(await sent(one, names)), "active", names[await activeTab(one)]);
  await chord(one, "Ctrl+Alt+Right");
  await insert(one, "+typed-right");
  await sleep(1200);
  say("after Ctrl+Alt+Right:", json(await sent(one, names)), "active", names[await activeTab(one)]);
  const before = [await view(one, a), await view(one, b)];
  for (const way of ["Left", "Right", "Up", "Down", "Right", "Left", "Left"]) await chord(one, `Ctrl+Alt+${way}`);
  await sleep(1500);
  const after = [await view(one, a), await view(one, b)];
  say("seven Ctrl+Alt+arrows, sent:", json(await sent(one, names)), "screens unchanged:", json(before) === json(after));
  after.forEach((screen, i) => screen.forEach((row, y) => row !== before[i][y] && say(`   changed ${"AB"[i]} row ${y}: "${before[i][y].trim().slice(0, 60)}" -> "${row.trim().slice(0, 60)}"`)));
  say("prompt A:", await promptOf(a), "|| prompt B:", await promptOf(b));
  await picture(one, `${tag}-2-after`);
  for (const tab of [a, b]) {
    await focus(one, tab);
    await chord(one, "Escape");
    await sleep(200);
    await chord(one, "Escape");
    await sleep(500);
  }

  // Case 5.
  await sent(one, names);
  await sizesTold(one, names);
  await counted(one, a);
  await counted(one, b);
  await focus(one, a);
  await chord(one, "Ctrl+Shift+X");
  await state("A maximised");
  await picture(one, `${tag}-5-maximised`);
  await chord(one, "Ctrl+Shift+X");
  await state("panes restored");
  // B gives its pane to a shell, which is split down: the hidden B then takes half its height.
  await focus(one, b);
  const shell = await newTab(one, added, "shell");
  names[shell] = "S";
  say("a shell took the pane of B; B hidden:", String(!(await layoutOf(one)).terminals[b]));
  await focus(one, shell);
  await sizesTold(one, names);
  await counted(one, a);
  await counted(one, b);
  await chord(one, "Ctrl+Shift+O");
  await until("three panes", async () => Object.keys((await layoutOf(one)).headers).length === 3);
  await state("hidden B shown below the shell");
  say("   B pane", json((await layoutOf(one)).terminals[b] && { cols: (await layoutOf(one)).terminals[b].cols, rows: (await layoutOf(one)).terminals[b].rows }));
  await picture(one, `${tag}-5-hidden-shown`);
  await quit(one);
  say("marks of failed starts", json(boot(folder)), "requests", json(requests.map((r) => r.typed)));
}

/** What Claude Code noted about starts that did not finish. */
function boot({ cfg }) {
  const config = JSON.parse(readFileSync(join(cfg, ".claude.json"), "utf8"));
  return Object.fromEntries(Object.entries(config).filter(([name]) => /^fullscreen(Boot|AutoDisabled)/.test(name)));
}

// ---- the same with one pane, to compare: the window itself narrower and back ----

async function baseline(dir, full) {
  const folder = setup(dir, full);
  const tag = full ? "full" : "classic";
  const one = await start(folder);
  const added = await addProject(one, project, 0);
  const a = await newTab(one, added, "claude");
  await talk(one, a, "lines A 45", /A-045/);
  const b = await newTab(one, added, "claude");
  await talk(one, b, "lines B 45", /B-045/);
  const names = { [a]: "A", [b]: "B" };
  await sizesTold(one, names);
  await counted(one, a);
  await counted(one, b);
  const { width, height } = (await win("windows", one.pid)).find((w) => w.hwnd === one.window.hwnd);
  const state = async (what, tab) => {
    await sleep(2500);
    const t = names[tab];
    say(what, "told", json(await sizesTold(one, names)));
    say(`   ${t} ${json(await info(one, tab))} drawn ${json(await counted(one, tab))} lines ${json(await marks(one, tab, t))}`);
    await picture(one, `${tag}-0-${what.replaceAll(" ", "-")}`);
  };
  const show = async (tab) => {
    await app.command(one, "tabActivate", tab);
    await until("it on screen", async () => (await layoutOf(one)).terminals[tab]);
  };
  await win("sizes", one.window.hwnd, `${width - 480}x${height}`);
  await state("narrower, B shown", b);
  await show(a);
  await state("A shown after it", a);
  await win("sizes", one.window.hwnd, `${width}x${height}`);
  await state("wide again, A shown", a);
  await show(b);
  await state("B shown after it", b);
  await quit(one);
  say("marks of failed starts", json(boot(folder)));
}

// ---- case 3: the mouse in fullscreen ----

async function moveOut(one, tab, from = one) {
  await openMenu(from, barTab(tab));
  await choose(from, "Move to new window");
  const { id } = await until("the window in the state", async () =>
    (await app.ui(one)).snapshot.windows.find((w) => w.tabs.length === 1 && w.tabs[0] === tab));
  const there = await app.windowOf(one, id);
  await until("the tab in the window", async () => (await layoutOf(there)).terminals[tab]);
  return there;
}

async function moveBack(one, there, tab) {
  await openMenu(there, barTab(tab));
  await choose(there, "Move to main window");
  await until("the tab in the main window", async () => (await layoutOf(one)).terminals[tab]);
}

/** The line of a tool result, collapsed or not. */
const COLLAPSED = /Read \d+|Read\(|notes\.txt/;
const toolLines = async (where, tab) => json((await view(where, tab)).filter((l) => /Read|notes|expand/.test(l)).map((l) => l.trim()));

/** Clicks on a collapsed result, the wheel and a click in the prompt, in the pane of `tab`, while
 * `other` has the focus. */
async function mouseIn(one, where, tab, other, names, name) {
  const otherFocus = async () => {
    if (!other) return;
    await focus(where, other);
    await sleep(1200);
  };
  await otherFocus();
  await sent(one, names);
  const target = async () => cell(where, tab, COLLAPSED, 6);
  const closed = await toolLines(where, tab);
  await click(where, await target());
  await sleep(1500);
  say(`${name}: click on the result: ${closed} -> ${await toolLines(where, tab)}, keyboard on ${names[(await layoutOf(where)).keyboard]}, sent`, json(await sent(one, names)));
  await picture(where, `${name}-3-clicked`);
  const top = async (t) => (await view(where, t)).find((l) => l.trim()) ?? "";
  await otherFocus();
  const was = [await top(tab), other && (await view(where, other))];
  await wheel(where, middle(await paneOf(where, tab)), -240);
  say(`${name}: wheel up: top "${was[0].trim().slice(0, 30)}" -> "${(await top(tab)).trim().slice(0, 30)}", other unchanged ${!other || json(was[1]) === json(await view(where, other))}, keyboard on ${names[(await layoutOf(where)).keyboard]}, sent`, json(await sent(one, names)).slice(0, 160));
  await picture(where, `${name}-3-wheeled`);
  await wheel(where, middle(await paneOf(where, tab)), 240, 12);
  await focus(where, tab);
  await insert(where, "hello world");
  await sleep(1000);
  await otherFocus();
  await sent(one, names);
  await click(where, await cell(where, tab, /hello world/, 6));
  await sleep(1500);
  await insert(where, "X");
  await sleep(1000);
  const prompt = (await view(where, tab)).find((l) => l.includes("hello"));
  say(`${name}: click before "world", then X: "${prompt?.trim()}", sent`, json(await sent(one, names)));
  await picture(where, `${name}-3-prompt`);
  await chord(where, "Escape");
  await sleep(200);
  await chord(where, "Escape");
  await sleep(800);
}

async function mouseCase(dir) {
  const folder = setup(dir, true);
  const one = await start(folder);
  const added = await addProject(one, project, 0);
  const a = await newTab(one, added, "claude");
  await talk(one, a, "lines A 30", /A-030/);
  await talk(one, a, "tool one", /stub answer/);
  const b = await newTab(one, added, "claude");
  await talk(one, b, "lines B 30", /B-030/);
  await talk(one, b, "tool two", /stub answer/);
  const names = { [a]: "A", [b]: "B" };
  say("sessions", json(await info(one, a)), json(await info(one, b)));
  say("collapsed B:", json((await view(one, b)).filter((l) => l.trim()).slice(-14)));
  await mouseIn(one, one, b, null, names, "one-pane");
  await chord(one, "Ctrl+Shift+E");
  await until("two panes", async () => Object.keys((await layoutOf(one)).headers).length === 2);
  await sleep(2500);
  await mouseIn(one, one, a, b, names, "split");

  const there = await moveOut(one, a);
  await watch(there, a);
  await sleep(2000);
  await keyboardOn(there, a).catch(() => say("! the new window does not have the keyboard"));
  await chord(there, "Ctrl+Shift+E");
  await until("two panes in the window", async () => Object.keys((await layoutOf(there)).headers).length === 2);
  const shell = Object.keys((await layoutOf(there)).terminals).find((t) => t !== a);
  names[shell] = "S";
  await app.running(one, [shell]);
  await sleep(2500);
  await mouseIn(one, there, a, shell, names, "window");
  await quit(one);
  say("marks of failed starts", json(boot(folder)));
}

const keyboardOn = (where, tab) => until("the keyboard on the tab", async () => (await layoutOf(where)).keyboard === tab, 5000);

// ---- case 4: to a window and back while it answers ----

const statusOf = async (one, tab) => (await app.ui(one)).statuses[tab]?.state;

async function move(dir, full) {
  const folder = setup(dir, full);
  const tag = full ? "full" : "classic";
  const one = await start(folder);
  const added = await addProject(one, project, 0);
  const a = await newTab(one, added, "claude");
  await talk(one, a, "lines A 20", /A-020/);
  const b = await newTab(one, added, "claude");
  await talk(one, b, "lines B 5", /B-005/);
  const names = { [a]: "A", [b]: "B" };
  await chord(one, "Ctrl+Shift+E");
  await until("two panes", async () => Object.keys((await layoutOf(one)).headers).length === 2);
  await focus(one, b);
  await sleep(1500);
  const ids = [await idOf(one, a), await idOf(one, b)];
  await line(one, b, "slow M 60");
  await shows(one, b, /M-004/);
  say("answering: state", await statusOf(one, b), json(await info(one, b)));
  await sizesTold(one, names);
  await counted(one, b);

  const there = await moveOut(one, b);
  await watch(there, b);
  await sleep(2000);
  say("moved out: still answering", String(!(await rows(there, b)).join("").includes("M-060")), "told", json(await sizesTold(one, names)), "B", json(await info(there, b)), "state", await statusOf(one, b), "lines", json(await marks(there, b, "M")));
  await picture(there, `${tag}-4-window-answering`);
  await picture(one, `${tag}-4-main-while-out`);
  if (full) {
    const tail = async () => json((await view(there, b)).join(" ").match(/M-\d{3}/g)?.slice(0, 3));
    const was = await tail();
    await wheel(there, middle(await paneOf(there, b)), -240);
    say("wheel in the window while it answers: first lines", was, "->", await tail());
    await picture(there, `${tag}-4-window-wheeled`);
    await wheel(there, middle(await paneOf(there, b)), 240, 15);
  }
  await sizesTold(one, names);
  await moveBack(one, there, b);
  await sleep(2000);
  say("moved back: still answering", String(!(await rows(one, b)).join("").includes("M-060")), "told", json(await sizesTold(one, names)), "B", json(await info(one, b)), "state", await statusOf(one, b), "windows", String((await app.ui(one)).snapshot.windows.length));
  await picture(one, `${tag}-4-back-answering`);
  await shows(one, b, /M-060/, 40_000);
  await until("the session to wait", async () => (await statusOf(one, b)) !== "working", 20_000);
  await sleep(1500);
  say("done: state", await statusOf(one, b), "lines", json(await marks(one, b, "M")), "earlier", json(await marks(one, b, "B")), "drawn", json(await counted(one, b)));
  say("screen:", json((await view(one, b)).filter((l) => l.trim()).slice(-8).map((l) => l.trim().slice(0, 20))));
  writeFileSync(join(shots, `${tag}-4-buffer-B.txt`), (await rows(one, b)).join("\n"));
  await picture(one, `${tag}-4-done`);
  if (full) {
    // What scrolled away is Claude's to show: ctrl+o is its transcript.
    await focus(one, b);
    await wheel(one, middle(await paneOf(one, b)), -600, 20);
    say("scrolled to the top in Claude:", json((await view(one, b)).join(" ").match(/[MB]-\d{3}/g)?.slice(0, 3)));
    await wheel(one, middle(await paneOf(one, b)), 600, 30);
  }
  check(json([await idOf(one, a), await idOf(one, b)]) === json(ids), "another session");
  say("ids kept");
  await quit(one);
  say("marks of failed starts", json(boot(folder)));
}

// ---- case 6: restart, and closing while one answers ----

async function restart(dir) {
  const folder = setup(dir, true);
  let one = await start(folder);
  const added = await addProject(one, project, 0);
  const a = await newTab(one, added, "claude");
  await talk(one, a, "lines A 5", /A-005/);
  const b = await newTab(one, added, "claude");
  await talk(one, b, "lines B 5", /B-005/);
  const ids = [await idOf(one, a), await idOf(one, b)];
  let there = await moveOut(one, b);
  await keyboardOn(one, a).catch(() => {});
  await focus(one, a);
  await chord(one, "Ctrl+Shift+E");
  await until("two panes", async () => Object.keys((await layoutOf(one)).headers).length === 2);
  const shell = Object.keys((await layoutOf(one)).terminals).find((t) => t !== a);
  await app.running(one, [shell]);
  await sleep(1500);

  const back = async (what, wanted) => {
    one = await start(folder);
    const id = await until("the window again", async () => (await app.ui(one)).snapshot.windows[0]?.id);
    there = await app.windowOf(one, id);
    await shows(one, a, /A-005/);
    await shows(there, b, /B-005/);
    if (wanted) await shows(there, b, wanted);
    await sleep(3000);
    say(`${what}: ids kept ${json([await idOf(one, a), await idOf(one, b)]) === json(ids)}, panes ${Object.keys((await layoutOf(one)).headers).length}, window holds B ${json((await app.ui(one)).snapshot.windows[0].tabs) === json([b])}`);
    say("   A", json(await info(one, a)), "B", json(await info(there, b)));
    await picture(one, `restart-6-main-${what}`);
    await picture(there, `restart-6-window-${what}`);
  };
  await quit(one);
  await back("idle");
  await click(there, middle(await paneOf(there, b)));
  await keyboardOn(there, b);
  await line(there, b, "slow M 200");
  await shows(there, b, /M-004/);
  say("B answering, state", await statusOf(one, b));
  const all = one;
  await app.askToClose(one);
  const dialog = await until("the question", async () => (await app.ui(one)).dialog);
  say("the question:", json(dialog).slice(0, 400));
  await picture(one, "restart-6-question-main");
  await picture(there, "restart-6-question-window");
  await app.evaluate(all, "__dogear.confirmDialog(); 0").catch(() => {});
  check((await waitExit(all)) === 0, `exit code ${all.exitCode}`);
  say("closed; saved ids kept", String(json([a, b].map((t) => savedState(folder).projects.flatMap((p) => p.tabs).find((x) => x.id === t).claudeSessionId)) === json(ids)));
  await sleep(2000);
  await back("after-answering");
  await quit(one);
  say("marks of failed starts", json(boot(folder)));
  // The judgement is made at the next start.
  await back("once-more");
  say("marks after another start", json(boot(folder)));
  await sleep(12_000);
  await quit(one);
  say("marks of failed starts at the end", json(boot(folder)));
}

// ---- case 7: a session moved to the background, in a pane ----

const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const listed = (dir) => (existsSync(dir) ? readdirSync(dir) : []);
const jobs = ({ cfg }) => listed(join(cfg, "jobs")).filter((name) => existsSync(join(cfg, "jobs", name, "state.json")));
const live = ({ cfg }) => listed(join(cfg, "sessions")).filter((name) => name.endsWith(".json")).map((name) => read(join(cfg, "sessions", name)));
const claude = ({ env }, ...args) =>
  spawnSync(claudeExe, args, { env: { ...process.env, ...env }, cwd: project, encoding: "utf8", timeout: 20_000, windowsHide: true });

async function endService(folder) {
  if (open?.exitCode === null) await quit(open).catch(() => open.child.kill());
  let said;
  await until("the background service to stop", () => {
    for (const job of jobs(folder)) claude(folder, "stop", job);
    said = claude(folder, "daemon", "stop");
    return !live(folder).some((s) => s.kind === "bg");
  }, 20_000).catch((error) => say(error.message, said.stdout, said.stderr, json(live(folder).map((s) => s.pid))));
  say("background service:", `${said.stdout}${said.stderr}`.trim().slice(0, 120), "sessions left", String(live(folder).length));
}

async function background(dir) {
  const folder = setup(dir, true);
  try {
    let one = await start(folder);
    const added = await addProject(one, project, 0);
    const a = await newTab(one, added, "claude");
    await talk(one, a, "lines A 30", /A-030/);
    await talk(one, a, "tool one", /stub answer/);
    await chord(one, "Ctrl+Shift+E");
    await until("two panes", async () => Object.keys((await layoutOf(one)).headers).length === 2);
    const shell = Object.keys((await layoutOf(one)).terminals).find((t) => t !== a);
    const names = { [a]: "A", [shell]: "S" };
    await app.running(one, [shell]);
    await sleep(1500);
    await focus(one, a);
    await chord(one, "Left");
    const job = await until("the job", () => jobs(folder)[0], 20_000);
    await shows(one, a, /describe a task/, 15_000);
    await chord(one, "Escape");
    await sleep(3000);
    const header = () => app.evaluate(one, `document.querySelector('[data-pane-header="${a}"]')?.textContent.replace(/\\s+/g, " ").trim()`);
    say("moved with the left arrow; header of the pane:", await header(), "state", await statusOf(one, a), json((await app.ui(one)).behind[a]));
    await picture(one, "bg-7-moved");
    await quit(one);

    one = await start(folder);
    await until("the question", () => app.evaluate(one, `!!document.querySelector(".question")`), 30_000);
    await sleep(1500);
    const box = await app.evaluate(one, `(() => { const r = document.querySelector(".question").getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; })()`);
    const now = await layoutOf(one);
    say("question at", json(box), "pane of A", json(now.headers[a]), "pane of S", json(now.headers[shell]));
    say("header:", await header());
    await picture(one, "bg-7-question");
    await press(one, "Open it");
    await shows(one, a, /describe a task|stub answer/, 30_000);
    await until("the window on it", async () => (await app.ui(one)).behind[a]?.attached, 20_000);
    await watch(one, a);
    await sleep(3000);
    say("attached:", json(await info(one, a)), "header:", await header());
    await picture(one, "bg-7-attached");
    await mouseIn(one, one, a, shell, names, "bg").catch((error) => say("! mouse:", error.message));
    await sizesTold(one, names);
    const from = middle((await layoutOf(one)).separators[0]);
    await drag(one, from, { x: from.x + 120, y: from.y });
    await sleep(2500);
    say("separator dragged: told", json(await sizesTold(one, names)), json(await info(one, a)), "lines", json(await marks(one, a, "A")));
    await picture(one, "bg-7-dragged");
    await quit(one);
    say("marks of failed starts", json(boot(folder)), "job still there", String(live(folder).some((s) => s.kind === "bg")));
  } finally {
    await endService(folder);
  }
}

const CASES = {
  "baseline-classic": (dir) => baseline(dir, false),
  "split-classic": (dir) => split(dir, false),
  "split-full": (dir) => split(dir, true),
  mouse: mouseCase,
  "move-classic": (dir) => move(dir, false),
  "move-full": (dir) => move(dir, true),
  restart,
  bg: background,
};
if (!options.case) {
  const statuses = Object.keys(CASES).map((name) =>
    spawnSync(process.execPath, [process.argv[1], ...process.argv.slice(2), `--case=${name}`], { stdio: "inherit" }).status);
  process.exit(statuses.some((status) => status !== 0) ? 1 : 0);
}
check(Object.hasOwn(CASES, options.case), `--case= must be one of ${Object.keys(CASES).join(", ")}`);
const scenario = CASES[options.case];
await run([[`real Claude in panes, ${options.case}`, async (dir) => {
  try {
    await scenario(dir);
  } catch (error) {
    // What was on screen when it gave up.
    if (open?.exitCode === null) {
      await Promise.race([picture(open, `${options.case}-failed`), sleep(5000)]).catch(() => {});
      const seen = await Promise.race([app.screen(open), sleep(3000)]).catch(() => "");
      console.log(String(seen).split("\n").filter((l) => l.trim()).slice(-12).join("\n"));
    }
    throw error;
  }
}]]);

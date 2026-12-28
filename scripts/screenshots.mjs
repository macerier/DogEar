// Makes the README screenshots in assets/ from the test build with invented demo data:
//
//   npm run app:e2e
//   node scripts/screenshots.mjs
//
// The window stays off screen and nothing of yours is read. The demo projects are made in
// C:\work, so that terminals show a short path; the script refuses to run if that folder
// exists and removes it afterwards. The same file stands in for `claude` and `npm` in the
// demo terminals.
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SELF = fileURLToPath(import.meta.url);
const WORK = "C:\\work";
const [mode, ...rest] = process.argv.slice(2);

if (mode === "claude") claude(rest);
else if (mode === "npm") devServer();
else await shoot();

// --- the programs in the demo terminals ------------------------------------------------------

function paint() {
  const rgb = (r, g, b) => (text) => `\x1b[38;2;${r};${g};${b}m${text}\x1b[39m`;
  const on = (r, g, b) => (text) => `\x1b[48;2;${r};${g};${b}m${text}\x1b[49m`;
  return {
    dim: rgb(140, 140, 140),
    green: rgb(95, 191, 135),
    blue: rgb(130, 170, 250),
    bold: (text) => `\x1b[1m${text}\x1b[22m`,
    added: on(30, 70, 45),
    removed: on(90, 40, 45),
  };
}

const HELP = [
  "--model <model>",
  '--permission-mode <mode>  (choices: "acceptEdits", "auto", "bypassPermissions", "manual", "dontAsk", "plan")',
  "--add-dir <directories...>",
  "--allowedTools, --allowed-tools <tools...>",
  "--disallowedTools, --disallowed-tools <tools...>",
  "--mcp-config <configs...>",
  "--strict-mcp-config",
  "--settings <file-or-json>",
  "--chrome",
  "--no-chrome",
  "--plugin-dir <path>",
];

/** Reports its session through the application's plugin, as Claude Code does, and prints one screen. */
function claude(args) {
  if (args.includes("--version")) return console.log("2.1.358 (Claude Code)");
  // What the application asks before it starts a profile set up with fields.
  if (args.includes("--help")) return console.log(["Usage: claude [options]", "", "Options:", ...HELP.map((line) => `  ${line}`)].join("\n"));
  if (args.join() === "--append-system-prompt-file") {
    console.error("error: option '--append-system-prompt-file <file>' argument missing");
    process.exit(1);
  }
  const id = randomUUID();
  const input = JSON.stringify({ session_id: id, transcript_path: `${id}.jsonl`, cwd: process.cwd(), hook_event_name: "SessionStart", source: "startup" });
  args.forEach((arg, i) => {
    if (arg !== "--plugin-dir") return;
    const { hooks } = JSON.parse(readFileSync(join(args[i + 1], "hooks", "hooks.json"), "utf8"));
    for (const hook of (hooks.SessionStart ?? []).flatMap((group) => group.hooks)) {
      spawnSync(hook.command, hook.args ?? [], { input, shell: !hook.args, stdio: ["pipe", "ignore", "ignore"] });
    }
  });

  const { dim, green, blue, bold, added, removed } = paint();
  const width = Math.min(process.stdout.columns - 2, 100);
  const tool = (name, what) => `${green("●")} ${bold(name)}(${what})`;
  const result = (text) => `  ${dim("⎿")}  ${text}`;
  const same = (number, text) => `     ${dim(String(number).padStart(3))}    ${text}`;
  const change = (color, sign) => (number, text) => `     ${color(`${String(number).padStart(3)} ${sign}  ${text}`.padEnd(width - 5))}`;
  const plus = change(added, "+");
  const minus = change(removed, "-");
  const screen = [
    "",
    `${dim(">")} The rate limiter tests fail about one run in five. Can you find out why?`,
    "",
    `${green("●")} I'll read the limiter and its tests.`,
    "",
    tool("Read", "src/middleware/rateLimiter.ts"),
    result("Read 48 lines"),
    "",
    tool("Read", "test/rateLimiter.test.ts"),
    result("Read 63 lines"),
    "",
    `${green("●")} The limiter reads the system clock, so a window can roll over between two requests of one`,
    "  test. I'll pass the clock in, and the tests can then control the time.",
    "",
    tool("Update", "src/middleware/rateLimiter.ts"),
    result("Updated with 3 additions and 2 removals"),
    minus(12, "export function rateLimiter({ limit, windowMs }: Options) {"),
    plus(12, "export function rateLimiter({ limit, windowMs, now = Date.now }: Options) {"),
    same(13, "  const hits = new Map<string, Window>();"),
    same(14, ""),
    same(15, "  return (req: Request, res: Response, next: NextFunction) => {"),
    minus(16, "    const time = Date.now();"),
    plus(16, "    const time = now();"),
    plus(17, "    prune(hits, time - windowMs);"),
    same(18, "    const window = hits.get(req.ip) ?? { start: time, count: 0 };"),
    "",
    `${green("●")} Now I'll run the tests a few times to check that they are stable.`,
    "",
    blue("─".repeat(width)),
    ` ${blue(bold("Bash command"))}`,
    "",
    "   npm test -- rateLimiter --repeat 20",
    `   ${dim("Run the rate limiter tests 20 times")}`,
    "",
    " Do you want to proceed?",
    ` ${blue("❯ 1. Yes")}`,
    "   2. Yes, and don't ask again for npm test commands in this project",
    `   3. No, and tell Claude what to do differently ${dim("(esc)")}`,
  ];
  process.stdout.write(`\x1b[2J\x1b[H\x1b[?25l${screen.join("\r\n")}`);
  setInterval(() => {}, 60_000);
}

function devServer() {
  const { dim, green, blue, bold } = paint();
  console.log(`\n  ${green(bold("VITE"))} ${green("v8.4.6")}  ${dim("ready in")} ${bold("412")} ${dim("ms")}\n`);
  console.log(`  ${green("➜")}  ${bold("Local")}:   ${blue("http://localhost:5173/")}`);
  console.log(`  ${green("➜")}  ${dim("Network: use --host to expose")}`);
  setInterval(() => {}, 60_000);
}

// --- the screenshots -------------------------------------------------------------------------

async function shoot() {
  // These remove the DOGEAR_* and CLAUDE* variables, which the programs above must keep.
  const app = await import("./e2e/lib/app.mjs");
  const { click, quit } = await import("./e2e/lib/claude.mjs");
  const { check, gone, run, sleep, tree, until } = await import("./e2e/lib/harness.mjs");

  if (existsSync(WORK)) throw new Error(`${WORK} exists; the demo would be made and removed there`);
  const assets = join(dirname(SELF), "../assets");
  const hidden = join(WORK, ".demo");
  const [state, claudeDir, bin] = ["state", "claude", "bin"].map((name) => join(hidden, name));
  for (const dir of [assets, state, claudeDir, bin]) mkdirSync(dir, { recursive: true });
  process.on("exit", () => rmSync(WORK, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));

  for (const [file, as] of [["claude", "claude"], ["my-claude", "claude"], ["npm", "npm"]]) {
    const forward = as === "claude" ? " %*" : "";
    writeFileSync(join(bin, `${file}.cmd`), `@"${process.execPath}" "${SELF}" ${as}${forward}\r\n`);
  }
  const profile = (id, name, command, color) => ({ id, name, kind: "claude", command, color });
  const settings = {
    version: 3,
    shell: "cmd",
    // xterm's DOM renderer: the WebGL one draws at the wrong size under an emulated scale factor.
    webglLimit: 0,
    profiles: [
      { id: "shell", name: "Shell" },
      profile("claude", "Claude", "claude", "#e8925a"),
      {
        ...profile("review", "Claude (review)", "claude", "#b490ea"),
        claudeOptions: {
          model: "opus",
          permissionMode: "plan",
          appendSystemPrompt: "Review the changes. Report problems, do not fix them.",
        },
      },
      profile("mine", "My launcher", "my-claude", "#4cc3c7"),
    ],
  };
  writeFileSync(join(state, "settings.json"), JSON.stringify(settings));

  const HOUR = 3_600_000;
  const past = [
    ["Audit log pagination", 2],
    ["Slow search endpoint", 26],
    ["API key rotation", 3 * 24],
  ];
  const cwd = join(WORK, "harbor-api");
  const transcripts = join(claudeDir, "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"));
  mkdirSync(transcripts, { recursive: true });
  for (const [title, hours] of past) {
    const id = randomUUID();
    const timestamp = new Date(Date.now() - hours * HOUR).toISOString();
    const line = (type) => ({ type, sessionId: id, cwd, entrypoint: "cli", timestamp, message: { role: type, content: title } });
    const lines = [line("user"), line("assistant"), { type: "ai-title", sessionId: id, aiTitle: title }];
    writeFileSync(join(transcripts, `${id}.jsonl`), lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
  }

  // [project, [[tab, profile, state, minutes in it, more]], group]
  const asks = { attention: true };
  const subagents = { background: true };
  const demo = [
    ["harbor-api", [
      ["Fix rate limiter tests", "claude", "waiting", 2, asks],
      ["Add request tracing", "claude", "working", 6],
      ["Upgrade to Node 24", "review", "waiting", 14],
    ], { name: "Reliability", color: "#e8925a", size: 2 }],
    ["storefront", [
      ["Checkout redesign", "claude", "working", 9, subagents],
      ["Payment error states", "claude", "waiting", 4],
      ["Dev server", "shell"],
    ], { name: "Checkout", color: "#6c9ef8", size: 2 }],
    ["field-notes", [
      ["Offline sync conflicts", "mine", "working", 3],
      ["Search index cleanup", "claude", "waiting", 190],
    ]],
  ];

  const pathName = Object.keys(process.env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  const others = (process.env[pathName] ?? "")
    .split(delimiter)
    .filter((dir) => dir && !["claude.exe", "claude.cmd", "claude.bat"].some((file) => existsSync(join(dir, file))));

  async function screenshots() {
    const one = await app.start(state, { args: ["--claude-dir", claudeDir], env: { [pathName]: [bin, ...others].join(delimiter) } });
    const viewport = (width, height) =>
      one.page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: false });
    // Tall enough for the whole tree above the past sessions.
    await viewport(1280, 920);

    const projects = [];
    const tabs = [];
    for (const [name, list, group] of demo) {
      mkdirSync(join(WORK, name), { recursive: true });
      const id = (await app.command(one, "projectAdd", join(WORK, name))).activeProjectId;
      projects.push(id);
      const ids = [];
      for (const [title, kind, ...status] of list) {
        const snapshot = await app.command(one, "tabCreate", id, kind, null);
        const tab = snapshot.projects.find((p) => p.id === id).activeTabId;
        await app.command(one, "tabRename", tab, title);
        ids.push(tab);
        tabs.push({ tab, kind, status });
      }
      await app.running(one, ids);
      if (group) await app.command(one, "groupCreate", id, group.name, group.color, ids.slice(0, group.size));
      if (list.some(([, kind]) => kind === "shell")) {
        await app.command(one, "tabActivate", ids.at(-1));
        await app.sees(one, />\s*$/, 30_000);
        await app.type(one, "npm run dev");
        await app.sees(one, /localhost:5173/, 30_000);
      }
    }
    await app.command(one, "projectActivate", projects[0]);
    await app.command(one, "tabActivate", tabs[0].tab);
    await app.sees(one, /Do you want to proceed/, 30_000);
    // What the hooks of the starts report must not arrive after the states set here.
    await sleep(3000);
    for (const { tab, status: [name, minutes, more] } of tabs.filter((t) => t.kind !== "shell")) {
      const status = { tabId: tab, state: name, attention: false, background: false, ...more };
      await app.evaluate(one, `__dogear.applyStatus({ ...${JSON.stringify(status)}, since: Date.now() - ${minutes * 60_000 + 5000} })`);
    }
    await app.evaluate(one, "__dogear.past.toggle()");
    await until("the past sessions", () => app.evaluate(one, `document.body.textContent.includes(${JSON.stringify(past.at(-1)[0])})`));

    // The native scrollbar under xterm's own one shows an arrow in the corner.
    await app.evaluate(one, `document.head.append(Object.assign(document.createElement("style"), { textContent: ".xterm-viewport::-webkit-scrollbar { display: none }" }))`);

    async function capture(file) {
      // Nothing under the pointer or with the focus, and the last change painted.
      await sleep(1000);
      const notices = (await app.ui(one)).notices;
      check(notices.length === 0, `notices: ${JSON.stringify(notices)}`);
      const { data } = await one.page.send("Page.captureScreenshot", { format: "png" });
      const path = join(assets, file);
      writeFileSync(path, Buffer.from(data, "base64"));
      console.log(`${path}: ${Math.round(statSync(path).size / 1024)} KB`);
    }

    await app.evaluate(one, "__dogear.focusTerminal()");
    await capture("screenshot-main.png");

    await app.evaluate(one, "__dogear.past.toggle()");
    await viewport(1280, 620);
    await app.press(one, "A", "KeyA", 65, { modifiers: 2 | 8 });
    await until("the Sessions view", async () => (await app.ui(one)).sessionsOpen);
    await app.evaluate(one, "document.activeElement?.blur()");
    await capture("screenshot-sessions.png");

    // The preview as most would see it: for the automatic shell, which is PowerShell.
    await app.evaluate(one, "__dogear.saveSettings({ ...__ui().settings, shell: null })");
    await viewport(1000, 1000);
    await app.evaluate(one, "__dogear.openSettings()");
    await click(one, "Edit Claude (review)");
    await until("the preview", () => app.evaluate(one, `[...document.querySelectorAll(".preview pre")].some((pre) => pre.textContent.includes("--resume"))`));
    // As tall as the profiles need, so that the picture does not end inside a control.
    const height = await app.evaluate(one, `Math.ceil(document.querySelector('[aria-labelledby="profiles-title"]').getBoundingClientRect().bottom) + 16`);
    await viewport(1000, height);
    await app.evaluate(one, `(document.activeElement?.blur(), document.querySelector("dialog.settings .body").scrollTop = 0)`);
    await capture("screenshot-profiles.png");
    await app.evaluate(one, "__dogear.closeSettings()");

    const all = await tree(one.pid);
    await quit(one);
    await gone(all);
  }

  await run([["screenshots", screenshots]]);
}

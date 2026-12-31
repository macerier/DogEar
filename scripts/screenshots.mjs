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

// --- the files of the demo projects ----------------------------------------------------------

const CHECKOUT = `import { useState } from "react";
import { submitOrder } from "../lib/api";
import { formatMoney } from "../lib/money";
import { validateCard, type CardErrors } from "../lib/validation";
import { CartSummary, type Cart } from "./CartSummary";

type Props = {
  cart: Cart;
  onDone: (orderId: string) => void;
};

export function CheckoutForm({ cart, onDone }: Props) {
  const [card, setCard] = useState({ number: "", expiry: "", cvc: "" });
  const [errors, setErrors] = useState<CardErrors>({});
  const [busy, setBusy] = useState(false);

  async function pay(event: React.FormEvent) {
    event.preventDefault();
    const found = validateCard(card);
    if (Object.keys(found).length > 0) {
      setErrors(found);
      return;
    }
    setBusy(true);
    try {
      const order = await submitOrder(cart.id, card);
      onDone(order.id);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="checkout" onSubmit={pay} noValidate>
      <CartSummary cart={cart} />
      <label>
        Card number
        <input
          inputMode="numeric"
          autoComplete="cc-number"
          value={card.number}
          onChange={(e) => setCard({ ...card, number: e.target.value })}
        />
        {errors.number && <span role="alert">{errors.number}</span>}
      </label>
      <button type="submit" disabled={busy}>
        {busy ? "Processing..." : \`Pay \${formatMoney(cart.total)}\`}
      </button>
    </form>
  );
}
`;
/** The line of CHECKOUT after which the demo types one that is not saved. */
const TYPED_AFTER = CHECKOUT.split("\n").findIndex((line) => line.includes("const [busy, setBusy]"));

const manifest = (name) => `${JSON.stringify({ name, private: true, type: "module" }, null, 2)}\n`;

const FILES = {
  "harbor-api": {
    "src/middleware/rateLimiter.ts": "export function rateLimiter() {}\n",
    "src/middleware/auth.ts": "export function auth() {}\n",
    "src/routes/search.ts": "export const search = [];\n",
    "src/server.ts": "export const port = 3000;\n",
    "test/rateLimiter.test.ts": "export {};\n",
    "package.json": manifest("harbor-api"),
    "README.md": "# harbor-api\n",
    "tsconfig.json": "{}\n",
  },
  storefront: {
    "public/favicon.svg": '<svg xmlns="http://www.w3.org/2000/svg"/>\n',
    "src/components/CartSummary.tsx": "export function CartSummary() {}\n",
    "src/components/CheckoutForm.tsx": CHECKOUT,
    "src/components/PaymentStep.tsx": "export function PaymentStep() {}\n",
    "src/components/ShippingStep.tsx": "export function ShippingStep() {}\n",
    "src/lib/api.ts": "export async function submitOrder() {}\n",
    "src/lib/money.ts": "export function formatMoney() {}\n",
    "src/lib/validation.ts": "export function validateCard() {}\n",
    "src/App.tsx": "export function App() {}\n",
    "package.json": manifest("storefront"),
    "README.md": "# storefront\n",
    "tsconfig.json": "{}\n",
    "vite.config.ts": "export default {};\n",
  },
  "field-notes": {
    "notes/2026-06-sync.md": "# Sync\n",
    "src/sync.ts": "export {};\n",
    "package.json": manifest("field-notes"),
    "README.md": "# field-notes\n",
  },
};

if (mode === "claude") claude(rest);
else if (mode === "npm") rest[0] === "test" ? testRun() : devServer();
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
  const fit = () => Math.min(process.stdout.columns - 2, 100);
  let width = fit();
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
  const show = (lines) => process.stdout.write(`\x1b[2J\x1b[3J\x1b[H\x1b[?25l${lines.join("\r\n")}`);
  show(screen);
  // The panes picture has its own screens, asked for by a key once a pane has its final size.
  const panes = {
    p: () => [
      `${dim(">")} A declined card leaves the page blank.`,
      "  Show why, and keep what was typed.",
      "",
      tool("Read", "src/components/PaymentStep.tsx"),
      result("Read 74 lines"),
      "",
      `${green("●")} The API sends a decline code, but the step`,
      "  drops it. I can show a message by the card",
      "  field and leave the form filled in.",
      "",
      blue("─".repeat(width)),
      " Which message should a declined card show?",
      "",
      ` ${blue("❯ 1. The reason the bank gave")}`,
      `      ${dim('"Your card has insufficient funds."')}`,
      "   2. One general message",
      `      ${dim('"The payment did not go through."')}`,
      `   3. Type something else ${dim("(esc to cancel)")}`,
    ],
    r: () => [
      `${dim(">")} Split the checkout into two steps:`,
      "  shipping first, then payment.",
      "",
      `${green("●")} One form does both today. I'll give the`,
      "  address fields a step of their own.",
      "",
      tool("Update", "src/App.tsx"),
      result("Updated with 2 additions and 1 removal"),
      minus(8, "<CheckoutForm cart={cart} />"),
      plus(8, "<ShippingStep cart={cart} />"),
      plus(9, "<PaymentStep cart={cart} />"),
      "",
      tool("Bash", "npx tsc --noEmit"),
      result(dim("Running...")),
      "",
      `${blue("✻")} Checking the types… ${dim("(esc to interrupt)")}`,
    ],
  };
  process.stdin.setRawMode(true);
  process.stdin.on("data", (key) => {
    width = fit();
    if (panes[key]) show(panes[key]());
  });
  setInterval(() => {}, 60_000);
}

function testRun() {
  const { dim, green, bold } = paint();
  const file = (name, count, ms) => ` ${green("✓")} ${name} ${dim(`(${count} tests)`)} ${dim(`${ms}ms`)}`;
  const total = (label, text) => `${dim(label.padStart(11))}  ${text}`;
  const passed = (count) => `${green(bold(`${count} passed`))} ${dim(`(${count})`)}`;
  console.log(
    [
      "",
      ` ${bold("RUN")}  ${dim("v4.1.0 C:/work/storefront")}`,
      "",
      file("src/lib/money.test.ts", 6, 9),
      file("src/lib/validation.test.ts", 14, 21),
      file("src/components/CartSummary.test.tsx", 5, 88),
      file("src/components/ShippingStep.test.tsx", 7, 131),
      file("src/components/PaymentStep.test.tsx", 4, 164),
      "",
      total("Test Files", passed(5)),
      total("Tests", passed(36)),
      total("Duration", "1.84s"),
      "",
    ].join("\n"),
  );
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
  const { hears } = await import("./e2e/lib/panes.mjs");
  const { check, gone, run, sleep, tree, until } = await import("./e2e/lib/harness.mjs");

  if (existsSync(WORK)) throw new Error(`${WORK} exists; the demo would be made and removed there`);
  const assets = join(dirname(SELF), "../assets");
  const hidden = join(WORK, ".demo");
  const [state, claudeDir, bin] = ["state", "claude", "bin"].map((name) => join(hidden, name));
  for (const dir of [assets, state, claudeDir, bin]) mkdirSync(dir, { recursive: true });
  process.on("exit", () => rmSync(WORK, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));

  for (const [file, as] of [["claude", "claude"], ["my-claude", "claude"], ["npm", "npm"]]) {
    writeFileSync(join(bin, `${file}.cmd`), `@"${process.execPath}" "${SELF}" ${as} %*\r\n`);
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
    await viewport(1280, 1100);

    const projects = [];
    const tabs = [];
    const titles = [];
    for (const [name, list, group] of demo) {
      for (const [file, text] of Object.entries(FILES[name])) {
        mkdirSync(dirname(join(WORK, name, file)), { recursive: true });
        writeFileSync(join(WORK, name, file), text);
      }
      const id = (await app.command(one, "projectAdd", join(WORK, name))).activeProjectId;
      projects.push(id);
      const ids = [];
      for (const [title, kind, ...status] of list) {
        titles.push(title);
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
    // [group of projects, colour, its projects, by their place in the demo]
    for (const [name, color, members] of [["Web shop", "#5fbf87", [0, 1]], ["Side projects", "#b490ea", [2]]]) {
      await app.command(one, "projectGroupCreate", name, color, members.map((i) => projects[i]));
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
    await app.evaluate(one, "__dogear.toggleSection('past')");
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

    await app.evaluate(one, "__dogear.toggleSection('past')");
    await viewport(1280, 900);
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
    const height = await app.evaluate(one, `Math.ceil(document.querySelector('[aria-labelledby="profiles-title"]').getBoundingClientRect().bottom) + 8`);
    await viewport(1000, height);
    await app.evaluate(one, `(document.activeElement?.blur(), document.querySelector("dialog.settings .body").scrollTop = 0)`);
    await capture("screenshot-profiles.png");
    await app.evaluate(one, "__dogear.closeSettings()");

    await viewport(1280, 900);
    await app.command(one, "projectActivate", projects[1]);
    const source = (file) => JSON.stringify(join(WORK, "storefront", "src", file));
    await app.evaluate(one, `void __dogear.openFile(${source(join("components", "CheckoutForm.tsx"))})`);
    await until("the editor", () => app.evaluate(one, `document.querySelector(".pane footer")?.textContent.includes("Ln ")`));
    // Opened by clicking: `revealFile` would show the file in Explorer.
    const row = (name) => `[...document.querySelectorAll("[role=tree][aria-label='Files of the project'] [role=treeitem]")].find((e) => e.querySelector(".name")?.textContent.trim() === "${name}")`;
    // The last one is open already; the click marks it in the tree.
    for (const name of ["src", "components", "CheckoutForm.tsx"]) {
      await until(`${name} in the tree`, () => app.evaluate(one, `!!${row(name)}`));
      await app.evaluate(one, `${row(name)}.click()`);
    }
    await until("the files in the tree", () => app.evaluate(one, `!!${row("PaymentStep.tsx")}`));
    await until("the text", () => app.evaluate(one, `document.querySelector(".cm-content")?.textContent.includes("CheckoutForm")`));
    await app.evaluate(one, `document.querySelector(".cm-content").focus()`);
    await app.press(one, "Home", "Home", 36, { modifiers: 2 });
    for (let i = 0; i < TYPED_AFTER; i++) await app.press(one, "ArrowDown", "ArrowDown", 40);
    await app.press(one, "End", "End", 35);
    await app.press(one, "Enter", "Enter", 13, { text: "\r" });
    await one.page.send("Input.insertText", { text: "const total = formatMoney(cart.total);" });
    await sleep(500);
    await app.press(one, "Escape", "Escape", 27);
    await app.evaluate(one, "document.activeElement?.blur()");
    await capture("screenshot-editor.png");

    // A shell again, for `cmd`: the preview above needed the automatic one.
    await app.evaluate(one, `__dogear.saveSettings({ ...__ui().settings, shell: "cmd" })`);
    const fileTab = (await app.ui(one)).snapshot.projects.find((p) => p.id === projects[1]).activeTabId;
    const [redesign, payment] = tabs.filter((_, i) => ["Checkout redesign", "Payment error states"].includes(titles[i])).map((t) => t.tab);
    const tests = (await app.command(one, "tabCreate", projects[1], "shell", null)).projects.find((p) => p.id === projects[1]).activeTabId;
    await app.command(one, "tabRename", tests, "Tests");
    await app.running(one, [tests]);
    for (const name of ["CartSummary", "PaymentStep", "ShippingStep"]) {
      writeFileSync(join(WORK, "storefront", "src", "components", `${name}.test.tsx`), "export {};\n");
    }

    // Only the four tabs of the panes, so that no name is shortened in the bar.
    await app.command(one, "tabClose", tabs[titles.indexOf("Dev server")].tab);
    await app.command(one, "tabActivate", payment);
    await app.command(one, "paneSplit", payment, "right", redesign);
    await app.command(one, "paneSplit", payment, "down", tests);
    await app.command(one, "paneSplit", redesign, "down", fileTab);
    await app.command(one, "panesResize", { project: projects[1] }, [], [0.47, 0.53]);
    await app.command(one, "tabActivate", tests);
    await app.sees(one, />\s*$/, 30_000);
    await app.type(one, "cls && npm test");
    await hears(one, tests, /Duration/);
    for (const [tab, key, last] of [[redesign, "r", /esc to interrupt/], [payment, "p", /esc to cancel/]]) {
      await app.command(one, "tabActivate", tab);
      await app.evaluate(one, "__dogear.focusTerminal(); new Promise((r) => setTimeout(r, 200))");
      await one.page.send("Input.insertText", { text: key });
      await hears(one, tab, last);
    }
    for (const [tab, name, minutes, more] of [[redesign, "working", 9, {}], [payment, "waiting", 4, asks]]) {
      const status = { tabId: tab, state: name, attention: false, background: false, ...more };
      await app.evaluate(one, `__dogear.applyStatus({ ...${JSON.stringify(status)}, since: Date.now() - ${minutes * 60_000 + 40_000} })`);
    }
    // The pane of the file is narrower than its lines.
    await app.evaluate(one, `[...document.querySelectorAll(".pane footer button")].find((b) => b.textContent.includes("Wrap")).click()`);
    await app.command(one, "tabActivate", payment);
    await app.evaluate(one, "document.activeElement?.blur()");
    await capture("screenshot-panes.png");

    const all = await tree(one.pid);
    await quit(one);
    await gone(all);
  }

  await run([["screenshots", screenshots]]);
}

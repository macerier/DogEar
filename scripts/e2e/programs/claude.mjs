// A stand-in for Claude Code, as far as DogEar can tell: it runs the hooks of
// `settings.json` and of its plugins as Claude Code 2.1.358 was seen to, writes transcripts
// and resumes a session by id.
//
//   node claude.mjs [--resume <id>] [--model <name>] [--plugin-dir <dir>]... [-p <prompt> [--as-cli]]
//   node claude.mjs --version | --help
//
// It takes the options a profile can give, and logs what the files among them hold.
// FAKE_CLAUDE_WITHOUT names an option that its --help leaves out.
//
// FAKE_CLAUDE_VERSION sets the version it says it has. Below 2.1.139 it is an old one, which
// does not know --plugin-dir and exits.
// At its prompt: a message, /rename <name>, /resume <id>, /clear, /compact, /exit, !nested, which
// runs `claude -p` from inside this session, as Claude does, and !inner [program], which runs a
// Claude that looks like one typed by hand, through the program if one is named.
// For the states of a session, with <ms> how long the work takes:
//   !turn <ms>      a turn; a message typed during it is queued, Esc interrupts it
//   !merged <ms>    a turn that takes a message typed during it: one Stop for both
//   !ask <ms>       a tool asks for permission: 1 or Enter allow it, 3 or Esc refuse
//   !agent <ms>     a subagent outlives the turn, then the session wakes by itself
//   !agentask <ms>  that subagent asks for permission after the turn
//   !agentpeer <ms> as !agent, and the turn takes a message from another session after its last tool
//   !agentshell <ms> that subagent ends its run while its own shell runs, and starts again when it ends
//   !fail           the turn ends with an API error
//   !die            gone without a word, as when killed
// Every session start is added to `stand-in.log` in its folder. The session whose id is in the
// file `refuse-resume` can not be resumed.
// A console that is closed is noted in `closed.log`, with what DogEar had saved by then; with
// FAKE_CLAUDE_STAYS set it does not leave for that.
// Its folder comes from FAKE_CLAUDE_DIR, set by the test profile; it never uses ~/.claude.
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

const version = process.env.FAKE_CLAUDE_VERSION || "2.1.358";
if (process.argv.includes("--version")) {
  console.log(`${version} (Claude Code)`);
  process.exit(0);
}
const HELP = [
  "--add-dir <directories...>",
  "--allowedTools, --allowed-tools <tools...>",
  "--chrome",
  "--disallowedTools, --disallowed-tools <tools...>",
  "--mcp-config <configs...>",
  "--model <model>",
  "--no-chrome",
  '--permission-mode <mode>                  (choices: "acceptEdits", "auto", "bypassPermissions", "manual", "dontAsk", "plan")',
  "--plugin-dir <path>",
  "-r, --resume [value]",
  "--settings <file-or-json>",
  "--strict-mcp-config",
];
if (process.argv.includes("--help")) {
  const without = process.env.FAKE_CLAUDE_WITHOUT;
  const listed = HELP.filter((line) => !without || !line.split(" ").includes(without));
  console.log(["Usage: claude [options]", "", "Options:", ...listed.map((line) => `  ${line}`)].join("\n"));
  process.exit(0);
}
if (process.argv.length === 3 && process.argv[2] === "--append-system-prompt-file") {
  console.error("error: option '--append-system-prompt-file <file>' argument missing");
  process.exit(1);
}
const numbers = version.split(".").map(Number);
const old = [2, 1, 139].reduce((order, min, i) => order || Math.sign(numbers[i] - min), 0) < 0;
if (old && process.argv.includes("--plugin-dir")) {
  console.error("error: unknown option '--plugin-dir'");
  process.exit(1);
}

const claudeDir = process.env.FAKE_CLAUDE_DIR;
if (!claudeDir || resolve(claudeDir).toLowerCase() === join(homedir(), ".claude").toLowerCase()) {
  console.error("claude stand-in: FAKE_CLAUDE_DIR must name a test folder");
  process.exit(2);
}

const option = (name) => {
  const at = process.argv.indexOf(name);
  return at < 0 ? undefined : process.argv[at + 1];
};
/** The command line without the plugins, which are kept apart. */
const given = [];
const plugins = [];
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === "--plugin-dir") plugins.push(process.argv[++i]);
  else given.push(process.argv[i]);
}
const resumed = option("--resume");
const model = option("--model") ?? "fake-model";
const printed = option("-p");
const entrypoint = printed === undefined || process.argv.includes("--as-cli") ? "cli" : "sdk-cli";
const cwd = process.cwd();
const folder = join(claudeDir, "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"));

let id = resumed ?? randomUUID();
/** A name given before the first message is written with it. */
let pendingTitle;

const transcript = () => join(folder, `${id}.jsonl`);

function json(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}

function runHooks(event, fields) {
  const settings = json(join(claudeDir, "settings.json"));
  if (settings.disableAllHooks) return;
  const sources = [settings, ...plugins.map((dir) => json(join(dir, "hooks", "hooks.json")))];
  const groups = sources.flatMap((source) => source.hooks?.[event] ?? []);
  const input = JSON.stringify({ session_id: id, transcript_path: transcript(), cwd, hook_event_name: event, ...fields });
  for (const { type, command, args, timeout = 60 } of groups.flatMap((group) => group.hooks ?? [])) {
    if (type !== "command") continue;
    const result = spawnSync(command, args ?? [], {
      input,
      shell: !args,
      timeout: timeout * 1000,
      env: { ...process.env, CLAUDE_CODE_ENTRYPOINT: entrypoint },
      stdio: ["pipe", "ignore", "ignore"],
    });
    if (result.error || result.status !== 0) console.log(`hook ${event} failed: ${result.error?.message ?? result.status}`);
  }
}

function append(line) {
  mkdirSync(folder, { recursive: true });
  appendFileSync(transcript(), `${JSON.stringify({ sessionId: id, ...line })}\n`);
}

const entry = (type, content, more = {}) => ({
  type,
  message: { role: type, content, ...(type === "assistant" && { model }) },
  cwd,
  entrypoint,
  timestamp: new Date().toISOString(),
  uuid: randomUUID(),
  ...more,
});

const rename = (title) => append({ type: "custom-title", customTitle: title });

/** What the files named on the command line hold, by option. */
function filesGiven() {
  const found = {};
  for (const [i, arg] of given.entries()) {
    const [name, joined] = arg.split(/=(.*)/s);
    if (!["--append-system-prompt-file", "--settings", "--mcp-config"].includes(name)) continue;
    const path = joined ?? given[i + 1];
    found[name] = { path, content: existsSync(path) ? readFileSync(path, "utf8") : null };
  }
  return found;
}

function start(source) {
  const line = { tab: process.env.DOGEAR_TAB_ID, id, source, args: given, plugins, cwd, files: filesGiven(), flicker: process.env.CLAUDE_CODE_NO_FLICKER, at: Date.now() };
  appendFileSync(join(claudeDir, "stand-in.log"), `${JSON.stringify(line)}\n`);
  runHooks("SessionStart", { source });
  console.log(`session ${id} ${source === "resume" ? "resumed" : "started"}`);
}

// What the transcript says about the queue of messages, and about the end of a turn that
// had one. Claude Code writes the latter a moment after its hooks.
const now = () => new Date().toISOString();
const queueLine = (operation, content) => append({ type: "queue-operation", operation, timestamp: now(), content });
const hooksDone = () =>
  existsSync(transcript()) &&
  setTimeout(() => append({ type: "system", subtype: "stop_hook_summary", hookErrors: [], preventedContinuation: false, timestamp: now() }), 150);

// --- what a session does, hook by hook -------------------------------------------------------

let promptId;
const submit = (prompt) => runHooks("UserPromptSubmit", { prompt, prompt_id: promptId });
const prompt = (text) => {
  promptId = randomUUID();
  submit(text);
};

const running = (type, ids) => ids.map((id) => ({ id, type, status: "running", description: "stand-in" }));

/** The end of a turn, and the internal agent that ends right after it. */
function stop(agents = [], shells = []) {
  const background_tasks = [...running("subagent", agents), ...running("shell", shells)];
  runHooks("Stop", { background_tasks, stop_hook_active: false });
  runHooks("SubagentStop", { agent_id: "internal", agent_type: "" });
}

/** The turn that runs, if one does, and the dialog on screen. */
let turn = null;
let dialog = null;
let queued = 0;
/** The turn takes the messages typed during it. */
let merging = false;

const say = (text) => {
  console.log(text);
  input.prompt();
};

function work(ms, end) {
  turn = setTimeout(() => {
    turn = null;
    end();
  }, ms);
}

function longTurn(ms) {
  work(ms, () => {
    if (merging) append(entry("assistant", "reply to both"));
    merging = false;
    stop();
    hooksDone();
    say("turn done");
    // A queued message is taken up with no hook of its own.
    if (queued > 0) takeQueued(ms);
  });
}

function takeQueued(ms) {
  queued -= 1;
  queueLine("dequeue");
  longTurn(ms);
}

function interrupt() {
  clearTimeout(turn);
  turn = null;
  merging = false;
  if (existsSync(transcript())) append(entry("user", [{ type: "text", text: "[Request interrupted by user]" }]));
  runHooks("Interrupt", { reason: "stop", source: "user" });
  say("interrupted");
  if (queued > 0) takeQueued(500);
}

function ask(tool, agent, allowed, refused) {
  const by = agent && { agent_id: agent, agent_type: "general-purpose" };
  runHooks("PermissionRequest", { tool_name: tool, ...by });
  dialog = {
    answer(yes) {
      dialog = null;
      if (yes) allowed(by);
      else refused(by);
    },
  };
  say("allow? 1 yes, 3 no");
}

function agentAsks(ms, agent, done) {
  ask(
    "Bash",
    agent,
    (by) => {
      say("allowed");
      setTimeout(() => {
        runHooks("PostToolUse", { tool_name: "Bash", ...by });
        runHooks("PostToolBatch", by);
        done();
      }, ms);
    },
    (by) => {
      runHooks("PostToolBatch", by);
      done();
    },
  );
}

function subagent(ms, asks, peer) {
  const agent = randomUUID().slice(0, 17);
  const named = { agent_id: agent, agent_type: "general-purpose" };
  runHooks("PostToolUse", { tool_name: "Agent" });
  runHooks("SubagentStart", named);
  runHooks("PostToolBatch", {});
  const done = () => {
    runHooks("SubagentStop", { ...named, background_tasks: [] });
    // The session wakes a moment later by itself.
    setTimeout(() => {
      prompt("<task-notification>the agent is done</task-notification>");
      work(ms, () => {
        stop();
        say("agent reported");
      });
    }, THINKS);
  };
  const end = () => {
    stop([agent]);
    if (peer) hooksDone();
    say("agent running");
    setTimeout(() => (asks ? agentAsks(ms, agent, done) : done()), ms);
  };
  if (peer) takePeerMessage(end);
  else end();
}

/** The subagent waits for its command: its first run ends, a second one when the command does. */
function subagentShell(ms) {
  const agent = randomUUID().slice(0, 17);
  const shell = `b${randomUUID().slice(0, 8)}`;
  const named = { agent_id: agent, agent_type: "general-purpose" };
  const agentStop = (shells) =>
    runHooks("SubagentStop", { ...named, background_tasks: [...running("subagent", [agent]), ...running("shell", shells)] });
  const wake = (text, shells, then) => {
    prompt(text);
    setTimeout(() => {
      stop([], shells);
      then();
    }, THINKS);
  };
  const later = (steps) => steps.reduceRight((next, step) => () => setTimeout(() => step(next), THINKS), () => {})();

  runHooks("PostToolUse", { tool_name: "Agent" });
  runHooks("SubagentStart", named);
  runHooks("PostToolBatch", {});
  stop([agent]);
  say("agent running");
  later([
    (next) => {
      runHooks("PostToolUse", { tool_name: "Bash", ...named, tool_response: { backgroundTaskId: shell } });
      agentStop([shell]);
      next();
    },
    (next) => wake("<agent-message>waiting for a command</agent-message>", [shell], next),
    () =>
      setTimeout(() => {
        runHooks("SubagentStart", named);
        agentStop([]);
        later([() => wake("<task-notification>the agent is done</task-notification>", [], () => say("agent reported"))]);
      }, ms),
  ]);
}

/** Such a message waits for a tool to end; its hook runs only when the turn takes it. */
function takePeerMessage(end) {
  queueLine("enqueue", "from another session");
  work(1500, () => {
    runHooks("PostToolUse", { tool_name: "Bash" });
    runHooks("PostToolBatch", {});
    submit("from another session");
    queueLine("remove", "from another session");
    work(1000, end);
  });
}

/** Before it does anything: long enough for the application to see the turn begin. */
const THINKS = 500;
const after = (act) => (ms) => {
  say("thinking");
  work(THINKS, () => act(ms));
};

const scenarios = {
  "!turn": (ms) => {
    say("working");
    longTurn(ms);
  },
  "!merged": (ms) => {
    merging = true;
    say("working");
    longTurn(ms);
  },
  "!ask": after((ms) =>
    ask(
      "Bash",
      undefined,
      () => {
        say("allowed");
        work(ms, () => {
          runHooks("PostToolUse", { tool_name: "Bash" });
          runHooks("PostToolBatch", {});
          stop();
          say("tool done");
        });
      },
      () => {
        runHooks("Interrupt", { reason: "permission_denied", source: "user" });
        say("refused");
      },
    ),
  ),
  "!agent": after((ms) => subagent(ms, false)),
  "!agentask": after((ms) => subagent(ms, true)),
  "!agentpeer": after((ms) => subagent(ms, false, true)),
  "!agentshell": after(subagentShell),
  "!fail": after(() => {
    runHooks("StopFailure", { error: "server_error" });
    say("failed");
  }),
};

function refuses(wanted) {
  const file = join(claudeDir, "refuse-resume");
  return existsSync(file) && readFileSync(file, "utf8").trim() === wanted;
}

if (resumed !== undefined && (!existsSync(transcript()) || refuses(resumed))) {
  console.log(`No conversation found with session ID: ${resumed}`);
  runHooks("SessionEnd", { reason: "other" });
  process.exit(1);
}

function exchange(text) {
  append(entry("user", text));
  if (pendingTitle) rename(pendingTitle);
  pendingTitle = undefined;
  append(entry("assistant", `reply: ${text}`));
  console.log(`reply: ${text}`);
}

if (printed !== undefined) {
  start("startup");
  exchange(printed);
  runHooks("SessionEnd", { reason: "other" });
  process.exit(0);
}

// The console was closed, as when DogEar ends the tab: Claude Code runs its hooks and leaves.
let closing = false;
process.on("SIGHUP", () => {
  closing = true;
  const state = process.env.DOGEAR_STATE_DIR ?? "";
  const history = join(state, "history");
  const texts = existsSync(history) ? readdirSync(history).map((file) => readFileSync(join(history, file), "utf8")) : [];
  const saved = { state: json(join(state, "state.json")), history: texts.join("") };
  appendFileSync(join(claudeDir, "closed.log"), `${JSON.stringify({ tab: process.env.DOGEAR_TAB_ID, id, saved })}\n`);
  if (process.env.FAKE_CLAUDE_STAYS) return;
  runHooks("SessionEnd", { reason: "other" });
  process.exit(129);
});

const input = createInterface({ input: process.stdin, output: process.stdout, prompt: "claude> " });
let reason = "other";
// A dialog takes a digit or Esc at once, without Enter.
process.stdin.on("keypress", (char, key) => {
  if (dialog && /^[1-3]$/.test(char ?? "")) {
    input.write(null, { ctrl: true, name: "u" });
    dialog.answer(char !== "3");
  } else if (key?.name === "escape") {
    if (dialog) dialog.answer(false);
    else if (turn) interrupt();
  }
});
input.on("line", (line) => {
  const text = line.trim();
  const [word, ...rest] = text.split(" ");
  if (dialog) return dialog.answer(true);
  if (word === "/exit") {
    reason = "prompt_input_exit";
    return input.close();
  }
  if (word === "!die") process.exit(3);
  if (word === "/clear") {
    runHooks("SessionEnd", { reason: "clear" });
    id = randomUUID();
    pendingTitle = undefined;
    start("clear");
  } else if (word === "/resume" && rest.length) {
    runHooks("SessionEnd", { reason: "resume" });
    id = rest[0];
    start("resume");
  } else if (word === "/compact") {
    if (existsSync(transcript())) append(entry("user", "summary of the conversation", { isCompactSummary: true }));
    runHooks("SubagentStop", { agent_id: "internal", agent_type: "" });
    start("compact");
  } else if (word === "/rename" && rest.length) {
    const title = rest.join(" ");
    if (existsSync(transcript())) rename(title);
    else pendingTitle = title;
    console.log(`renamed to ${title}`);
  } else if (text === "!nested") {
    spawnSync(process.execPath, [process.argv[1], "-p", "nested question"], { stdio: "inherit" });
    console.log("nested run done");
  } else if (word === "!inner") {
    const run = [process.execPath, process.argv[1], "-p", "inner question", "--as-cli"];
    const through = rest.join(" ");
    const [program, ...args] = through ? [through, ...run] : run;
    const result = spawnSync(program, args, { encoding: "utf8" });
    console.log(result.status === 0 ? "inner run done" : `inner run failed: ${result.error?.message ?? result.stdout}`);
  } else if (scenarios[word]) {
    prompt(text);
    scenarios[word](Number(rest[0] ?? 1000));
  } else if (text && turn) {
    // The same prompt id as the turn that runs, taken into it or not.
    submit(text);
    queueLine("enqueue", text);
    if (merging) {
      queueLine("dequeue");
      append(entry("user", text));
    } else queued += 1;
  } else if (text) {
    prompt(text);
    exchange(text);
    stop();
  }
  input.prompt();
});
input.on("close", () => {
  if (closing || process.env.FAKE_CLAUDE_STAYS) return;
  runHooks("SessionEnd", { reason });
  process.exit(0);
});
start(resumed === undefined ? "startup" : "resume");
input.prompt();

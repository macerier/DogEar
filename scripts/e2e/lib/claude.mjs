// What the scenarios about Claude tabs share: the test folders, the profiles that run the
// stand-in, what it logged and the parts of the page they click.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { folders } from "../suites/basic.mjs";
import * as app from "./app.mjs";
import { check, gone, tree, until, waitExit } from "./harness.mjs";
import { node } from "./terminal.mjs";

export const claudeProfile = (claude, id, name, args = [], more = {}) => ({
  id,
  name,
  kind: "claude",
  command: node("claude.mjs", ...args),
  env: { FAKE_CLAUDE_DIR: claude },
  ...more,
});

/** A launcher like a user's own, for `cmd`; without `forward` it drops its arguments. */
export function launcher(file, forward) {
  writeFileSync(file, `@${node("claude.mjs")}${forward ? " %*" : ""}\r\n`);
  return `"${file}"`;
}

export function writeSettings(state, profiles, shell = "cmd") {
  const settings = { version: 2, shell, profiles: [{ id: "shell", name: "Shell" }, ...profiles] };
  writeFileSync(join(state, "settings.json"), JSON.stringify(settings));
}

/** A state folder with Claude profiles that run the stand-in, and the folders they work in. */
export function claudeSetup(dir, profiles = (claude) => [claudeProfile(claude, "claude", "Claude")], stateName = "state") {
  const [state, claude, work, other, bin] = folders(dir, stateName, "claude", "work", "other", "bin");
  writeSettings(state, profiles(claude));
  // The `claude` the application finds on its PATH to ask for the version.
  launcher(join(bin, "claude.cmd"), true);
  return { state, claude, work, other, bin };
}

/** The PATH with the stand-in as the only `claude`: a real `claude.exe` would be found first. */
function standInPath(bin) {
  const name = Object.keys(process.env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  const others = (process.env[name] ?? "")
    .split(delimiter)
    .filter((dir) => dir && !["claude.exe", "claude.cmd"].some((file) => existsSync(join(dir, file))));
  return { [name]: [bin, ...others].join(delimiter) };
}

export const startWith = ({ state, claude, bin, args = [] }, env = {}) =>
  app.start(state, { args: ["--claude-dir", claude, ...args], env: { ...standInPath(bin), ...env } });

export const samePath = (a, b) => resolve(a).toLowerCase() === resolve(b).toLowerCase();

/** Whether a logged start was given the application's plugin, and nothing else as one. */
export const followed = ({ state }, { plugins }) =>
  plugins.length === 1 && samePath(plugins[0], join(state, "claude-plugin-interrupt"));

export const projectsFolder = (claude, cwd) => join(claude, "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"));

/** The session starts the stand-in logged, oldest first. */
export function starts({ claude }) {
  const log = join(claude, "stand-in.log");
  if (!existsSync(log)) return [];
  return readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
}

/** Waits for the next session start of a tab after the first `after` lines of the log. */
export const nextStart = (folder, tab, after = 0, timeout = 30_000) =>
  until("a session start in the stand-in's log", () => starts(folder).slice(after).find((s) => s.tab === tab), timeout);

/** Opens a tab and returns it with the start the stand-in logged for it. */
export async function newClaudeTab(one, folder, project, profile = "claude") {
  const after = starts(folder).length;
  const snapshot = await app.command(one, "tabCreate", project.id, profile);
  const tab = snapshot.projects.find((p) => p.id === project.id).activeTabId;
  await app.running(one, [tab]);
  const started = await nextStart(folder, tab, after);
  await app.sees(one, /claude> /, 30_000);
  return { tab, id: started.id, started };
}

/** Types a message and waits for the answer and for the app to have seen the conversation. */
export async function say(one, tab, text) {
  await app.type(one, text);
  await app.sees(one, new RegExp(`reply: ${text}`));
  await until("the conversation to be seen", async () => (await tabOf(one, tab)).hadConversation);
}

export const tabOf = async (one, id) =>
  (await app.ui(one)).snapshot.projects.flatMap((p) => p.tabs).find((t) => t.id === id);

export const holds = (one, tab, field, value) =>
  until(`${field} of the tab to be ${value}`, async () => (await tabOf(one, tab))[field] === value);

export const titleShown = (one, title) =>
  until(`the title "${title}" in the tab bar`, () =>
    app.evaluate(
      one,
      `[...document.querySelectorAll("button[role=tab]")].some((b) => b.title.startsWith(${JSON.stringify(`${title} (`)}))`,
    ),
  );

export const notices = async (one) => (await app.ui(one)).notices;

/** Clicks the first enabled button with this label (or text), waiting for it. */
export const click = (one, label, within = "document") =>
  until(`the "${label}" button`, () =>
    app.evaluate(
      one,
      `(() => {
        const wanted = ${JSON.stringify(label)};
        const button = [...${within}.querySelectorAll("button")].find(
          (b) => !b.disabled && (b.getAttribute("aria-label") === wanted || b.textContent.trim() === wanted));
        button?.click();
        return !!button;
      })()`,
    ),
  );

export const pageSays = (one, text) =>
  until(`"${text}" on the page`, () =>
    app.evaluate(one, `document.body.textContent.includes(${JSON.stringify(text)})`),
  );

/** Types into the field of the profile form that has this label. */
export async function fill(one, label, value) {
  await until(`the field ${label}`, () =>
    app.evaluate(
      one,
      `(() => {
        const input = [...document.querySelectorAll("form label")]
          .find((l) => l.querySelector("span")?.textContent === ${JSON.stringify(label)})?.querySelector("input");
        if (!input) return false;
        input.value = ${JSON.stringify(value)};
        input.dispatchEvent(new Event("input", { bubbles: true }));
        return true;
      })()`,
    ),
  );
}

export async function installHook(one) {
  await click(one, "Settings");
  await click(one, "Install");
  await click(one, "Confirm installation");
  await pageSays(one, "On. A Claude started by hand");
  await app.evaluate(one, "__dogear.closeSettings()");
}

/** Closes the application, answering the page's question when its tabs are busy. */
export async function quit(one) {
  app.checkPage(one);
  const all = await tree(one.pid);
  await app.askToClose(one);
  await until("the exit or the question", async () => {
    if (one.exitCode !== null) return true;
    return (await app.ui(one)).dialog?.type === "closeApp";
  });
  // The page can be gone before it answers.
  if (one.exitCode === null) await app.evaluate(one, "__dogear.confirmDialog(); 0").catch(() => {});
  check((await waitExit(one)) === 0, `exit code ${one.exitCode}`);
  await gone(all);
}

export async function restart(one, folder, env) {
  await quit(one);
  return startWith(folder, env);
}

export const savedState = ({ state }) => JSON.parse(readFileSync(join(state, "state.json"), "utf8"));

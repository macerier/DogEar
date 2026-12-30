import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import * as app from "../lib/app.mjs";
import { alive, check, dialogWindow, gone, tree, until, waitExit, win, onScreen } from "../lib/harness.mjs";
import { addProject, cmdState, folders } from "./basic.mjs";

async function busyApp(dir, tabs = 1) {
  const state = cmdState(dir);
  const [a] = folders(dir, "alpha");
  const one = await app.start(state);
  await addProject(one, a, tabs);
  await app.type(one, "ping -n 200 127.0.0.1");
  await app.sees(one, /127\.0\.0\.1: bytes/);
  return { one, state };
}

const dialog = (one) => app.ui(one).then((s) => s.dialog);
const click = (one, label) =>
  app.evaluate(one, `[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === ${label}).click()`);

async function busyClose(dir) {
  const { one, state } = await busyApp(dir);
  await app.askToClose(one);
  const asked = await until("the dialog", () => dialog(one));
  check(asked.type === "closeApp", `dialog ${asked.type}`);
  check(asked.items[0].processes.some((p) => /ping/i.test(p)), "ping not listed");
  await app.evaluate(one, "__dogear.cancelDialog()");
  await app.evaluate(one, "new Promise((r) => setTimeout(r, 3500))");
  check(one.exitCode === null, "closed after cancel");
  check(!(await win("windows", one.pid)).some((w) => w.cls === "#32770" && w.visible), "native dialog after ack");
  await app.askToClose(one);
  await until("the dialog", () => dialog(one));
  app.checkPage(one);
  const all = await tree(one.pid);
  await app.evaluate(one, "setTimeout(() => __dogear.confirmDialog(), 100)");
  check((await waitExit(one)) === 0, `exit code ${one.exitCode}`);
  await gone(all);
  check(JSON.parse(readFileSync(join(state, "state.json"), "utf8")).projects.length === 1, "not saved");
}

/** Asks again, and waits for the page to have heard of it. */
async function askAgain(one, round) {
  await app.askToClose(one);
  await until("the next question", () =>
    app.evaluate(one, `__dogear.closeRound === ${round} && __dogear.current?.dialog?.type !== "stopping"`),
  );
  await until("the dialog", () => dialog(one));
}

const stays = async (one, what) => {
  await app.evaluate(one, "new Promise((r) => setTimeout(r, 2000))");
  check(one.exitCode === null, what);
};

async function olderAnswers(dir) {
  const { one } = await busyApp(dir);
  await app.askToClose(one);
  await until("the dialog", () => dialog(one));
  await askAgain(one, 2);
  // As an answer to the first question would arrive, had it crossed the second request.
  await app.evaluate(one, "__dogear.backend.closeConfirm(1)");
  await stays(one, "an older 'Close' closed the application");
  await app.evaluate(one, "__dogear.backend.closeCancel(1)");
  app.checkPage(one);
  const all = await tree(one.pid);
  await app.evaluate(one, "setTimeout(() => __dogear.confirmDialog(), 100)");
  check((await waitExit(one)) === 0, `exit code ${one.exitCode}`);
  await gone(all);
}

async function slowAnswer(dir) {
  const { one } = await busyApp(dir);
  // Holds the first "Close" on its way out, as a slow disk would.
  await app.evaluate(
    one,
    `(() => { const real = __dogear.saveViews.bind(__dogear);
       __dogear.saveViews = async () => { __dogear.saveViews = real; await new Promise((r) => (window.__go = r)); return real(); }; })()`,
  );
  await app.askToClose(one);
  await until("the dialog", () => dialog(one));
  await app.evaluate(one, "void __dogear.confirmDialog()");
  await until("the answer on its way", () => app.evaluate(one, "!!window.__go"));
  await askAgain(one, 2);
  await app.evaluate(one, "__go(), 0");
  await stays(one, "the first answer closed although a newer question is open");
  check((await dialog(one))?.type === "closeApp", "the newer question is gone");
  await app.evaluate(one, "__dogear.cancelDialog()");
  await stays(one, "closed after cancel");
  await app.askToClose(one);
  await until("the dialog", () => dialog(one));
  app.checkPage(one);
  const all = await tree(one.pid);
  await app.evaluate(one, "setTimeout(() => __dogear.confirmDialog(), 100)");
  check((await waitExit(one)) === 0, `exit code ${one.exitCode}`);
  await gone(all);
}

async function frozenPage(dir) {
  const { one } = await busyApp(dir);
  // The page can not answer while this runs.
  one.page.send("Runtime.evaluate", { expression: "const end = Date.now() + 25000; while (Date.now() < end);" }).catch(() => {});
  await app.askToClose(one);
  const native = await dialogWindow(one);
  await win("close", native.hwnd);
  await until("the dialog to close", async () =>
    !(await win("windows", one.pid)).some((w) => w.cls === "#32770" && w.visible));
  check(one.exitCode === null, "closed although cancelled");
}

async function forcedKill(dir) {
  const { one } = await busyApp(dir, 3);
  const all = await tree(one.pid);
  check(all.some((p) => /ping/i.test(p.name)), "no ping in the tree");
  one.child.kill("SIGKILL");
  await gone(all);
  return `${all.length} processes ended with the application`;
}

async function reload(dir) {
  const { one } = await busyApp(dir, 2);
  const old = (await tree(one.pid)).filter((p) => /^(cmd|ping)\.exe$/i.test(p.name));
  await one.page.send("Page.enable");
  await one.page.send("Page.reload");
  await gone(old);
  await app.ready(one);
  await until("new terminals", async () => (await app.shells(one)).length === 2);
}

async function rendererCrash(dir) {
  const { one, state } = await busyApp(dir);
  const stored = () => JSON.parse(readFileSync(join(state, "state.json"), "utf8")).projects;
  await until("the first save", () => stored()[0]?.tabs.length === 1);
  const before = JSON.stringify(stored());
  const all = await tree(one.pid);
  const old = all.filter((p) => /^(cmd|ping)\.exe$/i.test(p.name));
  const renderers = all.filter((p) => p.renderer);
  check(renderers.length > 0, "no renderer process found");
  await win("kill", 0, renderers.map((p) => `${p.pid}:${p.created}`).join(","));
  await gone(old);
  await until("a new terminal", async () => (await app.shells(one)).length === 1);
  check((await alive([{ ...all[0] }])).length === 1, "the application ended");
  check(JSON.stringify(stored()) === before, "the saved projects or tabs changed");
}

async function lastSaveFails(dir) {
  const state = cmdState(dir);
  const [a] = folders(dir, "alpha");
  const one = await app.start(state);
  await app.command(one, "projectAdd", a);
  const file = join(state, "state.json");
  await until("the first save", () => existsSync(file));
  rmSync(file);
  mkdirSync(join(file, "in-the-way"), { recursive: true });
  await app.command(one, "projectRename", (await app.ui(one)).snapshot.activeProjectId, "renamed");
  await app.askToClose(one);
  const native = await dialogWindow(one);
  check(one.exitCode === null, "closed without saving");
  rmSync(file, { recursive: true });
  // Dismissing the dialog tries again.
  await win("close", native.hwnd);
  check((await waitExit(one)) === 0, `exit code ${one.exitCode}`);
  check(JSON.parse(readFileSync(file, "utf8")).projects[0].name === "renamed", "not saved");
}

async function endSession(dir) {
  const { one, state } = await busyApp(dir);
  await app.command(one, "projectRename", (await app.ui(one)).snapshot.activeProjectId, "renamed");
  const all = await tree(one.pid);
  // Windows sends the message to every top-level window; this is the one the event loop watches.
  const target = (await win("windows", one.pid)).find((w) => w.cls === "Tao Thread Event Target");
  await win("endsession", target.hwnd);
  await waitExit(one);
  await gone(all);
  check(!(await win("windows", one.pid)).length, "a window is left");
  check(JSON.parse(readFileSync(join(state, "state.json"), "utf8")).projects[0].name === "renamed", "not saved");
}

export default [
  ["close with a busy terminal", busyClose],
  ["close: an answer to an older question does nothing", olderAnswers],
  ["close: a slow answer leaves the newer question", slowAnswer],
  ["close with a frozen page", onScreen(frozenPage)],
  ["forced kill leaves no orphans", forcedKill],
  ["page reload ends old terminals", reload],
  ["renderer crash ends old terminals", rendererCrash],
  ["Windows ends the session", endSession],
  ["close when the last save fails", onScreen(lastSaveFails)],
];

// The first start of this version over what the previous version left, then a day with it and a restart.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import * as app from "../lib/app.mjs";
import {
  claudeSetup, claudeProfile, click, nextStart, projectsFolder, quit, starts, startWith,
} from "../lib/claude.mjs";
import { check, sleep, until } from "../lib/harness.mjs";
import { folders } from "./basic.mjs";

// The tabs of each project; a capital starts a Claude tab, with the hours its conversation rests.
const PROJECTS = {
  alpha: [["s1"], ["c1", 8], ["c2", 0.1], ["c3", 0.1], ["c4", 9]],
  beta: [["s2"], ["c5", 8], ["c6", 0.1], ["s3"]],
  gamma: [["c7", 0.1], ["s4"], ["s5"]],
};

const WT = (more) =>
  JSON.stringify({
    copyOnSelect: true,
    defaultProfile: "Sample",
    profiles: {
      list: [{ name: "Sample", font: { face: "Consolas", size: 12, weight: "light" }, cursorShape: "underscore", colorScheme: "Campbell", ...more }],
    },
  });

/** What the previous version saved: state version 1, settings version 2 and the transcripts. */
function previousVersion(dir) {
  const folder = claudeSetup(dir);
  const [root] = folders(dir, "projects");
  const ids = {};
  const sessions = {};
  const projects = Object.entries(PROJECTS).map(([name, tabs]) => {
    const [path] = folders(root, name);
    const list = tabs.map(([letter, hours]) => {
      const id = (ids[letter] = randomUUID());
      const claude = hours !== undefined;
      if (claude) {
        sessions[letter] = randomUUID();
        transcript(folder, path, sessions[letter], `about ${letter}`, hours);
      }
      return {
        id,
        profileId: claude ? "claude" : "shell",
        cwd: path,
        title: claude ? `session ${letter}` : null,
        claudeSessionId: sessions[letter] ?? null,
        sessionTitle: claude ? `about ${letter}` : null,
        hadConversation: claude,
      };
    });
    return { id: randomUUID(), name, path, activeTabId: list.at(-1).id, tabs: list, lastClaudeProfileId: "claude" };
  });
  projects[0].activeTabId = ids.s1;
  const state = {
    version: 1,
    activeProjectId: projects[0].id,
    projects,
    window: null,
    panels: { sidebarWidth: 280, bottomVisible: false, bottomHeight: 200 },
  };
  const settings = {
    version: 2,
    shell: "cmd",
    defaultProfileId: "shell",
    scrollback: 7000,
    webglLimit: 8,
    fontFamily: "Cascadia Mono, Consolas, monospace",
    fontSize: 14,
    confirmMultilinePaste: true,
    profiles: [{ id: "shell", name: "Shell" }, claudeProfile(folder.claude, "claude", "Claude")],
  };
  // Not as the application would write them, so that a copy can not pass for a rewrite.
  writeFileSync(join(folder.state, "state.json"), `${JSON.stringify(state, null, 4)}\r\n`);
  writeFileSync(join(folder.state, "settings.json"), `${JSON.stringify(settings, null, 3)}\r\n`);
  const wt = join(dir, "wt-sample.json");
  writeFileSync(wt, WT());
  return { folder: { ...folder, args: ["--wt-settings", wt] }, wt, state, settings, ids, sessions, projects };
}

function transcript({ claude }, cwd, id, title, hours) {
  const into = projectsFolder(claude, cwd);
  mkdirSync(into, { recursive: true });
  const timestamp = new Date(Date.now() - hours * 3_600_000).toISOString();
  const line = (type, content) =>
    ({ sessionId: id, type, message: { role: type, content }, cwd, entrypoint: "cli", timestamp, uuid: randomUUID() });
  const lines = [line("user", "hello"), line("assistant", "hello"), { sessionId: id, type: "custom-title", customTitle: title }];
  writeFileSync(join(into, `${id}.jsonl`), lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
}

const KEPT = ["id", "profileId", "cwd", "title", "claudeSessionId", "sessionTitle", "hadConversation"];
const shape = (snapshot) => ({
  activeProjectId: snapshot.activeProjectId,
  // An older state has no height for the file tree, and no sections.
  panels: { filesHeight: 220, ...snapshot.panels, sections: undefined },
  projects: snapshot.projects.map((p) => ({
    id: p.id,
    name: p.name,
    path: p.path,
    activeTabId: p.activeTabId,
    groups: p.groups,
    tabs: p.tabs.map((t) => Object.fromEntries([...KEPT, "groupId"].map((k) => [k, t[k] ?? null]))),
  })),
});

const snapshotOf = async (one) => (await app.ui(one)).snapshot;
const status = async (one, tab) => (await app.ui(one)).statuses[tab];
const reads = (one, tab, wanted, attention = false) =>
  until(`a session to read ${wanted}${attention ? " with attention" : ""}`, async () => {
    const now = await status(one, tab);
    return now?.state === wanted && now.attention === attention;
  }, 30_000);

/** The Claude tabs of a project on screen resume their sessions and wait. */
async function resumed(one, built, letters, after) {
  for (const letter of letters) {
    const start = await nextStart(built.folder, built.ids[letter], after);
    check(start.source === "resume" && start.id === built.sessions[letter], `${letter} did not resume its session`);
    await reads(one, built.ids[letter], "waiting");
  }
}

async function upgrade(dir) {
  const built = previousVersion(dir);
  const { folder, ids, projects } = built;
  const [alpha, beta, gamma] = projects;
  const original = (name) => readFileSync(join(folder.state, name));
  const before = { state: original("state.json"), settings: original("settings.json") };
  const untouched = () => {
    check(original("state.v1.json").equals(before.state), "state.v1.json is not the old state");
    check(original("settings.v2.json").equals(before.settings), "settings.v2.json is not the old settings");
  };

  // The first start.
  let one = await startWith(folder);
  const first = await snapshotOf(one);
  const old = shape({ ...built.state, projects: projects.map((p) => ({ ...p, groups: [] })) });
  check(JSON.stringify(shape(first)) === JSON.stringify(old), `something was lost: ${JSON.stringify(shape(first)).slice(0, 300)}`);
  check(first.version === 3, `state version ${first.version}`);
  untouched();
  const settings = (await app.ui(one)).settings;
  const { fontFamily, fontSize, fontWeight, colorScheme, cursorShape, copyOnSelect, appearanceImported } = settings;
  check(appearanceImported && copyOnSelect && fontSize === 16 && fontWeight === "300", JSON.stringify(settings).slice(0, 400));
  check(colorScheme === "Campbell" && cursorShape === "underline" && /^Consolas/.test(fontFamily), `${colorScheme} ${cursorShape} ${fontFamily}`);
  check(settings.scrollback === 7000 && settings.profiles.length === 2, "settings were lost");
  await resumed(one, built, ["c1", "c2", "c3", "c4"], 0);

  // Groups.
  await app.command(one, "groupCreate", alpha.id, "Fix", "#6c95e0", [ids.c2, ids.c3]);
  await app.command(one, "groupCreate", alpha.id, "Old", null, [ids.c1]);
  await app.command(one, "tabMove", ids.s1, null, null);
  await app.command(one, "groupCreate", beta.id, "Review", "#4fb6a5", [ids.s3, ids.c6]);
  await app.command(one, "groupCreate", gamma.id, "Later", null, []);
  // Folding a group must not scroll the tree or the bar back to the tab on screen.
  await app.evaluate(one, "(window.__scrolled = 0, Element.prototype.scrollIntoView = () => __scrolled++, 0)");
  const fix = app.project(await snapshotOf(one), "alpha").groups[0].id;
  await app.command(one, "groupUpdate", fix, { collapsed: true });
  await sleep(500);
  check((await app.evaluate(one, "__scrolled")) === 0, "a snapshot with the same tab scrolled to it");
  await app.command(one, "groupUpdate", fix, { collapsed: false });
  await app.command(one, "tabActivate", ids.c2);
  await until("the scroll to another tab", () => app.evaluate(one, "__scrolled > 0"));

  // Statuses, from the hooks of the stand-in.
  await app.running(one, [ids.c2]);
  await app.sees(one, /claude> /, 30_000);
  await app.type(one, "!ask 100");
  await reads(one, ids.c2, "waiting", true);
  await app.command(one, "tabActivate", ids.c3);
  await app.sees(one, /claude> /, 30_000);
  await app.type(one, "!turn 600000");
  await reads(one, ids.c3, "working");
  for (const [project, letters] of [[gamma, ["c7"]], [beta, ["c5", "c6"]]]) {
    const after = starts(folder).length;
    await app.command(one, "projectActivate", project.id);
    await resumed(one, built, letters, after);
  }

  // The Sessions view closes the idle ones.
  await click(one, "Sessions", `document.querySelector(".sidebar")`).catch(() =>
    app.evaluate(one, "__dogear.showSessions()"));
  await until("the view", async () => (await app.ui(one)).sessionsOpen);
  await until("the button", () => app.evaluate(one, `!!document.querySelector(".sessions .by-time button:not(:disabled)")`));
  await app.evaluate(one, `document.querySelector(".sessions .by-time button").click()`);
  const dialog = await until("the question", async () => (await app.ui(one)).dialog);
  const asked = dialog.items.map((i) => i.id).sort().join();
  check(asked === [ids.c1, ids.c4, ids.c5].sort().join(), `not the idle ones: ${dialog.items.map((i) => i.name)}`);
  await app.evaluate(one, "__dogear.confirmDialog()");
  const left = async () => (await snapshotOf(one)).projects.flatMap((p) => p.tabs).map((t) => t.id);
  await until("the idle sessions to close", async () => (await left()).length === 9);
  await app.evaluate(one, "__dogear.hideSessions()");

  // As the user leaves it.
  await app.command(one, "projectActivate", gamma.id);
  await app.command(one, "tabActivate", ids.s4);
  const review = app.project(await snapshotOf(one), "beta").groups[0].id;
  await app.command(one, "groupUpdate", review, { collapsed: true });
  await app.evaluate(one, "__dogear.saveSettings({ ...__ui().settings, fontSize: 18 })");
  await until("the setting", async () => (await app.ui(one)).settings.fontSize === 18);
  const left2b = shape(await snapshotOf(one));
  const look = (await app.ui(one)).settings;
  const orderOf = (name) =>
    left2b.projects.find((p) => p.name === name).tabs.map((t) => Object.keys(ids).find((k) => ids[k] === t.id)).join(" ");
  check(orderOf("alpha") === "c2 c3 s1" && orderOf("beta") === "s2 c6 s3", `${orderOf("alpha")} / ${orderOf("beta")}`);

  // Windows Terminal changes afterwards: nothing is imported a second time.
  writeFileSync(built.wt, WT({ colorScheme: "One Half Light", font: { face: "Courier New", size: 9 } }));
  const after = starts(folder).length;
  await quit(one);
  one = await startWith(folder);
  const again = shape(await snapshotOf(one));
  check(JSON.stringify(again) === JSON.stringify(left2b), `differs after the restart: ${JSON.stringify(again).slice(0, 400)}`);
  check(JSON.stringify((await app.ui(one)).settings) === JSON.stringify(look), "the appearance changed");
  await app.running(one, [ids.s4]);
  check((await app.onTerminal(one, "return terminal.options.fontSize")) === 18, "the terminal is not drawn as before");
  await resumed(one, built, ["c7"], after);
  for (const [project, letters] of [[alpha, ["c2", "c3"]], [beta, ["c6"]]]) {
    await app.command(one, "projectActivate", project.id);
    await resumed(one, built, letters, after);
  }
  untouched();
  await quit(one);
  return `${Object.keys(ids).length} tabs, ${Object.keys(built.sessions).length} sessions`;
}

export default [["upgrade from the previous version: nothing lost, groups and sessions survive a restart", upgrade]];

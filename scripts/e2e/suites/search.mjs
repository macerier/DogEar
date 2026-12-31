// Searching past sessions: in one project, its group and all of them, with and without the
// output of tools, without regard to diacritics, and opening what was found.
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as app from "../lib/app.mjs";
import { claudeSetup, nextStart, notices, projectsFolder, quit, starts, startWith } from "../lib/claude.mjs";
import { check, until } from "../lib/harness.mjs";
import { addProject, folders } from "./basic.mjs";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** An invented transcript: what was asked, the answer and what a tool gave back. */
function fixture(claude, cwd, n, asked, { answer = "ok", tool } = {}) {
  const transcripts = projectsFolder(claude, cwd);
  mkdirSync(transcripts, { recursive: true });
  const line = (type, content) => ({
    type, message: { role: type, content }, cwd, entrypoint: "cli",
    timestamp: `2026-01-0${n}T10:00:00.000Z`, sessionId: id(n),
  });
  const lines = [
    line("user", asked),
    line("assistant", [{ type: "text", text: answer }]),
    ...(tool ? [line("user", [{ type: "tool_result", tool_use_id: "t1", content: tool }])] : []),
  ];
  const file = join(transcripts, `${id(n)}.jsonl`);
  writeFileSync(file, lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
  // Apart by a minute, the higher number the later: the order of the results.
  const changed = new Date(Date.now() - (10 - n) * 60_000);
  utimesSync(file, changed, changed);
}

const SECTION = `document.querySelector('section[aria-label="Past sessions"]')`;
const FIELD = `${SECTION}.querySelector('[aria-label="Search past sessions"]')`;

const type = (one, text) =>
  app.evaluate(
    one,
    `(() => { const f = ${FIELD}; f.focus(); f.value = ${JSON.stringify(text)};
      f.dispatchEvent(new Event("input", { bubbles: true })); })()`,
  );

/** Waits for the end of what runs and for exactly these titles, the latest session first. */
const found = (one, expected) =>
  until(`the results ${expected.join(", ") || "(none)"}`, async () => {
    const seen = await app.evaluate(
      one,
      `({ status: ${SECTION}.querySelector("[role=status]").textContent.trim(),
          titles: [...${SECTION}.querySelectorAll("li.found .title")].map((t) => t.textContent.trim()) })`,
    );
    const ended = expected.length ? `${expected.length} session` : "Nothing found";
    if (seen.titles.join("|") === expected.join("|") && seen.status.startsWith(ended)) return true;
    throw new Error(`${seen.status}: ${seen.titles.join(", ")}`);
  });

const where = (one, scope) =>
  app.evaluate(
    one,
    `(() => { const s = ${SECTION}.querySelector('[aria-label="Where to search"]'); s.value = ${JSON.stringify(scope)};
      s.dispatchEvent(new Event("change", { bubbles: true })); })()`,
  );

const toolOutput = (one) => app.evaluate(one, `${SECTION}.querySelector('.choices input').click()`);

const openResult = (one, title) =>
  app.evaluate(
    one,
    `[...${SECTION}.querySelectorAll("li.found button")].find((b) => b.querySelector(".title").textContent.trim() === ${JSON.stringify(title)}).click()`,
  );

async function search(dir) {
  const folder = claudeSetup(dir);
  const [near, far] = folders(dir, "near", "far");
  fixture(folder.claude, folder.work, 1, "the pond in the garden", { tool: "a quillwort in the listing" });
  fixture(folder.claude, folder.work, 2, "notes for the ședință", { answer: "the pond again" });
  fixture(folder.claude, near, 3, "a pond next door");
  fixture(folder.claude, far, 4, "a pond far away");
  const one = await startWith(folder);
  const other = await addProject(one, near, 0);
  await addProject(one, far, 0);
  const own = await addProject(one, folder.work, 0);
  await app.command(one, "projectGroupCreate", "Demo", null, [own.id, other.id]);

  await app.evaluate(one, `void ${SECTION}.querySelector("h2 button[aria-expanded=false]")?.click()`);
  await type(one, "pond");
  await found(one, ["notes for the ședință", "the pond in the garden"]);
  await where(one, "group");
  await found(one, ["a pond next door", "notes for the ședință", "the pond in the garden"].sort(byWritten));
  await where(one, "all");
  await found(one, ["a pond far away", "a pond next door", "notes for the ședință", "the pond in the garden"].sort(byWritten));

  // Typing on ends what was asked; only the last text answers.
  await type(one, "pon");
  await type(one, "sedinta");
  await found(one, ["notes for the ședință"]);
  await type(one, "quillwort");
  await found(one, []);
  await toolOutput(one);
  await found(one, ["the pond in the garden"]);

  await app.evaluate(one, `${FIELD}.focus()`);
  await app.press(one, "Escape", "Escape", 27);
  await until("the list again", () =>
    app.evaluate(one, `!${FIELD}.value && !${SECTION}.querySelector("li.found, .choices")`),
  );

  // A result of this project, then one of another, which keeps what was found.
  await type(one, "garden");
  await where(one, "project");
  await found(one, ["the pond in the garden"]);
  let count = starts(folder).length;
  await openResult(one, "the pond in the garden");
  const opened = await until("the tab", async () => app.project((await app.ui(one)).snapshot, "work").activeTabId);
  const here = await nextStart(folder, opened, count);
  check(here.args.join(" ").includes(`--resume ${id(1)}`), here.args.join(" "));

  await where(one, "all");
  await type(one, "far away");
  await found(one, ["a pond far away"]);
  count = starts(folder).length;
  await openResult(one, "a pond far away");
  const there = await until("its project on screen", async () => {
    const { snapshot } = await app.ui(one);
    const project = app.project(snapshot, "far");
    return snapshot.activeProjectId === project.id && project.activeTabId;
  });
  const elsewhere = await nextStart(folder, there, count);
  check(elsewhere.args.join(" ").includes(`--resume ${id(4)}`), elsewhere.args.join(" "));
  await found(one, ["a pond far away"]);
  check((await notices(one)).length === 0, "unexpected notices");
  await quit(one);
}

/** The order of the files' dates, the latest first. */
const WRITTEN = ["the pond in the garden", "notes for the ședință", "a pond next door", "a pond far away"];
function byWritten(a, b) {
  return WRITTEN.indexOf(b) - WRITTEN.indexOf(a);
}

export default [["search: past sessions by what was said in them", search]];

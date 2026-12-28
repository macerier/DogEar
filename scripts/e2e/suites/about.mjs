// About in Settings, the version in the sidebar, the note after an update, the check for updates
// against a server of the test, and the copy settings. Nothing here opens a browser or Explorer:
// both are stand-ins.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import * as app from "../lib/app.mjs";
import { claudeSetup, click, notices, pageSays, quit, startWith } from "../lib/claude.mjs";
import { check, root, sleep, until } from "../lib/harness.mjs";
import { cmdState, folders } from "./basic.mjs";

const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const CHANGELOG = "https://github.com/macerier/DogEar/blob/main/CHANGELOG.md";
const TAG = "https://github.com/macerier/DogEar/releases/tag/v";
/** Where to put screenshots, when some are wanted. */
const CAPTURES = process.env.DOGEAR_E2E_CAPTURES;

/** Answers `HEAD` as GitHub does for the latest release; `location` can be changed. */
async function releases() {
  const answer = { location: `${TAG}99.0.10`, delay: 0, asked: [] };
  const server = createServer((request, response) => {
    answer.asked.push(`${request.method} ${request.url} ${request.headers["user-agent"]}`);
    setTimeout(() => response.writeHead(302, { Location: answer.location, "Content-Length": 0 }).end(), answer.delay);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  answer.url = `http://127.0.0.1:${server.address().port}/releases/latest`;
  answer.close = () => {
    server.closeAllConnections();
    return new Promise((done) => server.close(done));
  };
  return answer;
}

/** Records what would have gone to the browser or to Explorer. */
const standIns = (one) =>
  app.evaluate(
    one,
    `(() => {
      window.__opened = [];
      __dogear.backend.openUrl = async (url) => void window.__opened.push(url);
      __dogear.backend.openDataFolder = async () => void window.__opened.push("data folder");
    })()`,
  );
const opened = (one) => app.evaluate(one, "window.__opened");

const about = (one) => app.evaluate(one, `document.querySelector("#about-title")?.closest("section").innerText ?? ""`);
const says = (one, text) => until(`"${text}" under About`, async () => (await about(one)).includes(text));

async function capture(one, name, clip) {
  if (!CAPTURES) return;
  await sleep(500);
  const { data } = await one.page.send("Page.captureScreenshot", { format: "png", ...(clip && { clip }) });
  writeFileSync(join(CAPTURES, name), Buffer.from(data, "base64"));
}

const box = (one, selector) =>
  app.evaluate(one, `document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().toJSON()`);

async function section(dir) {
  const folder = claudeSetup(dir);
  const server = await releases();
  const one = await startWith(folder, { DOGEAR_E2E_UPDATE_URL: server.url });
  await standIns(one);
  check(!(await notices(one)).some((n) => n.code === "whats_new"), "a new installation was told of an update");

  // The sidebar at its narrowest: the version and the gear stay inside it.
  await app.evaluate(one, "__dogear.resizeSidebar(160)");
  await until("the narrow sidebar", async () => (await box(one, ".sidebar")).width <= 161);
  const side = await box(one, ".sidebar");
  for (const part of [".sidebar .gear", ".sidebar .version"]) {
    const { left, right, bottom, width } = await box(one, part);
    check(width > 0 && left >= side.left && right <= side.right && bottom <= side.bottom, `${part} is pushed out`);
  }
  const height = 190;
  await capture(one, "sidebar-narrow.png", { x: 0, y: side.bottom - height, width: 320, height, scale: 1.5 });

  await click(one, `v${version}, about DogEar`);
  await says(one, "new enough to resume sessions");
  const text = await about(one);
  for (const part of [`DogEar ${version}`, "Local build", folder.state, "2.1.358"]) {
    check(text.includes(part), `About lacks ${part}: ${text}`);
  }
  check(await app.evaluate(one, `document.activeElement.id === "about-title"`), "About does not have the focus");
  const view = await box(one, ".settings");
  const at = await box(one, "#about-title");
  check(at.top >= view.top && at.bottom <= view.bottom, `About is not in view: ${at.top}`);
  // All of it, although the sections above grow after the view opens.
  await until("the whole section in view", async () => {
    const whole = await app.evaluate(one, `document.querySelector("#about-title").closest("section").getBoundingClientRect().toJSON()`);
    return whole.bottom <= view.bottom + 1;
  });
  check(server.asked.length === 0, `asked without the button: ${server.asked}`);
  await capture(one, "about.png", { x: 0, y: 0, width: view.width, height: view.height, scale: 0.8 });

  for (const label of ["Changelog", "Open folder"]) await click(one, label);
  await until("both", async () => (await opened(one)).length === 2);
  check((await opened(one)).join(" ") === `${CHANGELOG} data folder`, (await opened(one)).join(" "));

  // A double press while the answer is on its way.
  server.delay = 700;
  await app.evaluate(
    one,
    `(() => {
      const button = [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Check for updates");
      button.click();
      button.click();
    })()`,
  );
  await says(one, `DogEar 99.0.10 is available. You have ${version}.`);
  check(server.asked.join("|") === "HEAD /releases/latest DogEar", server.asked.join("|"));
  await capture(one, "about-newer.png", { x: 0, y: 0, width: view.width, height: view.height, scale: 0.8 });
  await click(one, "Open release page");
  await until("the page", async () => (await opened(one)).at(-1) === `${TAG}99.0.10`);
  server.delay = 0;

  for (const [location, said] of [
    [`${TAG}0.0.1`, "You have the latest version."],
    ["https://github.com/macerier/DogEar/releases", "No release has been published yet."],
    ["https://example.com/", "GitHub's answer could not be read."],
  ]) {
    server.location = location;
    await click(one, "Check for updates");
    await says(one, said);
  }
  await server.close();
  await click(one, "Check for updates");
  await says(one, "Could not reach GitHub.");
  await quit(one);
  return "version, build, data folder, Claude Code, links and every answer of the update check";
}

const told = async (one) => (await notices(one)).filter((n) => n.code === "whats_new");

async function afterAnUpdate(dir) {
  const state = cmdState(dir);
  const last = () => readFileSync(join(state, "last-version"), "utf8");
  const restart = async (one) => {
    await quit(one);
    return app.start(state);
  };
  let one = await app.start(state);
  check((await told(one)).length === 0 && last() === version, "a new installation");
  const [work] = folders(dir, "work");
  await app.command(one, "projectAdd", work);

  // A version that did not write the file left a state behind.
  await quit(one);
  rmSync(join(state, "last-version"));
  one = await app.start(state);
  await pageSays(one, `DogEar was updated to ${version}.`);
  check(last() === version, last());
  await standIns(one);
  await click(one, "Changelog", `document.querySelector(".notices")`);
  await until("the changelog", async () => (await opened(one))[0] === CHANGELOG);
  await click(one, "Dismiss", `document.querySelector('[data-code="whats_new"]')`);
  await until("the note to go", async () => (await told(one)).length === 0);
  one = await restart(one);
  check((await told(one)).length === 0, "told twice");

  writeFileSync(join(state, "last-version"), "0.1.1");
  one = await restart(one);
  check((await told(one)).length === 1 && last() === version, "an older version in the file");
  one = await restart(one);
  check((await told(one)).length === 0, "told twice after an older version");
  await quit(one);
}

async function copySettings(dir) {
  const [state] = folders(dir, "state");
  const theirs = { copyOnSelect: true, cleanCopiedText: false, trimClaudeIndent: false, confirmMultilinePaste: false };
  const file = () => JSON.parse(readFileSync(join(state, "settings.json"), "utf8"));
  writeFileSync(
    join(state, "settings.json"),
    JSON.stringify({ version: 3, shell: "cmd", appearanceImported: true, fontSize: 16, ...theirs }),
  );
  const one = await app.start(state);
  await click(one, "Settings");
  const boxes = `[...document.querySelectorAll('form[aria-labelledby="copy-title"] input')]`;
  const shown = await app.evaluate(one, `${boxes}.map((b) => b.checked)`);
  check(JSON.stringify(shown) === "[true,false,false,false]", JSON.stringify(shown));
  await app.evaluate(one, `${boxes}[3].click()`);
  await click(one, "Save copy and paste");
  await until("the file", () => file().confirmMultilinePaste === true);
  const now = file();
  check(now.copyOnSelect && !now.cleanCopiedText && !now.trimClaudeIndent && now.fontSize === 16, JSON.stringify(now));
  await app.evaluate(one, `document.querySelector("#copy-title").scrollIntoView()`);
  await capture(one, "copy-and-paste.png");
  await quit(one);
}

export default [
  ["about: the section, the sidebar and the check for updates", section],
  ["about: the note after an update", afterAnUpdate],
  ["about: the copy settings keep their values", copySettings],
];

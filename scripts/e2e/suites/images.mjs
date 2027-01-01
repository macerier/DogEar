// Pictures in the real application: opened in the ways a file is, zoomed, reloaded from disk, in
// panes, in a second window and after a restart, and the preview of an SVG. Every picture is drawn
// here. The buttons that hand a file to Windows are looked at, never pressed.
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import * as app from "../lib/app.mjs";
import { check, gone, sleep, until } from "../lib/harness.mjs";
import { chord, click, insert, layoutOf } from "../lib/panes.mjs";
import { addProject, cmdState, folders } from "./basic.mjs";
import { moveOut } from "./windows.mjs";

const json = JSON.stringify;

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

/** Squares of one colour and of none, so that transparency is in it. */
function png(width, height, [r, g, b] = [200, 80, 40]) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6], 8);
  const rows = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const solid = ((x >> 4) + (y >> 4)) % 2 === 0;
      rows.set([r, g, b, solid ? 255 : 0], y * (width * 4 + 1) + 1 + x * 4);
    }
  }
  return Buffer.concat([
    Buffer.from("\x89PNG\r\n\x1a\n", "latin1"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** A header that reads and data that does not. */
const corrupt = () => {
  const bytes = png(64, 64);
  bytes.fill(0x5a, 41, bytes.length - 16);
  return bytes;
};

function put(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

const WIDE = [1600, 900];

async function setUp(dir) {
  const state = cmdState(dir);
  const [project] = folders(dir, "gallery");
  const at = (...parts) => join(project, ...parts);
  put(at("wide.png"), png(...WIDE));
  put(at("small.png"), png(48, 32));
  put(at("unnamed"), png(20, 10));
  put(at("corrupt.png"), corrupt());
  put(at("words.png"), "BM and GIF89a are only words here\n");
  const one = await app.start(state);
  const added = await addProject(one, project, 1);
  await app.sees(one, />/);
  return { one, state, project, at, terminal: added.activeTabId };
}

const js = (one, expression) => app.evaluate(one, expression);
const allTabs = async (one) => (await app.ui(one)).snapshot.projects.flatMap((p) => p.tabs);
const tabOfFile = async (one, path) => (await allTabs(one)).find((t) => t.file?.path.toLowerCase() === path.toLowerCase())?.id;
const info = (one, id) =>
  js(one, `(() => { let s; __dogear.workspace.state.subscribe((v) => (s = v))(); return s.files[${json(id)}] ?? null; })()`);

const inPane = (id) => `document.querySelector('.editing[data-tab="${id}"]')`;
/** What the pane of a tab shows of its picture, once it shows one. */
const pictureOf = (one, id) =>
  js(
    one,
    `(() => {
      const pane = ${inPane(id)};
      const img = pane?.querySelector(".picture img");
      if (!img?.complete) return null;
      return { width: img.naturalWidth, height: img.naturalHeight, drawn: img.getBoundingClientRect().width,
        src: img.src, line: pane.querySelector(".picture .line").innerText.replace(/\\s+/g, " ") };
    })()`,
  );
const drawn = (one, id, width, height) =>
  until(`a picture of ${width} by ${height}`, async () => {
    const found = await pictureOf(one, id);
    return found?.width === width && found.height === height && found;
  });
const says = (one, id, pattern, timeout = 10_000) =>
  until(`the pane to say ${pattern}`, async () => pattern.test((await js(one, `${inPane(id)}?.innerText`)) ?? ""), timeout);

async function open(one, path) {
  await js(one, `void __dogear.openFile(${json(path)})`);
  return until(`a tab for ${path}`, () => tabOfFile(one, path));
}

const surfaceBox = (one, id) =>
  js(one, `(() => { const r = ${inPane(id)}.querySelector("[data-image]").getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width, height: r.height }; })()`);

const ctrlWheel = (one, { x, y }, deltaY) =>
  one.page.send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY, modifiers: 2 });

const quit = async (one) => gone(await app.quit(one));

async function openingAndZoom(dir) {
  const { one, at, terminal } = await setUp(dir);

  // From the tree.
  const row = `[...document.querySelectorAll('[role=tree][aria-label="Files of the project"] [role=treeitem]')].find((e) => e.querySelector(".name")?.textContent.trim() === "wide.png")`;
  await until("the file in the tree", () => js(one, `!!${row}`));
  await js(one, `${row}.click()`);
  const wide = await until("the tab", () => tabOfFile(one, at("wide.png")));
  const fitted = await drawn(one, wide, ...WIDE);
  const box = await surfaceBox(one, wide);
  check(fitted.drawn <= box.width + 1 && fitted.drawn < WIDE[0], `not fitted: ${fitted.drawn} in ${box.width}`);
  check(/1600 × 900 px .*%.*Open in default app Reveal in Explorer/.test(fitted.line), `the line: ${fitted.line}`);
  check(!(await info(one, wide)).dirty, "a picture is unsaved");

  // A click goes to the actual size and back.
  await click(one, box);
  await until("the actual size", async () => Math.abs((await pictureOf(one, wide)).drawn - WIDE[0]) < 1);
  await click(one, box);
  await until("the fitted size", async () => Math.abs((await pictureOf(one, wide)).drawn - fitted.drawn) < 1);

  // Ctrl+wheel zooms the picture and not the text of the terminals.
  const font = (await app.ui(one)).fontSize;
  await ctrlWheel(one, box, -100);
  await until("a larger picture", async () => (await pictureOf(one, wide)).drawn > fitted.drawn * 1.2);
  check((await app.ui(one)).fontSize === font, "the text of the terminals was zoomed");
  await js(one, `${inPane(wide)}.querySelector("[data-image]").focus()`);
  const larger = (await pictureOf(one, wide)).drawn;
  await app.press(one, "-", "Minus", 189, { text: "-" });
  await until("a smaller picture", async () => (await pictureOf(one, wide)).drawn < larger);
  await chord(one, "Ctrl+S");
  check(!(await app.ui(one)).dialog, "Ctrl+S asked something");

  // From Ctrl+P, from the surface of a picture.
  await app.press(one, "p", "KeyP", 80, { modifiers: 2 });
  await until("the Ctrl+P box", () => js(one, `document.activeElement?.getAttribute("role") === "combobox"`));
  await insert(one, "small");
  await until("the match", () => js(one, `(document.querySelector("[role=option][aria-selected=true]")?.textContent ?? "").includes("small.png")`));
  await chord(one, "Enter");
  const small = await until("the tab", () => tabOfFile(one, at("small.png")));
  const little = await drawn(one, small, 48, 32);
  check(Math.abs(little.drawn - 48) < 1, `a small picture was enlarged to ${little.drawn}`);

  // From a path in the terminal.
  await app.command(one, "tabActivate", terminal);
  await app.type(one, "cls");
  await app.type(one, "echo Wrote .\\unnamed now");
  await app.sees(one, /^Wrote \.\\unnamed now/m);
  const spot = await app.onTerminal(
    one,
    `const b = terminal.buffer.active;
     const r = element.querySelector(".xterm-screen").getBoundingClientRect();
     for (let y = 0; y < b.length; y++) {
       if (b.getLine(y).translateToString().startsWith("Wrote ")) return { x: r.left + 9 * r.width / terminal.cols, y: r.top + (y - b.viewportY + 0.5) * r.height / terminal.rows };
     }`,
  );
  await one.page.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...spot, modifiers: 2 });
  await until("the hover title", () => app.onTerminal(one, `return element.title.startsWith("Ctrl+click to open")`), 5000);
  await click(one, spot, { modifiers: 2 });
  const unnamed = await until("the tab", () => tabOfFile(one, at("unnamed")));
  await drawn(one, unnamed, 20, 10);

  // What only looks like a picture by its name, and one that cannot be decoded.
  const words = await open(one, at("words.png"));
  await until("the text", async () => (await info(one, words))?.status === "text");
  const broken = await open(one, at("corrupt.png"));
  await says(one, broken, /its data could not be read/);
  await says(one, broken, /Open in default app[\s\S]*Reveal in Explorer/);
  await quit(one);
}

async function reloading(dir) {
  const { one, at } = await setUp(dir);
  const id = await open(one, at("small.png"));
  const first = await drawn(one, id, 48, 32);

  writeFileSync(at("small.png"), png(96, 64));
  const second = await drawn(one, id, 96, 64);
  check(second.src !== first.src, "the same object URL");
  const loads = `new Promise((done) => { const i = new Image(); i.onload = () => done(true); i.onerror = () => done(false); i.src = ${json(first.src)}; })`;
  check(!(await js(one, loads)), "the old bytes are still held");

  // Half written, then whole.
  const next = png(120, 80);
  writeFileSync(at("small.png"), next.subarray(0, 60));
  await sleep(300);
  writeFileSync(at("small.png"), next);
  await drawn(one, id, 120, 80);
  // Empty for a moment.
  writeFileSync(at("small.png"), "");
  await sleep(300);
  writeFileSync(at("small.png"), png(64, 64));
  await drawn(one, id, 64, 64);
  check(!(await info(one, id)).dirty, "a picture is unsaved");
  // The refused request of the revoked URL is the one the test made.
  one.page.problems = one.page.problems.filter((p) => !p.includes("blob:") && !/ERR_FILE_NOT_FOUND/.test(p));
  await quit(one);
}

async function panesWindowsAndRestart(dir) {
  const world = await setUp(dir);
  const { at, state } = world;
  let { one } = world;
  const id = await open(one, at("wide.png"));
  await drawn(one, id, ...WIDE);

  await js(one, `${inPane(id)}.querySelector("[data-image]").focus()`);
  await chord(one, "Ctrl+Shift+E");
  await until("two panes", async () => Object.keys((await layoutOf(one)).headers).length === 2);
  await drawn(one, id, ...WIDE);

  const there = await moveOut(one, id);
  await drawn(there, id, ...WIDE);
  check(await js(there, `getComputedStyle(document.querySelector(".picture")).display === "flex"`), "no styles there");
  writeFileSync(at("wide.png"), png(800, 600));
  await drawn(there, id, 800, 600);
  await quit(one);

  one = await app.start(state);
  await until("the window again", async () => (await app.ui(one)).snapshot.windows.length === 1);
  const { id: window } = (await app.ui(one)).snapshot.windows[0];
  const again = await app.windowOf(one, window);
  await drawn(again, id, 800, 600);
  await quit(one);
}

async function svgPreview(dir) {
  const { one, at } = await setUp(dir);
  const asked = [];
  const server = createServer((request, response) => {
    asked.push(request.url);
    response.end();
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  try {
    const outside = `http://127.0.0.1:${server.address().port}`;
    const source = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="90" onload="window.ran=1">
<script>window.ran = 1; fetch("${outside}/script");</script>
<image href="${outside}/image.png" width="10" height="10"/>
<style>@import url("${outside}/style.css"); rect { fill: url("${outside}/fill.svg#a") teal }</style>
<rect width="100" height="70"/>
</svg>
`;
    put(at("drawing.svg"), source);
    const id = await open(one, at("drawing.svg"));
    await until("the text", async () => (await info(one, id))?.status === "text");
    await until("the switch", () => js(one, `!!${inPane(id)}?.querySelector("footer button[aria-pressed]")`));
    const toggle = `[...${inPane(id)}.querySelectorAll("button")].find((b) => b.textContent.trim() === "Preview")`;
    await js(one, `${toggle}.click()`);
    const shown = await drawn(one, id, 120, 90);
    check(/Preview Open in default app Reveal in Explorer/.test(shown.line), `the line: ${shown.line}`);
    await sleep(1000);
    check(!asked.length, `the drawing asked for ${asked.join(", ")}`);
    check(await js(one, `window.ran === undefined && !document.querySelector(".pane script, .pane svg image")`), "the drawing ran");

    writeFileSync(at("drawing.svg"), `<svg xmlns="http://www.w3.org/2000/svg" width="30" height="20"/>`);
    await drawn(one, id, 30, 20);
    writeFileSync(at("drawing.svg"), "<svg><not closed");
    await says(one, id, /This SVG cannot be drawn\./);
    await js(one, `${toggle}.click()`);
    await until("the editor", () => js(one, `!!${inPane(id)}.querySelector(".editor:not([hidden]) .cm-content")`));
  } finally {
    server.close();
  }
  // What the policy of the page refuses inside the drawing is what was tried.
  one.page.problems = one.page.problems.filter((p) => !p.includes("127.0.0.1"));
  await quit(one);
}

export default [
  ["images: opened from the tree, Ctrl+P and the terminal, and zoomed", openingAndZoom],
  ["images: written again on disk", reloading],
  ["images: in panes, in a second window and after a restart", panesWindowsAndRestart],
  ["images: the preview of an SVG", svgPreview],
];

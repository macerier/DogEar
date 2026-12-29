// What the terminal scenarios and the ConPTY comparison share.
import { existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as app from "./app.mjs";
import { check, until, win } from "./harness.mjs";

const PROGRAMS = join(dirname(fileURLToPath(import.meta.url)), "../programs");

/** The command line, for `cmd`, that runs one of the programs. */
export const node = (name, ...args) => [`"${process.execPath}"`, `"${join(PROGRAMS, name)}"`, ...args].join(" ");

/** What numbered lines `from`..`to` look like in the buffer against what was printed. */
export function compareLines(lines, to, { width = 0, from = 1 } = {}) {
  const seen = new Map();
  let broken = 0;
  for (const text of lines) {
    const marks = text.match(/L\d{5}/g);
    if (!marks) continue;
    for (const mark of marks) seen.set(Number(mark.slice(1)), (seen.get(Number(mark.slice(1))) ?? 0) + 1);
    if (marks.length !== 1 || text !== `${marks[0]} row`.padEnd(width, "=")) broken += 1;
  }
  let missing = 0;
  let duplicated = 0;
  for (let i = from; i <= to; i++) {
    const count = seen.get(i) ?? 0;
    if (!count) missing += 1;
    else duplicated += count - 1;
  }
  return { missing, duplicated, broken };
}

/** Resizes the window through its own handle, leaving it as large as it was. */
export async function resizeWindow(one, sizes) {
  const { width, height } = (await win("windows", one.pid)).find((w) => w.hwnd === one.window.hwnd);
  const list = [...sizes, [width, height]].map(([w, h]) => `${w}x${h}`).join(";");
  await win("sizes", one.window.hwnd, list);
}

/** Once the window has stopped changing, the terminal and the shell must agree on the size. */
export async function sameSize(one, dir) {
  const file = join(dir, "size.json");
  rmSync(file, { force: true });
  await app.evaluate(one, "new Promise((r) => setTimeout(r, 600))");
  await app.type(one, node("size.mjs", `"${file}"`));
  const shell = await until("the size in the shell", () => existsSync(file) && JSON.parse(readFileSync(file, "utf8")));
  const xterm = await app.size(one);
  check(
    shell.cols === xterm.cols && shell.rows === xterm.rows,
    `shell ${shell.cols}x${shell.rows}, terminal ${xterm.cols}x${xterm.rows}`,
  );
  return `${xterm.cols}x${xterm.rows}`;
}

/** Starts the program that records its input as hex; returns how to read what arrived. */
export async function hexProgram(one, file, bracketed = false, mouse = false, show = "") {
  rmSync(file, { force: true });
  await app.type(one, `pwsh -NoProfile -File "${join(PROGRAMS, "hex.ps1")}" "${file}" ${bracketed ? 1 : 0} ${mouse ? 1 : 0}${show && ` "${show}"`}`);
  await app.sees(one, /HEX-READY\s*$/, 30_000);
  let read = 0;
  const all = () => (existsSync(file) ? readFileSync(file, "utf8") : "");
  return {
    /** The hex that arrived since the last call, once nothing more comes for `quiet` ms. */
    async next(quiet = 300, expectSome = true) {
      let last = "";
      let since = Date.now();
      await until("input to settle", () => {
        const now = all();
        if (now !== last) [last, since] = [now, Date.now()];
        return Date.now() - since >= quiet && (!expectSome || now.length > read);
      }, 8000, 50).catch(() => {});
      const fresh = all().slice(read);
      read += fresh.length;
      return fresh;
    },
    async end() {
      await app.press(one, "d", "KeyD", 68, { modifiers: 2 });
      await app.sees(one, /HEX-END/);
    },
  };
}

export const hex = (text) => Buffer.from(text, "utf8").toString("hex");

// The marks of work move, and stand still for other states, reduced motion and a minimised window.
import * as app from "../lib/app.mjs";
import { claudeSetup, newClaudeTab, quit, startWith } from "../lib/claude.mjs";
import { check, sleep, until, win } from "../lib/harness.mjs";
import { addProject } from "./basic.mjs";

const TAB = 'document.querySelector(".tab > .status")';

/** The state the tab's mark shows, the picture behind it and whether its drawn ring is hidden. */
const look = (one) =>
  app.evaluate(
    one,
    `(() => {
      const mark = ${TAB};
      const picture = (e) => (e ? /url\\(.*ring-|data:image\\/png/.test(getComputedStyle(e).backgroundImage) : null);
      const ring = mark.querySelector(".stroke");
      return { state: mark.classList[1], tab: picture(mark), count: picture(document.querySelector(".marks .ring")),
        hidden: !!ring && getComputedStyle(ring).visibility === "hidden",
        dot: [...mark.querySelectorAll(".fill")].every((e) => getComputedStyle(e).visibility === "visible") };
    })()`,
  );

/** How many different pictures the tab's mark shows in two seconds. */
async function pictures(one) {
  const clip = await app.evaluate(one, `(() => { const r = ${TAB}.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, scale: 2 }; })()`);
  const seen = new Set();
  for (let i = 0; i < 12; i++) {
    seen.add((await one.page.send("Page.captureScreenshot", { clip })).data);
    await sleep(130);
  }
  return seen.size;
}

/** `state` may list several: a session that waits reads "seen" once it was looked at. */
const reads = (one, state) =>
  until(`the mark to be ${state}`, async () => state.split("|").includes((await look(one)).state), 15_000, 50);

async function expect(one, state, moving) {
  await reads(one, state);
  await sleep(300);
  const seen = await look(one);
  const count = await pictures(one);
  const told = `${state}: ${JSON.stringify(seen)}, ${count} pictures`;
  check(seen.tab === moving && seen.hidden === moving && seen.dot, told);
  check(moving ? count >= 3 : count === 1, told);
  if (seen.count !== null) check(seen.count === moving, told);
}

async function motion(dir) {
  const folder = claudeSetup(dir);
  const one = await startWith(folder);
  const project = await addProject(one, folder.work, 0);
  await newClaudeTab(one, folder, project);
  const reduce = (value) =>
    one.page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value }] });
  await reduce("no-preference");

  await expect(one, "waiting|seen", false);
  await app.type(one, "!turn 60000");
  await expect(one, "working", true);

  await reduce("reduce");
  await expect(one, "working", false);
  await reduce("no-preference");

  const minimised = () => app.evaluate(one, `document.documentElement.hasAttribute("data-minimised")`);
  await win("minimize-quietly", one.window.hwnd);
  await until("the page to be told", minimised);
  const away = await look(one);
  check(away.tab === false && away.count === false && !away.hidden, `minimised: ${JSON.stringify(away)}`);
  await win("restore-quietly", one.window.hwnd);
  await until("the page to be told", async () => !(await minimised()));
  await expect(one, "working", true);

  await app.type(one, "");
  await app.press(one, "Escape", "Escape", 27);
  await expect(one, "waiting|seen", false);
  await app.type(one, "!agent 8000");
  await expect(one, "background", true);
  await quit(one);
}

export default [["the rings of work move, and only they, and not in a minimised window", motion]];

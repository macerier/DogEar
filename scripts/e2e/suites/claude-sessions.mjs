// What must not be lost or mixed up: settings edited outside, a Claude nested in or inside an
// editor started from a tab and two tabs with one session.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as app from "../lib/app.mjs";
import {
  claudeSetup, click, fill, holds, installHook, newClaudeTab, nextStart, notices, pageSays, quit,
  restart, say, starts, startWith, tabOf,
} from "../lib/claude.mjs";
import { check, root, sleep, until } from "../lib/harness.mjs";
import { addProject } from "./basic.mjs";

const codes = async (one) => (await notices(one)).map((n) => n.code).join(" ");

async function editedOutside(dir) {
  const folder = claudeSetup(dir);
  const file = join(folder.state, "settings.json");
  const one = await startWith(folder);
  const edited = JSON.parse(readFileSync(file, "utf8"));
  edited.profiles.push({ id: "hand", name: "By hand", command: "dir" });
  const byHand = JSON.stringify(edited, null, 2);
  writeFileSync(file, byHand);

  await click(one, "Settings");
  await click(one, "+ Add profile");
  await fill(one, "Name", "Typed");
  await fill(one, "Command", "echo typed");
  await click(one, "Save profile");
  await pageSays(one, "changed outside DogEar");
  check(readFileSync(file, "utf8") === byHand, "the edited file was replaced");
  await pageSays(one, "By hand");
  const typed = await app.evaluate(one, `document.querySelector("form input").value`);
  check(typed === "Typed", `the form holds "${typed}"`);

  await click(one, "Save profile");
  await until("the form to close", () => app.evaluate(one, `!document.querySelector('form[aria-label="New profile"]')`));
  const names = JSON.parse(readFileSync(file, "utf8")).profiles.map((p) => p.name);
  check(names.includes("By hand") && names.includes("Typed"), names.join(", "));

  // A file broken by hand does not cost the profiles in use.
  writeFileSync(file, "{oops");
  await click(one, "+ Add profile");
  await fill(one, "Name", "Again");
  await fill(one, "Command", "echo again");
  await click(one, "Save profile");
  await pageSays(one, "contains an error");
  check((await codes(one)).includes("settings_invalid_kept"), await codes(one));
  check(readFileSync(file, "utf8") === "{oops", "the broken file was replaced");
  await click(one, "Save profile");
  await until("the form to close", () => app.evaluate(one, `!document.querySelector('form[aria-label="New profile"]')`));
  const all = JSON.parse(readFileSync(file, "utf8")).profiles.map((p) => p.name).join(", ");
  check(["By hand", "Typed", "Again"].every((name) => all.includes(name)), all);
  check(!(await codes(one)).includes("settings_"), await codes(one));
  await app.evaluate(one, "__dogear.closeSettings()");
  await quit(one);
}

async function insideAnEditor(dir) {
  const runner = join(root, "src-tauri/target/e2e/release/examples/gui_runner.exe");
  check(existsSync(runner), `missing ${runner}: npm run app:e2e builds it`);
  const folder = claudeSetup(dir);
  const one = await startWith(folder);
  const project = await addProject(one, folder.work, 0);
  await installHook(one);
  const { tab, id } = await newClaudeTab(one, folder, project);
  await holds(one, tab, "claudeSessionId", id);
  const record = () => JSON.parse(readFileSync(join(folder.state, "sessions", `${tab}.json`), "utf8"));

  // `claude -p` run from inside the tab inherits its variables; the global hook sees it.
  let count = starts(folder).length;
  await app.type(one, "!nested");
  const nested = await nextStart(folder, tab, count);
  check(nested.id !== id && nested.args[0] === "-p", `nested run: ${JSON.stringify(nested)}`);
  await app.sees(one, /nested run done/, 30_000);
  await sleep(2500);
  check((await tabOf(one, tab)).claudeSessionId === id, "the nested run took over the tab");
  check(record().sessionId === id, `record ${JSON.stringify(record())}`);

  count = starts(folder).length;
  await app.type(one, `!inner ${runner}`);
  const inside = await nextStart(folder, tab, count);
  await app.sees(one, /inner run done/, 30_000);
  await sleep(2500);
  check(inside.id !== id, "no second session");
  check(record().sessionId === id, `the editor's session was recorded: ${JSON.stringify(record())}`);
  check((await tabOf(one, tab)).claudeSessionId === id, "the editor's session took over the tab");

  // The same run without the windowed program is the tab's own.
  count = starts(folder).length;
  await app.type(one, "!inner");
  const own = await nextStart(folder, tab, count);
  await holds(one, tab, "claudeSessionId", own.id);
  await quit(one);
}

async function oneSessionInTwoTabs(dir) {
  const folder = claudeSetup(dir);
  let one = await startWith(folder);
  const work = await addProject(one, folder.work, 0);
  const first = await newClaudeTab(one, folder, work);
  await say(one, first.tab, "shared");
  const other = await addProject(one, folder.other, 0);
  const second = await newClaudeTab(one, folder, other);
  await app.type(one, `/resume ${first.id}`);
  await holds(one, second.tab, "claudeSessionId", first.id);
  await until("the mark on the later tab", () =>
    app.evaluate(one, `!!document.querySelector('.tab [role="img"][aria-label^="Same Claude session as work"]')`),
  );

  // The second project is on screen, so its tab starts first, and yields all the same.
  const count = starts(folder).length;
  one = await restart(one, folder);
  await app.running(one, [second.tab]);
  await until("the notice", async () => (await codes(one)) === "session_elsewhere");
  const [said] = await notices(one);
  check(said.tabId === second.tab && said.message.includes('is open in work, tab "Claude"'), said.message);
  await holds(one, second.tab, "claudeSessionId", null);
  await app.type(one, "echo plain-shell");
  await app.sees(one, /^plain-shell/m);
  check(starts(folder).length === count, "a Claude was started");
  check((await tabOf(one, second.tab)).profileId === "claude", "the profile was changed");

  await app.command(one, "projectActivate", work.id);
  const resumed = await nextStart(folder, first.tab, count);
  check(resumed.id === first.id && resumed.source === "resume", JSON.stringify(resumed));
  await sleep(2000);
  check(starts(folder).length === count + 1, "the session was opened twice");
  await quit(one);
}

export default [
  ["settings edited outside are loaded again, not replaced", editedOutside],
  ["a nested Claude, or one inside an editor started from a tab, leaves the tab's session", insideAnEditor],
  ["one session in two tabs: the first resumes it, the other is a shell", oneSessionInTwoTabs],
];

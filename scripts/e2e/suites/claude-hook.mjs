// The optional global hook: installed into a settings.json the user wrote, outdated and removed.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as app from "../lib/app.mjs";
import { claudeSetup, click, pageSays, quit, startWith } from "../lib/claude.mjs";
import { check, until } from "../lib/harness.mjs";

const ORIGINAL = `// my settings
{
  "model": "kept", // do not change
  "hooks": {
    /* my own hook */
    "SessionStart": [
      { "hooks": [ { "type": "command", "command": "echo mine-start" } ] }
    ],
    "Stop": [
      { "hooks": [ { "type": "command", "command": "echo mine-stop" } ] }
    ]
  }
}
`.replaceAll("\n", "\r\n");

/** The lines of the preview as `[kind, text]`. */
const preview = (one) =>
  until("the preview", () =>
    app.evaluate(
      one,
      `(() => {
        const lines = [...document.querySelectorAll(".diff > div:not(.gap)")].map((line) => {
          const text = [...line.childNodes].filter((n) => n.nodeName !== "SPAN").map((n) => n.textContent).join("");
          return [line.classList[0], text];
        });
        return lines.length ? lines : null;
      })()`,
    ),
  );

/** The lines of `next` that are not in `before`; every line of `before` must be there, in order. */
function addedLines(before, next) {
  const rest = before.split(/\r?\n/);
  const added = [];
  for (const line of next.split(/\r?\n/)) {
    if (line === rest[0] || line === `${rest[0]},`) rest.shift();
    else added.push(line);
  }
  check(rest.length === 0, `lines of the user changed or gone: ${JSON.stringify(rest.slice(0, 3))}`);
  return added;
}

async function ownSettings(dir) {
  const folder = claudeSetup(dir);
  const file = join(folder.claude, "settings.json");
  const read = () => readFileSync(file, "utf8");
  const backups = () => readdirSync(folder.claude).filter((n) => n.startsWith("settings.json.dogear-backup-"));
  writeFileSync(file, ORIGINAL);
  const one = await startWith(folder);
  await click(one, "Settings");

  // Preview: only our lines, apart from a comma a line of the user may gain.
  await click(one, "Install");
  const shown = await preview(one);
  const removed = shown.filter(([kind]) => kind === "remove").map(([, text]) => text);
  const added = shown.filter(([kind]) => kind === "add").map(([, text]) => text);
  for (const text of removed) check(added.includes(`${text},`), `the preview removes "${text}"`);
  check(read() === ORIGINAL && backups().length === 0, "written by the preview");
  await click(one, "Confirm installation");
  await pageSays(one, "On. A Claude started by hand");
  const installed = read();
  const ours = addedLines(ORIGINAL, installed);
  check(ours.join("\n").includes("dogear-hook.exe") && !ours.join("\n").includes("mine-"), ours.join(" | "));
  check(added.some((t) => t.includes("dogear-hook.exe")), "the preview does not show the hook");
  check(!installed.replaceAll("\r\n", "").includes("\n"), "a line ending was changed");
  check(backups().length === 1, `backups: ${backups()}`);
  check(readFileSync(join(folder.claude, backups()[0]), "utf8") === ORIGINAL, "the backup differs");

  // Uninstall: the original bytes.
  await click(one, "Uninstall");
  await click(one, "Confirm removal");
  await pageSays(one, "The hook was removed.");
  check(read() === ORIGINAL, `after uninstall: ${JSON.stringify(read())}`);

  // Changed between the preview and the confirmation.
  await click(one, "Install");
  await preview(one);
  const changed = `${ORIGINAL}// added meanwhile\r\n`;
  writeFileSync(file, changed);
  await click(one, "Confirm installation");
  await pageSays(one, "The file changed since the preview. Nothing was written.");
  check(read() === changed, "written although the file had changed");
  await click(one, "Show a new preview");
  await preview(one);
  await click(one, "Confirm installation");
  await pageSays(one, "On. A Claude started by hand");
  check(read().endsWith("// added meanwhile\r\n") && read().includes("dogear-hook.exe"), "not installed");

  // An entry of another place is outdated.
  const current = read();
  writeFileSync(file, current.replace(/"[^"]*dogear-hook\.exe"/g, `"C:/old/place/dogear-hook.exe"`));
  await click(one, "Check again");
  await pageSays(one, "Needs an update");
  await click(one, "Update");
  await preview(one);
  await click(one, "Confirm installation");
  await pageSays(one, "On. A Claude started by hand");
  check(!read().includes("C:/old/place") && read().includes("mine-start"), "not updated");
  await app.evaluate(one, "__dogear.closeSettings()");
  await quit(one);
}

export default [
  ["the hook goes into the user's own settings.json and leaves it as it was", ownSettings],
];

// Builds `dogear-hook.exe` into the folder the application is built into, so that it is
// found next to it. Run by Tauri before it builds; `--debug` for `tauri dev`.
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const debug = process.argv.includes("--debug") || process.env.TAURI_ENV_DEBUG === "true";
const result = spawnSync(
  "cargo",
  ["build", "-p", "dogear-claude", "--bin", "dogear-hook", "-j", "4", ...(debug ? [] : ["--release"])],
  // CARGO_TARGET_DIR is inherited, so the e2e build gets its own copy.
  { cwd: resolve(root, "src-tauri"), stdio: "inherit" },
);
if (result.error) console.error(result.error.message);
process.exit(result.status ?? 1);

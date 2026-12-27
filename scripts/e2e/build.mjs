// Builds the application with the `e2e` feature into its own target and dist folders, so that the
// ordinary release build can never be an e2e one.
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const config = {
  build: {
    beforeBuildCommand: "npm run build:hook && npm run build -- --mode e2e --outDir dist-e2e",
    frontendDist: "../dist-e2e",
  },
};
const result = spawnSync(
  process.execPath,
  [
    join(root, "node_modules/@tauri-apps/cli/tauri.js"),
    ...["build", "--no-bundle", "--features", "e2e", "--config", JSON.stringify(config)],
    ...["--", "-j", "4"],
  ],
  { cwd: root, stdio: "inherit", env: { ...process.env, CARGO_TARGET_DIR: join(root, "src-tauri/target/e2e") } },
);
if (result.status !== 0) process.exit(result.status ?? 1);
// The windowed program a scenario runs a Claude inside of.
const helper = spawnSync(
  "cargo",
  ["build", "--release", "-p", "dogear-claude", "--example", "gui_runner", "-j", "4"],
  { cwd: join(root, "src-tauri"), stdio: "inherit", env: { ...process.env, CARGO_TARGET_DIR: join(root, "src-tauri/target/e2e") } },
);
process.exit(helper.status ?? 1);

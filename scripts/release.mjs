// Builds what a release publishes into `release/<version>/`: the installer, the portable zip and
// their checksums. It has its own target folder, so the ordinary build is left as it was.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tauriDir = join(root, "src-tauri");
const target = join(tauriDir, "target/release-build");
const { productName } = JSON.parse(readFileSync(join(tauriDir, "tauri.conf.json"), "utf8"));
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const out = join(root, "release", version);
const name = `${productName}_${version}_x64`;

function fail(message) {
  console.error(message);
  process.exit(1);
}

const notices = join(root, "THIRD-PARTY-NOTICES.md");
if (!existsSync(notices)) fail(`${notices} is missing`);

// Rust puts source paths in panic messages. The last prefix that matches wins.
const prefixes = [
  [homedir(), "~"],
  [process.env.CARGO_HOME ?? join(homedir(), ".cargo"), "cargo"],
  [root, "dogear"],
];
const flags = prefixes.map(([from, to]) => `--remap-path-prefix=${from}=${to}`);
// The linker would name the debug symbols by their full path.
flags.push("-Clink-arg=/PDBALTPATH:%_PDB%");
const env = { ...process.env, CARGO_TARGET_DIR: target, CARGO_ENCODED_RUSTFLAGS: flags.join("\x1f") };

// Shown in Settings under About. Without a `.git` of its own there is no commit: git is not asked,
// since it would answer for a repository around this folder.
function git(...args) {
  const result = spawnSync("git", ["--no-optional-locks", ...args], { cwd: root, encoding: "utf8" });
  if (result.error || result.status !== 0) fail(`git ${args.join(" ")}: ${result.error?.message ?? result.stderr}`);
  return result.stdout.trim();
}
env.DOGEAR_BUILD_DATE = new Date().toISOString().slice(0, 10);
env.DOGEAR_COMMIT = "";
if (existsSync(join(root, ".git"))) {
  const changed = git("status", "--porcelain", "--untracked-files=no") ? ", with local changes" : "";
  env.DOGEAR_COMMIT = git("rev-parse", "--short", "HEAD") + changed;
}

function run(program, args, cwd = root) {
  const result = spawnSync(program, args, { cwd, stdio: "inherit", env });
  if (result.error) fail(result.error.message);
  if (result.status !== 0) process.exit(result.status ?? 1);
}

const built = join(target, "release");
const hook = join(built, "dogear-hook.exe");
run(process.execPath, [join(root, "scripts/build-hook.mjs")]);
// A copy, because Tauri places the resources in the folder the hook was built into.
cpSync(hook, join(target, "hook/dogear-hook.exe"));
run(process.execPath, [
  join(root, "node_modules/@tauri-apps/cli/tauri.js"),
  ...["build", "--bundles", "nsis", "--config", join(tauriDir, "tauri.release.conf.json"), "--", "-j", "4"],
]);

const exe = join(built, "dogear.exe");
for (const file of [exe, hook]) {
  const bytes = readFileSync(file);
  for (const path of [homedir(), root]) {
    for (const text of [path, path.replaceAll("\\", "/")]) {
      if (bytes.includes(text) || bytes.includes(text, 0, "utf16le")) fail(`${file} contains ${text}`);
    }
  }
}

// src-tauri/nsis/hooks.nsh relies on the layout of Tauri's installer template, which an update of
// the Tauri CLI may change without makensis noticing.
for (const [file, needs] of [
  [
    "installer.nsi",
    [
      /!include "[^"\n]*hooks\.nsh"/,
      /!define ALLOWDOWNGRADES "false"/,
      /^(?:(?!!insertmacro MUI_PAGE_)[\s\S])*!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive\s+!insertmacro MUI_PAGE_WELCOME/,
      /!insertmacro MUI_PAGE_WELCOME[\s\S]*Page custom PageReinstall PageLeaveReinstall/,
      /!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive\s+!insertmacro MUI_PAGE_DIRECTORY/,
      // The hook's section there has to run before every section of the template.
      /(?<![\s\S])(?:(?!\nSection )[\s\S])*?!insertmacro NSIS_HOOK_PREFINISHPAGE(?:(?!\nSection )[\s\S])*?!include "webview2\.nsh"/,
      /\bVar PassiveMode\b/,
      /\bVar UpdateMode\b/,
      /Function GetPreviousInstallLocation\b/,
    ],
  ],
  [
    "pages/reinstall.nsh",
    [/\$\{If\} \$PassiveMode = 1\s+Call PageLeaveReinstall/, /\$\{If\} \$UpdateMode = 1\s+Goto reinst_done/],
  ],
]) {
  const script = readFileSync(join(built, "nsis/x64", file), "utf8");
  const missing = needs.find((need) => !need.test(script));
  if (missing) {
    fail(`The generated ${file} no longer has ${missing}. Check src-tauri/nsis/hooks.nsh against it.`);
  }
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const installer = join(out, `${name}-setup.exe`);
cpSync(join(built, "bundle/nsis", basename(installer)), installer);

const portable = join(target, "portable");
const folder = join(portable, productName);
rmSync(portable, { recursive: true, force: true });
const conpty = join(tauriDir, "vendor/conpty");
for (const [from, to] of [
  [exe, "dogear.exe"],
  [hook, "dogear-hook.exe"],
  [join(conpty, "conpty.dll"), "conpty.dll"],
  [join(conpty, "OpenConsole.exe"), "OpenConsole.exe"],
  [join(root, "LICENSE"), "LICENSE"],
  [notices, "THIRD-PARTY-NOTICES.md"],
  [join(conpty, "LICENSE"), "licenses/conpty-LICENSE"],
  [join(conpty, "LICENSE.node-pty"), "licenses/conpty-LICENSE.node-pty"],
]) {
  cpSync(from, join(folder, to));
}
const zip = join(out, `${name}-portable.zip`);
// The tar of Windows writes zip files; one found on PATH may not.
run(join(process.env.SystemRoot, "System32/tar.exe"), ["-a", "-c", "-f", zip, "-C", portable, productName]);

const sum = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
writeFileSync(join(out, "SHA256SUMS.txt"), [installer, zip].map((f) => `${sum(f)}  ${basename(f)}\n`).join(""));
console.log(out);

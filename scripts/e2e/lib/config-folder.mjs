// Keeps a script that starts the real Claude Code away from the user's own configuration.
import { execFileSync } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";

/** One folder, however it is written: by case, through a link or by its short name. */
function identity(path) {
  try {
    const real = realpathSync.native(path);
    const { dev, ino } = statSync(real, { bigint: true });
    return [real.toLowerCase(), `${dev}:${ino}`];
  } catch {
    return [resolve(path).toLowerCase()];
  }
}

const same = (a, b) => {
  const other = identity(b);
  return identity(a).some((mark) => other.includes(mark));
};

/** A folder and every folder it is in. */
function* upwards(path) {
  for (let at = path; ; at = dirname(at)) {
    yield at;
    if (dirname(at) === at) return;
  }
}

/** `CLAUDE_CONFIG_DIR` as the user and the machine have it set, which the calling shell may not know. */
function registryFolders() {
  const script = `
    [Console]::OutputEncoding = [Text.Encoding]::UTF8
    foreach ($key in [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment'),
        [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment')) {
      $key.GetValue('CLAUDE_CONFIG_DIR')
    }`;
  // By its path: the caller may have built a PATH without it.
  const shell = join(process.env.SystemRoot ?? "C:\\Windows", "System32/WindowsPowerShell/v1.0/powershell.exe");
  const found = execFileSync(shell, ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8" });
  return found.split(/\r?\n/).filter(Boolean);
}

/**
 * Why `folder` may not be the configuration folder of a test run; null when it may. `env` is the
 * calling shell's; `registry` gives the folders set in the registry.
 */
export function refusedConfigFolder(folder, env = process.env, registry = registryFolders) {
  let real;
  try {
    real = realpathSync.native(resolve(folder));
    if (!statSync(real).isDirectory()) return "it is not a folder";
  } catch {
    return "it does not exist";
  }
  const homes = [homedir(), userInfo().homedir];
  const own = homes.map((home) => join(home, ".claude"));
  const set = Object.entries(env).find(([name]) => name.toUpperCase() === "CLAUDE_CONFIG_DIR")?.[1];
  if (set) own.push(resolve(set));
  own.push(...registry().map((folder) => resolve(folder)));
  // Claude Code would use the .claude.json in a home folder, which is the user's own.
  if (homes.some((home) => same(real, home))) return "it is your home folder";
  for (const at of upwards(real)) {
    if (own.some((mine) => same(at, mine))) return "it is your own Claude Code configuration, or inside it";
  }
  return null;
}

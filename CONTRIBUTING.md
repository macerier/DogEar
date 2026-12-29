# Contributing

Bug reports and pull requests are welcome. For a new feature, please open an issue first, so we can agree on whether it fits before you spend time on it.

In a bug report, include the Windows version, the version of Claude Code if it is involved, and the steps that lead to the problem. Do not attach `state.json`, `settings.json` or anything from `%APPDATA%\DogEar\history` without reading it first: they hold your folder paths, the environment variables of your profiles and whatever your terminals showed.

## Build

You need Node.js 22, Rust 1.89 or newer, and the Visual Studio Build Tools with the C++ workload and a Windows SDK.

```
npm ci
npm run app
src-tauri\target\release\dogear.exe
```

If DogEar is already open, a second copy only brings the first one to the front. To try your build next to the one you use, give it a folder of its own:

```
src-tauri\target\release\dogear.exe --state-dir C:\temp\dogear-dev
```

`npm run release` builds the installer and the portable zip into `release\<version>\`.

The version is set in `package.json` and in `[workspace.package]` of `src-tauri/Cargo.toml`. After changing both, run `npm install` and build once so that `package-lock.json` and `Cargo.lock` follow. A test in `src/lib/version.test.ts` fails if any of them differ.

## Tests

These open no windows, and GitHub Actions runs them on every push:

```
npm run build:hook
npm run build
npm run check
npm test
cd src-tauri
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace -- --test-threads=2
```

The end-to-end tests start a separate build of the app, with temporary state and Claude folders and a stand-in for Claude Code:

```
npm run app
npm run app:e2e
npm run e2e
```

Most of their windows open outside the screen. The tests wrapped in `onScreen(...)` in `scripts/e2e/suites` need a visible window and take the keyboard focus, so leave the machine alone while they run. They include the window's size and position, F6, a second copy of the app, native dialogs, closing with a frozen page, and resizing during output.

A part of a test name runs only the tests that match it:

```
npm run e2e -- "F6"
```

### Stopping processes

A test, a probe or a script stops only processes it started, through a handle it holds or a Job Object. Never stop one by name, never run `taskkill /T`, and never stop a tree put together from parent PIDs alone. Windows reuses PIDs, so such a kill can land on someone else's process.

### Running the real Claude Code

Anything that starts the real Claude Code, whether a script, a build of DogEar under test or a quick experiment of your own, has to run on a configuration folder used for nothing else. Never run it on your own.

Claude Code writes to its configuration as it runs. A few fullscreen sessions killed while they start turn fullscreen off for every session on your computer, and commands such as `/tui` and `/model` save the choice in your settings.

A run that needs no real answer from Claude does not need your account at all:

- Make new, empty folders for the configuration and for the user folder, and a project with its own `git init` outside your user folder.
- Build the environment from nothing instead of inheriting yours. Set `CLAUDE_CONFIG_DIR` to the configuration folder, and point `USERPROFILE`, `HOME`, `HOMEDRIVE`, `HOMEPATH`, `APPDATA`, `LOCALAPPDATA`, `TEMP`, `TMP` and `CLAUDE_CODE_TMPDIR` into the user folder.
- Set `ANTHROPIC_API_KEY` to a made-up key, `ANTHROPIC_BASE_URL`, `HTTP_PROXY` and `HTTPS_PROXY` to a stub server on your machine, and `NO_PROXY=127.0.0.1,localhost`.
- Set `DISABLE_AUTOUPDATER=1` and `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`.

DogEar does not pass the `CLAUDE*` variables it inherits on to its tabs, so a run through the app also has to set `CLAUDE_CONFIG_DIR` among the variables of the profile.

Some things stay shared with your own sessions even then:

- the clipboard. A drag selection in a fullscreen session may copy to it;
- the named pipes that sessions use to message each other. Send nothing to a session your test did not start;
- managed settings in `C:\Program Files\ClaudeCode` and policies under `SOFTWARE\Policies\ClaudeCode` in the registry;
- the installed Claude Code program, which is why the updater is turned off.

Two scripts do such runs. They are only run by hand, need the e2e build, and their headers explain the setup.

- `scripts/e2e/real-claude.mjs` checks session restore. It uses a real sign-in or API key and spends tokens. It refuses a `--claude-dir` that is your own configuration (`~/.claude` or the folder `CLAUDE_CONFIG_DIR` names) or inside it, or your home folder. The command and launchers you give it must not set `CLAUDE_CONFIG_DIR` or a user folder of their own.
- `scripts/e2e/real-claude-close.mjs` checks that closing tabs and DogEar does not count as a failed start of Claude Code. It needs no account: it isolates each run as described above and answers in place of the API.

## Code layout

`src/` is the interface, in Svelte 5 and TypeScript. `src-tauri/src` is the Tauri application. The three crates in `src-tauri/crates` do not depend on Tauri: `dogear-core` handles saved state, `dogear-pty` the terminals, and `dogear-claude` the plugin and its hook, Claude's settings file and the transcripts.

The turning rings in `src/assets` are drawn by `node scripts/working-mark.mjs`.

After a change to the dependencies, run `node scripts/third-party-notices.mjs` and commit the new `THIRD-PARTY-NOTICES.md`.

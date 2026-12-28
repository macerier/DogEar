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

`scripts/e2e/real-claude.mjs` checks session restore against the real Claude Code. It spends tokens and needs a prepared project, so it is only run by hand. Its header explains the setup.

## Code layout

`src/` is the interface, in Svelte 5 and TypeScript. `src-tauri/src` is the Tauri application. The three crates in `src-tauri/crates` do not depend on Tauri: `dogear-core` handles saved state, `dogear-pty` the terminals, and `dogear-claude` the plugin and its hook, Claude's settings file and the transcripts.

The turning rings in `src/assets` are drawn by `node scripts/working-mark.mjs`.

After a change to the dependencies, run `node scripts/third-party-notices.mjs` and commit the new `THIRD-PARTY-NOTICES.md`.

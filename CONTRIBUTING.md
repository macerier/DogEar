# Contributing

Bug reports and pull requests are welcome. For a new feature, please open an issue first, so we can agree on whether it fits before you spend time on it. The [roadmap](ROADMAP.md) lists what is planned, what is being considered and what is not planned.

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

### Opening files through Windows

Opening a file through the Windows associations is tested only through a seam: the tests check what would have gone to Windows, and the e2e build records the path and opens nothing. Do not test it with a real call. Windows starts the associated app, its "Pick an app" list and the default terminal on the interactive desktop, whatever desktop the test runs on.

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

A background service that Claude Code starts in such a run outlives the terminal it came from. Close the app under test, then run `claude stop <id>` and `claude daemon stop` in the run's own environment before you remove its folders. Never run either against your own configuration to clean up.

Three scripts do such runs. They are only run by hand, need the e2e build, and their headers explain the setup.

- `scripts/e2e/real-claude.mjs` checks session restore. It uses a real sign-in or API key and spends tokens. It refuses a `--claude-dir` that is your own configuration (`~/.claude` or the folder `CLAUDE_CONFIG_DIR` names) or inside it, or your home folder. The command and launchers you give it must not set `CLAUDE_CONFIG_DIR` or a user folder of their own.
- `scripts/e2e/real-claude-close.mjs` checks that closing tabs and DogEar does not count as a failed start of Claude Code. It needs no account: it isolates each run as described above and answers in place of the API.
- `scripts/e2e/real-claude-background.mjs` moves sessions to the background and checks that each tab keeps its own, that the files described below still look as DogEar reads them, and that a tab can attach to a background session and stop it. It also covers leaving an attach, an attach typed by hand and a permission prompt. It needs no account either. Run it after an update of Claude Code, as `node scripts/e2e/real-claude-background.mjs --project=DIR`, where `DIR` is a scratch Git repository outside your user folder. `--claude=PATH` names another `claude.exe`, and `--case=moves` or `--case=attach` runs one half.

## What DogEar reads of Claude Code's background sessions

Claude Code documents none of the following, so any release can change it. DogEar was written against 2.1.358.

| Source | Used for | Read in |
|---|---|---|
| `jobs/<id>/state.json`: `sessionId`, `movedFromSessionId`, `createdAt` | Which session a moved copy came from, and when | `crates/dogear-claude/src/background.rs`, the only place that reads it |
| `sessions/<pid>.json`: `pid`, `sessionId`, `procStart` or else `startedAt`, `kind`, `jobId`, `status`, `waitingFor` | Which sessions are running in the background, whether they are busy or wait for an answer, and what for | `session_files.rs` and `background.rs` in the same crate |
| `parkedJobId` in the `sessions/<pid>.json` of a process that is not in the background | Telling that a Claude Code in a tab's terminal shows that job, as after the left arrow | `background.rs` in the same crate |
| `CLAUDE_JOB_DIR` and `CLAUDE_PID` in a hook's environment | Telling a background event from one of the tab's terminal | `crates/dogear-claude/src/bin/dogear-hook.rs` |

`claude attach <id>` and `claude stop <id>` are put together in `src-tauri/src/background_tabs.rs`. A process in a tab's terminal counts as that tab's window on a background session when its command line has `attach <id>` (read in `crates/dogear-pty/src/job.rs`) or its file has `parkedJobId`. The processes between it and the shell, which only run it, count with it, and any other process is an ordinary program. An attach that ends with code 0 or through Ctrl+C was left by the user. Any other code, or no `claude attach` seen at all, is a failure. Only the last try counts: when a new client appears after the earlier ones are gone, how those ended is forgotten. The rule that gives a background event to a tab is in `crates/dogear-claude/src/owner.rs`. A move is recognised only in the first 60 seconds after `createdAt`.

A missing or different file or field counts as saying nothing. Without a usable `state.json`, or without `movedFromSessionId` or `createdAt` in it, no tab takes the copy: after `/bg` the tab has no session, and after the left arrow it still has the original. Without `CLAUDE_JOB_DIR` the hook looks at the process's file in `sessions` when a session starts or ends, and if that says nothing either, it treats the event as one from the tab's terminal, as 0.2.1 did. Without `kind: "bg"` and `jobId` there, a tab shows no mark and asks nothing, and resuming a background session fails with Claude Code's refusal. Without `parkedJobId`, a tab that shows the conversation after the left arrow is listed as a "Background session". A `status` of `idle` means that the session waits for the next message, and `waiting` that a dialog waits for the user: both read "waiting for you", but only `waiting` makes closing ask. `busy`, any other value or none counts as working.

A file in `sessions` that cannot be read or parsed is another matter, because Claude Code may be writing it at that moment. It counts as unknown when the process with the PID in its name is older than the file's last write, or, if the start of that process cannot be told, when the file was written in the last 60 seconds. A session missing from the other files is then not taken to have ended. A stop is not reported as done while the session's own process is there, and Past sessions does not delete a session that a copy was moved from.

The test `the_shape_of_the_state_file` in `crates/dogear-claude/tests/background_sessions.rs` reads the two samples in `tests/fixtures/jobs`, taken from 2.1.358. It only shows that DogEar still reads that shape. Whether the installed Claude Code still writes it is what `real-claude-background.mjs` checks. The end-to-end tests use a stand-in that imitates these files.

## What the search reads of Claude Code's transcripts

The search of past sessions reads the transcripts themselves, whose shapes Claude Code does not document either. It was written against 2.1.358. Paths below are under `projects/<folder>/` in Claude's folder.

| Source | What it is searched for |
|---|---|
| `<session id>.jsonl` | The conversation |
| `<session id>/subagents/**/*.jsonl` | The answers and tool calls of subagents |
| `<session id>/tool-results/*` | Long output that Claude Code saves apart. Read as plain text, only with tool output on |
| `user` and `assistant` lines: `message.content` as a string or as `text`, `tool_use` and `tool_result` blocks | What was typed and answered, and what tools were given and returned |
| `isMeta`, `isCompactSummary`, `isSidechain`, `toolUseResult`, `origin.kind`, `origin.body`, `promptSource` | Telling the user's words from tool output, Claude Code's notes, summaries, messages of other sessions and a queued message written twice |
| `attachment` lines of the types `queued_command` and `file` | A message typed while Claude worked, or one from another session, and a file attached with `@` |
| `system` lines of the subtype `local_command` | Slash commands that are kept this way |
| `<command-message>`, `<command-name>`, `<command-args>`, `<bash-input>`, `<bash-stdout>`, `<bash-stderr>` | What was typed as a command, and what a `!` command printed |

`crates/dogear-claude/src/search.rs` finds the files and matches the words. `search/pieces.rs` is the only place that knows the shapes of the lines. Attachments are taken from a list of known types, because most of them are Claude Code's own notes, such as the system prompt and the lists of skills. Which sessions are searched follows `listed` in `transcripts.rs`, the same rule as for the list.

`search/line.rs` looks at the bytes of a line first and parses it only if a word could be in it. Whatever `pieces.rs` joins or rewrites still has to pass that check; the random tests in `search/tests.rs` compare the results with and without it.

The tests in `search/tests.rs` and `tests/search.rs` use invented lines, so they only show that DogEar reads those shapes. No script checks the installed Claude Code. After an update, do it by hand in an [isolated run](#running-the-real-claude-code): type a message, send one while Claude works, use a slash command with text after it and a `!` command, attach a file with `@`, and have a stub answer call a tool with long output and start a subagent. Then search for a word of each, with "Include tool output" off and on. A word that only Claude Code's own notes hold, such as the name of a tool you never used, should not be found.

## Private fields of xterm.js

A tab can move to another window, and its terminal goes with it. `reopen` in `src/lib/terminal/xtermView.ts` calls `terminal.open` again, which tells xterm.js of the new window. xterm.js still listens for the release of the mouse button in the document where it was first opened, so a program that takes the mouse would get the press and never the release. DogEar therefore sets the private field `_core._document` to the new document.

The test "has xterm.js listen there for the release of a button that a program is told of", in `src/lib/terminal/xtermView.test.ts`, watches it. If it fails after an update of `@xterm/xterm`, look for the field that took its place in `CoreBrowserTerminal`. After any update of xterm.js, also check by hand in a built app, with a terminal moved to a new window and then back:

- in a program that takes the mouse, a drag and its release both reach the program;
- the terminal is drawn right after the move, also one that prints nothing;
- with "Copy on select" on, a selection made with the mouse is copied;
- typing and pasting reach the program.

The end-to-end test `windows: a program with the mouse` covers the first of these.

`resizeUnseen` in the same file uses private fields of the renderer: `_renderService._isPaused`, `_pausedResizeTask` and `_renderDebouncer`. A terminal that has just been shown still counts as hidden for xterm.js until after the first frame, and xterm.js puts off resizing its renderer until then. If the terminal has fewer rows than before, its view then stops short of the end and no longer follows the output. The unit test "stays at the end" in `src/lib/terminal/xtermView.test.ts` fails if these fields change, and the end-to-end test `panes: at its end a terminal stays there at every height` goes through the ways a height can change.

## Code layout

`src/` is the interface, in Svelte 5 and TypeScript. `src-tauri/src` is the Tauri application. The four crates in `src-tauri/crates` do not depend on Tauri: `dogear-core` handles saved state, `dogear-pty` the terminals, `dogear-files` the files of the editor, and `dogear-claude` the plugin and its hook, Claude's settings file and the transcripts.

For split panes and windows:

- `src/lib/panes` has the tree of panes, their layout and the drop zones, as pure functions.
- `src-tauri/crates/dogear-core/src/panes.rs` has the same rules for the tree; both sides run the cases in `src-tauri/crates/dogear-core/tests/fixtures/panes.json`.
- `src-tauri/crates/dogear-core/src/windows.rs` records which tabs are in which window.
- `src-tauri/src/work_windows.rs` makes, places, remembers and destroys the other windows.
- `src/lib/state/workWindows.ts` keeps the open windows the same as the saved ones, and `src/components/workWindow.ts` draws in them.
- `src-tauri/src/drop_in.rs` lets dragged files reach windows opened later.

For the sidebar, project groups and search:

- `src/lib/state/sections.ts` and `src-tauri/crates/dogear-core/src/sections.rs` have the same rules for the sections of the sidebar; change both.
- `src/lib/state/projectGroups.ts` decides which rows of groups and projects the tree shows, and what the filter finds. `src-tauri/crates/dogear-core/src/grouped.rs` keeps the members of a group next to each other, for tabs and for projects.
- `src/lib/state/nameMatch.ts` matches what is typed in the filter and in Ctrl+P against names.
- `src-tauri/src/session_search.rs` has the commands and scopes of the search, and `src/lib/state/sessionSearch.ts` decides when it runs.
- `src-tauri/crates/dogear-pty/src/installed.rs` finds the shells of the computer, and `own_shell.rs` there reads the command of a profile that runs as the tab's shell.
- `src/lib/state/markWords.ts` has the words of the marks and `src/components/legend.ts` the list of them. `legend.svelte.test.ts` fails when a new state or `*Mark` component is missing from it.

For images, "Open in default app" and the questions:

- `src-tauri/crates/dogear-files/src/image.rs` tells pictures by their content and reads the bytes of one.
- `src/components/ImageView.svelte` draws a picture, fitted or zoomed. It is loaded with the first one.
- `src-tauri/src/open_default.rs` opens a file as Explorer does, and says which types Windows would run. The e2e build starts nothing: it appends the verb and the path to the file that `DOGEAR_E2E_OPENED` names.
- `src/components/FileElsewhere.svelte` has the buttons "Open in default app" and "Reveal in Explorer".
- `src/lib/files/shownName.ts` writes out the characters of a name that cannot be seen or that turn text around.
- `src/lib/state/dialogDefault.ts` says which button of a question has the focus.
- `src/components/dialogKeys.ts` ignores an Enter or Space held or pressed as a question appears.

One page draws all the windows. Code that touches the DOM takes the document and window of the element it works on, because the global `document` and `window` are those of the main window.

The turning rings in `src/assets` are drawn by `node scripts/working-mark.mjs`.

After a change to the dependencies, run `node scripts/third-party-notices.mjs` and commit the new `THIRD-PARTY-NOTICES.md`.

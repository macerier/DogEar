# DogEar guide

The [README](README.md) says what DogEar is and how to install it. This guide covers each feature and setting in detail.

## Groups

The sidebar is a tree of projects, their groups and their terminals. The tab bar shows the terminals of the active project, with each group's tabs after its label. A group belongs to one project and has a name and an optional colour.

To make one, use "New group with this tab" in a tab's menu, "New group" in a project's menu, or right-click the empty part of the tab bar. Drag tabs into and out of groups, or use "Move to" in a tab's menu. A group's menu renames it, sets its colour, opens a tab in it, collapses it, ungroups it (the terminals stay) or closes it together with its terminals. A collapsed group hides its tabs, except the one on screen. Ctrl+Shift with the arrow keys moves the focused tab or group, up and down in the tree and left and right in the bar.

## Claude Code sessions

Session restore works out of the box. Open a tab with the Claude profile, or with any profile marked "This starts Claude Code", and after a restart the tab returns to the session it was in.

The app does this by adding one option to the command that starts Claude Code: `--plugin-dir`, pointing at a small plugin in the app's own folder. The plugin contains hooks and nothing else. They run `dogear-hook.exe` on `SessionStart`, `SessionEnd`, `UserPromptSubmit`, `PermissionRequest`, `PostToolUse`, `PostToolUseFailure`, `PostToolBatch`, `Stop`, `StopFailure`, `SubagentStart`, `SubagentStop` and `Notification`, and on `Interrupt` with Claude Code 2.1.257 or newer. This tells the app which session a tab is in and what that session is doing. Your own hooks, plugins, permissions, MCP servers and model keep working as before, and the app changes nothing in `~/.claude`.

What the app writes, all in `%APPDATA%\DogEar`:

- `claude-plugin\`, `claude-plugin-interrupt\` and `hook\dogear-hook.exe`, the plugin (in two variants, one with `Interrupt`) and the hook program. The app checks them at every start and restores them if they are missing or out of date.
- `sessions\<tab id>.json`, written by the hook when a session starts or ends in a tab: the session ID, the transcript path, the folder, the event and its source, and the time.
- `sessions\<tab id>.events`, one line for each hook event that bears on the state: the time, the session ID, the kind of event and, where there is one, the tool's name, the ID of the prompt or subagent and a few flags. When Claude ends a turn, the line also has the IDs of the subagents and background commands that are running. When a subagent ends a turn, it has the IDs of the background commands. When a tool leaves a command running in the background, its ID. It starts empty each time the tab's terminal starts.
- `last-version`, the version of DogEar that ran last, so that an update is mentioned once.

The files in `sessions\` hold no text of the conversation: no prompts, no answers, no commands, and nothing a tool was given or returned apart from the ID of a background command. The hook looks at how a prompt begins to tell a background task's report from a message of yours, and records only which of the two it was.

### The state of a session

Each tab has a mark in the tree and in the tab bar, and hovering it says the same in words. These are the marks of Claude tabs; the last two can show on any tab:

| Mark | Meaning |
|---|---|
| Orange disc with an exclamation mark | Claude needs your answer to a permission or a question |
| Amber dot | Claude waits for your next message |
| Dimmer amber disc, half filled | The same, and you have already looked at it |
| Small, dim amber dot | It has been idle: waiting for 60 minutes or more without you looking at it, a time you can change in Settings |
| Blue ring that turns | Working |
| Blue ring that turns around a dot | Its turn is over, and subagents, or commands they wait for, are still running |
| Small grey square at the lower right of an amber mark | Claude waits, and a command is still running in the background |
| Grey dashed ring | State not known yet |
| Grey square | Claude has exited and the shell remains |
| Grey dash | The terminal is not started yet |
| Red cross | The terminal failed to start or has exited |

The tree also shows how long a session has been waiting for you.

A command that Claude's main session leaves running in the background, such as a dev server, does not count as work. A subagent's command is different. A subagent can start a shell command or a monitor in the background and stop to wait for it, so the tab goes on showing work in the background while that command runs. This lasts at most 30 minutes from the start of the command. After that DogEar takes the command for one left there on purpose, and the tab shows Claude as waiting for you.

While a session waits and a command is still running, its mark has a small grey square, on the tab, in the tree and in the Sessions view. Hovering it adds "A background command is still running, started 12m ago", with the age of the oldest one. A session that needs your answer keeps its usual mark and text. DogEar learns which commands are running from the list that Claude Code gives when Claude or a subagent ends a turn.

The rings stand still when animation effects are turned off in Windows.

Projects and groups in the tree, and group labels in the tab bar, count the sessions inside them: a blue ring for those working, an amber mark for those waiting for you, which turns orange with a "!" when one needs an answer. A number appears when there is more than one. Idle sessions, and those you have already looked at, are not counted as waiting.

The same two counts stand on the Sessions button at the top of the sidebar. When one session is waiting and it is not on screen, clicking the button goes to it. Otherwise the button opens the Sessions view, showing only the waiting sessions if there are any. The number waiting is also put in the window title, as in `(2) DogEar`, and over the taskbar icon, orange when a session needs an answer and `9+` above nine.

A waiting session counts as looked at after its tab has been on screen for about a second, with the DogEar window in front. Going past it with Ctrl+Tab does not count. If it finishes while you are on its tab, it is never counted. A session that needs an answer leaves the counts in the same way but keeps its orange mark, because it is still blocked. Once Claude works again and stops, or asks something new, the session is counted again. The exception is a second question from a subagent that arrives while one you have seen is still open. A restart of DogEar changes nothing here.

"Mark as unread" in a tab's menu puts the session back in the counts. If its tab is on screen, it stays there until you leave the tab or the window and come back.

A tab that does not run Claude shows a green triangle while a program runs in it and a chevron at the prompt.

### The Sessions view

Ctrl+Shift+A, or the Sessions button, lists the Claude tabs of all projects with their state, name, project, group and how long they have been in that state. You can show all of them, only those waiting or only those working, and sort by state or by idle time. Waiting sessions you have looked at are marked "seen" and listed after the others; the filter shows their number separately. Click a row to go to its tab; Escape goes back to the terminal.

The × on a row, or Delete, closes one session. A session that only waits for your next message closes without a question, unless Claude left a shell command running; its conversation stays in Past sessions. One that works or needs an answer asks first.

"Close selected" closes the rows you ticked. "Close idle" closes the sessions that have been waiting for your next message for more than the number of hours you set, 4 by default. It looks at all sessions, whatever the list is showing, and never includes one that needs an answer, is working or has subagents running. Both buttons list the sessions before closing them and name a command that a waiting session has left running. A session that moves on while the list is open can be left open, and the view then says which.

### Launchers and the added option

The option goes where the profile's commands have `{claude_args}`, by default at the end. A script or alias that starts Claude Code works as a profile command if it passes its arguments on. If yours rejects extra arguments, remove `{claude_args}` from both commands under "Advanced" in the profile. Its tabs then open normally, but the app cannot tell which session they are in.

### Resuming

A Claude tab that has a session starts with the profile's resume command, by default `{command} --resume {session_id} {claude_args}`. After `/exit` the tab is an ordinary shell, and at the next start it begins a new session. If the saved session no longer exists, or Claude does not resume it, the app says so; in the second case the session is kept and tried again at the next start. A name given with `/rename` becomes the tab title, unless you renamed the tab yourself.

If Claude has run in a tab for about 30 seconds and the hook has not reported a session, the app says that the tab may not return to it, and why. The usual cause is a launcher that does not pass its arguments on to Claude Code.

The app reads Claude Code's transcripts for titles, for Past sessions and, when you sent a message while Claude was working, to see whether it is still waiting to run. It does not change them.

### Sessions started by hand

The app adds its option only to the command of a profile. If you leave Claude in a Claude tab and type `claude` there again, or if your launcher does not pass its arguments on, the new session is not recorded. "Track sessions started by hand" in Settings covers both cases. This is optional, and it is the only feature that changes a file of Claude Code: it adds one entry under `SessionStart` and one under `SessionEnd` in Claude's `settings.json` (in the folder named by `CLAUDE_CONFIG_DIR`, otherwise `%USERPROFILE%\.claude`).

The changes are shown first and written only after you confirm. The rest of the file stays byte for byte as it was, and a copy is made next to it as `settings.json.dogear-backup-<time>`. If another program writes to the file while DogEar is changing it, that version is kept and you are asked for a new preview. Should the file change twice in that moment, the message names the file that holds the other version. A file that is not valid, or has an unexpected shape, is left alone. Outside DogEar's terminals the hook does nothing.

These two entries tell which session a tab is in and when it ends, and nothing about what it is doing, so the tab of a session followed only through them says that its state is not known.

Uninstall, in the same place, removes only DogEar's entries. The backups stay. Sessions started from a profile are followed either way.

A Shell tab always comes back as a shell. A Claude session you ran in one is listed under Past sessions, with or without this option.

### Past sessions

The section at the bottom of the sidebar lists the sessions of the active project, newest first. Clicking one opens it in a new tab with the profile chosen under "Open with", by default the last one used in that project. A session that is already in a tab is shown instead of being opened twice. Sessions without messages and runs made only through the SDK are not listed.

A right click on a session, or the Menu key, opens a menu: open it, open it with a profile you choose, copy its ID, show its transcript in Explorer, or delete it. Ctrl+click and Shift+click select several sessions, as do Ctrl+Space and Shift with the arrow keys. Escape clears the selection, and the Delete key deletes what is selected.

DogEar shows the title, the date and the file of what it is about to delete, and asks first. The transcript goes to the Recycle Bin together with the other files that carry the session's ID in Claude's folder: subagent transcripts and saved tool results, copies of edited files, the task list, the session's environment, its debug log and unsent telemetry. If the Recycle Bin cannot take a file, it stays where it is. Prompt history, plans, shell snapshots and the project's memory are shared between sessions, so they are left alone.

A session that is running, in a tab or in another terminal, cannot be deleted; for one in a tab, the menu offers to go there. A tab that still holds a deleted session, but does not run it, says at its next start that the session was not found and begins a new one.

## Saved terminal history

After a restart, a Shell tab, or a tab of another profile that does not run Claude, shows the text it held before, then a line with the date that session ended, then the new program's output. Only the text comes back. Programs that were running are not started again. Claude tabs are not saved, because resuming shows the conversation.

This is on by default. The text is saved every ten seconds while it changes and when you close the app, up to the scrollback limit, in `%APPDATA%\DogEar\history\`, one file per tab. Characters, colours and line breaks are kept; a link loses any address hidden behind its text, and the screen of a full-screen program such as an editor is not saved. The files are not encrypted and hold whatever the terminal showed, which may include tokens or passwords.

Closing a tab deletes its file. The "Clear saved terminal history" button in Settings deletes all of them; open terminals keep what they show, and only what is run from then on is saved. Unticking "Keep the text of tabs that do not run Claude between restarts" and saving turns the feature off and deletes what was saved.

## Appearance

The Appearance section of Settings has the font, its size in pixels and weight, the colour scheme, and the cursor shape (block, bar or underline). The schemes are DogEar's own, which is the default, and those that come with Windows Terminal. More can be added under `customSchemes` in the settings file, or arrive with an import. Saved changes apply to open terminals.

"Import from Windows Terminal" takes the font, colour scheme and cursor shape of Windows Terminal's default profile, and its copy on select setting (found under "Copy and paste"), and shows what would change before you apply it. It only reads that `settings.json` and never writes it. At its first start, DogEar runs the same import by itself for the settings you have not changed.

Ctrl with the mouse wheel over a terminal, or Ctrl+plus and Ctrl+minus, zooms the text of all terminals. Ctrl+0 returns to the saved size. A zoom is not saved.

## Copying and pasting

The "Copy and paste" section of Settings has "Copy on select", "Clean copied text", "Trim Claude's indentation when copying" and "Ask before pasting several lines into a shell that would run them". The last one is on by default. "Save copy and paste" saves them.

Copy on select is off by default, and a right click in a terminal then opens a context menu. With it on, a mouse selection is copied when you release the button and a right click pastes. In a program that takes the mouse, hold Shift for either.

"Clean copied text" is on by default and works in every tab, for block selections (Alt+drag) too. It drops:

- blank lines and spaces around the selection, and spaces at the ends of lines;
- the indentation that all selected lines share, while lines indented further keep the difference. Claude Code prints its answers two columns in, and without this a copied command that starts with `!` would no longer start with it;
- zero-width characters, soft hyphens, text direction marks and control characters. Tabs stay, and so do the joiners inside emoji.

No-break and other special spaces become plain ones. A selection of blanks only is not copied. Pasting is not affected.

With this option off, "Trim Claude's indentation when copying" still drops the shared indentation while Claude runs in a Claude tab. Spaces at the ends of lines are dropped in every tab, and a block selection is copied as it is.

In its fullscreen interface Claude Code takes the mouse and copies by itself, so DogEar does not clean that text. Hold Shift while you drag to select with DogEar instead.

## Settings

The gear above the project list opens the settings screen: the launch profiles, the general options, the appearance, copying and pasting, the optional tracking of sessions started by hand and About. What is typed there and not saved is kept until you save or cancel it, or close the app.

### Launch profiles

Profiles can be added, edited, deleted and reordered; their order is the order of the + menu. Each has a name, a command, whether it starts Claude Code, environment variables and an optional colour. The Shell profile cannot be deleted and has no command. A changed profile is used the next time a tab starts. Tabs of a deleted profile keep running and come back as Shell.

Environment variables are stored unencrypted in DogEar's settings file, and so are the extra settings described below. Keep that in mind before you put a key there.

### Claude profiles set up in the form

A profile that starts Claude Code can use a command of your own, as described under [Launchers and the added option](#launchers-and-the-added-option), or be set up with fields. "Set it up here" and "Use my own command" switch between the two. New Claude profiles start with fields. All fields are optional:

| Field | What Claude Code gets |
|---|---|
| Program | The program to start, `claude` if left empty |
| Model | `--model`: an alias such as `opus` or `sonnet`, or a full name |
| Permission mode | `--permission-mode`, with the modes your version knows |
| Added to the system prompt | Text of any length, added after Claude's own system prompt |
| Extra settings (JSON) | `--settings`: used on top of your own Claude settings, for this profile only |
| MCP servers | Your usual ones, only those in a file you choose, or none. The last two also leave out the claude.ai connectors |
| Claude in Chrome | `--chrome` or `--no-chrome` |
| Allowed tools, Disallowed tools | One per line, for example `Bash(git *)` |
| Additional folders | `--add-dir`, one per line |
| Extra arguments | Anything else, split at spaces. Double quotes keep words together |

For example, a "Reviewer" profile could use the `plan` permission mode, disallow `Write` and `Edit`, and add "Review the changes. Report problems, do not fix them." to the system prompt. A "Docs" profile could use a cheaper model and no MCP servers.

The form shows the exact commands that will start and resume Claude, and the files they point to. The system prompt and the extra settings are written to files in `%APPDATA%\DogEar\profiles\`, so quotes, line breaks and `$` reach Claude as you typed them. Values of variables are hidden in the preview until you click "Show values".

Every option is given again when a session is resumed. The system prompt is the exception on Claude's side: Claude Code keeps the one a conversation began with, so changed text applies to new conversations, and to existing ones only after they are compacted.

DogEar adds its own plugin option and `--resume`, so extra arguments cannot contain `--resume`, `--continue`, `--session-id` and similar options, or one that has its own field. `--bare`, `--safe-mode` and `"disableAllHooks": true` are accepted with a warning: they turn off the hooks that DogEar uses to follow the session.

Claude is never started with an option left out. If your version of Claude Code does not have one, or a value contains characters that the shell cannot pass on, the tab opens as a plain shell and says which field is the cause. The session is kept, and the tab resumes it once the profile is corrected. Git Bash and programs that are `.cmd` or `.ps1` launchers refuse more values than PowerShell or cmd do with an `.exe`.

DogEar learns what your version of Claude Code has by asking the program itself, if its name starts with `claude` and it is an `.exe` or a `.cmd`. Fields it lacks are greyed out in the form. For any other program, all options are assumed to be there.

### Moving profiles to another computer

"Export..." on a profile, or "Export all...", writes a JSON file. If a profile has variables, or an `env` block in its extra settings, DogEar asks whether to include them, because they can be secrets. "Leave them out" is the default. It does not look for secrets anywhere else: commands, the system prompt, extra arguments and the rest of the extra settings are exported as they are.

"Import..." shows the name and program of each profile, and what it can run or allow, before anything is saved. The rest, such as the model and the system prompt text, you can read in the form afterwards. A file can hold up to 200 profiles. Imported profiles are added at the end of the list, and nothing is overwritten. A profile decides which program runs and with which permissions, so import only files from people you trust.

### The settings file

The same settings are in `%APPDATA%\DogEar\settings.json`, created on first start and read at every start.

| Field | Default | Meaning |
|---|---|---|
| `version` | `3` | Format of the file. A file of a newer version is read as far as possible and not changed. |
| `shell` | `null` | Name or full path of the shell. `null` picks `pwsh`, `powershell` or `cmd`, in that order. Used by new terminals. |
| `defaultProfileId` | `"shell"` | Profile of a new tab opened without choosing one. |
| `scrollback` | `5000` | Lines kept per terminal, 0 to 100000. Applies at once when saved on the settings screen. This has the largest effect on memory use. |
| `webglLimit` | `8` | How many terminals may use the GPU renderer at once. The most recently used ones get it. File only. |
| `fontFamily` | Cascadia Mono, Consolas | Terminal font, a list separated by commas. The first one installed is used. |
| `fontSize`, `fontWeight` | `14`, `"normal"` | Size in pixels, and `normal`, `bold` or `100` to `900`. |
| `colorScheme` | `"DogEar"` | Name of a built-in scheme or of one in `customSchemes`. |
| `customSchemes` | `[]` | Your own colour schemes. |
| `cursorShape` | `"block"` | `block`, `bar` or `underline`. |
| `copyOnSelect` | `false` | Copy what you select, and paste on right click. |
| `cleanCopiedText` | `true` | Drop invisible characters, blank space around the selection and shared indentation from copied text. |
| `trimClaudeIndent` | `true` | Drop Claude's indentation from copied text. Used when `cleanCopiedText` is off. |
| `appearanceImported` | `false` | Set once the first-start import from Windows Terminal has been tried. |
| `confirmMultilinePaste` | `true` | Ask before pasting several lines. |
| `saveTerminalHistory` | `true` | Keep the text of tabs that do not run Claude between restarts. |
| `idleAfterMinutes` | `60` | Minutes of waiting after which a Claude session is idle, 1 to 10080. |
| `profiles` | Shell, Claude | Launch profiles: `id`, `name`, `command`, `kind` (`command` or `claude`), `launchTemplate`, `resumeTemplate`, `color` (`#rrggbb`), `env`, and `claudeOptions` for a Claude profile set up with fields. |

A version 1 file gets the Claude profile added when it is first read. Before a file of an older version is rewritten, a copy is kept as `settings.v2.json`. If the file contains a mistake, the app says so, uses the defaults and leaves the file alone; saving from the settings screen then keeps a copy of it first. Until the file is corrected and DogEar restarted, or settings are saved, tabs with a Claude profile open as plain shells and keep their sessions, because the options of their profiles are not known. If the file was changed by something else while the app was open, a save is refused, the file is loaded again, and you can save once more.

Projects, groups and tabs are stored in `state.json` in the same folder; a file written by a version without groups is copied to `state.v1.json` before it is rewritten. For Claude tabs it also holds the session ID (`claudeSessionId`), the session's name (`sessionTitle`), whether the session has had messages (`hadConversation`) and whether you have looked at it while it waited (`seen`); each project remembers `lastClaudeProfileId`. If that file is damaged, the app makes a copy of it before starting with an empty list. To use another folder, start the app with `--state-dir <path>`; `--claude-dir <path>` names another Claude Code folder.

Every terminal gets three environment variables: `DOGEAR_TAB_ID`, which stays the same across restarts, `DOGEAR_STATE_DIR`, and `DOGEAR_PID`, the process ID of the app. Profile variables cannot start with `DOGEAR_` or with `ORGANISATOR_`, the prefix of the old name.

The app was once called Organisator. If `%APPDATA%\Organisator` exists and `%APPDATA%\DogEar` does not, the first start copies the projects, tabs, settings and session records to the new folder and leaves the old one as it was.

## About and updates

The bottom of the sidebar shows the version you run, and a click on it opens the About section at the end of Settings. It gives:

- the version, and the date and commit of the build. A build not made with `npm run release` says "Local build" instead;
- the Claude Code found on the `PATH`, and whether it is new enough to resume sessions. A program that a profile names itself is not looked at;
- the data folder, with a button that opens it in Explorer;
- links to the project page, this guide, the changelog, the license and the third-party notices, which open on GitHub in your browser.

"Check for updates" compares your version with the latest release on GitHub. DogEar asks only when you press the button, never at start or on a timer. It sends a request for the page of the latest release, with "DogEar" as the program name, without cookies or a sign-in, and reads from the answer which version that is. If there is a newer one, a button opens its release page. DogEar downloads and installs nothing by itself.

The first start after an update shows a note with the new version and a "Changelog" button, which stays until you close it. A new installation shows none.

## Updating and going back to an older version

To update, run the newer installer. It replaces the installed copy in its folder without uninstalling it first, and leaves your projects, tabs, settings and session records in `%APPDATA%\DogEar` as they are. If DogEar is open, the installer asks before closing it, which ends every terminal and session in it. In silent mode (`/S`) it closes it without asking. With the portable zip, close DogEar and unpack the new version in place of the old one.

From 0.1.2 on, an installer refuses to install over a newer version. The installers of 0.1.0 and 0.1.1 allow it. To go back, copy `%APPDATA%\DogEar` somewhere safe, uninstall DogEar, which leaves that folder in place, then run the older installer.

An older version does not always understand what a newer one saved:

- A `state.json` in a newer format is copied to `state.v<number>-<time>.json`, and DogEar starts with no projects and says why.
- A `settings.json` in a newer format is read as far as possible and not changed.
- In a format it knows, an older version ignores the fields it does not know and drops them when it next saves the file. For example, 0.1.0 does not know the fields of a Claude profile set up in the form.

0.1.1 and 0.1.2 use the same formats.

## Known limitations

- Closing a tab stops the console programs started from it and leaves windowed applications open. If DogEar itself crashes or is killed, those windowed applications are closed too.
- A console window opened from a tab, for example with `start cmd`, closes with the tab. So does a Java program with a window that was started with `java -jar`.
- A browser started without a window by a script may keep running after its tab is closed.
- A command that runs inside the shell itself, such as `Start-Sleep`, does not count as a running program, so closing the tab does not ask first.
- If the WebView2 page crashes, the app reloads it and all terminals start again.
- When the window gets narrower, a program that redraws a block of lines in place can leave repeated rows in the scrollback. The terminal rewraps the old lines into more rows, but the program moves up only as many lines as it printed, so the top of the old block stays.
- Files copied in Explorer cannot be pasted into a terminal as paths.
- With Claude Code older than 2.1.335, pressing Esc or refusing a permission is not reported. The tab can go on showing Claude as working or asking until your next message.
- While `/compact` runs, the tab shows Claude as waiting for you. The same happens while a `Stop` hook of your own keeps Claude working.
- DogEar cannot tell a dev server from a command that will end. A server started by a subagent keeps the tab showing work in the background for 30 minutes, and a command that needs longer than that leaves the tab showing Claude as waiting for you while it is still running.
- If you stop a waiting subagent in Claude's tasks view, Claude Code reports nothing. The tab goes on showing work in the background until Claude or another subagent ends a turn, or until the 30 minutes are over.
- Closing a waiting session from the Sessions view does not ask first, so text you typed in its prompt and did not send is lost.
- If Explorer restarts, the number on the taskbar icon is missing until it next changes.
- When Windows shuts down, the last ten seconds of a shell tab's saved text can be lost.
- In PowerShell, after the window is made narrower and then wider, typed text can appear in the wrong place on the prompt line.
- A `claude` typed by hand after `/exit` reports no state. The tab goes on showing that Claude has exited or, with tracking of sessions started by hand on, that the state is not known.
- If you send a `!` command while Claude is working, the tab shows Claude as waiting for you while that command runs.
- Some emoji made of several characters put the cursor in the wrong column.
- A URL that a program breaks across two lines may open incomplete.
- Past sessions lists only the default Claude folder, not the one of a profile that sets its own `CLAUDE_CONFIG_DIR`.
- Sessions are not recorded while Claude's settings turn all hooks off (`disableAllHooks`).
- If the path of the app's folder contains `&` but no space, a Claude profile that runs a `.cmd` launcher from PowerShell does not start. Use `--state-dir` to choose another folder.
- Two tabs can end up in the same Claude session, for example after `/resume` inside Claude. The tab bar marks them, and after a restart only the first resumes it; the other opens as a shell.
- A Claude Code run inside a program with its own window that was started from a tab, such as the terminal of an editor, is not recorded as the tab's session.
- A session without any messages is not kept: the tab starts a new one without saying so.
- A resume that fails may go unreported when the shell profile leaves a helper process running.
- In cmd with delayed expansion turned on (it is off by default), `!NAME!` in a field of a Claude profile is replaced by the value of that variable.
- The variables of a profile are set for the whole tab, so they also apply to what you run in the shell after Claude exits.
- DogEar 0.1.0 starts plain Claude for a profile set up with fields, without its options.
- Turning the tracking of sessions started by hand on or off replaces `settings.json` with a new file, so a hard link to it is no longer linked.
- The backups of Claude's `settings.json` are not removed automatically.


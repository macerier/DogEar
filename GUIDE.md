# DogEar guide

The [README](README.md) says what DogEar is and how to install it. This guide covers each feature and setting in detail.

## The sidebar

At the top of the sidebar are the Sessions button and the gear that opens [Settings](#settings), and at the bottom the version. Between them are three sections: "Projects", with the [tree](#groups) of projects and tabs, ["Past sessions"](#past-sessions) and ["Files"](#the-file-tree). That is their order at the start, with "Past sessions" collapsed.

- A click on a heading collapses or expands its section.
- Drag a heading to move its section, or use "Move up" and "Move down" in the heading's menu, which a right click or the Menu key opens.
- "Hide" in that menu takes a section away. "Projects" cannot be hidden. To bring a section back, right-click the gear or an empty part of the sidebar and tick it, or tick it under "Sidebar sections" under General in Settings, where "Restore the default order" is too.
- Drag the line between two sections to change their heights, or give it the keyboard and use the Up and Down arrows. "Projects" takes the height that is left, and when it is collapsed, the last expanded section does.

The order, the heights and what is collapsed or hidden are kept over a restart. "Files" shows only while the active project's folder exists, and keeps its place meanwhile. F6, Ctrl+Shift+F and Ctrl+click on a folder of the project in a terminal expand or bring back the section they lead to.

### Finding a project

With eight or more projects, a "Filter projects" field sits under the "Projects" heading. With fewer, Ctrl+Shift+F brings it up, and it goes away when you leave it empty. Ctrl+Shift+F works from a terminal and from other windows too: it brings the main window to the front, closes the Sessions view and expands the section. It does nothing while a dialog or Settings is open.

Type some letters of a project's name in order, or part of its path or of the name of its [project group](#project-groups). Case and accents are ignored, and several words must all match. The list narrows to the projects that match, without their tabs and with their groups expanded. A group whose own name matches shows all its projects. The Up and Down arrows choose a project, and Enter or a click opens it and empties the field. Esc empties the field, and a second Esc returns the keyboard to the terminal. While the field has text, projects and project groups cannot be moved.

## Groups

The "Projects" section of the [sidebar](#the-sidebar) is a tree of projects, their groups and their tabs, which are terminals or [open files](#files). The tab bar shows the tabs of the active project, with each group's tabs after its label. A group holds tabs of one project and has a name and an optional colour. Projects have groups of their own, the [project groups](#project-groups).

To make one, use "New group with this tab" in a tab's menu, "New group" in a project's menu, or right-click the empty part of the tab bar. Drag tabs into and out of groups, or use "Move to" in a tab's menu. A group's menu renames it, sets its colour, opens a tab in it, collapses it, ungroups it (the tabs stay) or closes all its tabs. A collapsed group hides its tabs, except the active one. Ctrl+Shift with the arrow keys moves the focused tab or group, up and down in the tree and left and right in the bar.

A group shows as one tinted block with a line in its colour, under it in the tab bar and at its left in the tree, with a gap before and after. A tab released in the gap next to a group stays outside it.

## Project groups

A long list of projects can be put in named groups with a colour. A project is in one project group at most, and a project group does not hold other groups. Unlike the tab groups described above, it holds projects and does not show in the tab bar. It is only for order: its projects use the same settings and profiles as the rest, and the Sessions view, Ctrl+P and the search of past sessions reach all projects.

- "New project group" in a project's menu makes a group with that project in it. The same entry in the menu of the "Projects" heading, or of the empty space under the list, makes an empty one. "Move to project group..." in a project's menu moves it into a group or, with "No project group", out of its group.
- Drag a project into or out of a group. At either end of a group, moving the pointer to the left of its projects takes the project out without moving it past another one. Dragging a group's row moves the group with its projects. Ctrl+Shift with the Up and Down arrows moves the focused project or group.
- "Add project" in a group's menu adds a folder to that group, and so does a folder [dropped from Explorer](#from-explorer) on the group or on one of its projects. A folder that is already a project only becomes the active one and stays where it is.
- A group's menu also renames it, as F2 or a double click does, sets its colour, collapses it, moves it and deletes it. "Delete project group", or the Delete key, does not ask first: the projects stay in the list, in no group, and nothing is closed.

A click on a group's row collapses or expands it. A collapsed group hides its projects except the active one, and going to a hidden project does not expand the group. The row shows how many projects the group has and, collapsed or not, the [counts of their sessions](#the-state-of-a-session). Empty groups are at the end of the list.

Ctrl+1 to Ctrl+9 switch to one of the first nine projects in the tree, counting from the top. Projects hidden in a collapsed group are skipped, and the [filter](#finding-a-project) does not change the numbers.

## Split panes

The area under the tab bar can be split into panes, side by side or one above the other, and a pane can be split again. Each pane shows one tab, a terminal or a file. When there is more than one, each has a header with the tab's name and mark. Every project has its own split.

The tab bar still lists all the tabs. A click on a tab that is in a pane goes to that pane. A click on any other tab shows it in the focused pane, in place of what was there, and a new tab opens there too.

### Splitting

Drag a tab from the tab bar or the tree onto a pane. Near an edge, within a quarter of the pane, it splits the pane on that side. In the middle, the pane shows that tab instead, and two tabs that are both on screen change places. DogEar outlines where the tab would go, and Esc cancels. There is no outline where a release would change nothing or a pane would get too small, or for a tab of another project. Groups cannot be dropped on panes.

A tab's menu has "Split right" and "Split down", and Ctrl+Shift+E and Ctrl+Shift+O do the same for the active tab. A tab that is not on screen goes into a new pane beside the focused one. A tab that is on screen stays, and the new pane beside it shows the next tab that is not on screen, or a new terminal of the default profile if there is none. A pane is at least 220 by 120 pixels; when there is no room, the two items are greyed out and say so.

### Moving, resizing and closing panes

- Drag a pane header onto another pane. The edges and the middle work as for a tab.
- Drag the line between two panes to resize them. A double-click on it makes the panes of that row or column equal. The line also takes the keyboard: arrows, Home and End move it, and Enter makes the panes equal.
- The button in a header, a double-click on the header or Ctrl+Shift+X maximises a pane, and the same brings the others back. While a pane is maximised, a tab can only be dropped in its middle.
- The × in a header, "Close pane" or Ctrl+Shift+Q closes the pane. The tab stays open, in the tab bar.
- Closing the tab itself puts the next tab that is not on screen into its pane. With none, the pane goes away.

The menu of a pane header is the menu of its tab, with "Split right", "Split down", "Maximise pane" or "Restore panes", "Close pane" and "Even out panes" first.

The split of each project, the sizes of its panes and the tab in each are kept over a restart. Maximising is not kept: after a restart all panes show.

### Keys for panes

| Keys | Action |
|---|---|
| Ctrl+Shift+E, Ctrl+Shift+O | Split right, split down |
| Ctrl+Alt+arrows | Go to the pane on that side |
| Ctrl+Alt+Shift+arrows | Change places with the tab on that side |
| Ctrl+Shift+X | Maximise the pane, or restore the panes |
| Ctrl+Shift+Q | Close the pane |
| Ctrl+Shift+U | Even out the panes |

The arrows, Ctrl+Shift+X, Ctrl+Shift+Q and Ctrl+Shift+U count only when the area is split. With one pane, a program in the terminal gets them as before, and in the editor Ctrl+Alt+Up and Ctrl+Alt+Down add a cursor. Ctrl+Shift+E and Ctrl+Shift+O are always DogEar's. All these keys work from a terminal, a file or a pane header, and not from the tree, a dialog, Settings or the Sessions view. AltGr does not count as Ctrl+Alt.

## Tabs in windows of their own

A tab can move to a window of its own. The program in it goes on without a restart, a file keeps its text, undo history, cursor and scroll position, and the keyboard follows the tab. Such a window has a tab bar and panes, with no sidebar, file tree, Settings or Sessions view. It can hold several tabs, also of different projects, and can be split like the main window. It has no groups; a tab from a group with a colour carries a small square of that colour. The window is named after its active tab.

### Moving tabs

The menu of a tab or of a pane header has "Move to new window", and in another window also "Move to main window". For each other window there is also "Move to" followed by the title of its active tab.

You can also drag a tab or a pane header out of its window:

- Over the panes or the tab bar of another DogEar window, the tab goes there, with the same edges and middle as above.
- Away from the other DogEar windows, a new window opens at that spot, as large as the tab's pane was, or 900 by 600 for a tab that was not on screen. On the sidebar or the title bar of another DogEar window nothing happens.
- Dragging the only tab of a window moves the window.
- Over the main window while it shows another project, the tab goes back to its own project, which comes up.

While the pointer is outside, DogEar shows what a release will do, with an outline or a line in the other window, or with "New window", "Move window" or "File" in the window you started in. The pointer changes where a release would do nothing. Esc cancels. A file tab goes out [as a file](#out-of-dogear); hold Shift to move the tab itself.

In the main window, a tab that is in another window stays in the tree and in the tab bar, with a small arrow mark, and a click brings that window to the front. When all the tabs of a project are in other windows, the main window says so and offers "Bring them back".

### Working in another window

Shortcuts act on the window you are in. Ctrl+Shift+T opens the new tab there, in the project of the active tab, and Ctrl+P searches that project's files and [leads to projects and tabs](#opening-a-file-by-name). Ctrl+1 to Ctrl+9, Ctrl+Shift+A, Ctrl+Shift+F, F6 and Settings bring the main window to the front. Files can be dropped onto the other windows as onto the main one. A question appears in the window where you asked for it, and the other windows take no input until you answer. While Settings or the Sessions view are open, the other windows go on working.

### Closing windows and restarting

Closing one of these windows closes none of its tabs. They go back to the main window, their programs go on and nothing is asked. A window that has no tabs left goes away.

Closing the main window closes DogEar, with one question for everything. The windows are remembered, also when you use "Close all windows" on the taskbar. At the next start they come back with their tabs, splits and places, maximised if they were, and their terminals start then, whichever project they belong to. A window whose monitor is gone opens on one that is there.

If the interface has to restart, for instance after the WebView2 page crashes, all windows close and come back, and the programs in the terminals are ended, as before.

## Claude Code sessions

Session restore works out of the box. Open a tab with the Claude profile, or with any profile marked "This starts Claude Code", and after a restart the tab returns to the session it was in.

The app does this by adding one option to the command that starts Claude Code: `--plugin-dir`, pointing at a small plugin in the app's own folder. The plugin contains hooks and nothing else. They run `dogear-hook.exe` on `SessionStart`, `SessionEnd`, `UserPromptSubmit`, `PermissionRequest`, `PostToolUse`, `PostToolUseFailure`, `PostToolBatch`, `Stop`, `StopFailure`, `SubagentStart`, `SubagentStop` and `Notification`, and on `Interrupt` with Claude Code 2.1.257 or newer. This tells the app which session a tab is in and what that session is doing. Your own hooks, plugins, permissions, MCP servers and model keep working as before, and the app changes nothing in `~/.claude`.

What the app writes, all in `%APPDATA%\DogEar`:

- `claude-plugin\`, `claude-plugin-interrupt\` and `hook\dogear-hook.exe`, the plugin (in two variants, one with `Interrupt`) and the hook program. The app checks them at every start and restores them if they are missing or out of date.
- `sessions\<tab id>.json`, written by the hook when the session of a tab starts or ends, also in the [background](#background-sessions): the session ID, the transcript path, the folder, the event and its source, and the time. It can also hold the ID of the background job, the ID of the session the tab had before and when that one started, and whether the session was run in the tab itself. `sessions\records.lock` keeps two hooks from changing these files at once.
- `sessions\<tab id>.events`, one line for each hook event that bears on the state: the time, the session ID, the kind of event and, where there is one, the tool's name, the ID of the prompt or subagent and a few flags. When Claude ends a turn, the line also has the IDs of the subagents and background commands that are running. When a subagent ends a turn, it has the IDs of the background commands. When a tool leaves a command running in the background, its ID. It starts empty each time the tab's terminal starts.
- `last-version`, the version of DogEar that ran last, so that an update is mentioned once.

The files in `sessions\` hold no text of the conversation: no prompts, no answers, no commands, and nothing a tool was given or returned apart from the ID of a background command. The hook looks at how a prompt begins to tell a background task's report from a message of yours, and records only which of the two it was.

In Claude Code's own folder the app reads the transcripts and two kinds of files about running and background sessions, `sessions\<process id>.json` and `jobs\<job id>\state.json`. It does not change any of them.

### The mouse in Claude Code

Claude Code has two interfaces, fullscreen and classic. The fullscreen one asks the terminal for the mouse. The classic one never does, so a click there cannot unfold a message, pick an option or move the cursor in your prompt, in DogEar or in any other terminal.

There are two ways to switch:

- Run `/tui fullscreen` in Claude Code, or `/tui default` to go back. This changes Claude Code's own setting, so it applies to every session on the computer, in any terminal.
- Set "Interface" in a [Claude profile set up in the form](#claude-profiles-set-up-in-the-form). It applies only to the tabs of that profile and needs Claude Code 2.1.358 or newer.

"Interface" works through the variable `CLAUDE_CODE_NO_FLICKER`, which DogEar sets for the tab when it starts Claude there: `1` for "Fullscreen", `0` for "Classic", nothing for "Claude's default". It has no effect on a [background session](#background-sessions) that you open in a tab, which is always fullscreen. The variable stays set in the tab's shell after Claude exits. A variable of that name among the profile's own variables wins over the field, and `CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN=1` keeps Claude Code in classic even with "Fullscreen". A profile with its own command has no such field, but you can add `CLAUDE_CODE_NO_FLICKER` to its variables.

Who gets the mouse over a Claude tab:

| | Fullscreen | Classic |
|---|---|---|
| Click to unfold a message, pick an option or move the cursor | Claude Code | Does nothing |
| Drag | Claude Code, which selects and copies by itself | DogEar selects text |
| Shift+drag | DogEar selects text | DogEar selects text |
| Right click | Claude Code | DogEar pastes with "Copy on select" on, and otherwise opens its menu |
| Shift+right click | DogEar pastes or opens its menu | The same as a right click |
| Wheel | Claude Code | Scrolls DogEar's scrollback |
| Ctrl+wheel | DogEar zooms | DogEar zooms |
| Ctrl+click on an underlined link or path | DogEar opens it | DogEar opens it |
| The conversation in DogEar's scrollback, also after `/exit` | Not there | There |

In fullscreen, Shift+wheel does nothing.

The last row also matters for [saved terminal history](#saved-terminal-history). DogEar saves no text of the tabs of a Claude profile. For a `claude` you typed in a Shell tab, the saved text holds the conversation if it ran in classic. From fullscreen it holds only what the shell printed.

### The state of a session

Each tab has a mark in the tree, in the tab bar and, when the area is split, in the header of its pane. Hovering it says the same in words. These are the marks of Claude tabs; the blue dashed ring, the grey dash and the red cross can show on any tab:

| Mark | Meaning |
|---|---|
| Orange disc with an exclamation mark | Claude needs your answer to a permission or a question |
| Amber dot | Claude waits for your next message |
| Dimmer amber ring, half filled | The same, and you have already looked at it |
| Small, dim amber dot | It has been idle: waiting for 60 minutes or more without you looking at it, a time you can change in Settings |
| Blue ring that turns | Working |
| Blue ring that turns around a dot | Its turn is over, and subagents, or commands they wait for, are still running |
| Small grey square at the lower right of an amber mark | Claude waits, and a command is still running in the background |
| Grey dashed ring | State not known yet |
| Blue dashed ring | The terminal is starting |
| Grey diamond | The session runs as a [background session](#background-sessions) that the tab does not show, whether it is working there or waiting for you |
| Grey square | Claude has exited and the shell remains |
| Grey dash | The terminal is not started yet |
| Red cross | The terminal failed to start or has exited |

Other marks can stand next to a name:

| Mark | Meaning |
|---|---|
| "bg", blue while it works | The session is a background session |
| Small arrow out of a square | The tab is in another window |
| Two overlapping squares | Another tab runs the same Claude session |
| "exit 1" or "failed" | The program in the terminal has exited, or did not start |
| "missing" after a project | Its folder was not found |
| Small coloured square, in a window other than the main one | The tab is in a group of that colour |
| Dot before a past session | It is open in a tab |
| Dot on a file | Unsaved changes |
| Yellow disc with an exclamation mark on a file | The file changed on disk and you have unsaved edits |
| Red cross on a file | The file was deleted on disk |

"What the marks mean" lists the marks and numbers in the app. It is in the menu that a right click opens on the gear, on an empty part of the sidebar or on a section heading, and behind the "?" button of the Sessions view.

The tree also shows how long a session has been waiting for you.

A command that Claude's main session leaves running in the background, such as a dev server, does not count as work. A subagent's command is different. A subagent can start a shell command or a monitor in the background and stop to wait for it, so the tab goes on showing work in the background while that command runs. This lasts at most 30 minutes from the start of the command. After that DogEar takes the command for one left there on purpose, and the tab shows Claude as waiting for you.

While a session waits and a command is still running, its mark has a small grey square, on the tab, in the tree and in the Sessions view. Hovering it adds "A background command is still running, started 12m ago", with the age of the oldest one. A session that needs your answer keeps its usual mark and text. DogEar learns which commands are running from the list that Claude Code gives when Claude or a subagent ends a turn.

The rings stand still when animation effects are turned off in Windows.

Project groups, projects and groups in the tree, and group labels in the tab bar, count the sessions inside them: a blue ring for those working, an amber mark for those waiting for you, which turns orange with a "!" when one needs an answer. A number appears when there is more than one. Idle sessions, and those you have already looked at, are not counted as waiting.

The same two counts stand on the Sessions button at the top of the sidebar, always with their numbers. When one session is waiting and it is not on screen, clicking the button goes to it. Otherwise the button opens the Sessions view, showing only the waiting sessions if there are any. The number waiting is also put in the title of the main window, as in `(2) DogEar`, and over the taskbar icon, orange when a session needs an answer and `9+` above nine.

A waiting session counts as looked at after its tab has been on screen for about a second, with its window in front. In a split area this goes for every pane, not only the focused one. Going past it with Ctrl+Tab does not count. If it finishes while its tab is on screen, it is never counted. A session that needs an answer leaves the counts in the same way but keeps its orange mark, because it is still blocked. Once Claude works again and stops, or asks something new, the session is counted again. The exception is a second question from a subagent that arrives while one you have seen is still open. A restart of DogEar changes nothing here.

"Mark as unread" in a tab's menu puts the session back in the counts. If its tab is on screen, it stays there until you hide the tab or leave the window, and then come back.

A terminal tab that does not run Claude shows a green triangle while a program runs in it and a chevron at the prompt. In a tab that [runs as the tab's shell](#run-as-the-tabs-shell), the triangle stays for as long as the profile's program runs, unless that program is PowerShell 7, Windows PowerShell, `cmd` or Git Bash waiting for commands.

### The Sessions view

Ctrl+Shift+A, or the Sessions button, lists the Claude tabs of all projects with their state, name, project, group and how long they have been in that state. You can show all of them, only those waiting or only those working, and sort by state or by idle time. Waiting sessions you have looked at are marked "seen" and listed after the others; the filter shows their number separately. Click a row to go to its tab, in whichever window it is; Escape goes back to the terminal.

Once there is a [project group](#project-groups), the view has a "Project group" list, which narrows it to the sessions of one group or of the projects in none, and "Group by project group", which puts the sessions under the names of their groups. The numbers on "All", "Waiting" and "Working" follow the list. Neither choice is saved.

The × on a row, or Delete, closes one session. A session that only waits for your next message closes without a question, unless Claude left a shell command running; its conversation stays in Past sessions. One that works or needs an answer asks first.

"Close selected" closes the rows you ticked. "Close idle" closes the sessions that have been waiting for your next message for more than the number of hours you set, 4 by default. It looks at all sessions, whatever the list is showing, and never includes one that needs an answer, is working or has subagents running. Both buttons list the sessions before closing them and name a command that a waiting session has left running. A session that moves on while the list is open can be left open, and the view then says which.

### Launchers and the added option

The option goes where the profile's commands have `{claude_args}`, by default at the end. A script or alias that starts Claude Code works as a profile command if it passes its arguments on. If yours rejects extra arguments, remove `{claude_args}` from both commands under "Advanced" in the profile. Its tabs then open normally, but the app cannot tell which session they are in.

### Resuming

A Claude tab that has a session starts with the profile's resume command, by default `{command} --resume {session_id} {claude_args}`. A session that is running in the background is not resumed this way; the tab [asks what to do](#what-a-tab-does-with-one). After `/exit` the tab is an ordinary shell, and at the next start it begins a new session. If the saved session no longer exists, or Claude does not resume it, the app says so; in the second case the session is kept and tried again at the next start. A name given with `/rename` becomes the tab title, unless you renamed the tab yourself.

If Claude has run in a tab for about 30 seconds and the hook has not reported a session, the app says that the tab may not return to it, and why. The usual cause is a launcher that does not pass its arguments on to Claude Code.

The app reads Claude Code's transcripts for titles, for Past sessions and [its search](#searching-past-sessions) and, when you sent a message while Claude was working, to see whether it is still waiting to run. It does not change them.

### Sessions started by hand

The app adds its option only to the command of a profile. If you leave Claude in a Claude tab and type `claude` there again, or if your launcher does not pass its arguments on, the new session is not recorded. "Track sessions started by hand" in Settings covers both cases. This is optional, and it is the only feature that changes a file of Claude Code: it adds one entry under `SessionStart` and one under `SessionEnd` in Claude's `settings.json` (in the folder named by `CLAUDE_CONFIG_DIR`, otherwise `%USERPROFILE%\.claude`).

The changes are shown first and written only after you confirm. The rest of the file stays byte for byte as it was, and a copy is made next to it as `settings.json.dogear-backup-<time>`. If another program writes to the file while DogEar is changing it, that version is kept and you are asked for a new preview. Should the file change twice in that moment, the message names the file that holds the other version. A file that is not valid, or has an unexpected shape, is left alone. Outside DogEar's terminals the hook does nothing, except for a background session that belongs to one of your tabs.

These two entries tell which session a tab is in and when it ends, and nothing about what it is doing, so the tab of a session followed only through them says that its state is not known.

Uninstall, in the same place, removes only DogEar's entries. The backups stay. Sessions started from a profile are followed either way.

A Shell tab always comes back as a shell. A Claude session you ran in one is listed under Past sessions, with or without this option.

### Past sessions

The "Past sessions" section of the [sidebar](#the-sidebar) lists the sessions of the active project, newest first. It starts collapsed. Clicking a session opens it in a new tab with the profile chosen under "Open with", by default the last one used in that project. A session that is already in a tab is shown instead of being opened twice. Sessions without messages and runs made only through the SDK are not listed.

A right click on a session, or the Menu key, opens a menu: open it, open it with a profile you choose, copy its ID, show its transcript in Explorer, or delete it. Ctrl+click and Shift+click select several sessions, as do Ctrl+Space and Shift with the arrow keys. Escape clears the selection, and the Delete key deletes what is selected.

DogEar shows the title, the date and the file of what it is about to delete, and asks first. The transcript goes to the Recycle Bin together with the other files that carry the session's ID in Claude's folder: subagent transcripts and saved tool results, copies of edited files, the task list, the session's environment, its debug log and unsent telemetry. If the Recycle Bin cannot take a file, it stays where it is. Prompt history, plans, shell snapshots and the project's memory are shared between sessions, so they are left alone.

A session that is running, in a tab, in another terminal or in the background, cannot be deleted; for one in a tab, the menu offers to go there. DogEar also refuses to delete a session that a background copy still depends on: one that was moved from it and that is running or that a tab holds. A tab that still holds a deleted session, but does not run it, says at its next start that the session was not found and begins a new one.

#### Searching past sessions

While the section is expanded, a "Search sessions" field sits above the list. Once you have typed two characters or more, not counting spaces and quotes, the list gives way to the sessions that contain what you typed. Each word has to be somewhere in a session, not necessarily in the same message. Put words in quotes to find them together and in that order. Case and accents are ignored, so `sedinta` finds `ședință`, and a word is also found inside a longer one.

The search looks at:

- the title of a session;
- what you typed: your messages, also those sent while Claude was working, slash commands with what followed them, and `!` commands;
- Claude's answers, and those of its subagents.

"Include tool output" adds:

- what tools were given and what they returned, such as the commands Claude ran and what they printed;
- the files you attached with `@`, their names and contents;
- the output of your `!` commands;
- messages from other Claude Code sessions.

It never looks at Claude's thinking, the summaries made when a conversation is compacted, images, the notes Claude Code writes into a transcript for itself, or lines longer than 8 MB. It goes through the same sessions as the list, so sessions without messages and runs made only through the SDK are left out.

Once there is text in the field, you can choose where to search: "This project", "This project group" when the project is in one, or "All projects", which is every project in DogEar. The most recently changed sessions come first, each with up to three passages, and "Tool:" marks a passage that "Include tool output" added. The list shows the first 200, and "Show more" under them brings the next 200. A result of another project shows that project's name and opens there. A result of a project whose folder is missing cannot be opened. Otherwise results work like the rows of the list, with the same menu, selection and Delete key. Enter in the field opens the first one, and the Down arrow moves into them. Esc in the field empties it, and a second Esc returns the keyboard to the terminal.

When you switch to another project, a search in "All projects" goes on and keeps its results. So does one in "This project group" if the new project is in the same group. Any other search is closed. Collapsing or hiding the section closes it too. Where to search and "Include tool output" are remembered until DogEar closes.

DogEar reads the transcripts for a search only while you search. It builds no index, and writes neither what you type nor what it finds to disk or to a log. The search was written against Claude Code 2.1.358. Claude Code does not document how it writes transcripts, so another version may store things differently, and the search may then miss them.

### Background sessions

Claude Code can move a session out of its terminal into a background service of its own, where it goes on without a window. That happens when you:

- run `/background` or `/bg`;
- press the left arrow on an empty prompt, which asks for no confirmation, even while Claude is answering;
- choose "Move to background and exit" when Claude Code warns you on exit that something is still running;
- start one with `claude --bg`.

A moved session goes on as a copy with a new ID. With the left arrow, an answer in progress starts over. A command running in the foreground is stopped, with the left arrow and with `/bg`. `esc` takes you back to the conversation, but you are in the copy by then.

Closing the tab or DogEar does not stop a background session. It goes on working and using your plan, and one that seems to be waiting can start again by itself, for example when a command it was running ends. According to Claude Code's documentation, a background session ends after about an hour of inactivity and when the computer is shut down. Its conversation is kept and can be resumed.

`claude agents` lists the background sessions, and `claude stop <id>` stops one. Both see the sessions of one Claude folder, so for a profile that sets `CLAUDE_CONFIG_DIR`, run them in a tab of that profile.

DogEar's behaviour described here was checked with Claude Code 2.1.358. It relies on files that Claude Code does not document. With another version the mark and the question may be missing, and a tab may then only say that its session could not be resumed.

#### What a tab does with one

A tab keeps its conversation when the session in it is moved, and follows the copy. After `/bg` the tab is a shell again. After the left arrow it shows Claude Code's agent view, the list of its background sessions. `/clear`, `/branch` and `/resume` inside a background session move the tab to the new session too. `/fork` and `claude --bg` make separate sessions, which no tab takes over.

A copy writes no transcript before its first turn ends. If the tab has to resume while the copy has none and is no longer running, it resumes the session the copy was moved from, which holds the same conversation. When DogEar cannot read Claude Code's files at that moment, it tries the copy instead, and if that fails, the tab tries again at its next start. Once the copy has a transcript, Past sessions lists both.

When a tab would resume a session that is running in the background, after a restart or when you open it from Past sessions, it starts as a plain shell and asks above the terminal. In a split area the question is at the top of that tab's pane, and several panes can ask at once. The choices are:

| Choice | What happens | What to expect |
|---|---|---|
| "Open it" | The tab runs `claude attach <id>` | The session keeps the options it was started with, not the ones the profile has now, and is always fullscreen. Closing the tab leaves it running. `/exit` or Ctrl+C twice goes to the agent view and the session goes on; `/stop` ends it |
| "Stop it and resume here" | DogEar runs `claude stop <id>`, then resumes the session with the profile's options | An answer or a command in progress is lost |

If the session ends while the question is open, the tab offers "Resume" instead. If something is running in the tab's shell, end it before you answer. Stopping can take up to 15 seconds. If you start something in the shell during that time, DogEar leaves it running and does not resume yet: end it, then choose "Resume".

When the session does not stop, DogEar says so and the question stays. When `claude attach` fails, DogEar says so and the tab asks again. Leaving `claude attach` yourself is not a failure: the session goes on in the background, and the tab shows that it does.

To attach and stop, DogEar runs the profile's Claude Code: the "Program" field, or the `claude` that the profile's command names, or else the one on the `PATH`. A launcher of your own is not used.

A tab shows a background session after "Open it", after the left arrow, or after you type `claude attach` in the shell of the tab that holds it. It then has its state, title and counts like any other. Any other program you start in that shell is an ordinary program, and closing asks about it as usual. "bg" next to the name marks a background session on the tab, in its pane header, in the tree and in Past sessions, blue while it works. A tab gets the mark once its terminal has started. A tab that does not show its session has a grey diamond and is listed as "Background session" in the Sessions view. It is not counted as working or waiting, and "Close idle" leaves it alone.

#### Closing tabs with background sessions

When you close a tab, several tabs, a group, a project, several sessions from the Sessions view or DogEar, the question lists the background sessions of those tabs, including tabs that have not started:

- "Leave it running", the default. Nothing is sent to the session.
- "Stop it", which runs `claude stop`. An answer or a command in progress is lost, and it can take up to 15 seconds. The conversation is kept.

A session that is working brings up this question by itself, and so does one that has stopped at a permission request or a question of Claude's. A session that only waits for your next message is listed if there is a question anyway, and is otherwise left running without one. A session that two tabs hold is listed once.

While DogEar stops the sessions, a dialog says so, and nothing is closed until they have stopped. "Don't close" keeps everything open; the stops already asked for go on. If a session you chose to stop does not stop, nothing is closed, although others may already have stopped. Close again to leave it running.

From the Sessions view, a tab can stay open because it changed while you were asked. Its background session is then not stopped, and the view says so. A session that two tabs hold is stopped if either of them closes. With "Stop it", stopping takes a moment, and a tab with no background session to stop can start working, need your answer or finish a turn meanwhile. DogEar leaves such a tab open and asks about it again.

`exit` in a tab's shell closes the tab without this question, and a background session of the tab goes on. If it is working, or waits for a permission or an answer, DogEar tells you that it goes on and that you can find it under Past sessions.

A shell command that was running in the background before the session was moved still belongs to the tab's terminal, and closing the tab stops it.

With "Track sessions started by hand" on, the closing question can also list the session of a Shell tab. Such a tab has no mark.

#### Options and environment

A background session keeps the model, permission mode, settings, MCP servers and plugin it was started with until it is stopped and resumed. Claude Code's background service takes the environment of whatever started it first, and background sessions can get that environment instead of the variables of their own profile. In our tests, a session of a profile with another `ANTHROPIC_BASE_URL` was stopped with an error for this reason.

#### Turning background sessions off

Set `"disableAgentView": true` in Claude Code's `settings.json`, or put it in the "Extra settings (JSON)" of a profile to turn it off for that profile's tabs only. The left arrow then does nothing, `/bg` is an unknown command, the exit warning no longer offers to move the session, and `claude agents` is refused. Subagents and commands in the background still work. Stop your background sessions first. With the variable `CLAUDE_CODE_DISABLE_AGENT_VIEW=1`, Claude Code also refuses `claude attach` and `claude stop`, and it still refuses to resume a session that is running in the background.

To turn off only the left arrow, set `"leftArrowOpensAgents": false` in `%USERPROFILE%\.claude.json`. In `settings.json` it has no effect.

## Answering questions

When DogEar asks you to confirm something, one button has the focus, with an outline around it. As a rule it is the one that does what you asked for, so Enter goes ahead and Esc cancels. Tab and Shift+Tab move between the buttons. With unsaved changes, Enter saves. When you paste several lines, Enter pastes. An Enter or Space that you were already holding when the question appeared, or pressed in its first moment, does nothing, so a key meant for the terminal does not answer it.

The focus starts on "Cancel" instead, and Enter cancels, when:

- you close DogEar while programs run in its tabs, or while the question lists background sessions;
- the question is [This will run the file](#open-in-default-app);
- files on disk would be deleted or replaced: "Delete" in the file tree, deleting past sessions, or a copy into the tree that would replace files;
- the question names a file that was deleted on disk, whose text exists only in DogEar;
- the question is whether to delete a profile, because what you typed into it exists only in DogEar.

While DogEar stops background sessions, the dialog has one button, "Don't close", and Enter presses it.

## Closing tabs

When you close a tab, several tabs, a group, a project or DogEar itself, the programs in the terminals concerned are told that their terminal is closing and have up to 2 seconds to leave. A console program that is still running after that is stopped, and programs with a window stay open. When you close DogEar, it asks its questions and saves first. Then the windows disappear, and the process ends once the programs have left or the 2 seconds are over. If you start DogEar again in that moment, it opens after the old one has gone.

A [background session](#background-sessions) is not one of these programs: it goes on unless you choose to stop it.

The wait is there for Claude Code. It counts a fullscreen session that is killed in its first ten seconds or so as a failed start, and after two or three of those it turns fullscreen off for every session on the computer. Stopping it outright, as DogEar did up to 0.2.0, could do that when you closed DogEar right after your Claude tabs had come back. Given the moment to leave, Claude Code normally does not count the start. When several sessions leave at once, it sometimes loses one of these corrections and counts that start after all: in our tests with three new tabs, 9 times in 203 closes. After one counted start, the next session opens in the classic interface. Any later fullscreen session that stays open for about ten seconds clears the count.

Because Claude Code now leaves by itself, your own `SessionEnd` hooks run when a tab or DogEar closes. A hook that takes longer than about 2 seconds is cut off. A background session does not end at that moment.

Claude Code gets no such moment if DogEar crashes, is ended from Task Manager or by an installer, or the computer loses power. A profile with "Interface" set to "Fullscreen" is not affected by the count of failed starts: its tabs start in fullscreen even after Claude Code has turned it off elsewhere. To turn it back on for the other sessions, run `/tui fullscreen` in Claude Code. An update of Claude Code also resets it.

### Closing several tabs at once

"Close all tabs" closes the tabs of a project or of a tab group. It is in their menus, and it is a button on their rows in the tree and on a group's label in the tab bar. The button appears when you point at the row or the label. In the tree it also stays visible for the project on screen and for the group of the active tab. Delete on a tab group does the same. A tab's menu also has "Close other tabs" and "Close tabs to the right", which the tree calls "Close tabs below". These two follow the order of the tab bar, tabs hidden in collapsed groups included, and in another window they go by the bar of that window. "Close all tabs" covers the tabs of the project or group in every window.

The project stays, no file is deleted from disk, and the Claude conversations stay in Past sessions.

One question covers all the tabs. DogEar asks it when one of them would ask if closed by itself, when a Claude session among them is working or needs your answer, and whenever more than three tabs would close. A tab that comes to need attention while the question is open stays open, and DogEar names it. For a group, DogEar asks again.

## Files

DogEar has a small editor for quick fixes. A file opens in a tab of the active project, which you can move, group and close like a terminal tab. The tab is named after the file, with the folder added when two open files have the same name, and its menu copies the path, shows the file in Explorer or [opens it in its default app](#open-in-default-app). Opening a file that already has a tab, in any project, goes to that tab. [Images](#images) open in file tabs too, as pictures.

The editor is for reading code and changing a few lines. It has no language server, so there is no "go to definition" and no error marks. It builds no index of the project, cannot search across files and does not format code.

### The file tree

The "Files" section of the sidebar shows the folder of the active project, and a click on a file opens it. Like the [other sections](#the-sidebar), it can be collapsed, moved, resized and hidden. The tree follows changes on disk, and the refresh button reads it again.

Files that Git ignores, and the `.git` folder, are dimmed. The eye button hides them. DogEar reads the `.gitignore` files and `.git/info/exclude`, but not your global ignore file.

A right click on a file or folder opens its menu:

- "New file…" makes a file in that folder. The name may hold folders, as in `lib/util.js`, and the missing ones are made. There is no command for an empty folder.
- "Rename…", or F2. Open tabs follow the new name. Neither a new file nor a renamed one can have a name that ends in a dot or a space.
- "Delete", or the Delete key. DogEar asks first and moves the file or folder to the Recycle Bin. If the Recycle Bin cannot take it, it stays. Tabs of deleted files stay open with their text. A folder that is itself a project in DogEar cannot be deleted here.
- [Open in default app](#open-in-default-app), on a file, opens it with the app Windows has for it.
- "Open terminal here" opens a Shell tab in the folder.
- The menu also reveals the entry in Explorer and copies its full or relative path.

A right click on empty space offers a new file, Explorer and a terminal for the project's folder, and "Refresh". From the keyboard, the arrows move through the tree, Enter opens a file or expands a folder, and the Menu key or Shift+F10 opens the menu.

A Shell tab, or a tab of another profile that does not start Claude, starts in the project's folder if its own folder no longer exists. Claude tabs never move, because a conversation belongs to its folder.

### Opening a file by name

Ctrl+P, or the magnifying glass in the "Files" heading, opens a box that searches the files of the project by name and path. Type some of the letters in order; they do not have to be next to each other. Words separated by spaces must all match. End with `:42` or `:42:7` to go to that line and column. Before you type anything, the files you looked at since DogEar started come first. Ignored files are not listed, links to folders are not followed, and only the first 100,000 files are searched.

The same box leads to projects, tabs and tab groups. Once you type, up to three matching projects and up to three matching tabs or tab groups are listed under the files. The Tab key jumps to them, and the arrows go through the whole list. A project is found by its name, its path or the name of its project group. A tab or tab group is found by its name, to which you can add words of its project's name. Choosing a tab group expands it and goes to the active tab if that is in it, or else to its first. The project you are in is not offered, except in a window other than the main one. After a line number, as in `:42`, only files are listed. Where there are no files to list, because there is no project or its folder is missing, the box offers projects and tabs, as long as there is another project.

Ctrl+P opens the box from a terminal too, so the program in the terminal does not get the key. Ctrl+Shift+P opens the box as well and is never sent to a program. There is one exception for Ctrl+P: pressed within three seconds after Ctrl+X in the same terminal, with no other key between them, it goes to the program.

To leave Ctrl+P to the programs in your terminals, turn off "Ctrl+P opens files from terminals" under General in Settings and save. Ctrl+P in a terminal then goes to the program, and elsewhere it still opens the box. The option is on by default, and a change applies without a restart.

### Paths in a terminal

A path printed in a terminal becomes a link if the file or folder exists. Ctrl+click opens a file in a tab, at the line when the path has one. A folder of the active project is shown in the tree, and any other folder in Explorer.

In a split area, a file opened from a terminal goes to another pane, so the terminal stays in view: a pane that already shows a file if there is one, otherwise the pane you used before this one, otherwise the nearest. A file that is already on screen, or that has a tab in another project or window, is shown where it is. If a pane was maximised, all panes come back. To open such files in the pane of the terminal instead, turn off "Open files from a terminal in another pane" under General in Settings. Ctrl+P and the file tree open files in the focused pane.

These forms are recognised:

- full paths, such as `C:\work\app.js` or `C:/work/app.js`;
- relative paths with a folder, such as `src/app.js` or `..\lib`;
- file names with an extension, such as `package.json`;
- Git Bash paths such as `/c/work/app.js`, and `~/notes.txt` for your user folder;
- a line number after the path: `app.js:12`, `app.js:12:7`, `app.js(12,7)`, `app.js:line 12`, `app.js on line 12` or `app.js, line 12`;
- paths with spaces in quotes or backticks. Without quotes, the part before the first space must already hold a slash, and at most four more words are taken;
- a path cut at the right edge and continued on the next line, as Claude Code does.

These are not:

- a name with neither an extension nor a folder, such as `Makefile` or `src`;
- other paths that begin with a slash or backslash, such as `/usr/bin/env`, `/mnt/c/work` in WSL or `\temp`;
- paths with the `a/` and `b/` prefixes of a Git diff.

Network paths such as `\\server\share\file`, and paths on mapped network drives, are never looked up, because looking would contact the server with your Windows sign-in.

A relative path is read from the folder the tab started in. After `cd` to another folder, such a path may not become a link, or may lead to a file of the same name under the starting folder.

### Editing

Syntax highlighting covers PHP, JavaScript, TypeScript, JSX, TSX, HTML, Vue, Svelte, CSS, SCSS, Sass, Less, JSON, Markdown, SQL, YAML, TOML, XML, Rust, Python, shell and PowerShell scripts, Dockerfiles, `.env` and `.ini` files, and `.gitignore`. The language is taken from the file's name or its `#!` line. Other files are plain text.

Completion offers words from the file and, in many languages, keywords, HTML tags or CSS properties. Inside a quoted path, typing `/` lists the files and folders there. Enter or Tab accepts a suggestion.

Indentation follows what the file already uses. Word wrap is on for Markdown and off for other files, and Alt+Z or the button under the text changes it. The same line shows the cursor position, the language, the encoding and the line ending. The terminals' font, font size, colour scheme and zoom apply to the editor too.

| Keys | Action |
|---|---|
| Ctrl+S | Save |
| Ctrl+F, Ctrl+H | Find, replace |
| F3, Shift+F3 | Next match, previous match |
| Ctrl+G | Go to line |
| Ctrl+Z, Ctrl+Y | Undo, redo |
| Ctrl+Space | Show suggestions |
| Tab, Shift+Tab | Indent, unindent |
| Ctrl+M | Switch Tab between indenting and moving the focus |
| Ctrl+/ | Comment or uncomment |
| Alt+Up, Alt+Down | Move the line |
| Shift+Alt+Up, Shift+Alt+Down | Copy the line |
| Ctrl+Shift+K | Delete the line |
| Ctrl+D | Select the next occurrence |
| Ctrl+Shift+L | Select all occurrences |
| Alt+click | Add a cursor |
| Alt+Shift+drag | Select a rectangle |
| Alt+Z | Word wrap |

The shortcuts for tabs, projects, [panes](#keys-for-panes), the Sessions view, F6, zoom and Ctrl+P work in the editor too.

### Saving

A file is written only when you press Ctrl+S or choose to save when DogEar asks. Until then its tab has a dot. The file keeps its encoding and line endings. DogEar reads UTF-8, with or without a byte order mark, and UTF-16 with one; any other text is taken as Windows-1252. A file with mixed line endings keeps each of them. If you type a character that Windows-1252 does not have, nothing is saved and a bar offers "Save as UTF-8". A file with the read-only attribute opens read-only.

A save writes the new text to a temporary file in the same folder and then puts it in place of the old one, after checking that the file has not changed since DogEar read it.

### Files changed on disk

When a file that you have not edited changes on disk, for instance because Claude wrote to it, its tab reloads it, and Ctrl+Z undoes the reload. If you have unsaved edits, a bar appears and saving waits for your choice:

- "Keep mine" keeps your text. The next save writes over the file.
- "Reload from disk" replaces your text with the file's. Ctrl+Z brings yours back.
- "Compare" shows the two side by side.

A tab whose file was deleted keeps the text and offers "Save to create it again". If you had not edited the file, closing its tab does not ask. Closing a group or a project that holds the tab does ask, because the text is then only in that tab. If the file comes back, DogEar does not write over it unasked: a tab without edits reloads it, and a tab whose edits differ from it shows the bar above.

### Unsaved text and closing

Unsaved text is kept over a restart. Within a few seconds of a change, DogEar writes the whole text to `%APPDATA%\DogEar\drafts\`, one file per tab. These files are not encrypted. Saving the file or discarding the changes deletes its draft. At the next start the tab has its dot again, and if the file has changed in the meantime, the bar above appears. The cursor and scroll position of each open file come back too.

Closing a tab, a group or a project with unsaved files asks first: "Save", "Don't save" or "Cancel". Closing DogEar offers "Save all and close", "Close and keep for next time" and "Cancel". If a file cannot be saved, that tab is shown and nothing is closed. If a draft cannot be written, DogEar says so and keeps trying. If a draft or DogEar's own state still cannot be written when you close the app, the dialog says so and no longer offers to keep the text for next time.

A draft that belongs to no tab at startup, for instance after the list of tabs was damaged, is moved to `drafts\orphans`. It is deleted after 30 days, or sooner if more than 50 gather there.

### Images

PNG, JPEG, GIF, WebP, BMP, ICO and AVIF files show as pictures. DogEar tells them by their content, so an image with the wrong extension, or with none, still shows, and a text file named `.png` opens as text. You open an image like any other file, and its tab moves, splits and comes back after a restart like one. There is nothing to edit or save.

An image starts fitted into its pane, and a small one is not enlarged. An image larger than its pane scrolls.

| Keys and mouse | Action |
|---|---|
| Click, Enter or Space | Switch between fitted and actual size |
| + and - | Zoom in, zoom out |
| Ctrl with the mouse wheel | Zoom in or out around the pointer |

The keys work when the image has the keyboard. Ctrl+plus and Ctrl+minus still zoom the text of the terminals and files. Actual size follows the display scaling of Windows, as in a browser: at 125%, a pixel of the image covers 1.25 pixels of the screen.

The line under the image shows its width and height in pixels, the size of the file and the zoom, with "Open in default app" and "Reveal in Explorer" at the right. Zoom and scroll position are kept until you close the tab or DogEar.

When the file changes on disk, for instance because Claude made the screenshot again, the image reloads. While the new file is being written, the old picture stays for a moment. An image over the [size limits](#size-limits), or one that cannot be decoded, is not shown, and the tab says why. An animation that is cut off can still show what it has.

An SVG file opens as text. "Preview", on the line under the editor, draws the text as it is in the editor, with your unsaved changes, and the same button goes back to the text. The drawing zooms like an image, and Ctrl+S still saves. Because it is drawn as a picture, scripts in the SVG do not run, and files it links to, such as other images or fonts, are not loaded. An SVG that has a `viewBox` and no width or height is drawn small, no more than 300 pixels wide, so zoom in to see it larger.

### Open in default app

"Open in default app" opens a file the way a double click in Explorer does, with the app Windows has for its type. It is in the menu of a file in the tree and of a file tab, under an image or an SVG preview, and on the screen of a file that DogEar does not open, such as a binary file. Folders do not have it. What opens is the file on disk. When its tab has unsaved changes, a notice says so. Ctrl+click on a path in a terminal never does this, because any program can print a path there.

Before it opens a file that Windows would run, such as a program, an installer, a shortcut or a script (`.exe`, `.msi`, `.lnk`, `.bat`, `.ps1`, `.js` and `.py` among them), DogEar asks, under "This will run the file", with the name and the path. Enter cancels that question. In that name and path, a character that cannot be seen or that turns text around is written as its code, such as `[U+202E]`.

If no app is set for the type, Windows shows its own list to pick one from. If the file no longer exists, DogEar says so. A file without an extension, such as `gradlew`, is not opened this way when a program of the same name, such as `gradlew.bat`, is next to it, because Windows could start that one instead.

A program started this way belongs to no tab, and DogEar does not stop it when you close a tab or DogEar.

### Size limits

| File | What opens |
|---|---|
| Text up to 5 MB | The editor |
| Text over 5 MB, up to 50 MB | Read-only, without highlighting or completion |
| [Image](#images) up to 50 MB and 100 megapixels | The picture |
| Image over 100 megapixels | Nothing; the tab says it has too many pixels |
| Any file over 50 MB | Nothing; the tab says the file is too large |
| Other binary file, with a zero byte near the start | Nothing; the tab says so |

For a file it does not open, the tab has the buttons "Open in default app" and "Reveal in Explorer".

## Dragging files

### From Explorer

Drag files or folders from Explorer onto DogEar. While you drag, DogEar labels the target under the pointer with what a release will do, or with why it cannot take these files.

| Drop on | What happens |
|---|---|
| A running terminal | Their paths are inserted, without pressing Enter |
| A terminal that has stopped or not started | Nothing |
| The editor, an image or the tab bar | Files open in tabs. Folders are not opened |
| The project list, or the "Projects" heading while that section is collapsed | DogEar asks, then adds the folders as projects. The project on screen stays. Dropped on a [project group](#project-groups) or on one of its projects, they join that group |
| The file tree | The files and folders are [copied there](#copying-into-the-file-tree) |
| A dialog, Settings, the Ctrl+P box or a menu | Nothing |

When the area is split, what you drop on a pane goes to that pane. A terminal gets the paths and the keyboard. On an editor, an image or a pane header, the files open in that pane.

The Sessions view covers the terminals and the editor and takes nothing, while the tab bar and the project list work as usual. Text and links dragged from another program are not accepted, although Windows Terminal accepts them.

A network path is looked at only once you drop it.

### Paths in a terminal you drop on

A path is quoted by the rules of the tab's shell, such as PowerShell, cmd or Git Bash, or for Claude Code when it runs there, so that characters such as `&`, `$` or `%` in a name are not taken as commands or expanded. Several paths are separated by spaces. DogEar tells the shell by the name of the program the tab starts. A shell that you start by hand inside it gets the quoting of the outer one, and a shell that DogEar does not know gets plain double quotes, so read the line before you press Enter.

In a tab that runs WSL, because the profile's command starts `wsl`, or because the `shell` setting does and the tab has no [shell of its own](#run-as-the-tabs-shell), paths are written as `'/mnt/c/...'`, always in single quotes. Claude tabs are never treated this way.

Paths from Explorer are written in full. A file or folder dragged from DogEar's own file tree or tab bar is written relative to the folder the tab started in, if it is inside that folder. After `cd` to another folder, such a path may not point to the file.

In a Claude tab, an image (`.png`, `.jpg`, `.jpeg`, `.gif` or `.webp`) is always written in full, because Claude Code attaches a pasted image as `[Image #N]` only by its full path.

### Out of DogEar

You can drag a file or folder from the file tree, or a file tab off the tab bar or the project tree, into Explorer or another program. It is always a copy, and the original stays where it is. One item is dragged at a time, and Esc cancels.

A file tab starts as a tab: over the panes it is [shown in a pane](#splitting), like any other. It becomes a file when the pointer leaves the window, or, once it is off the tab bar or the tree, as soon as you hold Ctrl. So to insert its path into a terminal, hold Ctrl. Hold Shift to take it out of the window as a tab, [into another window](#moving-tabs). Before 0.3.0, a file tab became a file about 40 pixels below the tab bar.

What goes is the file on disk, so unsaved changes are not part of it. When you drag the tab of a file that has them, a note says so. A file that was deleted from disk cannot be dragged as a file.

Inside DogEar, a dragged file does this:

| Drop on | What happens |
|---|---|
| A running terminal | The path is inserted, as described above |
| The editor, an image, a pane header or the tab bar | A file from the tree opens. A file tab brought back to the tab bar stays where it was |
| The project list | DogEar asks, then adds a folder. A file is not accepted |
| The file tree | Nothing. Dragging does not move files within a project |

### Copying into the file tree

Drop files or folders from Explorer on a folder of the tree to copy them into it. On a file, they go into its folder. On empty space, the heading or the collapsed section, they go into the project's folder. Rest on a closed folder to open it, and hold the pointer near the top or the bottom of the tree to scroll.

If a name is already taken, DogEar asks before it writes anything: "Replace", "Skip those" or "Cancel". Folders with the same name are merged and nothing in them is removed. When folders are all that would meet, it asks "Copy" or "Cancel".

- Only the files the question was about are replaced. A name that is taken in the meantime is left as it is and reported.
- A replaced file is overwritten. It does not go to the Recycle Bin.
- A read-only file is not replaced.
- Links inside what you copy are left out.
- A folder cannot be copied into itself, and a file does not replace a folder of the same name, or the reverse.
- The originals are only read.

A copy that takes a while shows "Copying to ..." with the number of files and a "Cancel" button. Cancelling keeps what was already copied. A note names what could not be copied and which links were left out. Only one copy runs at a time, and closing DogEar stops it.

## Saved terminal history

After a restart, a Shell tab, or a tab of another profile that does not run Claude, shows the text it held before, then a line with the date that session ended, then the new program's output. Only the text comes back. Programs that were running are not started again. Claude tabs are not saved, because resuming shows the conversation.

This is on by default. The text is saved every ten seconds while it changes and when you close the app, up to the scrollback limit, in `%APPDATA%\DogEar\history\`, one file per tab. Characters, colours and line breaks are kept; a link loses any address hidden behind its text, and the screen of a full-screen program such as an editor is not saved. The files are not encrypted and hold whatever the terminal showed, which may include tokens or passwords.

Closing a tab deletes its file. The "Clear saved terminal history" button in Settings deletes all of them; open terminals keep what they show, and only what is run from then on is saved. Unticking "Keep the text of tabs that do not run Claude between restarts" and saving turns the feature off and deletes what was saved.

## Appearance

The Appearance section of Settings has the font, its size in pixels and weight, the colour scheme, and the cursor shape (block, bar or underline). The schemes are DogEar's own, which is the default, and those that come with Windows Terminal. More can be added under `customSchemes` in the settings file, or arrive with an import. Saved changes apply to open terminals and files.

"Import from Windows Terminal" takes the font, colour scheme and cursor shape of Windows Terminal's default profile, and its copy on select setting (found under "Copy and paste"), and shows what would change before you apply it. It only reads that `settings.json` and never writes it. At its first start, DogEar runs the same import by itself for the settings you have not changed.

Ctrl with the mouse wheel over a terminal or the text of a file, or Ctrl+plus and Ctrl+minus, zooms the text of all of them. Ctrl+0 returns to the saved size. A zoom is not saved. Over an [image](#images), Ctrl with the wheel zooms only the image.

## Copying and pasting

The "Copy and paste" section of Settings has "Copy on select", "Clean copied text", "Trim Claude's indentation when copying" and "Ask before pasting several lines into a shell that would run them". The last one is on by default. "Save copy and paste" saves them.

Copy on select is off by default, and a right click in a terminal then opens a context menu. With it on, a mouse selection is copied when you release the button and a right click pastes. In a program that takes the mouse, hold Shift for either.

"Clean copied text" is on by default and works in every terminal tab, for block selections (Alt+drag) too. It drops:

- blank lines and spaces around the selection, and spaces at the ends of lines;
- the indentation that all selected lines share, while lines indented further keep the difference. Claude Code prints its answers two columns in, and without this a copied command that starts with `!` would no longer start with it;
- zero-width characters, soft hyphens, text direction marks and control characters. Tabs stay, and so do the joiners inside emoji.

No-break and other special spaces become plain ones. A selection of blanks only is not copied. Pasting is not affected.

With this option off, "Trim Claude's indentation when copying" still drops the shared indentation while Claude runs in a Claude tab. Spaces at the ends of lines are dropped in every tab, and a block selection is copied as it is.

In its fullscreen interface Claude Code takes the mouse and copies by itself, so DogEar does not clean that text. Hold Shift while you drag to select with DogEar instead. [The mouse in Claude Code](#the-mouse-in-claude-code) lists the other gestures.

## Settings

The gear next to the Sessions button, at the top of the sidebar, opens the settings screen: the launch profiles, the general options, the appearance, copying and pasting, the optional tracking of sessions started by hand and About. What is typed there and not saved is kept until you save or cancel it, or close the app.

### Launch profiles

Profiles can be added, edited, deleted and reordered; their order is the order of the + menu. Each has a name, a command, whether it starts Claude Code, environment variables and an optional colour. The Shell profile cannot be deleted and has no command. A changed profile is used the next time a tab starts. Tabs of a deleted profile go on running what they run, and at their next start they are Shell tabs, with the default shell.

Environment variables are stored unencrypted in DogEar's settings file, and so are the extra settings described below. Keep that in mind before you put a key there.

#### Profiles for the shells on this computer

When DogEar starts without a settings file, as at its first start, it adds a profile for each shell it finds: PowerShell 7, Windows PowerShell, Command Prompt, Git Bash and each WSL distribution. It looks at the `PATH`, the usual install folders and the registry, and starts none of them. Docker's own distributions (`docker-desktop`) are left out, and so is a distribution whose name has a space or another character besides letters, digits, `.`, `_` and `-`. The default shell is left out too, because the Shell profile starts it.

An update from an earlier version adds nothing by itself. "Find shells…" under "Launch profiles" in Settings lists the shells with the command each profile would have, and "Add profiles" adds those you tick. Your other profiles are not changed.

A shell that a profile already starts is marked "Already a profile". What counts is the program the command runs, whatever its arguments: any `pwsh`, `powershell` or `cmd`, the `bash.exe` or `git-bash.exe` of a Git installation, or `wsl` for the same distribution, where `wsl` alone means the default one. So a profile `cmd /c npm start` counts as Command Prompt. Claude profiles do not count.

#### Run as the tab's shell

A profile with a command normally runs it inside the default shell, which stays when the command ends. For a command that starts a shell, that means two shells: closing the tab asks even when the inner one is idle, and `exit` brings you back to the outer one. "Run as the tab's shell" avoids this. The tab runs the command's program itself, and the default shell plays no part. The profiles that DogEar makes for shells have it ticked. It is not ticked on profiles you already had, and Claude profiles do not have it.

When the program is PowerShell 7, Windows PowerShell, `cmd` or Git Bash waiting for commands, such a tab behaves like a Shell tab: it shows a chevron when it is free and a triangle while something runs in it, and closing it asks only then. With any other program, or with one of these shells given something to run and then end, as in `cmd /c`, the tab always counts as busy, and closing it asks.

`exit` closes the tab if the program ends with exit code 0, and otherwise the tab stays with its text. A program that ends with code 0 before you have typed anything also leaves the tab and its text, so you can read what it wrote. A dropped path is quoted for the program of the command.

The command is read like this:

- The program comes first, in quotes if its path has a space, with or without a `&` before it. A name without a folder is looked for on the `PATH`. A path has to be a full one.
- The rest is split into arguments as Windows programs split a command line: double quotes keep words together. Single quotes do not, except for Git Bash, which reads the command line itself.
- Variables such as `%USERPROFILE%` or `$env:USERPROFILE` are not expanded.

The tab does not start, and says why after "could not start:", when:

- the program is not found, or its path is not a full one;
- the file is a script, such as `.cmd`, `.bat` or `.ps1`, because only a program can be a tab's shell;
- the program opens a window of its own, as `git-bash.exe` does;
- a double quote is not closed;
- `cmd`, `wsl` or Git Bash would not get the command as it is written. Keeping quotes only around a part that has a space avoids this;
- `wsl -d` names a distribution that is not installed.

The tab keeps its profile, and uses the corrected command the next time it starts.

What runs inside WSL, and in which folder, cannot be seen from Windows. A WSL tab that runs as the tab's shell therefore always counts as busy: closing it, or DogEar, asks and names `wsl.exe`. Links on paths are read from the folder the tab started in, and dropped paths are written as `/mnt/c/...`. A launcher from the Store, such as `ubuntu.exe`, is not recognised as WSL.

### Claude profiles set up in the form

A profile that starts Claude Code can use a command of your own, as described under [Launchers and the added option](#launchers-and-the-added-option), or be set up with fields. "Set it up here" and "Use my own command" switch between the two. New Claude profiles start with fields. All fields are optional:

| Field | What Claude Code gets |
|---|---|
| Program | The program to start, `claude` if left empty |
| Model | `--model`: an alias such as `opus` or `sonnet`, or a full name |
| Permission mode | `--permission-mode`, with the modes your version knows |
| Interface | `CLAUDE_CODE_NO_FLICKER` in the tab's environment: "Claude's default", "Fullscreen" or "Classic". See [The mouse in Claude Code](#the-mouse-in-claude-code) |
| Shell for commands | `defaultShell` in `--settings`: "Claude's default", "Bash" or "PowerShell", described below |
| Added to the system prompt | Text of any length, added after Claude's own system prompt |
| Extra settings (JSON) | `--settings`: used on top of your own Claude settings, for this profile only |
| MCP servers | Your usual ones, only those in a file you choose, or none. The last two also leave out the claude.ai connectors |
| Claude in Chrome | `--chrome` or `--no-chrome` |
| Allowed tools, Disallowed tools | One per line, for example `Bash(git *)` |
| Additional folders | `--add-dir`, one per line |
| Extra arguments | Anything else, split at spaces. Double quotes keep words together |

For example, a "Reviewer" profile could use the `plan` permission mode, disallow `Write` and `Edit`, and add "Review the changes. Report problems, do not fix them." to the system prompt. A "Docs" profile could use a cheaper model and no MCP servers.

"Shell for commands" chooses the shell Claude Code uses for your `!` commands. "Claude's default" adds nothing. "Bash" and "PowerShell" are written as `defaultShell` into the profile's settings file, together with your "Extra settings (JSON)". "PowerShell" also sets `CLAUDE_CODE_USE_POWERSHELL_TOOL` to `1` there, because without it Claude Code goes on using Bash. That variable also gives Claude its PowerShell tool, so Claude's own commands can run in PowerShell too. The shell is PowerShell 7 if that is installed, and Windows PowerShell otherwise.

The field wins over a `defaultShell` in your extra settings and, with "PowerShell", over that variable in the extra settings and among the profile's variables. It needs Claude Code 2.1.358 or newer. "Bash" means Git Bash: without Git for Windows, Claude Code uses PowerShell and does not say so.

The form shows the exact commands that will start and resume Claude, the files they point to and the variable that "Interface" sets. The system prompt and the extra settings are written to files in `%APPDATA%\DogEar\profiles\`, so quotes, line breaks and `$` reach Claude as you typed them. Values of variables are hidden in the preview until you click "Show values".

Every option is given again when a session is resumed. A [background session](#options-and-environment) that you open keeps the ones it was started with. The system prompt is another exception, on Claude's side: Claude Code keeps the one a conversation began with, so changed text applies to new conversations, and to existing ones only after they are compacted.

DogEar adds its own plugin option and `--resume`, so extra arguments cannot contain `--resume`, `--continue`, `--session-id` and similar options, or one that has its own field. `--bare`, `--safe-mode` and `"disableAllHooks": true` are accepted with a warning: they turn off the hooks that DogEar uses to follow the session.

Claude is never started with an option left out. If your version of Claude Code does not have one, or a value contains characters that the shell cannot pass on, the tab opens as a plain shell and says which field is the cause. The session is kept, and the tab resumes it once the profile is corrected. "Interface" and "Shell for commands" are the exceptions: with a Claude Code older than 2.1.358 the two fields are greyed out, and Claude starts without them. Git Bash and programs that are `.cmd` or `.ps1` launchers refuse more values than PowerShell or cmd do with an `.exe`.

DogEar learns what your version of Claude Code has by asking the program itself, if its name starts with `claude` and it is an `.exe` or a `.cmd`. Fields it lacks are greyed out in the form. For any other program, all options are assumed to be there.

### Moving profiles to another computer

"Export..." on a profile, or "Export all...", writes a JSON file. If a profile has variables, or an `env` block in its extra settings, DogEar asks whether to include them, because they can be secrets. "Leave them out" is the default. It does not look for secrets anywhere else: commands, the system prompt, extra arguments and the rest of the extra settings are exported as they are.

"Import..." shows the name and program of each profile, and what it can run or allow, before anything is saved. The rest, such as the model and the system prompt text, you can read in the form afterwards. A file can hold up to 200 profiles. Imported profiles are added at the end of the list, and nothing is overwritten. A profile decides which program runs and with which permissions, so import only files from people you trust.

### The settings file

The same settings are in `%APPDATA%\DogEar\settings.json`, created on first start and read at every start.

| Field | Default | Meaning |
|---|---|---|
| `version` | `3` | Format of the file. A file of a newer version is read as far as possible and not changed. |
| `shell` | `null` | Name or full path of the shell. `null` picks `pwsh`, `powershell` or `cmd`, in that order. Used by new terminals, except those of a profile that runs as the tab's shell. |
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
| `ctrlPOpensFiles` | `true` | Ctrl+P in a terminal opens the file box. With `false` it goes to the program in the terminal. |
| `openFilesBeside` | `true` | In a split area, a file opened from a terminal goes to another pane. |
| `idleAfterMinutes` | `60` | Minutes of waiting after which a Claude session is idle, 1 to 10080. |
| `profiles` | Shell, Claude | Launch profiles: `id`, `name`, `command`, `kind` (`command` or `claude`), `launchTemplate`, `resumeTemplate`, `color` (`#rrggbb`), `env`, `ownShell` (`true` for a profile that runs as the tab's shell), and `claudeOptions` for a Claude profile set up with fields, where `commandShell` is `bash` or `powershell`. |

A version 1 file gets the Claude profile added when it is first read. Before a file of an older version is rewritten, a copy is kept as `settings.v2.json`. If the file contains a mistake, the app says so, uses the defaults and leaves the file alone; saving from the settings screen then keeps a copy of it first. Until the file is corrected and DogEar restarted, or settings are saved, tabs with a Claude profile open as plain shells and keep their sessions, because the options of their profiles are not known. If the file was changed by something else while the app was open, a save is refused, the file is loaded again, and you can save once more.

Projects, groups and tabs are stored in `state.json` in the same folder, with the project groups (`projectGroups`, and `projectGroupId` on a project), the split of each project, the sections of the sidebar (`panels.sections`) and the other windows. A file of an older format is copied to `state.v1.json` or `state.v2.json` before it is rewritten, and a list saved by 0.2.x or 0.3.0 to `state.v3.json`. For a file tab it holds the path, the cursor position and the first line on screen. For Claude tabs it also holds the session ID (`claudeSessionId`), the session's name (`sessionTitle`), whether the session has had messages (`hadConversation`) and whether you have looked at it while it waited (`seen`); each project remembers `lastClaudeProfileId`. If that file is damaged, the app makes a copy of it before starting with an empty list. To use another folder, start the app with `--state-dir <path>`; `--claude-dir <path>` names another Claude Code folder.

Every terminal gets three environment variables: `DOGEAR_TAB_ID`, which stays the same across restarts, `DOGEAR_STATE_DIR`, and `DOGEAR_PID`, the process ID of the app. In a [background session](#background-sessions) they can be those of another tab, so your own scripts should not rely on them there. A Claude profile with "Interface" set adds `CLAUDE_CODE_NO_FLICKER`. Profile variables cannot start with `DOGEAR_` or with `ORGANISATOR_`, the prefix of the old name.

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

To update, run the newer installer. It replaces the installed copy in its folder without uninstalling it first, and leaves your projects, tabs, settings and session records in `%APPDATA%\DogEar` as they are. If DogEar is open, the installer asks before closing it, which ends every terminal in it and the sessions running there. Background sessions go on. In silent mode (`/S`) it closes it without asking. With the portable zip, close DogEar and unpack the new version in place of the old one.

From 0.1.2 on, an installer refuses to install over a newer version. The installers of 0.1.0 and 0.1.1 allow it. To go back, copy `%APPDATA%\DogEar` somewhere safe, uninstall DogEar, which leaves that folder in place, then run the older installer.

An older version does not always understand what a newer one saved:

- A `state.json` in a newer format is copied to `state.v<number>-<time>.json`, and DogEar starts with no projects and says why.
- A `settings.json` in a newer format is read as far as possible and not changed.
- In a format it knows, an older version ignores the fields it does not know. It drops those of `state.json` when it next saves that file, and keeps those of `settings.json`. For example, 0.1.0 does not know the fields of a Claude profile set up in the form.

0.1.1 and 0.1.2 use the same formats. 0.2.0 writes `state.json` in a newer one, version 3, which can hold file tabs. Its `settings.json` keeps the format and has one new field, `ctrlPOpensFiles`. 0.2.1 uses the same formats as 0.2.0. It adds one field to Claude profiles, for "Interface", which 0.2.0 ignores. 0.2.2 uses the same formats. Its records in `sessions\` have a few new fields, which 0.2.1 ignores. Going back to 0.2.1 or older also brings back the defect that can record a background session in the wrong tab. 0.3.0 keeps the formats of 0.2.x. Its `state.json` has new fields for the split panes and the windows, and its `settings.json` has one, `openFilesBeside`. Older versions ignore them. 0.3.1 keeps the formats of 0.3.0. Its `state.json` has new fields for the project groups and the sidebar's sections. In `settings.json`, a profile can have `ownShell`, and a Claude profile has a field for "Shell for commands". 0.3.2 keeps the formats of 0.3.1, so going back to 0.3.1 needs no change to any file, and 0.3.1 shows an image tab as a binary file.

### Going back from 0.3.1

0.3.0 and 0.2.x read the list of projects that 0.3.1 saves as it is, so you do not have to touch any file. Uninstall DogEar and run the older installer, or with the portable zip unpack the older version in place of 0.3.1. Projects, tab groups and tabs stay. You lose the project groups and the arrangement of the sidebar: the order of its sections, which of them were collapsed or hidden, and the height of "Past sessions". The height of the file tree stays. 0.2.x also loses the split panes and the windows.

The older version drops these when it next saves the list, and 0.3.1 does not get them back by itself. If you may want the project groups again, copy `%APPDATA%\DogEar` somewhere safe before you go back. Putting the `state.json` from that copy back under 0.3.1, with DogEar closed, returns the groups, and loses what you changed in the list since.

The first time 0.3.1 reads a list saved by 0.3.0 or 0.2.x, it keeps a copy beside it as `state.v3.json`, or as `state.v3-<time>.json` if a different file of that name is there. Going back does not need this copy.

Older versions run the command of a profile with "Run as the tab's shell" inside the default shell, so closing such a tab asks even when its shell is idle, and `exit` returns to the default shell. They keep the setting in `settings.json`, and 0.3.1 finds it ticked again, even if you changed the command in between. The commands of the profiles that DogEar made are written for the default shell you had then. `pwsh`, `powershell` and `cmd` work under PowerShell and cmd alike. A command with a full path, such as the one for Git Bash, stops working there if the default shell has since changed between PowerShell and cmd. 0.3.1 runs it either way. A profile exported by an older version does not carry the setting.

A choice made in "Shell for commands" stays in `settings.json`. 0.3.0 and 0.2.x ignore it, so Claude uses its own default shell there, and they show a notice that a Claude profile has options they do not know. To go back to 0.1.x, follow [Going back from 0.2.0](#going-back-from-020) as well.

### Going back from 0.3.0

0.2.0, 0.2.1 and 0.2.2 read the list of projects that 0.3.0 saves as it is, so you do not have to touch any file. Uninstall DogEar and run the older installer, or with the portable zip unpack the older version in place of 0.3.0. You lose the split panes and the windows. Projects, groups and tabs stay, the tabs from those windows among them.

The first time 0.3.0 reads a list saved by 0.2.x, it keeps a copy beside it as `state.v3.json`, or as `state.v3-<time>.json` if a different file of that name is there. To go back further, to 0.1.x, follow the steps below as well.

### Going back from 0.2.0

The first time 0.2.0 reads a list of projects written by 0.1.0, 0.1.1 or 0.1.2, it keeps a copy beside it as `state.v2.json`. A later update that finds a different list of that format keeps it as `state.v2-<time>.json`. To go back with your projects:

1. Save your open files, or copy the text you want to keep. The older versions have no editor.
2. Close DogEar and copy the whole `%APPDATA%\DogEar` folder somewhere safe.
3. In `%APPDATA%\DogEar`, replace `state.json` with a copy of `state.v2.json`, or of the newest `state.v2` file if there are several. Without this step the older version starts with no projects.
4. Uninstall DogEar and run the older installer. With the portable zip, unpack the older version in place of 0.2.0.

Projects, groups and tabs return as they were when you updated. Later changes to them are lost, and the saved text of terminal tabs opened since then is deleted.

Unsaved text stays in `%APPDATA%\DogEar\drafts`, which the older versions leave alone. To get it back, close DogEar before you return to 0.2.0 and put the version 3 list back as `state.json`. It is the `state.json` in the folder you copied, or `state.v3-<time>.json` if an older version was started on that list. Without this, the first start of 0.2.0 leaves the drafts alone, and a later start moves them to `drafts\orphans`, where they are kept for 30 days, up to 50 files.

## Known limitations

- DogEar 0.2.1 and older could record a background session in the wrong tab. When the two tabs were in the same project, DogEar cannot detect this, and the tab goes on with the wrong conversation. It also cannot when nothing shows any more that the session ran in the background. Where it can tell that the session belongs to another project, the tab opens as a shell, names that folder and leaves the session alone. To put it right, close the tab and open the right session from Past sessions.
- After you type `claude attach` in a tab that has gone back to the session the copy came from, the tab stays linked to that older session.
- If two tabs hold the same session and it is moved to the background, neither takes the copy.
- A Shell tab has no mark for a background session.
- DogEar runs `claude attach` and `claude stop` without your launcher. A variable that only the launcher sets, such as `CLAUDE_CONFIG_DIR`, does not reach them. If your launcher gives Claude Code a separate configuration folder that way, DogEar still marks the session and asks about it, but both commands fail. To reach the session, set `CLAUDE_CONFIG_DIR` to that folder in a shell and run `claude attach <id>` or `claude stop <id>` there.
- A session that an older version recorded, and that you branched after changing to a folder of another project, can be mistaken for another project's session. The tab then opens as a shell, and the session is under Past sessions of that project.
- Closing a tab stops the console programs started from it, after up to 2 seconds, and leaves windowed applications open. If DogEar itself crashes or is killed, those windowed applications are closed too.
- If DogEar crashes or is killed, or the computer loses power, Claude Code gets no chance to leave. A fullscreen session that had just started may then count as a failed start.
- A console window opened from a tab, for example with `start cmd`, closes with the tab. So does a Java program with a window that was started with `java -jar`.
- A browser started without a window by a script may keep running after its tab is closed.
- A command that runs inside the tab's shell itself, such as `Start-Sleep` in PowerShell or a batch file in `cmd`, does not count as a running program. This goes for Shell tabs too: the tab shows the chevron, and closing it does not ask first.
- If the WebView2 page crashes, the app reloads it and all terminals start again. Windows of their own close and come back.
- When the window gets narrower, a program that redraws a block of lines in place can leave repeated rows in the scrollback. The terminal rewraps the old lines into more rows, but the program moves up only as many lines as it printed, so the top of the old block stays.
- Files copied in Explorer cannot be pasted into a terminal as paths. Drag them onto it instead.
- Text and links dragged from another program are not accepted.
- Closing a tab that [runs as the tab's shell](#run-as-the-tabs-shell) asks even when its program is idle, unless that is PowerShell, `cmd` or Git Bash waiting for commands. This includes WSL, inside which DogEar cannot see.
- A dropped path can be quoted for the wrong program. A shell started by hand inside a tab gets the quoting of the outer one, and DogEar does not always know whether Claude is running in a tab. A shell that DogEar does not know gets double quotes, which do not protect every character. The quoting for fish and tcsh has not been tried in those shells.
- In cmd with delayed expansion turned on, `!name!` in a dropped path is still expanded. A path with two `%` signs is written with carets, which work at a cmd prompt and not when a running program reads the line. In PowerShell, a file named `--%` does not reach the program.
- A selection is lost when a tab moves to a window of another size.
- When a terminal gets another height, in a pane or in another window, a view that you had scrolled up keeps its last row when it gets lower, give or take a few, and its first row when it gets higher.
- Notices appear only in the main window.
- Zoom does nothing in any window while Settings or the Sessions view are open.
- A program that asks DogEar's windows to close one at a time, more than a quarter of a second apart and another window before the main one, loses that window: its tabs come back in the main one.
- While you drag outside a window, the words that say what a release will do are in the window where the drag began. If another program covers that spot, you do not see them.
- Removing a project or closing DogEar does not ask again about what began to work while a background session was being stopped.
- With "Ctrl+P opens files from terminals" on, programs in a terminal do not get Ctrl+P. Where a shell or Claude Code uses it for the previous command, press the Up arrow or turn the option off.
- Relative paths in a terminal are read from the folder the tab started in, not from the folder the shell is in now.
- A file in another encoding, such as Windows-1250, is read as Windows-1252, so some letters look wrong. Saving keeps the bytes of the text you did not change.
- The file tree cannot move files, and the editor has no "Save as".
- A click on an image also switches between fitted and actual size when you only meant to go to its pane or to bring the window to the front.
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
- Past sessions and its search cover only the default Claude folder, not the one of a profile that sets its own `CLAUDE_CONFIG_DIR`.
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


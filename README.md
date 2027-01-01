# DogEar

DogEar is a terminal app for Windows, made for people who run Claude Code in several projects at once. It groups terminal tabs by project, shows which Claude Code sessions are waiting for you, and after a restart brings each Claude Code tab back into the same session.

Other command-line agents run in its tabs like any other program, but DogEar does not resume their sessions or show their state.

[Download DogEar](https://github.com/macerier/DogEar/releases) for Windows on x64, as an installer or a portable zip. It is free and open source. The files are not signed, so Windows may show a SmartScreen warning the first time you run one; [Install](#install) says what to do then.

![DogEar with a sidebar of projects and grouped Claude Code sessions, tabs above, and a terminal where Claude asks permission to run tests](assets/screenshot-main.png)

DogEar was written to replace heavy IDEs that were kept open only for their terminal. The name comes from the folded corner of a page, which marks where you stopped.

## What it does

- A project is any folder. Each project has its own terminal tabs, which keep running while you look at another project.
- Split panes show several tabs side by side, and a tab can move to a window of its own.
- When you start the app again, the projects, tabs, groups, split panes and windows come back. A Claude Code tab resumes the exact session it was in.
- Each tab starts from a launch profile, which is a shell or any command, and DogEar can make one for each shell it finds on the computer. A Claude profile can have its own model, permission mode, system prompt text, MCP servers and tools, set in a form, where you can also pick the shell for its commands. A script or alias of your own that starts Claude Code works too, as long as it passes its arguments on.
- Every Claude tab shows whether Claude is working, waits for your next message or needs an answer. Groups and projects count the sessions that work or wait, and the taskbar icon shows how many wait for you that you have not looked at yet.
- The Sessions view lists the Claude sessions of all projects and closes the ones you no longer need.
- Tabs can be put in named groups with a colour. The sidebar shows projects, groups and tabs as a tree.
- With many projects, you can put them in project groups and filter them by name with Ctrl+Shift+F. The sections of the sidebar can be moved, collapsed, hidden and resized.
- Past Claude Code sessions of a project are listed in the sidebar, and a click opens one in a new tab. You can search them for what was said in them, in one project or in all of them. Ones you no longer need can be sent to the Recycle Bin.
- A light editor covers quick fixes. Open a file from the project's file tree, by name with Ctrl+P, or with Ctrl+click on its path in a terminal. Ctrl+P also goes to any project or tab. Files sit in tabs next to the terminals, and unsaved text is kept over a restart. Images show as pictures, and a file can be opened in its default Windows app.
- Files can be dragged from Explorer onto a terminal, the editor, the project list or the file tree, and from the file tree or a file tab out to other programs.
- Shell tabs show their old text again after a restart, above the new prompt. The programs that ran in them are not started again.
- The font, colour scheme and cursor can be imported from Windows Terminal.
- The version you run is shown in the sidebar. "Check for updates" under About looks for a newer release on GitHub, only when you press it.

![DogEar with a project split into four panes: a Claude Code session asking which message to show, another one working, a shell with passing tests and a TypeScript file](assets/screenshot-panes.png)

![DogEar's Sessions view listing seven Claude Code sessions with their status, project, group and elapsed time](assets/screenshot-sessions.png)

![A TypeScript file with unsaved changes open in DogEar's editor, in a tab beside Claude Code sessions, with the project's file tree in the sidebar](assets/screenshot-editor.png)

The [guide](GUIDE.md) describes all of this in detail.

## What it does not do

DogEar is not an IDE. Its editor has no language server, no project index, no search across files and no formatting. There are no Git features. The [roadmap](ROADMAP.md) lists what is planned, what is being considered and what is not planned.

It runs only on Windows. DogEar is an independent project and is not affiliated with Anthropic.

## Requirements

- Windows on x64. It has been tested only on Windows 11.
- The WebView2 runtime, which Windows 11 includes. The installer downloads it if it is missing.
- Claude Code 2.1.139 or newer, if you want sessions to resume and show their state. It has been tested with 2.1.358. With an older version Claude tabs still open, but may not return to their session. Claude Code is installed separately, and has to start from your shell.

PowerShell 7 is the default shell. If it is missing, DogEar uses Windows PowerShell, then `cmd`.

## Install

Download one of these from the [releases page](https://github.com/macerier/DogEar/releases):

- `DogEar_0.3.2_x64-setup.exe` installs for your user in `%LOCALAPPDATA%\DogEar`, without administrator rights. It takes about 20 MB.
- `DogEar_0.3.2_x64-portable.zip` needs no installation. Unpack it anywhere and run `dogear.exe`, but keep its files together. Your data still goes to `%APPDATA%\DogEar`, unless you start it with `--state-dir <folder>`.

The files are not signed, so Windows SmartScreen may warn about an unknown publisher. To continue, choose "More info", then "Run anyway". You can first compare the result of `Get-FileHash <file>` with `SHA256SUMS.txt` on the same page, or build the app yourself.

**Close DogEar before you install a new version.** If the installed copy is running, the installer asks and then ends it, along with every terminal in it and the Claude sessions running there. [Background sessions](GUIDE.md#background-sessions) go on. In silent mode (`/S`) it does so without asking.

The installer replaces an older version directly and keeps your projects and settings. It refuses to install over a newer version; the [guide](GUIDE.md#updating-and-going-back-to-an-older-version) tells how to go back.

### Build from source

You need Node.js 22, Rust 1.89 or newer, and the Visual Studio Build Tools with the C++ workload and a Windows SDK.

```
git clone https://github.com/macerier/DogEar.git
cd DogEar
npm ci
npm run app
src-tauri\target\release\dogear.exe
```

The build puts `conpty.dll`, `OpenConsole.exe` and `dogear-hook.exe` next to `dogear.exe`. If you move the app, move all four.

## First steps

1. Click "+ Add project" and choose a folder.
2. Open the + menu in the tab bar and pick a profile. Shell and Claude are there from the start, with a profile for each other shell DogEar finds on the computer.
3. To add your own, open Settings with the gear next to the Sessions button and click "+ Add profile". For a Claude profile, tick "This starts Claude Code" and fill in only the fields you need. For anything else, enter a name and a command.
4. Close the app and start it again. The tabs come back, and the Claude tabs that had a conversation continue it. Terminals of the other projects start when you first open those projects, except those of tabs in windows of their own.

Open Claude from a Claude profile. If you type `claude` in a Shell tab, the tab comes back as a shell, and you will find the session under "Past sessions".

![DogEar's Settings screen listing launch profiles, including a custom launcher, with the Claude (review) profile open for editing](assets/screenshot-profiles.png)

## How resuming works, and what it touches

When DogEar starts Claude Code from a profile, it adds one option to the command: `--plugin-dir`, with the path of a small plugin in DogEar's own folder. The plugin contains only hooks. They tell the app which session the tab is in and whether Claude is working or waiting, and they record no text from the conversation. After a restart, the tab runs the profile's resume command, by default `claude --resume <session id>` with the same option.

DogEar does not change Claude Code's settings, and your own hooks, plugins, permissions and MCP servers keep working. It reads Claude's transcripts to find titles and past sessions, and to search them when you ask, and never writes to them.

There is one optional exception. If you type `claude` by hand in a Claude tab, or your launcher does not pass its arguments on, the session is not recorded. "Track sessions started by hand" in Settings adds two hooks to Claude's `settings.json`, so that such a session is recorded too, though its state is not shown. DogEar shows the change first, makes a backup, and can remove the hooks again.

## Your data

Everything is in `%APPDATA%\DogEar`: projects and tabs, settings, session records, the plugin, the files of Claude profiles, the saved terminal text and the text of files you have not saved. WebView2 keeps its own profile in `%LOCALAPPDATA%\app.dogear.desktop`.

**The saved terminal text is not encrypted.** It holds whatever the terminal showed, which may include tokens or passwords. It covers shell tabs and other tabs whose profile does not start Claude, including a `claude` you typed in one by hand. Closing a tab deletes its text. In Settings, "Clear saved terminal history" deletes all of it. To turn the feature off, untick "Keep the text of tabs that do not run Claude between restarts" and save.

The unsaved text of open files is not encrypted either. It is in `%APPDATA%\DogEar\drafts`, and saving the file or discarding the changes deletes it.

Uninstalling leaves `%APPDATA%\DogEar` in place, with your projects, settings, saved terminal history and unsaved text. The checkbox in the uninstaller deletes only the data of the app's window. Delete the folder yourself to remove everything. If you turned on tracking of sessions started by hand, turn it off before you uninstall.

## Shortcuts

| Keys | Action |
|---|---|
| Ctrl+Shift+T | New tab |
| Ctrl+Shift+W | Close tab |
| Ctrl+Shift+E, Ctrl+Shift+O | Split the pane right, down |
| Ctrl+Alt+arrows | Go to another pane, when the area is split |
| Ctrl+Tab, Ctrl+Shift+Tab | Next tab, previous tab |
| Ctrl+1 to Ctrl+9 | Switch to a project, counting from the top of the sidebar |
| Ctrl+Shift+F | Filter the projects |
| Ctrl+Shift+A | Show or hide the Sessions view |
| F6 | Move from the terminal or file to the project list, and back |
| Ctrl+P, Ctrl+Shift+P | Open a file by name, or go to a project or tab |
| Ctrl+S | Save the file |
| Ctrl+C | Copy if text is selected, otherwise interrupt |
| Ctrl+Shift+C | Copy |
| Ctrl+V, Ctrl+Shift+V | Paste |
| Shift+Enter | New line in Claude Code |
| Ctrl+plus, Ctrl+minus, Ctrl+0 | Zoom in, zoom out, back to the saved size |
| Ctrl+click on a URL | Open it in the default browser |
| Ctrl+click on a file path | Open the file, or show the folder |

In a terminal, nearly all other keys go to the program in it. The guide lists the [keys for panes](GUIDE.md#keys-for-panes) and the [keys of the editor](GUIDE.md#editing).

## Memory use

Measured with 8 terminals whose scrollback was full, one minute after the output ended. The figures are for the app and its WebView2 processes, as Task Manager shows them. Shells and Claude Code itself come on top.

| Lines of scrollback | 1200x800 window | Maximized, 2560x1440 |
|---|---|---|
| 2000 | 184 MB | 243 MB |
| 5000 (default) | 247 to 252 MB | 355 MB |
| 10000 | 349 MB | 538 MB |

These were measured without saved terminal text. With it, at the default setting, two runs in the smaller window gave 256 and 306 MB, and maximized runs gave 378 to 379 MB. Right after a lot of output the app uses more for a short time, up to about 430 MB in the smaller window and 530 MB maximized.

The editor is loaded when the first file is shown, and open files cost memory on top of the figures above. With one terminal, version 0.2.0 used 101 MB with no file open and 133 to 137 MB with five.

## Known limitations

- When the window gets narrower while a program redraws its output, some rows can appear twice in the scrollback.
- If DogEar crashes or is killed, programs with a window that you started from its tabs are closed too. When you close a tab normally, most of them stay open.
- The state of a Claude session is wrong in a few cases. During `/compact`, and while a `!` command you queued is running, the tab says that Claude waits for you. A `claude` typed by hand after `/exit` is not followed, so the tab still shows that Claude has exited. Before Claude Code 2.1.335, pressing Esc is not noticed until your next message.
- Files copied in Explorer cannot be pasted into a terminal as paths.
- Ctrl+P opens the file box even in a terminal. Where a shell or Claude Code uses it for the previous command, press the Up arrow, or turn off "Ctrl+P opens files from terminals" under General in Settings.
- Some emoji put the cursor in the wrong column.

The [guide](GUIDE.md#known-limitations) lists more of them.

## Contributing

Bug reports and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) explains how to build and test, and the [roadmap](ROADMAP.md) says where help is wanted.

## License and credits

DogEar is under the [MIT license](LICENSE). It is built with [Tauri](https://tauri.app), [Svelte](https://svelte.dev), [xterm.js](https://xtermjs.org), [CodeMirror](https://codemirror.net) and [portable-pty](https://github.com/wezterm/wezterm). It ships ConPTY from Microsoft's [Windows Terminal](https://github.com/microsoft/terminal), as packaged by [node-pty](https://github.com/microsoft/node-pty). [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) lists every component with its license.

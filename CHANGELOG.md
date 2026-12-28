# Changelog

## 0.2.0

- A light editor for quick fixes. Files open in tabs next to the terminals, with syntax highlighting, completion without a language server, and find and replace.
- A file tree of the active project in the sidebar. It creates, renames and deletes files (to the Recycle Bin) and opens a terminal in a folder.
- Ctrl+P opens a file by name, from a terminal too, so the program there no longer gets that key. "Ctrl+P opens files from terminals" under General in Settings turns this off. Ctrl+Shift+P always opens the box.
- Ctrl+click on a file path in a terminal opens the file, at the line if the path has one.
- A file is saved with the encoding and line endings it had. When it changes on disk it is reloaded, and if you have unsaved edits you choose which text to keep.
- Unsaved text is kept over a restart.
- A Shell tab, or a tab of another profile that does not start Claude, now starts in the project's folder if its own folder no longer exists.
- The format of `state.json` has changed, and 0.1.2 and older cannot read it. Read [Going back from 0.2.0](GUIDE.md#going-back-from-020) before you install an older version.

## 0.1.2

- Settings has an About section with the version, the build, the Claude Code that was found and DogEar's data folder. The version also shows at the bottom of the sidebar, and a click on it opens About.
- "Check for updates" in About tells you whether a newer release is published. It asks GitHub only when you press it.
- The first start after an update says which version you now have, with a link to this list.
- The options for copying and pasting have their own section in Settings, "Copy and paste". Your choices are kept.
- The installer replaces an installed copy directly, without the "Already Installed" page and without uninstalling first. It refuses to put an older version over a newer one.
- Fixed: while a subagent waited for a command it had left running, the tab could say that Claude waits for you. It now shows work in the background, for up to 30 minutes from the start of the command.
- A waiting session with a command still running in the background has a small grey square on its mark.
- Fixed: a change that another program made to Claude's `settings.json` while DogEar was replacing it could be lost.
- Fixed: when DogEar opened maximized, terminals behind the one on screen could start at the size of the smaller window, and programs in them drew their screens at the wrong width.

## 0.1.1

- Claude profiles can be set up in the form: model, permission mode, text for the system prompt, extra settings, MCP servers, tools, folders and more. DogEar builds the command and shows it before you save. Existing profiles stay as they are.
- Profiles can be exported to a file and imported from one.
- Past sessions can be deleted. A right click on one offers this, along with opening it with another profile, copying its ID and showing its transcript in Explorer. Ctrl+click and Shift+click select several. Deleted sessions go to the Recycle Bin.
- Copied text is cleaned: invisible characters, blank space around the selection and shared indentation are dropped, in every kind of tab. "Clean copied text" under Appearance turns this off. It is on after the update too.
- A waiting session you have looked at is no longer counted on groups, projects, the window title and the taskbar icon. "Mark as unread" in the tab's menu counts it again.
- The ring of a working session turns.
- Fixed: a session that took a message from another session near the end of its turn went on showing that it was working, although only its subagents were.
- If the settings file cannot be read, Claude tabs open as plain shells and keep their sessions. Before, they could start Claude without the options of their profile.
- The checkbox in the uninstaller now says what it deletes and what stays.

## 0.1.0

First public version.

- Projects, each with its own terminal tabs, named groups and saved order. They come back after a restart.
- Claude Code tabs return to the session they were in. DogEar passes Claude Code a small plugin when it starts it, and changes Claude's own settings only if you turn on the tracking of sessions started by hand.
- Launch profiles: any command, with its own environment variables and colour. Claude profiles also have a resume command.
- Marks for the state of each Claude session, counts on groups, projects and the taskbar icon, and a view of the sessions of all projects.
- A list of a project's past Claude Code sessions, which can be opened in a new tab.
- The text of tabs that do not run Claude is kept between restarts. This can be turned off.
- Font, colours and cursor can be imported from Windows Terminal.
- Windows installer and portable zip, both unsigned.

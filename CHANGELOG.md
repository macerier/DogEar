# Changelog

## 0.3.2 (2027-01-01)

- [Images](GUIDE.md#images) show as pictures: PNG, JPEG, GIF, WebP, BMP, ICO and AVIF, fitted into the pane or at actual size, with zoom. They reload when the file changes on disk. Before, their tab said that it was a binary file.
- An SVG still opens as text, and now has a "Preview" button that draws it.
- [Open in default app](GUIDE.md#open-in-default-app) opens a file as a double click in Explorer does. It is in the menus of files and file tabs and on the screens of files that DogEar does not open, and it asks first when Windows would run the file.
- Changed: in a [question](GUIDE.md#answering-questions), Enter now does what you asked for and Esc cancels. Until 0.3.1, Enter meant "Cancel" on purpose. It still does when you close DogEar while programs run in its tabs or background sessions are listed, when a file would be run, when files or a profile would be deleted or files replaced, and when the question names a deleted file whose text exists only in DogEar. Otherwise, with unsaved changes Enter saves, and when you paste several lines it pastes.
- 0.3.2 keeps the formats of 0.3.1, so you can go back without touching any file. 0.3.1 shows an image tab as a binary file.

## 0.3.1 (2026-12-31)

- The sidebar has three [sections](GUIDE.md#the-sidebar), "Projects", "Past sessions" and "Files", which you can move, collapse, hide and resize, and DogEar remembers how you left them. "Past sessions" now sits between the projects and the files, and the gear has moved next to the Sessions button.
- Projects can be put in [project groups](GUIDE.md#project-groups) with a name and a colour. A group can be collapsed and counts the sessions inside it, and the Sessions view can filter and group by project group. Ctrl+1 to Ctrl+9 skip the projects hidden in a collapsed group.
- A [filter](GUIDE.md#finding-a-project) narrows the list of projects by name, path or project group. Ctrl+Shift+F takes you to it.
- You can [search past sessions](GUIDE.md#searching-past-sessions) for what was said in them, in one project, in a project group or in all projects. DogEar reads the transcripts when you search and builds no index.
- Ctrl+P also goes to projects, tabs and tab groups.
- DogEar makes a [profile for each shell on the computer](GUIDE.md#profiles-for-the-shells-on-this-computer), such as Git Bash or a WSL distribution: a new installation at its first start, and after an update through "Find shells…" in Settings. Such a profile [runs as the tab's shell](GUIDE.md#run-as-the-tabs-shell), which you can also choose for your own.
- A folder dropped from Explorer on a project group, or on a project in it, joins that group.
- "What the marks mean", in the menu of the sidebar and behind the "?" button of the Sessions view, explains the marks and numbers.
- A Claude profile set up in the form has a "Shell for commands" field: Claude's default, Bash or PowerShell. With PowerShell, Claude also gets its PowerShell tool. It needs Claude Code 2.1.358 or newer.
- 0.3.0 and 0.2.x read the list of projects saved by 0.3.1; the project groups and the arrangement of the sidebar are lost. See [Going back from 0.3.1](GUIDE.md#going-back-from-031).
- Fixed: in the Sessions view, a tab group without a colour had a large empty box in place of its small square.
- Fixed: a path dropped on a tab whose command starts a shell as `& '...'` was quoted for the default shell.

## 0.3.0

- The area under the tab bar can be split into panes. Drag a tab onto a pane, use "Split right" or "Split down" in its menu, or press Ctrl+Shift+E or Ctrl+Shift+O. Each project keeps its own split over a restart. [The guide](GUIDE.md#split-panes) has the other keys.
- A tab can move to [a window of its own](GUIDE.md#tabs-in-windows-of-their-own), from its menu or by dragging it out, and its program goes on without a restart. The windows come back at the next start.
- "Close all tabs" on a project or a group, and "Close other tabs" and "Close tabs to the right" on a tab, close several tabs with one question.
- A group shows as one tinted block with a line in its colour, with a gap before and after.
- A dropped path is now quoted by the rules of the tab's shell, or for Claude Code when it runs there. Before, only a space brought quotes, so a name with `&` was inserted as it was.
- A file tab dragged over the panes is now shown there. To insert its path, hold Ctrl; to take it into another window as a tab, hold Shift. Before, it became a dragged file about 40 pixels below the tab bar.
- In a split area, a file opened from a terminal goes to another pane. "Open files from a terminal in another pane" under General in Settings turns this off.
- "Close group" in a group's menu is now "Close all tabs". It also asks when more than three tabs would close, and lists the Claude sessions among them.
- 0.2.x reads the list of projects saved by 0.3.0; only the split panes and the windows are lost. See [Going back from 0.3.0](GUIDE.md#going-back-from-030).
- Fixed: in 0.2.2, an older answer to the question about closing could close DogEar while a newer question was open.
- Fixed: when DogEar asked a second time before closing, it could leave out a program in a tab attached to a background session.
- Fixed: DogEar could close without asking and lose the text of a file that had been deleted from disk, when its draft or the list of tabs could not be written.
- Fixed: after the interface had hung and reloaded, "Close" in the Windows dialog about closing did nothing.
- Fixed: a terminal shown again after its height had shrunk, for example because the window was made lower while another tab was open, could stay scrolled up and not follow new output until you typed.
- Fixed: in a full tab bar, the tabs changed width under the pointer.
- Fixed: the arrow of an empty scroll bar could show below the last row of a terminal.

## 0.2.2

- Closing lists the background sessions of the tabs concerned and asks whether to leave them running or stop them. Leaving them is the default. A session that is working, or waits for a permission or an answer to a question, brings up the question by itself.
- Stopping a session can take up to 15 seconds. DogEar shows that it is waiting, and when you are closing something, "Don't close" keeps it open.
- `exit` in a tab whose background session is working, or needs your answer, closes the tab and says that the session goes on.
- A background session is marked "bg" on its tab, in the tree and in Past sessions. The mark says whether it is working or waiting for you.
- A tab no longer resumes a background session of another project that an older version recorded for it, where DogEar can tell. It opens as a shell and names the folder. The session is not touched.
- A tab that may not resume a session no longer keeps another tab from resuming it.
- Past sessions does not delete a session while a copy moved from it to the background depends on it: the copy is running or a tab holds it.
- Fixed: a session moved to the background could be recorded in another tab, which then resumed another tab's conversation at the next start. Earlier versions did this too. [The guide](GUIDE.md#known-limitations) says how to put right a tab that 0.2.1 or older left with the wrong session.
- Fixed: a tab whose session was running as a [background session](GUIDE.md#background-sessions) was left as a plain shell at the next start. It now asks you to choose "Open it" or "Stop it and resume here".

## 0.2.1

- Files and folders can be dropped on DogEar from Explorer: on a terminal to insert their paths, on the editor or the tab bar to open files, and on the project list to add folders as projects.
- Dropped on the file tree, they are copied into the folder under the pointer. DogEar asks before it replaces anything.
- A file or folder can be dragged from the file tree, or a file tab off the tab bar, into Explorer or another program, always as a copy. Dropped on a terminal, it inserts its path.
- Claude profiles set up in the form have an "Interface" field: Claude's default, Fullscreen or Classic. It needs Claude Code 2.1.358 or newer. A click reaches Claude Code only in its fullscreen interface, and [the guide](GUIDE.md#the-mouse-in-claude-code) lists who gets the mouse in each.
- Closing a tab or DogEar now tells the programs in its terminals that the terminal is closing, and gives them up to 2 seconds to leave before it stops them. Your own `SessionEnd` hooks of Claude Code now run when this happens. A hook that takes longer than about 2 seconds is cut off.
- Fixed: closing a Claude tab or DogEar within seconds of Claude Code starting could count as a failed start, and after a few of those Claude Code turned its fullscreen interface off for every session on the computer. This is now rare. When several new sessions close together, Claude Code itself can still count one of them. If fullscreen is already off, run `/tui fullscreen` in Claude Code.
- Fixed: in Claude Code's fullscreen interface, Ctrl+click on a link opened it twice.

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

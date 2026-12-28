# Changelog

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

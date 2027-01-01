# Roadmap

Nothing here has a date. The [changelog](CHANGELOG.md) lists what has been released.

## Next

### Let an agent open its own sessions

DogEar would run an MCP server that the agent in a terminal can call to open a new session in a tab and to put tabs into groups. It would reach only the tabs of the agent's own project. It would be off until you turn it on.

### Support for other AI command-line tools

Any command-line agent runs in a DogEar tab today, but only as an ordinary program. Returning to the same session after a restart, the list of past sessions and the working or waiting marks exist only for Claude Code.

The plan is to give that support one defined place in the code, with Claude Code as the reference implementation, and to write a page for contributors that explains how to add another tool. The support for each tool is expected to come from the people who use it.

### Servers for each project

A project could list its servers. Each would open over SSH in a terminal tab, and you could upload files you pick by hand, over SFTP or FTP. DogEar would not watch for changes or upload anything by itself.

## Considering

These may or may not happen.

- Buttons for Git pull and push, with the state of the branch.
- A commit view, with staging, a message and the differences.
- macOS and Linux. DogEar is built for Windows today: its terminals run on ConPTY, it uses Job Objects to keep track of the programs in a tab, and its installer is a Windows one. A port has to start with an inventory of everything that depends on Windows. Contributions are welcome, and that inventory would be a good first one.
- Updating from inside the app. Today "Check for updates" only tells you that a newer release exists, and you run the installer yourself.
- Windows notifications when a session starts waiting for you. Today that shows on the tab, in the sidebar and on the taskbar icon.
- A way to start a process that keeps running after DogEar closes. Today closing DogEar stops the console programs started from its tabs, local servers included. Programs with a window stay open, and Claude Code's own background sessions go on.
- Signed executables, so that Windows can show who published them.

## Not planned

- Code intelligence: language servers, refactoring, inspections or a debugger.
- A database client.
- Indexing projects or conversations in the background.

## How to influence this

To propose something, or to say that an item here matters to you, [open an issue](https://github.com/macerier/DogEar/issues). Describe what you are trying to do and what gets in the way today.

If you want to build something, open an issue before you write the code, also for an item on this page, so we can agree on whether it fits and how. [CONTRIBUTING.md](CONTRIBUTING.md) explains how to build and test DogEar, how the code is laid out, and how to run the real Claude Code in a test without touching your own configuration.

# Security policy

## Reporting a problem

Please do not open a public issue for a security problem. Report it privately through GitHub: open the [Security tab](https://github.com/macerier/DogEar/security) of this repository and choose "Report a vulnerability". Only the maintainer and the people added to the report can read it.

Say which version of DogEar you use, what an attacker could do and how to reproduce it. Do not include real tokens, passwords or text from your conversations.

Fixes go into a new release. Older versions do not get separate fixes, so check first that the problem is still there in the [latest release](https://github.com/macerier/DogEar/releases/latest).

## What DogEar reads and stores

DogEar runs as your Windows user, and so do the programs in its tabs.

- Its own data is in `%APPDATA%\DogEar`, and WebView2 keeps its profile in `%LOCALAPPDATA%\app.dogear.desktop`. Nothing DogEar saves is encrypted. The saved text of terminal tabs whose profile does not start Claude holds whatever those terminals showed, including a `claude` you typed there by hand, and may include tokens or passwords. The unsaved text of open files and the environment variables of your profiles are there too.
- It reads Claude Code's transcripts for titles, for the list of past sessions, for the state of a tab and when you search them. It also reads Claude Code's files about running and background sessions. It never edits any of these. When you delete a past session, DogEar asks first, then moves the transcript and the other files with that session's ID to the Recycle Bin.
- It starts Claude Code with a plugin made only of hooks. They record which session a tab is in and what state it is in, and no text of the conversation.
- It changes Claude Code's `settings.json` only if you turn on "Track sessions started by hand". It shows you the change first and makes a backup.
- "Check for updates" asks GitHub for the latest release, only when you press it. DogEar downloads and installs nothing by itself.

The [guide](GUIDE.md) describes each of these in detail.

## Checking a download

The release files are not signed. `SHA256SUMS.txt` on the release page has their checksums; compare them with the result of `Get-FileHash <file>` in PowerShell.

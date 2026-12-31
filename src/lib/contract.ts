// The boundary with the Rust backend. Only this file and `files/tauri.ts`, which holds the file
// commands, call `invoke` or `listen`.
import { Channel, invoke } from "@tauri-apps/api/core";
import { listen, TauriEvent, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import type { PaneNode, Side } from "./panes/tree";

export interface Tab {
  id: string;
  profileId: string;
  cwd: string;
  title: string | null;
  claudeSessionId: string | null;
  /** The name given to the Claude session with /rename. */
  sessionTitle: string | null;
  /** The session's transcript has been seen at least once. */
  hadConversation: boolean;
  groupId: string | null;
  seen?: Seen | null;
  /** Null is a terminal tab. */
  file: FileTab | null;
}

/** What makes a tab show a file instead of a terminal; the view is as the workspace gives it. */
export interface FileTab {
  path: string;
  line: number;
  column: number;
  topLine: number;
}

/** The last time the user saw what the Claude session of a tab waits with. */
export interface Seen {
  sessionId: string | null;
  /** Unix ms. */
  at: number;
}

export interface Group {
  id: string;
  name: string;
  color: string | null;
  collapsed: boolean;
}

/** What to change of a group; a field that is left out stays, `color: null` clears it. */
export interface GroupPatch {
  name?: string;
  color?: string | null;
  collapsed?: boolean;
}

export interface Project {
  id: string;
  name: string;
  path: string;
  activeTabId: string | null;
  /** In the order shown; the tabs of a group are always next to each other. */
  tabs: Tab[];
  /** An empty group stays until deleted, and is shown after everything else, in this order. */
  groups: Group[];
  /** The group of projects it is in. */
  projectGroupId: string | null;
  lastClaudeProfileId: string | null;
  /** How the main window is split; null: one pane that shows the active tab. */
  panes: PaneNode | null;
  /** The project folder does not exist. */
  missing: boolean;
}

/** A secondary window. Its tabs are still in their projects. */
export interface WorkWindow {
  id: string;
  bounds: { x: number; y: number; width: number; height: number; maximized: boolean };
  /** In the order of the window; they may be of several projects. */
  tabs: string[];
  activeTabId: string | null;
  panes: PaneNode | null;
}

/** What has panes of its own: the main window of a project, or a secondary window. */
export type AreaId = { project: string } | { window: string };

/** Where a new tab is shown: as the active one, in the pane of a tab, or in a new pane beside one. */
export type OpenAt =
  | "active"
  | { pane: string }
  | { split: { target: string; side: Side } }
  | { window: string };

/** A window that is there, or a new one with these bounds, in physical pixels. */
export type WindowTarget = { window: string } | { new: WorkWindow["bounds"] };

/** Sizes are whole pixels. */
export interface Panels {
  sidebarWidth: number;
  bottomVisible: boolean;
  bottomHeight: number;
  /** Of the file tree in the sidebar; equal to the height of the `files` section. */
  filesHeight: number;
  /** Of the sidebar, in the order shown. */
  sections: SidebarSection[];
}

export interface SidebarSection {
  id: "projects" | "past" | "files";
  collapsed: boolean;
  /** Never true for the projects. */
  hidden: boolean;
  /** Not used for the projects, which take the room that is left. */
  height: number;
}

export interface Snapshot {
  /** Grows with every mutation; a lower revision than the one shown is out of date. */
  revision: number;
  version: number;
  activeProjectId: string | null;
  /** The projects of a group are next to each other; an empty group stays until deleted. */
  projectGroups: Group[];
  projects: Project[];
  panels: Panels;
  windows: WorkWindow[];
}

export type ProfileKind = "command" | "claude";

export interface Profile {
  id: string;
  name: string;
  command: string | null;
  kind: ProfileKind;
  /** Claude profiles only; null stands for the default. */
  launchTemplate: string | null;
  resumeTemplate: string | null;
  color: string | null;
  icon: string | null;
  env: Record<string, string>;
  /** Claude profiles set up with fields; `command` is then the program. Null or left out: its own command. */
  claudeOptions?: ClaudeOptions | null;
  /** The program of the command is the tab's own shell. Left out when off; never on a Claude profile. */
  ownShell?: boolean;
}

export interface ClaudeOptions {
  /** Left out for Claude's default. */
  interface?: "fullscreen" | "classic" | null;
  /** The shell of `!`; left out for Claude's default. */
  commandShell?: "bash" | "powershell" | null;
  model: string | null;
  permissionMode: string | null;
  appendSystemPrompt: string | null;
  /** The text of a settings file, a JSON object. */
  settings: string | null;
  mcp: { mode: McpMode; file: string | null } | null;
  chrome: boolean | null;
  allowedTools: string[];
  disallowedTools: string[];
  addDirs: string[];
  extraArgs: string | null;
}

export type McpMode = "default" | "file" | "none";

/** `plugin` and `resume` are what DogEar adds itself. */
export type ProfileField =
  | "executable"
  | "model"
  | "permissionMode"
  | "interface"
  | "commandShell"
  | "appendSystemPrompt"
  | "settings"
  | "mcp"
  | "chrome"
  | "allowedTools"
  | "disallowedTools"
  | "addDirs"
  | "extraArgs"
  | "plugin"
  | "resume";

export interface ProfileFile {
  field: ProfileField;
  path: string;
  content: string;
}

export interface ProfileProblem {
  field: ProfileField;
  /** A sentence that starts with the name of the field. */
  message: string;
  /** A warning does not stop a save or a start. */
  warning: boolean;
}

export interface ProfilePreview {
  /** The line typed or run to start; null when there is none. */
  start: string | null;
  /** The same for a tab that resumes; `<session id>` stands for the ID. */
  resume: string | null;
  files: ProfileFile[];
  problems: ProfileProblem[];
  /** `NAME=value` that the fields add to the tab. */
  variables?: string[];
}

export interface ClaudeCapabilities {
  version: string | null;
  /** Null when not known: every option is then taken to be there. */
  options: string[] | null;
  permissionModes: string[];
  /** The first version that is given `CLAUDE_CODE_NO_FLICKER`. */
  noFlickerSince: string;
  /** The first version that is given `defaultShell`. */
  defaultShellSince: string;
}

/** A shell of the machine as a profile that could be added. */
export interface FoundShell {
  profile: Profile;
  /** A profile starts it already. */
  present: boolean;
}

export interface ProfilesImport {
  /** With new IDs and free names; nothing is saved yet. */
  profiles: Profile[];
  notes: string[];
}

export type CursorShape = "block" | "bar" | "underline";

/** Colors are `#rrggbb`. */
export interface ColorScheme {
  name: string;
  background: string;
  foreground: string;
  cursor: string;
  selection: string;
  black: string;
  red: string;
  green: string;
  yellow: string;
  blue: string;
  purple: string;
  cyan: string;
  white: string;
  brightBlack: string;
  brightRed: string;
  brightGreen: string;
  brightYellow: string;
  brightBlue: string;
  brightPurple: string;
  brightCyan: string;
  brightWhite: string;
}

export interface Settings {
  version: number;
  shell: string | null;
  defaultProfileId: string;
  scrollback: number;
  webglLimit: number;
  fontFamily: string;
  fontSize: number;
  /** `normal`, `bold` or `100` to `900`. */
  fontWeight: string;
  /** Looked up in `customSchemes`, then in the built-in ones; unknown shows as `DogEar`. */
  colorScheme: string;
  customSchemes: ColorScheme[];
  cursorShape: CursorShape;
  copyOnSelect: boolean;
  /** What is copied loses invisible characters, outer blank space and shared indentation. */
  cleanCopiedText: boolean;
  /** What is copied from a Claude tab loses the indentation its answers are printed with. */
  trimClaudeIndent: boolean;
  /** The import from Windows Terminal at the first start was done or tried. */
  appearanceImported: boolean;
  confirmMultilinePaste: boolean;
  /** The text of shell tabs is written to disk and shown again after a restart. */
  saveTerminalHistory: boolean;
  /** After this long a session that waits for the next message is idle and no longer counted. */
  idleAfterMinutes: number;
  /** Ctrl+P opens the file box from a terminal too. */
  ctrlPOpensFiles: boolean;
  /** A file opened from a terminal goes to another pane than that one, when there are two. */
  openFilesBeside: boolean;
  profiles: Profile[];
}

/** What an import from Windows Terminal would set. */
export interface Appearance
  extends Pick<
    Settings,
    "fontFamily" | "fontSize" | "fontWeight" | "colorScheme" | "cursorShape" | "copyOnSelect"
  > {
  /** To be put in `customSchemes`, in place of one of its name; null for a built-in scheme. */
  scheme: ColorScheme | null;
}

export interface AppearanceImport {
  path: string;
  appearance: Appearance;
}

export interface AboutInfo {
  version: string;
  /** Both null for a local build. */
  buildDate: string | null;
  commit: string | null;
  dataDir: string;
}

/** The Claude Code on the `PATH`. */
export interface DetectedClaude {
  found: boolean;
  version: string | null;
  outdated: boolean;
  /** The first version whose sessions can be resumed. */
  minimum: string;
}

export type UpdateAnswer =
  | { kind: "newer"; version: string; url: string }
  | { kind: "current" | "noRelease" | "offline" | "unreadable" };

export interface Notice {
  code: string;
  detail: string;
  /** Set when the notice is about one tab. */
  tabId?: string;
}

export interface NoticeCleared {
  code: string;
  /** Unset for a notice that is not about one tab. */
  tabId?: string;
}

export type HookState = "missing" | "installed" | "outdated" | "unreadable";

export interface HookStatus {
  state: HookState;
  settingsPath: string;
  detail: string;
  hooksDisabled: boolean;
}

export type HookAction = "install" | "uninstall";

export interface DiffLine {
  kind: "same" | "add" | "remove";
  text: string;
}

export interface HookPreview {
  action: HookAction;
  settingsPath: string;
  /** The file does not exist yet. */
  creates: boolean;
  /** Of the content the preview was made from; applying checks it. */
  fingerprint: string;
  lines: DiffLine[];
}

export interface HookApplied {
  status: HookStatus;
  backupPath: string | null;
}

export interface PastSession {
  id: string;
  title: string | null;
  lastActivity: string | null;
  tabId: string | null;
  /** Set when it runs as a background session now. */
  background?: BackgroundActivity | null;
}

/** Where a search of past sessions looks: the group is that of the project given. */
export type SearchScope = "project" | "group" | "all";

export interface SearchRequest {
  query: string;
  /** The project on screen, which the scope starts from. */
  projectId: string;
  scope: SearchScope;
  toolOutput: boolean;
}

/** A range of a string, in UTF-16 units. */
export interface SearchSpan {
  start: number;
  end: number;
}

export interface SearchSnippet {
  source: "user" | "claude" | "tool";
  text: string;
  spans: SearchSpan[];
}

export interface SearchResult {
  /** The id of its project. */
  project: string;
  session: string;
  title: string | null;
  titleSpans: SearchSpan[];
  lastActivity: string | null;
  /** At most three. */
  snippets: SearchSnippet[];
  /** In the conversation; the title is not counted. */
  matches: number;
  background?: BackgroundActivity | null;
}

/** Every message names its search, so that late ones can be dropped. */
export type SearchMessage =
  | { kind: "found"; id: number; result: SearchResult }
  | { kind: "done"; id: number; unreadable: number; unreadableFolders: number; longLines: number };

/** `asking`: a dialog waits for the user, in the middle of something that is in progress. */
export type BackgroundActivity = "working" | "waiting" | "asking";

/** The background session of a tab. */
export interface Background {
  job: string;
  activity: BackgroundActivity;
  /** The tab's terminal has a Claude Code in it, which shows that session. */
  attached: boolean;
}

export interface TabBackground {
  tabId: string;
  background: Background | null;
  /** The session was not resumed and the tab asks what to do; names the program that opens it. */
  ask?: string;
}

export interface BackgroundListed extends Background {
  tabId: string;
  /** The names of the tab's processes that are the window on the session, one for each. */
  window: string[];
}

/** A background session that was not stopped. */
export interface NotStopped {
  tabId: string;
  error: string;
  /** `claude stop` itself failed. */
  command: boolean;
}

/** What deleting one past session would move to the Recycle Bin, and whether it may. */
export interface DeletePlan {
  id: string;
  title: string | null;
  lastActivity: string | null;
  transcript: string | null;
  /** The files and folders that go with the transcript. */
  others: string[];
  size: number;
  /** Why it is left alone. */
  blocked: string | null;
  /** The tab that runs it, otherwise one that holds it. */
  tabId: string | null;
  /** A tab holds it without running it. */
  heldByTab: boolean;
}

export interface DeleteResult {
  id: string;
  error: string | null;
}

export type SessionState = "unknown" | "working" | "waiting" | "ended";

/** What the Claude session of a tab is doing; a tab without one reads as `unknown`. */
export interface TabStatus {
  tabId: string;
  state: SessionState;
  /** Waiting for an answer to a permission or a question, not only for the next message. */
  attention: boolean;
  /** The main turn is over but subagents still run. */
  background: boolean;
  /** When this state began, Unix ms; null while unknown. */
  since: number | null;
  /** While it waits: since when the oldest command left running in the background runs, Unix ms. */
  commandSince?: number;
}

export const GROUP_CHANGED = "the tabs of the group have changed";

export interface Bootstrap {
  snapshot: Snapshot;
  settings: Settings;
  windowsBuild: number;
  notices: Notice[];
  /** The first one, `DogEar`, is the default. */
  builtinSchemes: ColorScheme[];
  statuses: TabStatus[];
}

/** Identifies one start of a tab; messages of an older generation are ignored. */
export interface PtyRef {
  tabId: string;
  generation: number;
}

export interface BusyTab {
  tabId: string;
  processes: string[];
}

export interface PtyExit extends PtyRef {
  code: number;
}

/** What a start runs: the shell alone, the command of a profile, or Claude. */
export type StartKind = "plain" | "command" | "claude";

export interface SavedHistory {
  text: string;
  /** When the session it comes from ended, Unix ms. */
  savedAt: number;
}

export interface CloseRequested {
  /** The number of this question, named by its answer: an older one does nothing. */
  round: number;
  busy: BusyTab[];
  /** The terminal tabs whose session runs as a background session. */
  behind?: BackgroundListed[];
}

export type Unlisten = () => void;

export type PathKind = "dir" | "file" | null;

export interface CopyFailure {
  path: string;
  message: string;
}

/** What copying files into a folder of a tree would meet; nothing has been written. */
export interface CopyCheck {
  /** Files there that one of the copied files has the name of. */
  conflicts: string[];
  /** Folders there that would be merged into. */
  merged: string[];
  refused: CopyFailure[];
  links: string[];
  cancelled: boolean;
}

export interface CopyReport {
  sources: {
    from: string;
    to: string;
    files: number;
    replaced: string[];
    skipped: string[];
    links: string[];
    failed: CopyFailure[];
  }[];
  cancelled: boolean;
}

export type OnConflict = "replace" | "skip";

/** Files dragged over the window from outside; positions in physical pixels of the web view. */
export type FileDrag =
  | { type: "enter"; paths: string[]; x: number; y: number }
  | { type: "over"; x: number; y: number }
  | { type: "drop"; paths: string[]; x: number; y: number }
  | { type: "leave" };

export interface UnderPointer {
  /** Null is the main window. */
  window: string | null;
  x: number;
  y: number;
}

export interface Minimised {
  /** Null is the main window. */
  window: string | null;
  minimised: boolean;
}

export interface Backend {
  appBootstrap(): Promise<Bootstrap>;
  pickFolder(): Promise<string | null>;
  pickFile(): Promise<string | null>;
  /** For a Claude profile, saved or not; writes nothing. */
  profilePreview(profile: Profile): Promise<ProfilePreview>;
  /** Of the program a profile names; empty for `claude`. */
  claudeCapabilities(executable: string, path: string | null): Promise<ClaudeCapabilities>;
  /** The saved profiles with these IDs; resolves with the file written, or null when cancelled. */
  profilesExport(ids: string[], withVariables: boolean): Promise<string | null>;
  /** Null when cancelled. Saving is a `settingsSave`. */
  profilesImportRead(): Promise<ProfilesImport | null>;
  /** A new project goes to the end of the group; a listed folder is only activated. */
  projectAdd(path: string, groupId?: string): Promise<Snapshot>;
  /** For what was dropped on the window; null where nothing is. */
  pathKinds(paths: string[]): Promise<PathKind[]>;
  /** Only of what is on this machine, so it can be asked while the files are still dragged. */
  pathKindsLocal(paths: string[]): Promise<PathKind[]>;
  /**
   * Drags files of the open projects or tabs out of the window, as copies. Resolves when the
   * drag is over: true when something took them.
   */
  dragOut(paths: string[], window: string | null): Promise<boolean>;
  /** `dir` is a folder of an open project. */
  copyCheck(dir: string, sources: string[]): Promise<CopyCheck>;
  /** `conflicts` are those of the check that `onConflict` is the answer about. */
  copyInto(dir: string, sources: string[], onConflict: OnConflict, conflicts: string[]): Promise<CopyReport>;
  /** The files written so far by the copy that runs. */
  copyProgress(): Promise<number>;
  copyCancel(): Promise<void>;
  projectRename(id: string, name: string): Promise<Snapshot>;
  projectRemove(id: string): Promise<Snapshot>;
  projectActivate(id: string): Promise<Snapshot>;
  /** As `tabMove`, among the projects and their groups. */
  projectMove(id: string, groupId: string | null, beforeProjectId: string | null): Promise<Snapshot>;
  projectGroupCreate(name: string, color: string | null, projectIds: string[]): Promise<Snapshot>;
  projectGroupUpdate(id: string, patch: GroupPatch): Promise<Snapshot>;
  /** The projects stay where they are, in no group. */
  projectGroupDelete(id: string): Promise<Snapshot>;
  /** As `groupMove`: before a project, or before its group; null is the end. */
  projectGroupMove(id: string, beforeProjectId: string | null): Promise<Snapshot>;
  /** At the end of the group, or of the project. */
  /** `cwd` is an existing folder, instead of the one of the project. */
  tabCreate(
    projectId: string,
    profileId: string | null,
    groupId: string | null,
    cwd?: string,
    at?: OpenAt,
  ): Promise<Snapshot>;
  tabClose(id: string): Promise<Snapshot>;
  /** A tab that is not on screen takes the pane of the active one. */
  tabActivate(id: string): Promise<Snapshot>;
  /** `tab` takes half of the pane of `target`; when they are the same, a hidden tab takes the rest. */
  paneSplit(target: string, side: Side, tab: string): Promise<Snapshot>;
  /** `tab` is shown in the pane of `target`; two tabs on screen change places. */
  panePlace(target: string, tab: string): Promise<Snapshot>;
  /** The tab stays open. */
  paneClose(tab: string): Promise<Snapshot>;
  /** `path`: child indexes from the root of the tree to the split. */
  panesResize(area: AreaId, path: number[], sizes: number[]): Promise<Snapshot>;
  /** It becomes active there. Null: a new window beside the one the tab is in. */
  tabToWindow(id: string, target: WindowTarget | null): Promise<Snapshot>;
  /**
   * Which of our windows is under the pointer; null when none is. `x` and `y` are physical pixels
   * of what the window `from` shows (null: the main one), and so is the answer, of its window.
   */
  windowAt(from: string | null, x: number, y: number): Promise<UnderPointer | null>;
  /**
   * The tab was let go at that point, over nothing of ours: a new window there, `size` in logical
   * pixels or the usual one. A window that holds nothing else moves there instead.
   */
  tabDropOutside(
    id: string,
    from: string | null,
    x: number,
    y: number,
    size: [number, number] | null,
  ): Promise<Snapshot>;
  /** Active in its project again; the active project does not change. */
  tabToMain(id: string): Promise<Snapshot>;
  /** In the bar of its window only; null is the end. */
  windowTabMove(id: string, beforeTabId: string | null): Promise<Snapshot>;
  /** The tabs go back to the main window. */
  windowClose(id: string): Promise<Snapshot>;
  /** Shows a window that was just opened; resolves with its inner size in physical pixels. */
  windowReady(id: string, focus: boolean): Promise<[number, number]>;
  /** Once nothing of the page is in it any more. */
  windowDestroy(id: string): Promise<void>;
  /** Brings a window to the front; null is the main one. */
  windowFocus(id: string | null): Promise<void>;
  windowTitle(id: string, title: string): Promise<void>;
  tabRename(id: string, title: string | null): Promise<Snapshot>;
  /** null: not seen. */
  tabSeen(id: string, seen: Seen | null): Promise<Snapshot>;
  /** Into the group (or none), just before that tab; null is the end of the group, or of the project. */
  tabMove(id: string, groupId: string | null, beforeTabId: string | null): Promise<Snapshot>;
  tabsClose(ids: string[]): Promise<Snapshot>;
  /** The tabs move together to where the first of them is. */
  groupCreate(projectId: string, name: string, color: string | null, tabIds: string[]): Promise<Snapshot>;
  groupUpdate(id: string, patch: GroupPatch): Promise<Snapshot>;
  /** The tabs stay, in no group. */
  groupDelete(id: string): Promise<Snapshot>;
  /** Closes the tabs of the group and removes it. */
  /** `tabIds` are the members the user was told of; with others now, it fails with `GROUP_CHANGED`. */
  groupClose(id: string, tabIds: string[]): Promise<Snapshot>;
  /** Before that tab, or before its group; null is the end. */
  groupMove(id: string, beforeTabId: string | null): Promise<Snapshot>;
  /** Null when Windows Terminal has no settings that can be read. Applying is a `settingsSave`. */
  appearanceImportPreview(): Promise<AppearanceImport | null>;
  panelsSet(panels: Panels): Promise<Snapshot>;
  /** How many sessions wait, for the title and the taskbar icon; `asking`: one needs an answer. */
  windowBadge(waiting: number, asking: boolean): Promise<void>;
  ptyStart(pty: PtyRef, cols: number, rows: number, onData: (chunk: Uint8Array) => void): Promise<StartKind>;
  /** Null when the tab has none, or saving is off. */
  historyLoad(tabId: string): Promise<SavedHistory | null>;
  historySave(tabId: string, text: string): Promise<void>;
  historyClear(): Promise<void>;
  /** The answer to `onHistoryFlush`, once everything is saved. */
  historyFlushed(): Promise<void>;
  /** Resolves once the state is on disk; rejects when saving is off or the write fails. */
  statePersist(): Promise<void>;
  /** The application is about to exit and waits, shortly, for the histories. */
  onHistoryFlush(handler: () => void): Promise<Unlisten>;
  ptyWrite(pty: PtyRef, data: Uint8Array): Promise<void>;
  ptyResize(pty: PtyRef, cols: number, rows: number): Promise<void>;
  ptyAck(pty: PtyRef, bytes: number): Promise<void>;
  /** `poll`: the regular look, which may repeat the last answer while the processes are the same. */
  ptyBusy(tabIds: string[], poll?: boolean): Promise<BusyTab[]>;
  openUrl(url: string): Promise<void>;
  /** The tabs out of `tabIds` whose session runs as a background session now. */
  backgroundSessions(tabIds: string[]): Promise<BackgroundListed[]>;
  /** `claude stop` for those sessions; resolves with the ones that did not stop. */
  backgroundStop(tabIds: string[]): Promise<NotStopped[]>;
  /** The next start of the tab runs `claude attach`, or resumes when the session has ended. */
  backgroundAttach(tabId: string): Promise<void>;
  aboutInfo(): Promise<AboutInfo>;
  aboutClaude(): Promise<DetectedClaude>;
  /** The state folder, in Explorer. */
  openDataFolder(): Promise<void>;
  /** The only request DogEar makes over the network; made when the user asks. */
  updateCheck(): Promise<UpdateAnswer>;
  closeAck(round: number): Promise<void>;
  closeConfirm(round: number): Promise<void>;
  closeCancel(round: number): Promise<void>;
  /** Resolves with the settings as saved; rejects with why they were not. */
  settingsSave(settings: Settings): Promise<Settings>;
  shellsAvailable(): Promise<string[]>;
  shellsFound(): Promise<FoundShell[]>;
  hookStatus(): Promise<HookStatus>;
  hookPreview(action: HookAction): Promise<HookPreview>;
  hookApply(action: HookAction, fingerprint: string): Promise<HookApplied>;
  /** Newest first. */
  sessionsList(projectId: string): Promise<PastSession[]>;
  sessionOpen(projectId: string, profileId: string, sessionId: string): Promise<Snapshot>;
  sessionsDeletePlan(ids: string[]): Promise<DeletePlan[]>;
  /** Moves them to the Recycle Bin; an error is of one session. */
  sessionsDelete(ids: string[]): Promise<DeleteResult[]>;
  /** Explorer with the transcript selected. */
  sessionReveal(id: string): Promise<void>;
  /** The most recently changed first. Ids only grow; an older search ends with a newer one. */
  sessionsSearch(id: number, request: SearchRequest, onMessage: (message: SearchMessage) => void): Promise<void>;
  sessionsSearchCancel(id: number): Promise<void>;
  /**
   * The page has drawn its first state; the window may be shown. True when it takes another size
   * as it is shown, being maximised.
   */
  appReady(): Promise<boolean>;
  onPtyExit(handler: (exit: PtyExit) => void): Promise<Unlisten>;
  onCloseRequested(handler: (request: CloseRequested) => void): Promise<Unlisten>;
  /** A snapshot no command asked for, such as the result of a folder check. */
  onSnapshot(handler: (snapshot: Snapshot) => void): Promise<Unlisten>;
  onNotice(handler: (notice: Notice) => void): Promise<Unlisten>;
  onNoticeCleared(handler: (cleared: NoticeCleared) => void): Promise<Unlisten>;
  /** The settings file was loaded again, after it had been changed outside. */
  onSettings(handler: (settings: Settings) => void): Promise<Unlisten>;
  /** One for each change. */
  onTabStatus(handler: (status: TabStatus) => void): Promise<Unlisten>;
  onTabBackground(handler: (event: TabBackground) => void): Promise<Unlisten>;
  onMinimised(handler: (change: Minimised) => void): Promise<Unlisten>;
  /** Of the window with that id; the main one without. */
  onFileDrag(handler: (drag: FileDrag) => void, window?: string): Promise<Unlisten>;

  // File tabs. The files themselves are in `files/contract.ts`.
  /** `tabId` is the new tab's. A path open in any project makes that tab and project active instead. */
  fileTabOpen(
    projectId: string,
    path: string,
    groupId: string | null,
    tabId: string,
    at?: OpenAt,
  ): Promise<Snapshot>;
  /** Sends no snapshot. */
  fileTabView(tabId: string, line: number, column: number, topLine: number): Promise<void>;
  /** For the tabs, in all projects, whose path is `from` or under it. */
  fileTabsRenamed(from: string, to: string): Promise<Snapshot>;
}

type Dropped = { paths: string[]; position: { x: number; y: number } };

function onDrag(payload: Dropped, type: "enter" | "over" | "drop"): FileDrag {
  const { x, y } = payload.position;
  return type === "over" ? { type, x, y } : { type, paths: payload.paths, x, y };
}

/**
 * The file drags of a secondary window. Listened to by its label: asking for its web view as an
 * object would take a permission the page does not have.
 */
async function dragsOf(window: string, handler: (drag: FileDrag) => void): Promise<UnlistenFn> {
  const target = { kind: "Webview", label: `window-${window}` } as const;
  const on = (event: TauriEvent, type: "enter" | "over" | "drop") =>
    listen<Dropped>(event, ({ payload }) => handler(onDrag(payload, type)), { target });
  const stops = await Promise.all([
    on(TauriEvent.DRAG_ENTER, "enter"),
    on(TauriEvent.DRAG_OVER, "over"),
    on(TauriEvent.DRAG_DROP, "drop"),
    listen(TauriEvent.DRAG_LEAVE, () => handler({ type: "leave" }), { target }),
  ]);
  return () => stops.forEach((stop) => stop());
}

function subscribe<T>(event: string, handler: (payload: T) => void): Promise<UnlistenFn> {
  return listen<T>(event, (e) => handler(e.payload));
}

export const tauriBackend: Backend = {
  appBootstrap: () => invoke("app_bootstrap"),
  pickFolder: () => invoke("pick_folder"),
  pathKinds: (paths) => invoke("path_kinds", { paths }),
  pathKindsLocal: (paths) => invoke("path_kinds_local", { paths }),
  dragOut: (paths, window) => invoke("drag_out", { paths, from: window }),
  copyCheck: (dir, sources) => invoke("copy_check", { dir, sources }),
  copyInto: (dir, sources, onConflict, conflicts) =>
    invoke("copy_into", { dir, sources, onConflict, conflicts }),
  copyProgress: () => invoke("copy_progress"),
  copyCancel: () => invoke("copy_cancel"),
  pickFile: () => invoke("pick_file"),
  profilePreview: (profile) => invoke("profile_preview", { profile }),
  claudeCapabilities: (executable, path) => invoke("claude_capabilities", { executable, path }),
  profilesExport: (ids, withVariables) => invoke("profiles_export", { ids, withVariables }),
  profilesImportRead: () => invoke("profiles_import_read"),
  projectAdd: (path, groupId) => invoke("project_add", { path, groupId }),
  projectRename: (id, name) => invoke("project_rename", { id, name }),
  projectRemove: (id) => invoke("project_remove", { id }),
  projectActivate: (id) => invoke("project_activate", { id }),
  projectMove: (id, groupId, beforeProjectId) => invoke("project_move", { id, groupId, beforeProjectId }),
  projectGroupCreate: (name, color, projectIds) =>
    invoke("project_group_create", { name, color, projectIds }),
  projectGroupUpdate: (id, patch) => invoke("project_group_update", { id, patch }),
  projectGroupDelete: (id) => invoke("project_group_delete", { id }),
  projectGroupMove: (id, beforeProjectId) => invoke("project_group_move", { id, beforeProjectId }),
  tabCreate: (projectId, profileId, groupId, cwd, at) =>
    invoke("tab_create", { projectId, profileId, groupId, cwd, at }),
  tabClose: (id) => invoke("tab_close", { id }),
  tabActivate: (id) => invoke("tab_activate", { id }),
  paneSplit: (target, side, tab) => invoke("pane_split", { target, side, tab }),
  panePlace: (target, tab) => invoke("pane_place", { target, tab }),
  paneClose: (tab) => invoke("pane_close", { tab }),
  panesResize: (area, path, sizes) => invoke("panes_resize", { area, path, sizes }),
  tabToWindow: (id, target) => invoke("tab_to_window", { id, target }),
  windowAt: (from, x, y) => invoke("window_at", { from, x, y }),
  tabDropOutside: (id, from, x, y, size) => invoke("tab_drop_outside", { id, from, x, y, size }),
  tabToMain: (id) => invoke("tab_to_main", { id }),
  windowTabMove: (id, beforeTabId) => invoke("window_tab_move", { id, beforeTabId }),
  windowClose: (id) => invoke("window_close", { id }),
  windowReady: (id, focus) => invoke("window_ready", { id, focus }),
  windowDestroy: (id) => invoke("window_destroy", { id }),
  windowFocus: (id) => invoke("window_focus", { id }),
  windowTitle: (id, title) => invoke("window_title", { id, title }),
  tabRename: (id, title) => invoke("tab_rename", { id, title }),
  tabSeen: (id, seen) => invoke("tab_seen", { id, seen }),
  tabMove: (id, groupId, beforeTabId) => invoke("tab_move", { id, groupId, beforeTabId }),
  tabsClose: (ids) => invoke("tabs_close", { ids }),
  groupCreate: (projectId, name, color, tabIds) =>
    invoke("group_create", { projectId, name, color, tabIds }),
  groupUpdate: (id, patch) => invoke("group_update", { id, patch }),
  groupDelete: (id) => invoke("group_delete", { id }),
  groupClose: (id, tabIds) => invoke("group_close", { id, tabIds }),
  groupMove: (id, beforeTabId) => invoke("group_move", { id, beforeTabId }),
  appearanceImportPreview: () => invoke("appearance_import_preview"),
  panelsSet: (panels) => invoke("panels_set", { panels }),
  windowBadge: (waiting, asking) => invoke("window_badge", { waiting, asking }),
  ptyStart: ({ tabId, generation }, cols, rows, onData) => {
    const channel = new Channel<ArrayBuffer>();
    channel.onmessage = (buffer) => onData(new Uint8Array(buffer));
    return invoke("pty_start", { tabId, generation, cols, rows, onData: channel });
  },
  // The bytes are the raw request body, so the identifiers travel as headers.
  ptyWrite: ({ tabId, generation }, data) =>
    invoke("pty_write", data, { headers: { "x-tab": tabId, "x-generation": String(generation) } }),
  ptyResize: ({ tabId, generation }, cols, rows) =>
    invoke("pty_resize", { tabId, generation, cols, rows }),
  ptyAck: ({ tabId, generation }, bytes) => invoke("pty_ack", { tabId, generation, bytes }),
  ptyBusy: (tabIds, poll) => invoke("pty_busy", { tabIds, poll }),
  openUrl: (url) => invoke("open_url", { url }),
  backgroundSessions: (tabIds) => invoke("background_sessions", { tabIds }),
  backgroundStop: (tabIds) => invoke("background_stop", { tabIds }),
  backgroundAttach: (tabId) => invoke("background_attach", { tabId }),
  aboutInfo: () => invoke("about_info"),
  aboutClaude: () => invoke("about_claude"),
  openDataFolder: () => invoke("data_folder_open"),
  updateCheck: () => invoke("update_check"),
  closeAck: (round) => invoke("close_ack", { round }),
  closeConfirm: (round) => invoke("close_confirm", { round }),
  closeCancel: (round) => invoke("close_cancel", { round }),
  settingsSave: (settings) => invoke("settings_save", { settings }),
  shellsAvailable: () => invoke("shells_available"),
  shellsFound: () => invoke("shells_found"),
  hookStatus: () => invoke("hook_status"),
  hookPreview: (action) => invoke("hook_preview", { action }),
  hookApply: (action, fingerprint) => invoke("hook_apply", { action, fingerprint }),
  sessionsList: (projectId) => invoke("sessions_list", { projectId }),
  sessionOpen: (projectId, profileId, sessionId) =>
    invoke("session_open", { projectId, profileId, sessionId }),
  sessionsDeletePlan: (ids) => invoke("sessions_delete_plan", { ids }),
  sessionsDelete: (ids) => invoke("sessions_delete", { ids }),
  sessionReveal: (id) => invoke("session_reveal", { id }),
  sessionsSearch: (id, request, onMessage) => {
    const messages = new Channel<SearchMessage>();
    messages.onmessage = onMessage;
    return invoke("sessions_search", { id, ...request, messages });
  },
  sessionsSearchCancel: (id) => invoke("sessions_search_cancel", { id }),
  historyLoad: (tabId) => invoke("history_load", { tabId }),
  // As the raw body: the text is long and full of escape characters.
  historySave: (tabId, text) =>
    invoke("history_save", new TextEncoder().encode(text), { headers: { "x-tab": tabId } }),
  historyClear: () => invoke("history_clear"),
  historyFlushed: () => invoke("history_flushed"),
  statePersist: () => invoke("state_persist"),
  onHistoryFlush: (handler) => subscribe("history-flush", handler),
  appReady: () => invoke("app_ready"),
  onPtyExit: (handler) => subscribe("pty-exit", handler),
  onCloseRequested: (handler) => subscribe("close-requested", handler),
  onSnapshot: (handler) => subscribe("snapshot", handler),
  onNotice: (handler) => subscribe("notice", handler),
  onNoticeCleared: (handler) => subscribe("notice-cleared", handler),
  onSettings: (handler) => subscribe("settings", handler),
  onTabStatus: (handler) => subscribe("tab-status", handler),
  onTabBackground: (handler) => subscribe("tab-background", handler),
  onMinimised: (handler) => subscribe("minimised", handler),
  onFileDrag: (handler, window) =>
    window
      ? dragsOf(window, handler)
      : getCurrentWebview().onDragDropEvent(({ payload }) => {
          if (payload.type === "leave") return handler({ type: "leave" });
          handler(onDrag(payload as Dropped, payload.type));
        }),

  fileTabOpen: (projectId, path, groupId, tabId, at) =>
    invoke("file_tab_open", { projectId, path, groupId, tabId, at }),
  fileTabView: (tabId, line, column, topLine) => invoke("file_tab_view", { tabId, line, column, topLine }),
  fileTabsRenamed: (from, to) => invoke("file_tabs_renamed", { from, to }),
};

// Everything the interface does, without any component: the snapshot, what runs in each tab, dialogs.
import { tick } from "svelte";
import { GROUP_CHANGED } from "../contract";
import { derived, get, writable } from "svelte/store";
import { CHANGELOG_URL } from "../about";
import type {
  AppearanceImport,
  Backend,
  Background,
  BackgroundListed,
  TabBackground,
  BusyTab,
  ClaudeCapabilities,
  CloseRequested,
  DeletePlan,
  ColorScheme,
  FileDrag,
  FileTab,
  Notice as BackendNotice,
  NoticeCleared,
  Profile,
  ProfilePreview,
  ProfilesImport,
  PtyExit,
  Seen,
  Settings,
  Snapshot,
  Tab,
  TabStatus,
} from "../contract";
import type { FilesBackend, ResolvedPath } from "../files/contract";
import { isInside, nameOf, pathKey } from "../files/paths";
import { createFileTree, type FileTreeStore } from "../files/tree";
import { createWorkspace, type Workspace } from "../files/workspace";
import {
  behindItems,
  questionAfter,
  withoutClients,
  worthAQuestion,
  type BackgroundQuestion,
  type Behind,
} from "./background";
import { TerminalManager } from "../terminal/manager";
import { readClipboard } from "../terminal/clipboard";
import type { FileTarget } from "../terminal/filePaths";
import type { Shortcut } from "../terminal/keys";
import { offerFor, startsWsl, terminalPaths, type DragSource, type DropOffer, type ZoneKind } from "./fileDrop";
import type { CopyCheck, CopyFailure, CopyReport, OnConflict, PathKind } from "../contract";
import { decidePaste, IMAGE_PASTE, preview, sanitizePaste, trimPaste } from "../terminal/paste";
import type { Size, TerminalView, ViewEvents } from "../terminal/view";
import { FontZoom, type Zoom } from "../terminal/zoom";
import { nextColor, nextGroupName, stepGroupMove, stepTabMove, visibleTabs, type Move } from "./groups";
import { HookPanel } from "./hookPanel";
import { describeNotice, PERSISTENT_NOTICES, whyNotStopped } from "./notices";
import { HISTORY_SAVE_MS } from "../terminal/session";
import { PastSessions } from "./pastSessions";
import { ChordWatch } from "./quickOpenKey";
import type { TabRuntime } from "./runtime";
import { hasSecrets, SHELL_ID } from "./profileForm";
import {
  idleFor,
  idleLonger,
  isWaiting,
  kindOf,
  type SessionsFilter,
  runsACommand,
  sessionRows,
  sortRows,
  stillQualifies,
  type SessionRow,
} from "./sessions";
import { SettingsForms } from "./settingsForms";
import { activeProject, activeTab, isNewer, profileOf, tabTitles } from "./snapshot";
import { clock } from "./clock";
import { Look } from "./seen";
import { conditions, countsOf, idleText, isDue } from "./status";

export const SIDEBAR_MIN = 160;
export const SIDEBAR_MAX = 720;
export const FILES_MIN = 100;
export const FILES_MAX = 1200;
/** How many files of a project the Ctrl+P box offers as recent. */
const RECENT = 20;
const PANELS_DEBOUNCE_MS = 300;
/** A drag's own events may arrive this long after the backend said it was over. */
const OWN_DRAG_MS = 1000;
/** A copy shorter than this shows nothing. */
const COPY_SHOWN_AFTER_MS = 500;
const COPY_POLL_MS = 300;
/** How many names a note about a copy lists. */
const NAMED = 5;
const dragKeys = (paths: string[]) => paths.map(pathKey).join("\n");
/** A folder is listed after this long even if the watch, on a share that is away, has not answered. */
const WATCH_WAIT_MS = 1000;
/** A maximised window has its size within this after it is shown, once no change follows for a moment. */
const SIZE_WAIT_MS = 1500;
const SIZE_QUIET_MS = 100;
/** A draft that takes longer than this to write counts as one that cannot be. */
const DRAFT_WAIT_MS = 5000;
/** How often the shell tabs are asked what runs in them. */
export const BUSY_POLL_MS = 3000;

export interface BusyItem {
  label: string;
  processes: string[];
}

/** A session as the dialog that closes several lists it. */
export interface ListedSession extends SessionRow {
  /** How long it has waited for the next message, as said; null when that is not what it does. */
  idle: string | null;
  /** What closing it would stop besides a Claude at rest. */
  processes: string[];
}

export type Dialog =
  /** `files` are the ones with unsaved text; then there is a way to close without saving. */
  | { type: "closeTab" | "removeProject"; items: BusyItem[]; behind?: Behind; files?: string[]; gone?: string[] }
  /**
   * `keep`: the state is not saved, or could not be, so a text left unsaved may not come back;
   * "lost": its draft cannot be written, so it will not.
   */
  | { type: "closeApp"; items: BusyItem[]; behind?: Behind; files?: string[]; keep?: "off" | "failed" | "lost" }
  /** `changed`: asked again, since the group is not the one asked about. `mixed`: it holds files. */
  | {
      type: "closeGroup";
      name: string;
      tabs: number;
      items: BusyItem[];
      behind?: Behind;
      files?: string[];
      /** Deleted files whose text is only in their tab. */
      gone?: string[];
      mixed?: boolean;
      changed?: boolean;
    }
  /** `claude stop` runs for these many sessions; nothing is closed until it has. */
  | { type: "stopping"; count: number }
  /** `hours` when they were picked by their idle time rather than by hand. */
  | { type: "closeSessions"; hours: number | null; items: ListedSession[]; behind?: Behind }
  | { type: "paste"; lines: number; shown: string; hidden: number }
  /** Folders dropped on the list of projects. */
  | { type: "addProjects"; paths: string[] }
  /** Names that are taken where files are copied into a tree. */
  | {
      type: "copyInto";
      name: string;
      conflicts: string[];
      merged: string[];
      refused: CopyFailure[];
      /** Those of `conflicts` with unsaved text in a tab. */
      dirty: string[];
    }
  | { type: "deleteProfile"; name: string; tabs: number; isDefault: boolean }
  | { type: "deleteSessions"; plans: DeletePlan[] }
  | { type: "exportProfiles"; names: string[] }
  | { type: "importProfiles"; profiles: Profile[]; notes: string[] }
  /** A file or folder of the tree; `unsaved` counts the open files with unsaved text in it. */
  | { type: "deletePath"; path: string; kind: "dir" | "file"; unsaved: number };

/** The dialogs that can list unsaved files. */
type DialogOfTabs = Extract<Dialog, { type: "closeTab" | "removeProject" | "closeApp" | "closeGroup" }>;

/** A dialog that is shown or waits for its turn. */
interface Question {
  dialog: Dialog;
  /** `alternative` is the second way to accept, where the dialog has one. */
  confirm(alternative: boolean): void | Promise<void>;
  /** "Don't save", or "Close and keep for next time". */
  discard?(): void | Promise<void>;
  cancel?(): void;
  /** False once what it asks about is gone. */
  relevant(snapshot: Snapshot): boolean;
}

const hasTab = (snapshot: Snapshot, id: string) =>
  snapshot.projects.some((p) => p.tabs.some((t) => t.id === id));

export interface Notice {
  id: number;
  message: string;
  /** Technical text from the backend, shown under the message. */
  detail: string;
  code?: string;
  tabId?: string;
  /** The notice has a button that opens Settings. */
  offersSettings?: boolean;
  /** A button that opens a page in the browser. */
  link?: { label: string; url: string };
  /** Cannot be dismissed: the condition lasts as long as the application runs. */
  persistent: boolean;
}

export interface AppState {
  snapshot: Snapshot | null;
  settings: Settings | null;
  /** The built-in colour schemes, `DogEar` first. */
  schemes: ColorScheme[];
  runtime: Record<string, TabRuntime>;
  sidebarWidth: number;
  /** The file tree section of the sidebar; only the height is kept between runs. */
  filesOpen: boolean;
  filesHeight: number;
  /** The Ctrl+P box, while it is open. */
  quickOpen: { root: string; recent: string[] } | null;
  dialog: Dialog | null;
  /** A copy into a tree that has lasted long enough to be shown. */
  copying: { name: string; files: number } | null;
  notices: Notice[];
  settingsOpen: boolean;
  /** The section Settings opens at; null: the top. */
  settingsAt: "about" | null;
  /** The Sessions view lies over the terminals. */
  sessionsOpen: boolean;
  /** Which of them the view lists. */
  sessionsFilter: SessionsFilter;
  /** What it could not do of what was asked. */
  sessionsNote: string;
  /** Of the Claude tabs that the backend has said something about. */
  statuses: Record<string, TabStatus>;
  /** Of the tabs whose session runs as a background session. */
  behind: Record<string, Background>;
  /** What tabs ask about such a session, which they did not resume. */
  asked: Record<string, BackgroundQuestion>;
  /** Of the running shell tabs: the processes in each, as last asked. */
  busy: Record<string, string[]>;
  /** The projects unfolded in the tree; only the page knows. */
  openProjects: Record<string, boolean>;
  /** The window has the focus. */
  focused: boolean;
  /** Marked since the page loaded; null: marked unread. */
  seen: Record<string, Seen | null>;
  /** As shown, zoom included; for the editor. */
  fontSize: number;
}

export interface Environment {
  settings: Settings;
  windowsBuild: number;
  schemes: ColorScheme[];
  /** Whether the tab was opened with a Claude profile. */
  claudeTab(): boolean;
  openUrl(url: string): void;
  copy(text: string): void;
  /** Into the terminal of the tab, like a paste event. */
  pasteClipboard(): void;
  zoom(zoom: Zoom): void;
  /** What exists of the paths a program printed, relative ones from the folder of the tab. */
  resolvePaths(candidates: string[]): Promise<(ResolvedPath | null)[]>;
  openPath(target: FileTarget): void;
}

export type AppViewFactory = (
  tabId: string,
  events: ViewEvents,
  size: Size,
  env: Environment,
) => TerminalView;

export class AppController {
  readonly state = writable<AppState>({
    snapshot: null,
    settings: null,
    schemes: [],
    runtime: {},
    sidebarWidth: 240,
    filesOpen: true,
    filesHeight: 220,
    quickOpen: null,
    dialog: null,
    copying: null,
    notices: [],
    settingsOpen: false,
    settingsAt: null,
    sessionsOpen: false,
    sessionsFilter: "all",
    sessionsNote: "",
    statuses: {},
    behind: {},
    asked: {},
    busy: {},
    openProjects: {},
    focused: false,
    seen: {},
    fontSize: 14,
  });
  private planningDelete = false;
  readonly past = new PastSessions((projectId) => this.backend.sessionsList(projectId));
  readonly settingsForms = new SettingsForms(
    () => this.current.settings!,
    (next) => this.saveSettings(next),
  );
  /** The settings in the state are the saved ones; only the terminals see the zoom. */
  private readonly fontZoom = new FontZoom();
  /** Exists once the backend has answered. */
  terminals: TerminalManager | null = null;
  /** The open files, by tab id. */
  readonly workspace: Workspace;
  /** The files of the active project. */
  readonly tree: FileTreeStore;
  /** Set by whoever shows the editor. */
  editorFocus: (() => void) | null = null;
  readonly chords = new ChordWatch();
  /** By project, the files last shown, the latest first. */
  private recent = new Map<string, string[]>();
  /** The file tab on screen, as the tree and `recent` last heard of it. */
  private shownFile = "";
  /** The folder the tree and the watcher are on. */
  private root: string | null = null;
  /** File tabs the workspace has. */
  private files = new Set<string>();
  /** Drafts of restored tabs still being asked for. */
  private reading = new Map<string, Promise<void>>();
  /** Being opened: the workspace has them before a snapshot does. */
  private opening = new Set<string>();
  /** Of those, the ones that turned out to be open already, with the tab that stays. */
  private merged = new Map<string, string>();
  /** The call to the watcher that has not been sent yet. */
  private watching: Promise<void> | null = null;
  private savingOff = false;

  /** Projects displayed at least once; only their tabs run. */
  private shown = new Set<string>();
  /** Seeded from the clock so that a reloaded page never reuses a generation. */
  private generation = Math.floor(Date.now() / 1000);
  private noticeId = 0;
  /** A snapshot that arrived before there was anything to apply it to. */
  private early: Snapshot | null = null;
  /** The first one is on screen. */
  private questions: Question[] = [];
  private closing = new Set<string>();
  /** Keys of closes that are saving: asking again would act twice. */
  private saving = new Set<string>();
  /** Grows with every request to close the window. */
  private closeRound = 0;
  /** Hidden terminals wait until the window has its size. */
  private holdStarts = false;
  private onResized: (() => void) | null = null;
  private openingSession = false;
  private hooks?: HookPanel;
  private panelsTimer: ReturnType<typeof setTimeout> | undefined;
  private polling = false;
  /** What the window was last told. */
  private badge = "";
  private readonly look = new Look(() => this.patch({}));

  private readingImport = false;

  constructor(
    private backend: Backend,
    private createView: AppViewFactory,
    private filesBackend: FilesBackend,
  ) {
    this.workspace = createWorkspace(filesBackend);
    this.tree = createFileTree(filesBackend);
    this.tree.onShownChanged(() => this.watch());
    this.workspace.onPathsChanged(() => void this.watch());
    this.workspace.onViewChanged((tabId, view) => void this.saveView(tabId, view));
    this.workspace.onReplaced((tabId, kept) => void this.replaced(tabId, kept));
    this.workspace.onDraftTrouble((path) => this.draftTrouble(path));
  }

  private get current() {
    return get(this.state);
  }

  /** A change and what the user sees of it at once, so that no count shows it unseen first. */
  private patch(change: Partial<AppState>): void {
    let marked: [string, Seen] | undefined;
    this.state.update((s) => {
      const next = { ...s, ...change };
      marked = this.seenNow(next);
      return marked ? { ...next, seen: { ...next.seen, [marked[0]]: marked[1] } } : next;
    });
    if (marked) void this.command(this.backend.tabSeen(...marked));
  }

  /** The tab in front of the user, when what it waits with has just been seen. */
  private seenNow(state: AppState): [string, Seen] | undefined {
    const covered = !state.focused || state.sessionsOpen || state.settingsOpen;
    const tab = covered ? undefined : activeTab(activeProject(state.snapshot));
    this.look.at(tab?.id ?? null);
    if (!tab || !state.settings) return undefined;
    const now = Date.now();
    const { indicator, since, seen } = conditions([tab], state.settings.profiles, state, now)[tab.id];
    const waits = ["attention", "waiting", "idle"].includes(indicator);
    if (!waits || seen || !this.look.sees(since)) return undefined;
    return [tab.id, { sessionId: tab.claudeSessionId, at: Math.max(now, since ?? 0) }];
  }

  setFocused(focused: boolean): void {
    if (focused !== this.current.focused) this.patch({ focused });
  }

  /** Counted again, and left so until the user has been away from the tab and is back. */
  async markUnread(tabId: string): Promise<void> {
    this.look.unread(tabId);
    this.patch({ seen: { ...this.current.seen, [tabId]: null } });
    await this.command(this.backend.tabSeen(tabId, null));
  }

  async boot(): Promise<void> {
    try {
      await this.backend.onPtyExit((exit) => this.onExit(exit));
      await this.backend.onCloseRequested((request) => this.onCloseRequested(request));
      await this.backend.onSnapshot((snapshot) => this.apply(snapshot));
      await this.backend.onNotice((notice) => this.onNotice(notice));
      await this.backend.onNoticeCleared((cleared) => {
        const { code, tabId } = cleared;
        // Only the backend's word: the page also takes the message back when it starts a tab.
        if (code === "resume_failed" && tabId) this.terminals?.get(tabId)?.resumeFailed(false);
        this.onNoticeCleared(cleared);
      });
      await this.backend.onSettings((settings) => this.onSettings(settings));
      await this.backend.onTabStatus((status) => this.applyStatus(status));
      await this.backend.onTabBackground((event) => this.onBackground(event));
      // For the styles: what moves stands still.
      await this.backend.onMinimised((minimised) => document.documentElement.toggleAttribute("data-minimised", minimised));
      await this.backend.onHistoryFlush(() => void this.flushHistory());
      await this.workspace.start();
      const { snapshot, settings, windowsBuild, notices, statuses, builtinSchemes } =
        await this.backend.appBootstrap();
      const current = () => this.current.settings!;
      const shown = () => this.fontZoom.over(current());
      const environment = (tabId: string): Environment => ({
        // Read at every use: settings can be saved while the page is open.
        get settings() {
          return shown();
        },
        windowsBuild,
        schemes: builtinSchemes,
        claudeTab: () => this.isClaudeTab(tabId),
        openUrl: (url) => void this.guard(this.backend.openUrl(url)),
        copy: (text) =>
          void navigator.clipboard.writeText(text).catch((e) => this.notify(`Could not copy: ${e}`)),
        pasteClipboard: () => void this.pasteClipboard(tabId),
        zoom: (zoom) => this.zoom(zoom),
        resolvePaths: (candidates) => this.resolvePaths(tabId, candidates),
        openPath: (target) => this.openPath(target),
      });
      this.terminals = new TerminalManager(
        this.backend,
        (tabId, events, size) => this.createView(tabId, events, size, environment(tabId)),
        {
          restart: (tabId) => void this.start(tabId),
          paste: (tabId, text, hasImage) => this.onPaste(tabId, text, hasImage),
          error: (message) => this.notify(message),
        },
        settings.webglLimit,
      );
      // An event that overtook the answer is the newer word.
      const known = Object.fromEntries(statuses.map((s) => [s.tabId, s]));
      this.patch({
        settings,
        fontSize: settings.fontSize,
        schemes: builtinSchemes,
        sidebarWidth: snapshot.panels.sidebarWidth,
        filesHeight: snapshot.panels.filesHeight,
        statuses: { ...known, ...this.current.statuses },
      });
      for (const notice of notices) this.onNotice(notice);
      // The first fit must see the final layout, or every launch resizes the shells.
      await tick();
      this.holdStarts = true;
      this.apply(snapshot);
      if (this.early) this.apply(this.early);
      this.early = null;
      // The clock too: a session becomes idle with nothing happening.
      // An object each time: a store does not repeat a number it has already given.
      derived([this.state, clock], ([, now]) => ({ now })).subscribe(({ now }) => this.showBadge(now));
      setInterval(() => void this.pollBusy(), BUSY_POLL_MS);
      setInterval(() => void this.saveHistory(), HISTORY_SAVE_MS);
    } catch (error) {
      this.notify(`Could not load: ${error}`);
    }
    // Listens from before the call: the size can change before the answer arrives.
    const sized = this.sized();
    void this.guard(this.backend.appReady()).then(async (coming) => {
      if (coming) await sized;
      this.holdStarts = false;
      this.startDue();
    });
  }

  /** The area of the terminals changed its size. */
  resized(): void {
    this.terminals?.refit();
    this.onResized?.();
  }

  /** Resolves once the size has changed and is quiet again, or after a while. */
  private sized(): Promise<void> {
    return new Promise((done) => {
      let quiet: ReturnType<typeof setTimeout> | undefined;
      const end = () => {
        clearTimeout(quiet);
        clearTimeout(limit);
        this.onResized = null;
        done();
      };
      const limit = setTimeout(end, SIZE_WAIT_MS);
      this.onResized = () => {
        clearTimeout(quiet);
        quiet = setTimeout(end, SIZE_QUIET_MS);
      };
    });
  }

  private draftTrouble(path: string | null): void {
    this.onNoticeCleared({ code: "draft_failed", tabId: undefined });
    if (path === null) return;
    this.addNotice({
      code: "draft_failed",
      message: `The unsaved text of ${nameOf(path)} could not be kept for next time. DogEar keeps trying; save the file to be safe.`,
      detail: "",
      persistent: false,
    });
  }

  private onNotice({ code, detail, tabId }: BackendNotice): void {
    if (code === "state_saving_disabled") this.savingOff = true;
    if (code === "resume_failed" && tabId) this.terminals?.get(tabId)?.resumeFailed(true);
    // The detail of this one is the tab that has the session.
    const about = code === "session_elsewhere" ? (this.nameTab(detail) ?? "another tab") : detail;
    // What is said again about a tab replaces what was said.
    if (tabId) this.onNoticeCleared({ code, tabId });
    this.addNotice({
      code,
      tabId,
      ...describeNotice(code, about, tabId ? this.nameTab(tabId) : undefined),
      offersSettings: code === "session_untracked" && detail === "no_args",
      link: code === "whats_new" ? { label: "Changelog", url: CHANGELOG_URL } : undefined,
      persistent: PERSISTENT_NOTICES.has(code),
    });
  }

  private async saveHistory(last = false): Promise<void> {
    if (this.current.settings?.saveTerminalHistory) await this.terminals?.saveHistory(last);
  }

  private async flushHistory(): Promise<void> {
    // Together: the time is short, and a slow draft must not cost the history.
    await Promise.all([this.saveHistory(true), this.workspace.flush(), this.saveViews()]);
    await this.backend.historyFlushed();
  }

  /** Resolves with why it failed, or null. */
  async clearHistory(): Promise<string | null> {
    try {
      const clear = () => this.backend.historyClear();
      await (this.terminals ? this.terminals.clearHistory(clear) : clear());
      return null;
    } catch (error) {
      return String(error);
    }
  }

  private onSettings(settings: Settings): void {
    if (settings.saveTerminalHistory && this.current.settings?.saveTerminalHistory === false) {
      this.terminals?.historyEnabled();
    }
    if (this.current.settings) this.fontZoom.follow(this.current.settings, settings);
    // What was said about the file holds no more; what holds now follows.
    const notices = this.current.notices.filter((n) => !n.code?.startsWith("settings_"));
    this.patch({ settings, notices, fontSize: this.fontZoom.over(settings).fontSize });
    this.settingsForms.rebase(settings);
    this.terminals?.configure(this.fontZoom.over(settings));
  }

  private onNoticeCleared({ code, tabId }: NoticeCleared): void {
    const notices = this.current.notices.filter((n) => n.code !== code || n.tabId !== tabId);
    this.patch({ notices });
  }

  private nameTab(tabId: string): string | undefined {
    const { snapshot, settings } = this.current;
    const project = snapshot?.projects.find((p) => p.tabs.some((t) => t.id === tabId));
    if (!project || !settings) return undefined;
    return `${project.name}, tab "${tabTitles(project, settings.profiles)[tabId]}"`;
  }

  notify(message: string): void {
    this.addNotice({ message, detail: "", persistent: false });
  }

  private addNotice(notice: Omit<Notice, "id">): void {
    const { notices } = this.current;
    // A dead PTY fails every keystroke the same way.
    const same = (n: Notice) =>
      n.message === notice.message && n.detail === notice.detail && n.tabId === notice.tabId;
    if (notices.some(same)) return;
    this.patch({ notices: [...notices, { ...notice, id: ++this.noticeId }] });
  }

  dismissNotice(id: number): void {
    this.patch({ notices: this.current.notices.filter((n) => n.id !== id) });
  }

  private async guard<T>(call: Promise<T>): Promise<T | undefined> {
    try {
      return await call;
    } catch (error) {
      this.notify(String(error));
      return undefined;
    }
  }

  private async command(call: Promise<Snapshot>): Promise<void> {
    const snapshot = await this.guard(call);
    if (snapshot) this.apply(snapshot);
  }

  apply(snapshot: Snapshot): void {
    if (!this.terminals) {
      if (isNewer(this.early, snapshot)) this.early = snapshot;
      return;
    }
    if (!isNewer(this.current.snapshot, snapshot)) return;
    const previous = this.current.snapshot;
    const active = snapshot.activeProjectId;
    if (active && previous?.activeProjectId !== active) this.setProjectOpen(active, true);
    this.syncFiles(snapshot, previous);
    this.patch({ snapshot });
    this.past.setProject(snapshot.activeProjectId);
    if (this.panelsTimer === undefined) {
      const { sidebarWidth, filesHeight } = snapshot.panels;
      this.patch({ sidebarWidth, filesHeight });
    }
    if (previous?.activeProjectId !== active) this.patch({ quickOpen: null });

    const tabs = new Set(snapshot.projects.flatMap((p) => p.tabs.map((t) => t.id)));
    const notices = this.current.notices.filter((n) => !n.tabId || tabs.has(n.tabId));
    if (notices.length !== this.current.notices.length) this.patch({ notices });
    const closed = previous?.projects.flatMap((p) => p.tabs).filter((t) => !tabs.has(t.id)) ?? [];
    for (const { id } of closed) {
      if (this.current.behind[id] || this.current.asked[id]) {
        this.onBackground({ tabId: id, background: null });
        this.setQuestion(id, undefined);
      }
    }
    if (closed.some((t) => this.current.statuses[t.id])) {
      const statuses = { ...this.current.statuses };
      for (const { id } of closed) delete statuses[id];
      this.patch({ statuses });
    }
    for (const id of this.terminals.ids()) {
      if (tabs.has(id)) continue;
      this.terminals.dispose(id);
      this.setRuntime(id, null);
    }

    for (const each of snapshot.projects) {
      if (!each.missing) continue;
      for (const { id } of each.tabs) {
        if (this.current.runtime[id]?.status === "failed") this.discard(id);
      }
    }

    this.dropStaleQuestions(snapshot);

    const project = activeProject(snapshot);
    if (project && !project.missing) this.shown.add(project.id);
    const tab = activeTab(project);
    const displayable = tab && !tab.file && (!project!.missing || this.terminals.get(tab.id));
    const before = this.terminals.visibleId;
    if (displayable) this.terminals.ensure(tab.id);
    // The visible terminal goes first: the hidden ones start with its size.
    this.terminals.show(displayable ? tab.id : null);
    const file = tab?.file ? tab.id : null;
    const switched = get(this.workspace.state).active !== file;
    if (switched) this.workspace.activate(file);
    if (before !== this.terminals.visibleId || (file && switched)) this.focusTerminal();
    const shownFile = tab?.file ? `${tab.id} ${tab.file.path}` : "";
    if (shownFile !== this.shownFile) {
      this.shownFile = shownFile;
      if (tab?.file) {
        this.tree.follow(tab.file.path);
        this.noteRecent(project!.id, tab.file.path);
      }
    }

    this.startDue();
  }

  /**
   * Starts the terminals of the projects shown so far that have none. While the size of the
   * window is yet to come, only the one on screen.
   */
  private startDue(): void {
    const { snapshot } = this.current;
    if (!snapshot || !this.terminals) return;
    const { visibleId } = this.terminals;
    const due = snapshot.projects
      .filter((p) => this.shown.has(p.id) && !p.missing)
      .flatMap((p) => p.tabs)
      .filter((t) => !t.file && !this.current.runtime[t.id] && (!this.holdStarts || t.id === visibleId));
    // With a file in front no terminal has been fitted to the window as it is now.
    if (due.length) this.terminals.measure(due[0].id);
    for (const { id } of due) void this.start(id);
  }

  applyStatus(status: TabStatus): void {
    this.patch({ statuses: { ...this.current.statuses, [status.tabId]: status } });
  }

  private onBackground(event: TabBackground): void {
    const { tabId, background } = event;
    const behind = { ...this.current.behind };
    if (background) behind[tabId] = background;
    else delete behind[tabId];
    this.patch({ behind });
    this.setQuestion(tabId, questionAfter(this.current.asked[tabId], event));
  }

  private setQuestion(tabId: string, question: BackgroundQuestion | undefined): void {
    const asked = { ...this.current.asked };
    if (question) asked[tabId] = question;
    else delete asked[tabId];
    this.patch({ asked });
  }

  /** The shell is replaced by what the answer starts: not while something runs in it. */
  private async shellFree(
    tabId: string,
    refusal = "Something is running in this tab. End it first, then answer the question.",
  ): Promise<boolean> {
    const busy = await this.guard(this.backend.ptyBusy([tabId]));
    if (busy && !busy.length) return true;
    if (busy) this.notify(refusal);
    return false;
  }

  private answering(tabId: string, answered: BackgroundQuestion["answered"]): void {
    const question = this.current.asked[tabId];
    if (question) this.setQuestion(tabId, { ...question, answered });
  }

  /** The tab's question, unless a choice of it is under way already. */
  private unanswered(tabId: string): BackgroundQuestion | undefined {
    const question = this.current.asked[tabId];
    return question?.answered ? undefined : question;
  }

  /** "Open it": the tab's terminal starts again, with `claude attach`. */
  async openBackground(tabId: string): Promise<void> {
    if (!this.unanswered(tabId)) return;
    this.answering(tabId, "open");
    const attach = async () => (await this.backend.backgroundAttach(tabId), true);
    if ((await this.shellFree(tabId)) && (await this.guard(attach()))) return this.resumeHere(tabId);
    this.answering(tabId, null);
  }

  async stopAndResume(tabId: string): Promise<void> {
    if (!this.unanswered(tabId)) return;
    this.answering(tabId, "stop");
    if (!(await this.shellFree(tabId))) return this.answering(tabId, null);
    const failed = await this.guard(this.backend.backgroundStop([tabId]));
    if (!failed || failed.length) {
      this.answering(tabId, null);
      for (const f of failed ?? []) this.onNotice({ code: "resume_stop_failed", detail: whyNotStopped(f), tabId });
      return;
    }
    // What the user started in the shell while the session stopped is not ended for this.
    const meanwhile =
      "The background session is stopped. Something was started in this tab meanwhile and was left to run: end it, then choose Resume.";
    if (await this.shellFree(tabId, meanwhile)) return this.resumeHere(tabId);
    const question = this.current.asked[tabId];
    if (question) this.setQuestion(tabId, { ...question, answered: null, ended: true });
  }

  /** The usual resume, for a question whose session has ended. */
  async resumeEnded(tabId: string): Promise<void> {
    if (!this.unanswered(tabId)) return;
    this.answering(tabId, "open");
    if (await this.shellFree(tabId)) return this.resumeHere(tabId);
    this.answering(tabId, null);
  }

  private async resumeHere(tabId: string): Promise<void> {
    await this.start(tabId);
    this.focusTerminal();
  }

  /** The background sessions of these tabs, started or not. */
  private async behindOf(tabIds: string[]): Promise<BackgroundListed[]> {
    const terminals = new Set(this.allTabs().filter((t) => !t.file).map((t) => t.id));
    const ids = tabIds.filter((id) => terminals.has(id));
    return ids.length ? ((await this.guard(this.backend.backgroundSessions(ids))) ?? []) : [];
  }

  private behindDialog(listed: BackgroundListed[]): Behind | undefined {
    if (!listed.length) return undefined;
    return { items: behindItems(listed, (id) => this.label(id) ?? "Terminal"), stop: false };
  }

  /** The answer of the dialog's choice about its background sessions. */
  setStopBehind(stop: boolean): void {
    const dialog = this.current.dialog;
    if (dialog && "behind" in dialog && dialog.behind) dialog.behind.stop = stop;
  }

  /**
   * Stops the sessions the user chose to stop, before their consoles close. False when one did
   * not stop, which was said, or when the user gave up waiting: then nothing is to be closed.
   */
  private async stopChosen(behind: Behind | undefined, closing?: string[]): Promise<boolean> {
    if (!behind?.stop) return true;
    const items = behind.items.filter((i) => !closing || i.tabIds.some((id) => closing.includes(id)));
    if (!items.length) return true;
    let given = false;
    const progress: Question = {
      dialog: { type: "stopping", count: items.length },
      confirm: () => {},
      cancel: () => void (given = true),
      relevant: () => true,
    };
    this.questions.unshift(progress);
    this.showQuestion();
    const failed = await this.guard(this.backend.backgroundStop(items.flatMap((i) => i.tabIds)));
    this.questions = this.questions.filter((q) => q !== progress);
    this.showQuestion();
    for (const f of failed ?? []) this.onNotice({ code: "stop_failed", detail: whyNotStopped(f), tabId: f.tabId });
    return !given && !!failed && !failed.length;
  }

  private async pollBusy(): Promise<void> {
    const { snapshot, settings, runtime, busy } = this.current;
    if (this.polling || !snapshot || !settings || document.visibilityState === "hidden") return;
    const ids = snapshot.projects
      .flatMap((p) => p.tabs)
      .filter((t) => !t.file && profileOf(settings.profiles, t.profileId)?.kind !== "claude")
      .filter((t) => runtime[t.id]?.status === "running")
      .map((t) => t.id);
    this.polling = true;
    try {
      const found = ids.length ? await this.backend.ptyBusy(ids, true) : [];
      const next: AppState["busy"] = Object.fromEntries(ids.map((id) => [id, []]));
      for (const { tabId, processes } of found) next[tabId] = processes;
      if (JSON.stringify(next) !== JSON.stringify(busy)) this.patch({ busy: next });
    } catch {
      // The next round asks again; a notice every few seconds would say nothing more.
    } finally {
      this.polling = false;
    }
  }

  /** Forgets the terminal of a tab that never ran, so that it can be started afresh. */
  private discard(tabId: string): void {
    this.terminals?.dispose(tabId);
    this.setRuntime(tabId, null);
  }

  private setRuntime(tabId: string, value: TabRuntime | null): void {
    const runtime = { ...this.current.runtime };
    if (value) runtime[tabId] = value;
    else delete runtime[tabId];
    this.patch({ runtime });
  }

  private async start(tabId: string): Promise<void> {
    const tab = this.current.snapshot?.projects.flatMap((p) => p.tabs).find((t) => t.id === tabId);
    if (!tab || !this.terminals) return;
    const generation = ++this.generation;
    const session = this.terminals.ensure(tabId);
    // What was said about the shell that is being replaced no longer holds.
    for (const code of ["resume_failed", "session_untracked", "session_elsewhere", "session_foreign", "claude_not_started", "attach_failed", "stop_failed", "resume_stop_failed"]) {
      this.onNoticeCleared({ code, tabId });
    }
    this.setRuntime(tabId, { status: "starting", generation });
    // The start says anew what runs in the background, and whether there is a question.
    this.onBackground({ tabId, background: null });
    this.setQuestion(tabId, undefined);
    const stillStarting = () => {
      const now = this.current.runtime[tabId];
      return now?.generation === generation && now.status === "starting";
    };
    try {
      await session.start(generation);
      if (stillStarting()) this.setRuntime(tabId, { status: "running", generation });
    } catch (error) {
      if (!stillStarting()) return;
      const owner = this.current.snapshot?.projects.find((p) => p.tabs.some((t) => t.id === tabId));
      // The folder check finished while this start was waiting for the same folder.
      if (owner?.missing) return this.discard(tabId);
      this.setRuntime(tabId, { status: "failed", generation });
      session.stop(`could not start: ${error}`);
    }
  }

  private onExit({ tabId, generation, code }: PtyExit): void {
    if (this.current.runtime[tabId]?.generation !== generation) return;
    this.setRuntime(tabId, { status: "exited", generation, code });
    if (code === 0) void this.closeExited(tabId, generation);
    else this.terminals?.get(tabId)?.stop(`process exited with code ${code}`);
  }

  /** `exit` in the shell closes the tab; a background session at work goes on, which is said. */
  private async closeExited(tabId: string, generation: number): Promise<void> {
    const listed = await this.behindOf([tabId]);
    if (this.current.runtime[tabId]?.generation !== generation) return;
    const name = this.label(tabId) ?? "A terminal";
    await this.command(this.backend.tabClose(tabId));
    if (listed.some((l) => l.activity !== "waiting")) {
      this.notify(
        `${name} is closed. Its Claude session goes on as a background session, and you can find it under Past sessions.`,
      );
    }
  }

  // Files

  /** The files of the snapshot's tabs are the ones the workspace holds. */
  private syncFiles(snapshot: Snapshot, previous: Snapshot | null): void {
    const tabs = snapshot.projects.flatMap((p) => p.tabs);
    const ids = new Set(tabs.map((t) => t.id));
    // Closing was agreed to by then: the draft goes with the tab.
    for (const id of this.files) {
      if (ids.has(id) || this.opening.has(id)) continue;
      this.files.delete(id);
      void this.workspace.discard(id).catch((e) => console.error("Draft not deleted", e));
    }
    for (const { id, file } of tabs) {
      if (!file || this.files.has(id) || this.merged.has(id)) continue;
      this.files.add(id);
      // Without a document it is a tab of the last run; `openFile` makes its own.
      if (!this.workspace.document(id)) this.restore(id, file);
    }

    const project = activeProject(snapshot);
    const root = project && !project.missing ? project.path : null;
    for (const gone of previous?.projects ?? []) {
      if (!snapshot.projects.some((p) => p.id === gone.id)) this.tree.dropRoot(gone.path);
    }
    if (root === this.root) return;
    this.root = root;
    void this.tree.setRoot(root);
  }

  private restore(tabId: string, { path, line, column, topLine }: FileTab): void {
    const reading = this.workspace.restore(tabId, path, { line, column, topLine });
    this.reading.set(tabId, reading);
    void reading.finally(() => this.reading.delete(tabId));
  }

  /** One call for all that changes in one turn. */
  private watch(): Promise<void> {
    return (this.watching ??= Promise.resolve().then(() => {
      this.watching = null;
      return this.sendWatch();
    }));
  }

  /** Resolves when the watcher has it, or after a while; what was listed meanwhile is read again. */
  private sendWatch(): Promise<void> {
    let late = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sent = this.filesBackend
      .filesWatch(this.root, this.workspace.paths(), this.tree.shownFolders())
      .catch((error) => console.error("Files not watched", error))
      .then(() => {
        clearTimeout(timer);
        if (late) void this.tree.refresh();
      });
    const waited = new Promise<void>((done) => {
      timer = setTimeout(() => {
        late = true;
        done();
      }, WATCH_WAIT_MS);
    });
    return Promise.race([sent, waited]);
  }

  private async saveView(tabId: string, view: { line: number; column: number; topLine: number }) {
    if (!this.files.has(tabId)) return;
    try {
      await this.backend.fileTabView(tabId, view.line, view.column, view.topLine);
    } catch (error) {
      console.error("View not kept", error);
    }
  }

  private async saveViews(): Promise<void> {
    await Promise.all(
      [...this.files].map((id) => {
        const view = this.workspace.viewState(id);
        return view ? this.saveView(id, view) : undefined;
      }),
    );
  }

  /** In the tab that has the file, or in a new one of the active project. */
  async openFile(path: string, at: { line?: number; column?: number } = {}): Promise<void> {
    const known = this.workspace.find(path);
    if (known) {
      this.workspace.open(path, at);
      return this.activateTab(known);
    }
    const project = activeProject(this.current.snapshot);
    if (!project) return;
    this.hideSessions();
    const id = crypto.randomUUID();
    this.opening.add(id);
    try {
      this.workspace.open(path, { tabId: id, ...at });
      const snapshot = await this.guard(this.backend.fileTabOpen(project.id, path, null, id));
      const kept = this.merged.get(id);
      if (kept !== undefined) {
        if (snapshot && hasTab(snapshot, id)) await this.command(this.backend.tabClose(id));
        return await this.activateTab(kept);
      }
      if (snapshot) this.apply(snapshot);
      const made = this.current.snapshot?.projects.some((p) => p.tabs.some((t) => t.id === id));
      if (made) return;
      this.files.delete(id);
      await this.workspace.discard(id);
      // Another tab had it after all.
      const other = snapshot && activeTab(activeProject(snapshot));
      if (other?.file && pathKey(other.file.path) === pathKey(path)) this.workspace.open(other.file.path, at);
    } finally {
      this.opening.delete(id);
      this.merged.delete(id);
      this.focusTerminal();
    }
  }

  /** An open file turned out to be the one of another tab. */
  private async replaced(tabId: string, kept: string): Promise<void> {
    // Its tab may not be made yet: `openFile` sees to it.
    if (this.opening.has(tabId)) return void this.merged.set(tabId, kept);
    const { snapshot } = this.current;
    if (activeTab(activeProject(snapshot))?.id === tabId) await this.activateTab(kept);
    await this.command(this.backend.tabClose(tabId));
  }

  async revealFile(path: string): Promise<void> {
    await this.guard(this.filesBackend.pathReveal(path));
  }

  /** A file or folder was renamed, by the tree. */
  async renamed(from: string, to: string): Promise<void> {
    this.workspace.renamed(from, to);
    const moved = (path: string) =>
      pathKey(path) === pathKey(from) || isInside(path, from) ? to + path.slice(from.length) : path;
    for (const [id, paths] of this.recent) this.recent.set(id, paths.map(moved));
    await this.command(this.backend.fileTabsRenamed(from, to));
  }

  /** A file or folder was deleted, by the tree. Its tabs stay, with their text. */
  removed(path: string): void {
    this.workspace.removed(path);
    for (const [id, paths] of this.recent) {
      this.recent.set(id, paths.filter((p) => pathKey(p) !== pathKey(path) && !isInside(p, path)));
    }
  }

  /** Before the tree sends something to the Recycle Bin. */
  async confirmDelete(path: string, kind: "dir" | "file"): Promise<boolean> {
    const origin = document.activeElement as HTMLElement | null;
    if (this.reading.size) await Promise.all(this.reading.values());
    const unsaved = this.workspace
      .dirtyFiles()
      .filter((f) => pathKey(f.path) === pathKey(path) || isInside(f.path, path)).length;
    return new Promise((done) => {
      this.ask({
        dialog: { type: "deletePath", path, kind, unsaved },
        confirm: () => done(true),
        cancel: () => {
          done(false);
          setTimeout(() => origin?.focus());
        },
        relevant: () => true,
      });
    });
  }

  private noteRecent(projectId: string, path: string): void {
    const rest = (this.recent.get(projectId) ?? []).filter((p) => pathKey(p) !== pathKey(path));
    this.recent.set(projectId, [path, ...rest].slice(0, RECENT));
  }

  /** False when there is nothing to open it on. */
  openQuickOpen(): boolean {
    const { snapshot, dialog, settingsOpen, quickOpen } = this.current;
    const project = activeProject(snapshot);
    if (quickOpen) return true;
    if (!project || project.missing || dialog || settingsOpen) return false;
    this.patch({ quickOpen: { root: project.path, recent: this.recent.get(project.id) ?? [] } });
    return true;
  }

  closeQuickOpen(): void {
    this.patch({ quickOpen: null });
    // What had the focus before the box may be gone, or never had it.
    setTimeout(() => {
      if (typeof document !== "undefined" && document.activeElement === document.body) this.focusContent();
    });
  }

  toggleFiles(): void {
    this.patch({ filesOpen: !this.current.filesOpen });
  }

  private async resolvePaths(tabId: string, candidates: string[]): Promise<(ResolvedPath | null)[]> {
    const tab = this.allTabs().find((t) => t.id === tabId);
    if (!tab) return candidates.map(() => null);
    return this.filesBackend.pathsResolve(tab.cwd, candidates);
  }

  private openPath({ path, kind, line, column }: FileTarget): void {
    if (kind === "file") void this.openFile(path, { line: line ?? undefined, column: column ?? undefined });
    else void this.revealFolder(path);
  }

  /** In the tree when it is of the active project, otherwise in Explorer. */
  private async revealFolder(path: string): Promise<void> {
    const project = activeProject(this.current.snapshot);
    const top = project && pathKey(path) === pathKey(project.path);
    if (!project || project.missing || !(top || isInside(path, project.path))) return this.revealFile(path);
    this.patch({ filesOpen: true });
    await tick();
    if (!top) await this.tree.reveal(path);
  }

  /** A terminal of the built-in shell in a folder of the active project. */
  async openTerminalAt(dir: string): Promise<void> {
    await this.newTab(SHELL_ID, null, undefined, dir);
  }

  private dirtyOf(tabIds: string[]): string[] {
    const dirty = new Set(this.workspace.dirtyFiles().map((f) => f.tabId));
    return tabIds.filter((id) => dirty.has(id));
  }

  private allTabs(): Tab[] {
    return this.current.snapshot?.projects.flatMap((p) => p.tabs) ?? [];
  }

  /**
   * Saves `unsaved`, then runs `then`; when a save fails, shows that file and closes nothing.
   * What `news` finds new meanwhile is asked about again.
   */
  private async saveThen(
    key: string,
    unsaved: string[],
    news: () => boolean | Promise<boolean>,
    then: () => void | Promise<void>,
    again: () => Promise<void>,
    otherwise?: () => void,
  ) {
    const refused: string[] = [];
    let more = false;
    this.saving.add(key);
    try {
      for (const id of unsaved) {
        const outcome = await this.workspace.save(id);
        if (outcome !== "saved" && outcome !== "clean") refused.push(id);
      }
      more = await news();
    } finally {
      this.saving.delete(key);
    }
    const [failed] = this.dirtyOf(refused);
    if (failed === undefined) return more ? again() : then();
    otherwise?.();
    await this.showFile(failed, (name) => `Could not save ${name}, so nothing was closed.`);
  }

  private async showFile(tabId: string, message: (name: string) => string): Promise<void> {
    const path = this.workspace.document(tabId)?.path;
    this.notify(message(path ? nameOf(path) : "a file"));
    await this.activateTab(tabId);
  }

  // Files dragged over the window, out of it, and into a tree

  /** The drag that started here; kept a moment after its end for events still on their way. */
  private own: { keys: string; from: "tree" | "tab"; ended: number | null } | null = null;
  private copyRunning = false;

  /** What of this window the dragged files are, when the drag started here. */
  ownDragOf(paths: string[]): DragSource {
    const own = this.own;
    if (!own || (own.ended !== null && Date.now() - own.ended > OWN_DRAG_MS)) return null;
    return own.keys === dragKeys(paths) ? own.from : null;
  }

  /** Drags files out of the window, as copies; resolves when that drag is over. */
  async dragOut(paths: string[], from: "tree" | "tab"): Promise<void> {
    if (this.own && this.own.ended === null) return;
    const own = { keys: dragKeys(paths), from, ended: null as number | null };
    this.own = own;
    try {
      await this.backend.dragOut(paths);
    } catch (error) {
      this.notify(`Cannot drag: ${error}`);
    } finally {
      own.ended = Date.now();
    }
  }

  /** A tab dragged off the tab bar: true when its file left, false when it cannot. */
  dragTabOut(tabId: string): boolean | null {
    const tab = this.allTabs().find((t) => t.id === tabId);
    if (!tab?.file) return null;
    const document = this.workspace.document(tabId);
    const path = document?.path ?? tab.file.path;
    if (document?.deleted) {
      this.notify(`${nameOf(path)} was deleted from disk, so there is nothing to drag.`);
      return false;
    }
    if (document?.dirty) {
      this.notify(`${nameOf(path)} has unsaved changes: what is dragged is the file on disk.`);
    }
    void this.dragOut([path], "tab");
    return true;
  }

  onFileDrag(handler: (drag: FileDrag) => void) {
    return this.backend.onFileDrag(handler);
  }

  async localKinds(paths: string[]): Promise<PathKind[] | null> {
    return (await this.guard(this.backend.pathKindsLocal(paths))) ?? null;
  }

  dropOffer(
    zone: ZoneKind,
    count: number,
    menuOpen: boolean,
    drag: { own?: DragSource; kinds?: PathKind[] | null; folder?: string | null } = {},
  ): DropOffer | null {
    const { snapshot, dialog, settingsOpen, quickOpen, sessionsOpen, runtime } = this.current;
    const project = activeProject(snapshot);
    const tab = activeTab(project);
    const active = !tab
      ? null
      : tab.file
        ? { id: tab.id, kind: "file" as const }
        : {
            id: tab.id,
            kind: "terminal" as const,
            running: runtime[tab.id]?.status === "running" && !this.terminals?.get(tab.id)?.stopped,
          };
    const context = {
      blocked: menuOpen || !!dialog || settingsOpen || !!quickOpen,
      contentCovered: sessionsOpen,
      hasProject: !!project,
      active,
      own: drag.own ?? null,
      kinds: drag.kinds ?? null,
      folder: project && !project.missing ? (drag.folder ?? null) : null,
      copying: this.copyRunning,
    };
    return offerFor(zone, context, count);
  }

  /** Does what the offer said; resolves with why nothing was done, if so. */
  async dropFiles(offer: DropOffer, paths: string[], own: DragSource = null): Promise<string | null> {
    if (offer.action === "insert") {
      this.insertPaths(offer.tabId, paths, own);
      return null;
    }
    if (offer.action === "copy") {
      // Not awaited: the drag is over, the copy shows its own progress.
      void this.copyIntoTree(offer.dir, paths);
      return null;
    }
    const kinds = (await this.guard(this.backend.pathKinds(paths))) ?? [];
    const of = (kind: "dir" | "file") => paths.filter((_, i) => kinds[i] === kind);
    if (offer.action === "open") {
      const files = of("file");
      for (const path of files) await this.openFile(path);
      return files.length ? null : "Only files can be opened";
    }
    if (offer.action === "addProject") {
      const folders = of("dir");
      if (!folders.length) return "Only folders can be added";
      // Something else may have asked meanwhile.
      if (!this.current.dialog) this.askToAddProjects(folders);
    }
    return null;
  }

  private insertPaths(tabId: string, paths: string[], own: DragSource): void {
    const tab = this.allTabs().find((t) => t.id === tabId);
    const { settings } = this.current;
    if (!tab || !settings) return;
    const profile = profileOf(settings.profiles, tab.profileId);
    const wsl = profile?.kind !== "claude" && (startsWsl(profile?.command) || startsWsl(settings.shell));
    const style = { wsl, from: own ? tab.cwd : null, wholeImages: this.isClaudeTab(tabId) };
    this.onPaste(tabId, terminalPaths(paths, style), false);
    this.focusTerminal();
  }

  private async copyIntoTree(dir: string, sources: string[]): Promise<void> {
    if (this.copyRunning) return;
    this.copyRunning = true;
    let stop = this.showCopying(nameOf(dir));
    try {
      const check = await this.backend.copyCheck(dir, sources);
      if (check.cancelled) return;
      let choice: OnConflict = "skip";
      if (check.conflicts.length || check.merged.length) {
        stop();
        if (this.reading.size) await Promise.all(this.reading.values());
        const answer = await this.askCopy(dir, check);
        if (!answer) return;
        choice = answer;
        stop = this.showCopying(nameOf(dir));
      }
      const report = await this.backend.copyInto(dir, sources, choice, check.conflicts);
      this.reportCopy(report);
      await this.showCopied(report);
    } catch (error) {
      this.notify(`Could not copy: ${error}`);
    } finally {
      stop();
      this.copyRunning = false;
    }
  }

  /** Says so only for a copy that lasts; returns what takes that away. */
  private showCopying(name: string): () => void {
    let asking: ReturnType<typeof setInterval> | undefined;
    let over = false;
    const late = setTimeout(() => {
      this.patch({ copying: { name, files: 0 } });
      asking = setInterval(async () => {
        const files = await this.backend.copyProgress().catch(() => 0);
        if (!over) this.patch({ copying: { name, files } });
      }, COPY_POLL_MS);
    }, COPY_SHOWN_AFTER_MS);
    return () => {
      over = true;
      clearTimeout(late);
      clearInterval(asking);
      if (this.current.copying) this.patch({ copying: null });
    };
  }

  cancelCopy(): void {
    void this.guard(this.backend.copyCancel());
  }

  private askCopy(dir: string, check: CopyCheck): Promise<OnConflict | null> {
    const { conflicts, merged, refused } = check;
    const unsaved = new Set(this.workspace.dirtyFiles().map((f) => pathKey(f.path)));
    const dirty = conflicts.filter((path) => unsaved.has(pathKey(path)));
    return new Promise((done) => {
      this.ask({
        dialog: { type: "copyInto", name: nameOf(dir), conflicts, merged, refused, dirty },
        // The second way keeps what is there, and so does a question that named no file.
        confirm: (skip) => done(skip || !conflicts.length ? "skip" : "replace"),
        cancel: () => done(null),
        relevant: () => true,
      });
    });
  }

  private reportCopy(report: CopyReport): void {
    const some = (items: string[]) =>
      items.slice(0, NAMED).join(", ") + (items.length > NAMED ? ` and ${items.length - NAMED} more` : "");
    const failed = report.sources.flatMap((s) => s.failed);
    if (failed.length) {
      this.notify(`Not copied: ${some(failed.map((f) => `${nameOf(f.path)} (${f.message})`))}.`);
    }
    const links = report.sources.flatMap((s) => s.links);
    if (links.length) this.notify(`Links were left out: ${some(links.map(nameOf))}.`);
    if (report.cancelled) this.notify("Copy cancelled. What was already copied stays.");
  }

  /** Opens the folder that was copied into and selects what arrived, if it is still on screen. */
  private async showCopied(report: CopyReport): Promise<void> {
    await this.tree.refresh();
    const first = report.sources.find((s) => s.files > 0);
    if (first) await this.tree.reveal(first.to);
  }

  private askToAddProjects(paths: string[]): void {
    this.ask({
      dialog: { type: "addProjects", paths },
      confirm: async () => {
        // A drop switches no tab: the project that was on screen stays.
        const shown = this.current.snapshot?.activeProjectId;
        let next: Snapshot | undefined;
        for (const path of paths) next = (await this.guard(this.backend.projectAdd(path))) ?? next;
        if (next && shown) next = (await this.guard(this.backend.projectActivate(shown))) ?? next;
        if (next) this.apply(next);
        this.focusTerminal();
      },
      relevant: () => true,
    });
  }

  // Projects

  async addProject(): Promise<void> {
    const path = await this.guard(this.backend.pickFolder());
    if (path) {
      this.hideSessions();
      await this.command(this.backend.projectAdd(path));
    }
    this.focusTerminal();
  }

  async activateProject(id: string): Promise<void> {
    this.hideSessions();
    await this.command(this.backend.projectActivate(id));
    this.focusTerminal();
  }

  setProjectOpen(id: string, open: boolean): void {
    this.patch({ openProjects: { ...this.current.openProjects, [id]: open } });
  }

  async renameProject(id: string, name: string): Promise<void> {
    const trimmed = name.trim();
    if (trimmed) await this.command(this.backend.projectRename(id, trimmed));
  }

  async moveProject(id: string, toIndex: number): Promise<void> {
    const count = this.current.snapshot?.projects.length ?? 0;
    if (toIndex >= 0 && toIndex < count) await this.command(this.backend.projectMove(id, toIndex));
  }

  async removeProject(id: string): Promise<void> {
    const project = this.current.snapshot?.projects.find((p) => p.id === id);
    if (!project) return;
    await this.unlessBusy(
      id,
      // As they are when it is read: a file may be opened while the others are saved.
      () => this.current.snapshot?.projects.find((p) => p.id === id)?.tabs.map((t) => t.id) ?? [],
      (items) => ({ type: "removeProject", items }),
      (snapshot) => snapshot.projects.some((p) => p.id === id),
      async () => {
        await this.command(this.backend.projectRemove(id));
        this.focusTerminal();
      },
    );
  }

  // Tabs

  private projectOfTab(tabId: string) {
    return this.current.snapshot?.projects.find((p) => p.tabs.some((t) => t.id === tabId));
  }

  private projectOfGroup(groupId: string) {
    return this.current.snapshot?.projects.find((p) => p.groups.some((g) => g.id === groupId));
  }

  /** In the active project unless told otherwise; a group says which project by itself. */
  async newTab(
    profileId: string | null = null,
    groupId: string | null = null,
    projectId = groupId ? this.projectOfGroup(groupId)?.id : this.current.snapshot?.activeProjectId,
    cwd?: string,
  ): Promise<void> {
    const project = this.current.snapshot?.projects.find((p) => p.id === projectId);
    if (!project || project.missing) return;
    this.hideSessions();
    const folder: [string?] = cwd ? [cwd] : [];
    await this.command(this.backend.tabCreate(project.id, profileId, groupId, ...folder));
    if (this.current.snapshot?.activeProjectId !== project.id) {
      await this.command(this.backend.projectActivate(project.id));
    }
    this.focusTerminal();
  }

  async activateTab(id: string): Promise<void> {
    this.hideSessions();
    // Activating again asks again for a draft that could not be read.
    if (this.files.has(id)) this.workspace.activate(id);
    await this.command(this.backend.tabActivate(id));
    // In this order another project comes up with the tab already chosen.
    const owner = this.projectOfTab(id);
    if (owner && owner.id !== this.current.snapshot!.activeProjectId) {
      await this.command(this.backend.projectActivate(owner.id));
    }
    this.focusTerminal();
  }

  async renameTab(id: string, title: string): Promise<void> {
    await this.command(this.backend.tabRename(id, title.trim() || null));
  }

  async move(move: Move): Promise<void> {
    if (move.type === "project") return this.moveProject(move.id, move.toIndex);
    if (move.type === "group") return this.command(this.backend.groupMove(move.id, move.beforeTabId));
    await this.command(this.backend.tabMove(move.id, move.groupId, move.beforeTabId));
  }

  /** One step left or right, or up or down in the tree. */
  async stepTab(id: string, by: -1 | 1): Promise<void> {
    const project = this.projectOfTab(id);
    const move = project && stepTabMove(project, id, by);
    if (move) await this.move(move);
  }

  async stepGroup(id: string, by: -1 | 1): Promise<void> {
    const project = this.projectOfGroup(id);
    const move = project && stepGroupMove(project, id, by);
    if (move) await this.move(move);
  }

  // Groups

  /** With a name and a colour of its own, to be renamed right away. Resolves with its id. */
  async createGroup(projectId: string, tabIds: string[]): Promise<string | null> {
    const project = () => this.current.snapshot?.projects.find((p) => p.id === projectId);
    const before = project();
    if (!before) return null;
    const known = new Set(before.groups.map((g) => g.id));
    await this.command(
      this.backend.groupCreate(projectId, nextGroupName(before), nextColor(before), tabIds),
    );
    this.setProjectOpen(projectId, true);
    return project()?.groups.find((g) => !known.has(g.id))?.id ?? null;
  }

  async renameGroup(id: string, name: string): Promise<void> {
    const trimmed = name.trim();
    if (trimmed) await this.command(this.backend.groupUpdate(id, { name: trimmed }));
  }

  async setGroupColor(id: string, color: string | null): Promise<void> {
    await this.command(this.backend.groupUpdate(id, { color }));
  }

  async setGroupCollapsed(id: string, collapsed: boolean): Promise<void> {
    await this.command(this.backend.groupUpdate(id, { collapsed }));
  }

  /** The tabs stay, in no group. */
  async ungroup(id: string): Promise<void> {
    await this.command(this.backend.groupDelete(id));
    this.focusTerminal();
  }

  async closeGroup(id: string): Promise<void> {
    await this.askToCloseGroup(id, false);
  }

  /** `again` asks even when nothing runs: the group changed after the user was asked. */
  private async askToCloseGroup(id: string, again: boolean): Promise<void> {
    const project = this.projectOfGroup(id);
    const group = project?.groups.find((g) => g.id === id);
    if (!project || !group) return;
    const tabs = project.tabs.filter((t) => t.groupId === id).map((t) => t.id);
    const mixed = project.tabs.some((t) => t.groupId === id && t.file);
    const question = (items: BusyItem[]): Dialog => ({
      ...{ type: "closeGroup", name: group.name, tabs: tabs.length, items },
      ...(mixed && { mixed }),
      ...(again && { changed: true }),
    });
    const stands: Question["relevant"] = (snapshot) =>
      snapshot.projects.some((p) => p.groups.some((g) => g.id === id));
    let changed = false;
    const close = async () => {
      try {
        this.apply(await this.backend.groupClose(id, tabs));
        this.focusTerminal();
      } catch (error) {
        if (!String(error).includes(GROUP_CHANGED)) this.notify(String(error));
        else changed = true;
        // Confirmed in the dialog, nothing else is under way to ask from.
        if (changed && !this.closing.has(id)) await this.askToCloseGroup(id, true);
      }
    };
    await this.unlessBusy(id, () => tabs, question, stands, close, undefined, again);
    // Closed without a question, and refused: that call is over now.
    if (changed && !this.current.dialog) await this.askToCloseGroup(id, true);
  }

  async closeTab(id: string): Promise<void> {
    await this.unlessBusy(
      id,
      () => [id],
      (items) => ({ type: "closeTab", items }),
      (snapshot) => hasTab(snapshot, id),
      async () => {
        await this.command(this.backend.tabClose(id));
        // The button that was clicked or focused is gone with the tab.
        this.focusTerminal();
      },
    );
  }

  // The Sessions view

  showSessions(filter: SessionsFilter = "all"): void {
    const { settingsOpen, dialog, sessionsOpen } = this.current;
    if (settingsOpen || dialog || sessionsOpen) return;
    this.patch({ sessionsOpen: true, sessionsFilter: filter, sessionsNote: "" });
  }

  setSessionsFilter(sessionsFilter: SessionsFilter): void {
    this.patch({ sessionsFilter });
  }

  /**
   * The head of the sidebar. To the one session that waits; to the list of them when there are
   * more, or when that one is on screen already.
   */
  async goToWaiting(): Promise<void> {
    const { sessionsOpen, settingsOpen, dialog, snapshot } = this.current;
    if (sessionsOpen) return this.hideSessions();
    if (settingsOpen || dialog) return;
    const due = this.sessions().filter(isDue);
    if (due.length === 1 && due[0].id !== activeTab(activeProject(snapshot))?.id) {
      await this.activateTab(due[0].id);
    } else this.showSessions(due.length ? "waiting" : "all");
  }

  hideSessions(): void {
    if (!this.current.sessionsOpen) return;
    this.patch({ sessionsOpen: false });
    this.focusTerminal();
  }

  toggleSessions(): void {
    if (this.current.sessionsOpen) this.hideSessions();
    else this.showSessions();
  }

  private sessions(now = Date.now()): SessionRow[] {
    const { snapshot, settings } = this.current;
    return sessionRows(snapshot, settings?.profiles ?? [], this.current, now);
  }

  private showBadge(now: number): void {
    const { waiting, asking } = countsOf(this.sessions(now));
    const badge = `${waiting} ${asking > 0}`;
    if (badge === this.badge) return;
    this.badge = badge;
    void this.guard(this.backend.windowBadge(waiting, asking > 0));
  }

  /**
   * The one click of the view. A session that only waits for the next message goes without a
   * question: its conversation stays in Past sessions. One that works or asks never does.
   */
  async closeSession(id: string): Promise<void> {
    await this.unlessBusy(
      id,
      () => [id],
      (items) => ({ type: "closeTab", items }),
      (snapshot) => hasTab(snapshot, id),
      async () => void (await this.command(this.backend.tabClose(id))),
      (busy) => {
        const row = this.sessions().find((r) => r.id === id);
        if (!row) return busy;
        if (kindOf(row.indicator) !== "rests") {
          return busy.length ? busy : [{ tabId: id, processes: ["claude"] }];
        }
        return isWaiting(row.indicator) ? busy.filter((b) => runsACommand(b.processes)) : busy;
      },
    );
  }

  /** `ids` in the order they are listed. */
  async closeSelected(ids: string[]): Promise<void> {
    await this.askToCloseSessions(ids, null);
  }

  async closeIdle(hours: number): Promise<void> {
    const idle = sortRows(idleLonger(this.sessions(), hours, Date.now()), { by: "idle", reverse: false });
    await this.askToCloseSessions(idle.map((r) => r.id), hours);
  }

  private async askToCloseSessions(ids: string[], hours: number | null): Promise<void> {
    if (!ids.length || this.current.dialog || this.closing.has("sessions")) return;
    this.closing.add("sessions");
    try {
      this.patch({ sessionsNote: "" });
      const live = ids.filter((id) => this.isLive(id));
      const behind = await this.behindOf(ids);
      const all = live.length ? await this.guard(this.backend.ptyBusy(live)) : [];
      const found = all && withoutClients(all, behind);
      const processes = new Map(
        found?.map((b) => [b.tabId, b.processes]) ?? live.map((id) => [id, ["unknown process"]]),
      );
      const now = Date.now();
      const rows = new Map(this.sessions().map((r) => [r.id, r]));
      const items = ids.flatMap((id): ListedSession[] => {
        const row = rows.get(id);
        if (!row) return [];
        const waited = idleFor(row, now);
        const running = processes.get(id) ?? [];
        // The state says what a session that works or asks loses; a waiting one has only Claude.
        const told = kindOf(row.indicator) === "rests" && (!isWaiting(row.indicator) || runsACommand(running));
        return [{ ...row, idle: waited === null ? null : idleText(waited), processes: told ? running : [] }];
      });
      if (!items.length) return;
      const listed = this.behindDialog(behind);
      this.ask({
        dialog: { type: "closeSessions", hours, items, ...(listed && { behind: listed }) },
        confirm: () => this.closeListed(items, hours, listed),
        relevant: (snapshot) => items.some((i) => hasTab(snapshot, i.id)),
      });
    } finally {
      this.closing.delete("sessions");
    }
  }

  /** The sessions went on while the dialog was open: only what still qualifies is closed. */
  private async closeListed(items: ListedSession[], hours: number | null, behind?: Behind): Promise<void> {
    const rows = new Map(this.sessions().map((r) => [r.id, r]));
    const now = Date.now();
    const close: string[] = [];
    const left: SessionRow[] = [];
    for (const asked of items) {
      const row = rows.get(asked.id);
      if (!row) continue;
      if (stillQualifies(row, asked, hours, now)) close.push(row.id);
      else left.push(row);
    }
    if (!(await this.stopChosen(behind, close))) return;
    // A stop takes seconds: what began to work or ask meanwhile is asked about again.
    const began: string[] = [];
    if (behind?.stop) {
      const stopped = new Set(behind.items.flatMap((i) => i.tabIds));
      for (const row of this.sessions()) {
        const before = rows.get(row.id)!;
        if (!close.includes(row.id) || stopped.has(row.id) || stillQualifies(row, before, null, now)) continue;
        began.push(row.id);
        close.splice(close.indexOf(row.id), 1);
      }
    }
    if (close.length) await this.command(this.backend.tabsClose(close));
    if (began.length) await this.askToCloseSessions(began, null);
    if (!left.length) return;
    const names = left.map((r) => `${r.name} in ${r.project} (${r.label})`).join(", ");
    const notStopped = behind?.stop && behind.items.some((i) => !i.tabIds.some((id) => close.includes(id)));
    const closed = `Closed ${close.length} ${close.length === 1 ? "session" : "sessions"}.`;
    const kept = notStopped ? " A background session of theirs was not stopped." : "";
    this.patch({ sessionsNote: `${closed} Left open, changed while you were asked: ${names}.${kept}` });
  }

  private isLive(tabId: string): boolean {
    const status = this.current.runtime[tabId]?.status;
    return status === "running" || status === "starting";
  }

  /** Runs `action` at once when nothing is busy or unsaved in the tabs, otherwise after asking. */
  private async unlessBusy(
    key: string,
    tabIds: () => string[],
    dialog: (items: BusyItem[]) => Dialog,
    relevant: Question["relevant"],
    action: () => Promise<void>,
    /** Of what runs, what is worth a question; it may also add to it. */
    worthAsking: (busy: BusyTab[]) => BusyTab[] = (busy) => busy,
    /** Ask even when nothing is busy. */
    always = false,
  ): Promise<void> {
    if (this.current.dialog || this.closing.has(key) || this.saving.has(key)) return;
    this.closing.add(key);
    try {
      const live = tabIds().filter((id) => this.isLive(id));
      let busy: BusyTab[] = [];
      if (live.length) {
        const found = await this.guard(this.backend.ptyBusy(live));
        // If the question cannot be answered, ask the user rather than kill something.
        busy = found ? worthAsking(found) : live.map((tabId) => ({ tabId, processes: ["unknown process"] }));
      }
      const listed = await this.behindOf(tabIds());
      busy = withoutClients(busy, listed);
      // A restored tab counts once its draft has been asked for.
      await Promise.all(tabIds().map((id) => this.reading.get(id)));
      // One tab closed by itself already says that its file is gone.
      const several = dialog([]).type !== "closeTab";
      const gone = several ? await this.workspace.deletedOnly(tabIds()) : [];
      // The shell may have ended, taking the tab with it, while the question was out.
      if (!relevant(this.current.snapshot!)) return;
      const unsaved = this.dirtyOf(tabIds());
      const behind = this.behindDialog(listed);
      const question = () => ({
        ...(dialog(this.describe(busy)) as DialogOfTabs),
        ...(gone.length && { gone: this.labels(gone) }),
        ...(behind && { behind }),
      });
      const act = async () => {
        if (await this.stopChosen(behind)) await action();
      };
      if (unsaved.length) {
        const news = async () =>
          this.dirtyOf(tabIds()).length > 0 ||
          (several && (await this.workspace.deletedOnly(tabIds())).some((id) => !gone.includes(id)));
        this.ask({
          dialog: { ...question(), files: this.labels(unsaved) },
          confirm: () =>
            this.saveThen(key, unsaved, news, act, () =>
              this.unlessBusy(key, tabIds, dialog, relevant, action, worthAsking, always),
            ),
          discard: act,
          relevant,
        });
      } else if (busy.length || gone.length || always || (behind && worthAQuestion(behind.items))) {
        this.ask({ dialog: question(), confirm: act, relevant });
      } else await action();
    } finally {
      this.closing.delete(key);
    }
  }

  private describe(busy: BusyTab[]): BusyItem[] {
    return busy.map(({ tabId, processes }) => ({ label: this.label(tabId) ?? "Terminal", processes }));
  }

  private labels(tabIds: string[]): string[] {
    return tabIds.map((id) => this.label(id) ?? "A file");
  }

  private label(tabId: string): string | undefined {
    const { snapshot, settings } = this.current;
    const project = snapshot?.projects.find((p) => p.tabs.some((t) => t.id === tabId));
    return project && `${project.name}: ${tabTitles(project, settings!.profiles)[tabId]}`;
  }

  private async onCloseRequested({ busy, behind = [] }: CloseRequested): Promise<void> {
    this.closeRound++;
    void this.guard(this.backend.closeAck());
    await this.askToClose(busy, false, behind);
  }

  /** `behind`: the background sessions, when whoever asks to close has looked already. */
  private async askToClose(busy: BusyTab[], lost = false, behindNow?: BackgroundListed[]): Promise<void> {
    const round = this.closeRound;
    if (this.reading.size) await Promise.all(this.reading.values());
    const all = this.allTabs().map((t) => t.id);
    // A text is kept for next time only as far as the state is kept with it.
    let keep: "off" | "failed" | "lost" | undefined;
    if (this.dirtyOf(all).length) {
      keep = await this.persisted();
      if (keep !== "off" && (lost || this.dirtyOf(await this.unwritten()).length)) keep = "lost";
    }
    const listed = behindNow ?? (await this.behindOf(all));
    busy = withoutClients(busy, listed);
    const behind = this.behindDialog(listed);
    const unsaved = this.dirtyOf(all);
    if (!busy.length && !unsaved.length && !(behind && worthAQuestion(behind.items))) return this.finishClose(busy);
    // A later request has a dialog of its own, which a cancel would leave without effect.
    const cancel = () => {
      if (round === this.closeRound) void this.guard(this.backend.closeCancel());
    };
    const stopped = async (then: () => Promise<void>) => {
      if (await this.stopChosen(behind)) await then();
      else cancel();
    };
    // Once told that the text is lost, nothing may keep the window open.
    const close = () => stopped(() => this.finishClose(busy, keep === "off" || keep === "lost"));
    const dialog: Dialog = { type: "closeApp", items: this.describe(busy), ...(behind && { behind }) };
    this.ask({
      dialog: unsaved.length
        ? { ...dialog, files: this.labels(unsaved), ...(keep && { keep }) }
        : dialog,
      confirm: unsaved.length
        ? () => {
            const news = () => this.dirtyOf(all).length > 0;
            const then = () => stopped(() => this.finishClose(busy));
            return this.saveThen("app", unsaved, news, then, () => this.askToClose(busy), cancel);
          }
        : close,
      ...(unsaved.length && {
        discard: async () => {
          if (!keep) {
            await this.saveViews();
            // Offered as kept, and it cannot be: asked again, with that said.
            if (await this.persisted()) return this.askToClose(busy);
          }
          await close();
        },
      }),
      cancel,
      relevant: () => true,
    });
  }

  /** Why the state cannot be counted on to be there at the next start; undefined when it is written. */
  private async persisted(): Promise<"off" | "failed" | undefined> {
    try {
      await this.backend.statePersist();
      return undefined;
    } catch (error) {
      console.error("State not written", error);
      return this.savingOff ? "off" : "failed";
    }
  }

  /** The tabs whose draft cannot be written, or is not within a while. */
  private async unwritten(): Promise<string[]> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<string[]>((done) => {
      timer = setTimeout(() => done(this.workspace.dirtyFiles().map((f) => f.tabId)), DRAFT_WAIT_MS);
    });
    const failed = await Promise.race([this.workspace.flush(), late]);
    clearTimeout(timer);
    return failed;
  }

  /** Closes once every unsaved text is in its draft, or the user has been told it is lost. */
  private async finishClose(busy: BusyTab[], lose = false): Promise<void> {
    await this.saveViews();
    if (!lose && this.dirtyOf(await this.unwritten()).length) return this.askToClose(busy, true);
    await this.guard(this.backend.closeConfirm());
  }

  // Dialogs

  /** Questions wait their turn, except that closing the application goes first. */
  private ask(question: Question): void {
    if (question.dialog.type === "closeApp") {
      const others = this.questions.filter((q) => q.dialog.type !== "closeApp");
      this.questions = [question, ...others];
    } else this.questions.push(question);
    this.showQuestion();
  }

  private showQuestion(): void {
    const dialog = this.questions[0]?.dialog ?? null;
    if (dialog !== this.current.dialog) this.patch({ dialog, ...(dialog && { quickOpen: null }) });
  }

  private dropStaleQuestions(snapshot: Snapshot): void {
    const shown = this.questions[0];
    this.questions = this.questions.filter((q) => q.relevant(snapshot));
    if (this.questions[0] === shown) return;
    this.showQuestion();
    this.focusTerminal();
  }

  private answer(): Question | undefined {
    const question = this.questions.shift();
    this.showQuestion();
    // Asked from the file tree, which keeps the keyboard.
    if (question?.dialog.type !== "deletePath") this.focusTerminal();
    return question;
  }

  async confirmDialog(alternative = false): Promise<void> {
    await this.answerAll()?.confirm(alternative);
  }

  async discardDialog(): Promise<void> {
    await this.answerAll()?.discard?.();
  }

  private answerAll(): Question | undefined {
    const question = this.answer();
    // Nothing else is worth asking while the application closes; each is told no.
    if (question?.dialog.type === "closeApp") {
      const waiting = this.questions;
      this.questions = [];
      this.showQuestion();
      for (const other of waiting) other.cancel?.();
    }
    return question;
  }

  cancelDialog(): void {
    this.answer()?.cancel?.();
  }

  /** Deferred, so that the page has finished removing whatever had the focus. */
  focusTerminal(): void {
    setTimeout(() => {
      const page = typeof document === "undefined" ? null : document;
      // An open menu keeps the keyboard until it is closed.
      if (page?.querySelector("[role='menu']")) return;
      const { dialog, settingsOpen, sessionsOpen, snapshot, quickOpen } = this.current;
      const active = page?.activeElement;
      // A field of the editor is left behind when a terminal comes up.
      const file = !!activeTab(activeProject(snapshot))?.file;
      const typing = !!active?.matches("input, select") && (file || !active.closest(".editing"));
      if (!typing && !dialog && !settingsOpen && !sessionsOpen && !quickOpen) this.focusContent();
    });
  }

  /** The editor of a file tab, otherwise the terminal. */
  focusContent(): void {
    if (activeTab(activeProject(this.current.snapshot))?.file) this.editorFocus?.();
    else this.terminals?.focusVisible();
  }

  // Settings and Claude sessions

  openSettings(at: AppState["settingsAt"] = null): void {
    this.patch({ settingsOpen: true, settingsAt: at, quickOpen: null });
  }

  closeSettings(): void {
    if (!this.current.settingsOpen) return;
    this.patch({ settingsOpen: false });
    this.focusTerminal();
  }

  // About

  openUrl(url: string): Promise<void> {
    return this.guard(this.backend.openUrl(url));
  }

  aboutInfo() {
    return this.guard(this.backend.aboutInfo());
  }

  aboutClaude() {
    return this.guard(this.backend.aboutClaude());
  }

  openDataFolder(): Promise<void> {
    return this.guard(this.backend.openDataFolder());
  }

  checkForUpdate() {
    return this.guard(this.backend.updateCheck());
  }

  /** Null once saved, otherwise why the backend refused. */
  async saveSettings(next: Settings): Promise<string | null> {
    try {
      const settings = await this.backend.settingsSave(next);
      this.onSettings(settings);
      return null;
    } catch (error) {
      return String(error);
    }
  }

  /** Asks first. Resolves with whether the profile was removed. */
  deleteProfile(id: string): Promise<boolean> {
    const { settings, snapshot, dialog } = this.current;
    const profile = settings?.profiles.find((p) => p.id === id);
    if (!profile || id === SHELL_ID || dialog) return Promise.resolve(false);
    const tabs = snapshot?.projects.flatMap((p) => p.tabs).filter((t) => t.profileId === id).length ?? 0;
    return new Promise((done) => {
      this.ask({
        dialog: { type: "deleteProfile", name: profile.name, tabs, isDefault: settings!.defaultProfileId === id },
        confirm: async () => done(await this.settingsForms.remove(id)),
        cancel: () => done(false),
        relevant: () => true,
      });
    });
  }

  // Profiles set up with fields

  /** Writes nothing; rejects with why there is no preview. */
  profilePreview(profile: Profile): Promise<ProfilePreview> {
    return this.backend.profilePreview(profile);
  }

  claudeCapabilities(program: string, path: string | null): Promise<ClaudeCapabilities> {
    return this.backend.claudeCapabilities(program, path);
  }

  async pickProfileFile(): Promise<string | null> {
    return (await this.guard(this.backend.pickFile())) ?? null;
  }

  async pickProfileFolder(): Promise<string | null> {
    return (await this.guard(this.backend.pickFolder())) ?? null;
  }

  /** Asks about secrets first; resolves once the file is written or nothing is to be. */
  exportProfiles(ids: string[]): Promise<void> {
    const profiles = this.current.settings?.profiles.filter((p) => ids.includes(p.id) && p.id !== SHELL_ID) ?? [];
    if (!profiles.length || this.current.dialog) return Promise.resolve();
    const write = async (withVariables: boolean) => {
      await this.settingsForms.attempt(() => this.backend.profilesExport(profiles.map((p) => p.id), withVariables));
    };
    const secret = profiles.filter(hasSecrets);
    // With nothing secret there is nothing to leave out.
    if (!secret.length) return write(true);
    return new Promise((done) => {
      this.ask({
        dialog: { type: "exportProfiles", names: secret.map((p) => p.name) },
        confirm: async (include) => {
          await write(include);
          done();
        },
        cancel: done,
        relevant: () => true,
      });
    });
  }

  /** Shows what the file holds before anything is saved. */
  async importProfiles(): Promise<void> {
    if (this.current.dialog || this.readingImport) return;
    this.readingImport = true;
    let found: ProfilesImport | null = null;
    await this.settingsForms.attempt(async () => (found = await this.backend.profilesImportRead()));
    this.readingImport = false;
    const read = found as ProfilesImport | null;
    if (!read || this.current.dialog) return;
    await new Promise<void>((done) => {
      this.ask({
        dialog: { type: "importProfiles", ...read },
        confirm: async () => {
          await this.settingsForms.add(read.profiles);
          done();
        },
        cancel: done,
        relevant: () => true,
      });
    });
  }

  async shellsAvailable(): Promise<string[]> {
    return (await this.guard(this.backend.shellsAvailable())) ?? [];
  }

  /** One for as long as the page: what an action led to survives closing Settings. */
  hookPanel(): HookPanel {
    return (this.hooks ??= new HookPanel(this.backend));
  }

  async openSession(projectId: string, profileId: string, sessionId: string): Promise<void> {
    // A second click before the answer would ask for a second tab.
    if (this.openingSession) return;
    this.openingSession = true;
    this.hideSessions();
    try {
      await this.command(this.backend.sessionOpen(projectId, profileId, sessionId));
    } finally {
      this.openingSession = false;
    }
    this.focusTerminal();
  }

  // Past sessions

  /** What deleting them would do; undefined when that could not be asked. */
  planDelete(ids: string[]): Promise<DeletePlan[] | undefined> {
    return this.guard(this.backend.sessionsDeletePlan(ids));
  }

  /** Asks first; the sessions that may not be deleted are only named. */
  async deleteSessions(ids: string[]): Promise<void> {
    if (!ids.length || this.current.dialog || this.planningDelete) return;
    this.planningDelete = true;
    const plans = await this.planDelete(ids);
    this.planningDelete = false;
    if (!plans?.length || this.current.dialog) return;
    const back = () => this.past.focusRow(this.rowOf(ids[0]));
    this.ask({
      dialog: { type: "deleteSessions", plans },
      confirm: () => this.removeSessions(plans),
      cancel: back,
      relevant: () => true,
    });
  }

  private rowOf(id: string): number {
    return Math.max(0, get(this.past.state).sessions.findIndex((s) => s.id === id));
  }

  private async removeSessions(plans: DeletePlan[]): Promise<void> {
    const going = plans.filter((p) => !p.blocked);
    if (!going.length) return;
    const row = Math.min(...going.map((p) => this.rowOf(p.id)));
    const results = await this.guard(this.backend.sessionsDelete(going.map((p) => p.id)));
    for (const { id, error } of results ?? []) {
      const title = plans.find((p) => p.id === id)?.title ?? "Untitled session";
      if (error) this.notify(`Could not delete "${title}": ${error}`);
    }
    this.past.clearSelection();
    await this.past.load();
    this.past.focusRow(Math.min(row, get(this.past.state).sessions.length - 1));
  }

  copyText(text: string): void {
    void navigator.clipboard.writeText(text).catch((e) => this.notify(`Could not copy: ${e}`));
  }

  async revealSession(id: string): Promise<void> {
    await this.guard(this.backend.sessionReveal(id));
  }

  // Copy and paste

  private isClaudeTab(tabId: string): boolean {
    const { snapshot, settings } = this.current;
    const tab = snapshot?.projects.flatMap((p) => p.tabs).find((t) => t.id === tabId);
    return !!tab && !!settings && profileOf(settings.profiles, tab.profileId)?.kind === "claude";
  }

  private async pasteClipboard(tabId: string): Promise<void> {
    const found = await this.guard(readClipboard(navigator.clipboard));
    if (found) this.onPaste(tabId, found.text, found.hasImage);
  }

  private onPaste(tabId: string, raw: string, hasImage: boolean): void {
    const session = this.terminals?.get(tabId);
    const { snapshot, settings, dialog } = this.current;
    const tab = snapshot?.projects.flatMap((p) => p.tabs).find((t) => t.id === tabId);
    if (!session || session.stopped || !settings || !tab || dialog) return;
    const bracketed = session.view.bracketedPaste;
    const text = trimPaste(sanitizePaste(raw), bracketed);
    const decision = decidePaste({ text, hasImage, confirmSetting: settings.confirmMultilinePaste, bracketed });
    if (decision === "image") session.input(IMAGE_PASTE);
    else if (decision === "paste") session.paste(text);
    else if (decision === "confirm") {
      const generation = session.generation;
      this.ask({
        dialog: { type: "paste", ...preview(text) },
        confirm: () => {
          // Not into a shell that was restarted while the question was open.
          if (session.generation === generation) session.paste(text);
        },
        relevant: (next) => hasTab(next, tabId),
      });
    }
  }

  /** What Windows Terminal has, for the settings screen to show before it is applied. */
  async previewImport(): Promise<{ found: AppearanceImport | null } | { error: string }> {
    try {
      return { found: await this.backend.appearanceImportPreview() };
    } catch (error) {
      return { error: String(error) };
    }
  }

  // Zoom

  /** For every terminal of the window, until Ctrl+0 or another saved size. */
  zoom(zoom: Zoom): void {
    const { settings, settingsOpen, sessionsOpen, dialog } = this.current;
    if (!settings || settingsOpen || sessionsOpen || dialog) return;
    if (!this.fontZoom.step(settings.fontSize, zoom)) return;
    const shown = this.fontZoom.over(settings);
    this.patch({ fontSize: shown.fontSize });
    this.terminals?.configure(shown);
  }

  // Shortcuts that change what is shown

  async run(shortcut: Shortcut): Promise<void> {
    const { snapshot, sessionsOpen } = this.current;
    const project = activeProject(snapshot);
    // Behind the Sessions view there is no tab the user means to close.
    const tab = shortcut.type === "closeTab" && sessionsOpen ? undefined : activeTab(project);
    if (shortcut.type === "zoom") this.zoom(shortcut.zoom);
    else if (shortcut.type === "newTab") await this.newTab();
    else if (shortcut.type === "closeTab" && tab) await this.closeTab(tab.id);
    else if (shortcut.type === "stepTab" && project && tab) {
      // Through what the bar shows: the hidden tabs of a collapsed group are passed over.
      const shown = visibleTabs(project, tab.id);
      const count = shown.length;
      const next = shown[(shown.indexOf(tab) + shortcut.by + count) % count];
      await this.activateTab(next.id);
    } else if (shortcut.type === "project") {
      const target = snapshot?.projects[shortcut.index];
      if (target) await this.activateProject(target.id);
    }
  }

  resizeSidebar(width: number): void {
    const sidebarWidth = Math.round(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, width)));
    this.patch({ sidebarWidth });
    this.savePanels();
  }

  resizeFiles(height: number): void {
    const filesHeight = Math.round(Math.min(FILES_MAX, Math.max(FILES_MIN, height)));
    this.patch({ filesHeight });
    this.savePanels();
  }

  private savePanels(): void {
    clearTimeout(this.panelsTimer);
    this.panelsTimer = setTimeout(() => {
      this.panelsTimer = undefined;
      const { snapshot, sidebarWidth, filesHeight } = this.current;
      const panels = snapshot?.panels;
      if (panels) void this.command(this.backend.panelsSet({ ...panels, sidebarWidth, filesHeight }));
    }, PANELS_DEBOUNCE_MS);
  }
}

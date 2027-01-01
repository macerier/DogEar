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
  FoundShell,
  DeletePlan,
  ColorScheme,
  FileDrag,
  FileTab,
  Notice as BackendNotice,
  NoticeCleared,
  OpenAt,
  Profile,
  ProfilePreview,
  ProfilesImport,
  Project,
  PtyExit,
  Seen,
  Settings,
  SidebarSection,
  Snapshot,
  Tab,
  TabStatus,
} from "../contract";
import type { FilesBackend, OpenedDefault, ResolvedPath } from "../files/contract";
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
import { canSplit, layout, neighbour, type Box } from "../panes/geometry";
import type { Dragged as PaneDragged, PaneDrop } from "../panes/zones";
import { isSplit, nodeAt, type PaneNode, type Side } from "../panes/tree";
import { TerminalManager } from "../terminal/manager";
import { readClipboard } from "../terminal/clipboard";
import type { FileTarget } from "../terminal/filePaths";
import type { Shortcut } from "../terminal/keys";
import { claudeIn, offerFor, ownShellOf, shellOf, startsWsl, terminalPaths, type DragSource, type DropOffer, type ZoneKind } from "./fileDrop";
import type { CopyCheck, CopyFailure, CopyReport, OnConflict, PathKind } from "../contract";
import { decidePaste, IMAGE_PASTE, preview, sanitizePaste, trimPaste } from "../terminal/paste";
import type { Size, TerminalView, ViewEvents } from "../terminal/view";
import { FontZoom, type Zoom } from "../terminal/zoom";
import { nextColor, nextGroupName, stepGroupMove, stepTabMove, visibleTabs, type Move } from "./groups";
import {
  nextProjectGroupName,
  stepProjectGroupMove,
  stepProjectMove,
  visibleProjects,
} from "./projectGroups";
import { HookPanel } from "./hookPanel";
import {
  clampHeight,
  defaultOrder,
  defaultSections,
  moveSection,
  patchSection,
  sectionOf,
  sectionOpen,
  withSections,
  type SectionId,
} from "./sections";
import { describeNotice, PERSISTENT_NOTICES, whyNotStopped } from "./notices";
import {
  areaOf,
  contentRects,
  expectedRects,
  fitsSplit,
  keyOfPanes,
  paneDropAt,
  panesOnScreen,
  rectsKey,
  staysMaximised,
  tabsInPanes,
  tabsOnScreen,
  type AreaSize,
  type Dragged,
  type Rects,
} from "./paneArea";
import {
  ASK_ABOVE,
  barOrder,
  changedSince,
  interrupts,
  kindsOf,
  otherTabs,
  tabsAfter,
  type Kind,
  type Shown,
} from "./closing";
import { asked, goneTo, inPane, paneNow, PaneFocus, type Aim, type Asked } from "./paneFocus";
import { paneBeside, PaneOrder } from "./paneOrder";
import { HISTORY_SAVE_MS } from "../terminal/session";
import { PastSessions } from "./pastSessions";
import { searchable, SessionSearch } from "./sessionSearch";
import { focusOf } from "./keyboard";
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
import { Looks } from "./seen";
import { Stage } from "./stage";
import {
  areaIdOf,
  MAIN,
  projectSurface,
  surfaceOf,
  surfacesOf,
  surfaceWith,
  windowOf,
  type Surface,
  windowSurface,
  type SurfaceId,
} from "./surface";
import { conditions, countsOf, idleText, isDue } from "./status";
import { WorkWindows, type WindowOpener } from "./workWindows";

export const SIDEBAR_MIN = 160;
export const SIDEBAR_MAX = 720;
/** Once what was just rendered is on screen. */
const afterPaint = (run: () => void) =>
  typeof requestAnimationFrame === "function"
    ? requestAnimationFrame(() => setTimeout(run))
    : setTimeout(run);
/** How many files of a project the Ctrl+P box offers as recent. */
const RECENT = 20;
const PANELS_DEBOUNCE_MS = 300;
/** Of the tab bar, which a window has above its panes. */
const BAR_HEIGHT = 32;
/** Longest the keyboard is held for a window that is on its way. */
const HOLD_MS = 5000;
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
  | {
      type: "closeApp";
      items: BusyItem[];
      behind?: Behind;
      files?: string[];
      /** Deleted files whose text would not be there at the next start. */
      gone?: string[];
      keep?: "off" | "failed" | "lost";
    }
  /** `changed`: asked again, since the group is not the one asked about. `mixed`: it holds files. */
  | {
      type: "closeGroup";
      name: string;
      tabs: number;
      /** What needs attention, by kind; `files` says again that some are unsaved. */
      kinds: Kind[];
      behind?: Behind;
      files?: string[];
      /** Some of the tabs are Claude sessions. */
      claude?: boolean;
      mixed?: boolean;
      changed?: boolean;
    }
  /** `claude stop` runs for these many sessions; nothing is closed until it has. */
  | { type: "stopping"; count: number }
  /** Several tabs of one project; `name` is that of the project when all of them close. */
  | {
      type: "closeTabs";
      name?: string;
      tabs: number;
      kinds: Kind[];
      behind?: Behind;
      files?: string[];
      claude?: boolean;
    }
  /** `hours` when they were picked by their idle time rather than by hand. */
  | { type: "closeSessions"; hours: number | null; items: ListedSession[]; behind?: Behind }
  | { type: "paste"; lines: number; shown: string; hidden: number }
  /** Folders dropped on the list of projects, or on a project group there. */
  | { type: "addProjects"; paths: string[]; groupId?: string }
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
  /** A file that Windows would run, asked before it is opened. */
  | { type: "runFile"; path: string }
  | { type: "importProfiles"; profiles: Profile[]; notes: string[] }
  /** A file or folder of the tree; `unsaved` counts the open files with unsaved text in it. */
  | { type: "deletePath"; path: string; kind: "dir" | "file"; unsaved: number };

/** The dialogs that can list unsaved files. */
type DialogOfTabs = Extract<
  Dialog,
  { type: "closeTab" | "removeProject" | "closeApp" | "closeGroup" | "closeTabs" }
>;

/** What `unlessBusy` found in the tabs it asks about. */
/** The keyboard of a tab on its way to another window. */
interface Carried {
  tab: string;
  /** The window it waits for, once the move itself has ended. */
  to: string | null;
  from: string;
  dest: string | null;
  /** The user has been out of the window it left. */
  left: boolean;
}

interface Found {
  /** Without the windows on background sessions. */
  busy: BusyTab[];
  gone: string[];
  /** Their background sessions. */
  listed: BackgroundListed[];
}

/** Of what runs in the tabs, what is worth a question; it may also add to it. */
type Worth = (busy: BusyTab[], listed: BackgroundListed[]) => BusyTab[];

/**
 * Stops the background sessions the user chose to stop, of all the tabs or of `closing`. Resolves
 * with the tabs whose session was stopped; null: nothing may close.
 */
type Stop = (closing?: string[]) => Promise<string[] | null>;

/** A dialog that is shown or waits for its turn. */
interface Question {
  dialog: Dialog;
  /** The window it was asked for in. */
  window?: string;
  /** `alternative` is the second way to accept, where the dialog has one. */
  confirm(alternative: boolean): void | Promise<void>;
  /** "Don't save", or "Close and keep for next time". */
  discard?(): void | Promise<void>;
  cancel?(): void;
  /** False once what it asks about is gone. */
  relevant(snapshot: Snapshot): boolean;
}

/** The tabs of the projects whose folder is gone. */
const missingTabs = (snapshot: Snapshot | null): Set<string> =>
  new Set(snapshot?.projects.filter((p) => p.missing).flatMap((p) => p.tabs.map((t) => t.id)));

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
  /** Of the sidebar, in the order shown. */
  sections: SidebarSection[];
  /** The Ctrl+P box, while it is open. */
  quickOpen: { root: string | null; projectId: string | null; recent: string[]; window: string } | null;
  dialog: Dialog | null;
  /** The window the dialog belongs to: where it was asked for. */
  dialogIn: string;
  /** A copy into a tree that has lasted long enough to be shown. */
  copying: { name: string; files: number } | null;
  notices: Notice[];
  settingsOpen: boolean;
  /** The legend of the marks, over the main window. */
  legendOpen: boolean;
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
  /** By surface: the pane of the active tab fills the area for a while. */
  maximised: Record<string, boolean>;
  /** By window: it has the focus of the system. */
  focused: Record<string, boolean>;
  /** Marked since the page loaded; null: marked unread. */
  seen: Record<string, Seen | null>;
  /** As shown, zoom included; for the editor. */
  fontSize: number;
}

/** What the menu of a tab can offer about panes. */
export interface PaneOptions {
  /** Why it cannot be split that way; null when it can. */
  right: string | null;
  down: string | null;
  /** The tab is in a pane of a split area. */
  split: boolean;
  maximised: boolean;
}

/** The paths of every split of a tree, each as the child indexes from the root. */
const splitPaths = (node: PaneNode, path: number[] = []): number[][] =>
  isSplit(node) ? [path, ...node.children.flatMap((c, i) => splitPaths(c, [...path, i]))] : [];

export interface Environment {
  tabId: string;
  /** The element its terminal is made in. */
  host: HTMLElement;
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
    sections: defaultSections(),
    quickOpen: null,
    dialog: null,
    dialogIn: MAIN,
    copying: null,
    notices: [],
    settingsOpen: false,
    legendOpen: false,
    settingsAt: null,
    sessionsOpen: false,
    sessionsFilter: "all",
    sessionsNote: "",
    statuses: {},
    behind: {},
    asked: {},
    busy: {},
    openProjects: {},
    maximised: {},
    focused: {},
    seen: {},
    fontSize: 14,
  });
  private planningDelete = false;
  readonly past = new PastSessions((projectId) => this.backend.sessionsList(projectId));
  readonly search = new SessionSearch({
    sessionsSearch: (...args) => this.backend.sessionsSearch(...args),
    sessionsSearchCancel: (id) => this.backend.sessionsSearchCancel(id),
  });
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
  readonly chords = new ChordWatch();
  /** By project, the files last shown, the latest first. */
  private recent = new Map<string, string[]>();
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
  /** By the tab made for a file in a split project: the tab whose pane it took. */
  private displaced = new Map<string, string>();
  /** The call to the watcher that has not been sent yet. */
  private watching: Promise<void> | null = null;
  private savingOff = false;

  /** The main window; it is there from the start. */
  readonly main = new Stage(MAIN);
  /** Every window the page holds, the main one first. */
  private stages: Stage[] = [this.main];
  /** The one that has, or last had, the focus of the system. */
  private keyboard = this.main;
  /** How a secondary window is opened; without it the tabs of windows are nowhere on screen. */
  openWindow: WindowOpener | null = null;
  /** Made for the first one. */
  private windows: WorkWindows | null = null;
  /** The main window is on screen, so the others may come. */
  private windowsDue = false;
  /**
   * A tab on its way to another window: until it has the keyboard there, no other terminal has it.
   * `to`: the window that is still to be opened.
   */
  private carried: Carried | null = null;
  /** The panes last expected for tabs that are not on screen, as text. */
  private expected = "{}";
  /** The files in panes on screen. */
  private filesOnScreen = new Set<string>();
  private readonly focusing = new PaneFocus();
  private readonly paneOrder = new PaneOrder();
  /** A new terminal for a split is on its way. */
  private splitting = false;
  /** A tab or a group that the tab bar is asked to rename. */
  readonly renameAsked = writable<string | null>(null);
  /** The last snapshot as it came; the state may show the focus elsewhere. */
  private received: Snapshot | null = null;

  /** Surfaces displayed at least once; only their tabs run. */
  private shown = new Set<SurfaceId>();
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
  /** Saves not answered yet; until then a snapshot may hold older panels than the page. */
  private panelsSending = 0;
  /** The list of past sessions is not read before the first paint. */
  private pastHeld = true;
  private polling = false;
  /** What the window was last told. */
  private badge = "";
  private readonly looks = new Looks(() => this.patch({}));

  private readingImport = false;

  constructor(
    private backend: Backend,
    private createView: AppViewFactory,
    private filesBackend: FilesBackend,
  ) {
    // What the list picks among are its rows, the results while there is a search.
    this.search.state.subscribe((s) =>
      this.past.setShown(searchable(s.text) ? s.results.slice(0, s.limit).map((r) => r.session) : null),
    );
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
    let marked: [string, Seen][] = [];
    this.state.update((s) => {
      const next = { ...s, ...change };
      marked = this.seenNow(next);
      return marked.length ? { ...next, seen: { ...next.seen, ...Object.fromEntries(marked) } } : next;
    });
    for (const mark of marked) void this.command(this.backend.tabSeen(...mark));
  }

  /** The tabs in front of the user, of which what they wait with has just been seen. */
  private seenNow(state: AppState): [string, Seen][] {
    const tabs = this.stages.flatMap((stage) => {
      const covered = stage === this.main && (state.sessionsOpen || state.settingsOpen);
      if (!state.focused[stage.window] || covered) return [];
      const surface = stage.surface(state.snapshot);
      const ids = tabsOnScreen(surface, state.maximised);
      return surface?.tabs.filter((t) => ids.includes(t.id)) ?? [];
    });
    this.looks.at(tabs.map((t) => t.id));
    const { settings } = state;
    if (!tabs.length || !settings) return [];
    const now = Date.now();
    const all = conditions(tabs, settings.profiles, state, now);
    return tabs.flatMap((tab): [string, Seen][] => {
      const { indicator, since, seen } = all[tab.id];
      const waits = ["attention", "waiting", "idle"].includes(indicator);
      if (!waits || seen || !this.looks.sees(tab.id, since)) return [];
      return [[tab.id, { sessionId: tab.claudeSessionId, at: Math.max(now, since ?? 0) }]];
    });
  }

  /** A window got or lost the focus of the system. */
  setFocused(focused: boolean, stage = this.main): void {
    if (this.wentTo(focused, stage)) {
      this.keyboardTaken();
      this.focusTerminal(stage);
    }
    if (focused && this.stages.length > 1) {
      // What had the keyboard here was blurred while this window waited for a dialog in another.
      const { page } = stage;
      if (page && page.activeElement === page.body) this.focusTerminal(stage);
    }
    if (focused && stage !== this.keyboard) {
      this.keyboard = stage;
      this.terminals?.focusWindow(stage.window);
      this.followFile(this.current.snapshot);
    }
    const before = this.current.focused;
    if (focused !== !!before[stage.window]) this.patch({ focused: { ...before, [stage.window]: focused } });
  }

  // Windows

  /**
   * A secondary window whose panes are about to be shown. What is on its surface comes on screen
   * once the stage has its host and `setArea` its size.
   */
  addStage(window: string): Stage {
    const known = this.stages.find((s) => s.window === window);
    if (known) return known;
    const stage = new Stage(window);
    this.stages = [...this.stages, stage];
    return stage;
  }

  /**
   * Before the window goes: its terminals are in the main one after this. Its tabs are nowhere on
   * screen until a snapshot says otherwise.
   */
  removeStage(stage: Stage): void {
    if (stage === this.main || !this.stages.includes(stage)) return;
    this.stages = this.stages.filter((s) => s !== stage);
    if (this.keyboard === stage) {
      this.keyboard = this.main;
      this.terminals?.focusWindow(MAIN);
    }
    const { [stage.window]: _, ...focused } = this.current.focused;
    const { dialogIn, quickOpen } = this.current;
    for (const question of this.questions) if (question.window === stage.window) question.window = MAIN;
    this.patch({
      focused,
      ...(dialogIn === stage.window && { dialogIn: MAIN }),
      ...(quickOpen?.window === stage.window && { quickOpen: null }),
    });
    this.place();
  }

  private followWindows(snapshot: Snapshot): void {
    if (!this.openWindow || !this.windowsDue || (!this.windows && !snapshot.windows.length)) return;
    this.windows ??= new WorkWindows(this.openWindow, (id, error) => void this.giveUpWindow(id, error));
    this.windows.follow(snapshot.windows.map((w) => w.id));
  }

  private async giveUpWindow(id: string, error: unknown): Promise<void> {
    console.error("Window not opened", error);
    this.notify("A window could not be opened, so its tabs are back in the main one.");
    const carried = this.awaits(id) ? this.carried : null;
    if (carried) carried.to = null;
    await this.command(this.backend.windowClose(id));
    if (!carried || this.carried !== carried) return;
    await this.activateTab(carried.tab);
    this.land(carried);
  }

  // The keyboard of a tab that changes window

  /** Whether the keyboard is on its way to that window. */
  awaits(window: string): boolean {
    return !!this.carried && this.windowOfTab(this.carried.tab) === window;
  }

  /** What that window shows is on screen. */
  arrived(stage: Stage): void {
    if (!this.awaits(stage.window)) return;
    this.carried = null;
    this.focusTerminal(stage);
  }

  /** The user has said where the keyboard is to be. */
  keyboardTaken(): void {
    this.carried = null;
  }

  /** What gets the keyboard by itself while a tab is on its way loses it again. */
  keepOff(target: EventTarget | null): void {
    const focus = this.carried && focusOf(target);
    if (focus === "terminal" || focus === "editor") (target as HTMLElement).blur();
  }

  /**
   * Whether the user has gone to a window while the keyboard was on its way: to one that is neither
   * where the tab goes nor where it was, or back to that one after leaving it.
   */
  private wentTo(focused: boolean, stage: Stage): boolean {
    const { carried } = this;
    if (!carried) return false;
    const source = stage.window === carried.from;
    if (!focused) {
      if (source) carried.left = true;
      return false;
    }
    const now = this.windowOfTab(carried.tab);
    const destination = carried.dest ?? (now === carried.from ? null : now);
    return stage.window !== destination && (!source || carried.left);
  }

  /** `dest`: the window the tab goes to, when that is known before it has left. */
  private async carry(tab: string, move: () => Promise<void>, dest: string | null = null): Promise<void> {
    const carried: Carried = { tab, to: null, from: this.windowOfTab(tab), dest, left: false };
    this.carried = carried;
    // A window that never comes must not keep the keyboard.
    setTimeout(() => {
      if (this.carried !== carried) return;
      this.carried = null;
      this.focusTerminal();
    }, HOLD_MS);
    for (const page of this.pages()) this.keepOff(page.activeElement);
    try {
      await move();
    } finally {
      this.land(carried);
    }
  }

  /** The move has ended: the keyboard goes to the tab, or waits for its window. */
  private land(carried: Carried): void {
    if (this.carried !== carried) return;
    const window = this.windowOfTab(carried.tab);
    const stage = this.stages.find((s) => s.window === window);
    if (!stage && this.openWindow) return void (carried.to = window);
    this.carried = null;
    this.focusTerminal(stage ?? this.main);
  }

  private followCarried(tabs: ReadonlySet<string>): void {
    const { carried } = this;
    if (!carried) return;
    if (!tabs.has(carried.tab)) {
      this.carried = null;
      this.focusTerminal();
    } else if (carried.to !== null && this.windowOfTab(carried.tab) !== carried.to) this.land(carried);
  }

  /** To the front, unless the user is in it: something in it was asked for from another window. */
  bringToFront(window: string = MAIN): void {
    if (this.stages.length < 2 || window === this.keyboard.window) return;
    // One that is still opening, or has just gone, needs no word.
    void this.backend.windowFocus(window === MAIN ? null : window).catch(() => {});
  }

  /** True when a question waits in another window, which then comes to the front. */
  goToDialog(stage: Stage): boolean {
    const { dialog, dialogIn } = this.current;
    if (!dialog || dialogIn === stage.window) return false;
    this.bringToFront(dialogIn);
    return true;
  }

  nameWindow(stage: Stage, title: string): void {
    void this.backend.windowTitle(stage.window, `${title} - DogEar`).catch(() => {});
  }

  /** The program in it goes on, and the keyboard follows it. */
  async moveToNewWindow(tabId: string): Promise<void> {
    const change = () => this.command(this.backend.tabToWindow(tabId, null));
    await this.carry(tabId, () => this.focusing.run(change, this.windowOfTab(tabId)));
  }

  async moveToMain(tabId: string): Promise<void> {
    const move = async () => {
      // First: with the window gone, Windows might bring another application to the front.
      if (this.windowOfTab(tabId) !== MAIN) this.bringToFront();
      await this.focusing.run(() => this.command(this.backend.tabToMain(tabId)), this.windowOfTab(tabId), MAIN);
      await this.activateTab(tabId);
    };
    await this.carry(tabId, move, MAIN);
  }

  /** The tabs of the project that are in other windows; the first of them is shown. */
  async bringTabsBack(projectId: string): Promise<void> {
    const project = this.current.snapshot?.projects.find((p) => p.id === projectId);
    const away = project?.tabs.filter((t) => this.windowOfTab(t.id) !== MAIN).map((t) => t.id) ?? [];
    for (const id of away.reverse()) {
      await this.focusing.run(() => this.command(this.backend.tabToMain(id)), this.windowOfTab(id), MAIN);
    }
    this.focusTerminal(this.main);
  }

  // Drags between windows and out of them

  /** The documents of the windows on screen. */
  pages(): Document[] {
    return this.stages.flatMap((stage) => stage.page ?? []);
  }

  /**
   * The window of the application under (x, y), a point of `from` that may lie outside it, and
   * the point as that window has it; null over nothing of ours. `unknown`: it could not be told,
   * or that window is still opening.
   */
  async windowAt(
    from: Stage,
    x: number,
    y: number,
  ): Promise<{ stage: Stage; x: number; y: number } | "unknown" | null> {
    // With the main one alone there is nothing to ask about.
    const own = from.page?.defaultView;
    if (!own || (this.stages.length < 2 && !this.current.snapshot?.windows.length)) return null;
    const source = from === this.main ? null : from.window;
    const scaled = (value: number) => Math.round(value * own.devicePixelRatio);
    const found = await this.backend.windowAt(source, scaled(x), scaled(y)).catch(() => "unknown" as const);
    if (found === "unknown" || !found) return found;
    const stage = this.stages.find((s) => s.window === (found.window ?? MAIN));
    const scale = stage?.page?.defaultView?.devicePixelRatio;
    return stage && scale ? { stage, x: found.x / scale, y: found.y / scale } : "unknown";
  }

  /** Whether the tab is all that its secondary window holds. */
  aloneInWindow(tabId: string): boolean {
    const windows = this.current.snapshot?.windows ?? [];
    return windows.some((w) => w.tabs.length === 1 && w.tabs[0] === tabId);
  }

  /** A tab that was let go over nothing of ours, at (x, y) of the window `from`. */
  async dropOutside(tabId: string, from: Stage, x: number, y: number): Promise<void> {
    const own = from.page?.defaultView;
    if (!own) return;
    const scaled = (value: number) => Math.round(value * own.devicePixelRatio);
    // The new window keeps the size the tab has, with its bar above.
    const pane = this.stageOfTab(tabId);
    const box = pane && get(pane.rects)[tabId];
    const size: [number, number] | null = box ? [box.width, box.height + BAR_HEIGHT] : null;
    const alone = this.aloneInWindow(tabId);
    const window = this.windowOfTab(tabId);
    const source = from === this.main ? null : from.window;
    const drop = () => this.command(this.backend.tabDropOutside(tabId, source, scaled(x), scaled(y), size));
    // A window of one tab only moves: the keyboard is where it was.
    if (!alone) return this.carry(tabId, () => this.focusing.run(drop, window));
    await this.focusing.run(drop, window);
    this.bringToFront(window);
    this.focusTerminal(this.stageOfTab(tabId));
  }

  /**
   * What a release at `at`, a point of the panes of `stage`, does with a tab that comes from
   * another window, and the zone that shows it; null where it does nothing.
   */
  awayDrop(at: { x: number; y: number }, dragged: PaneDragged, stage: Stage): { rect: Box; run(): void } | null {
    const { dialog, sessionsOpen, settingsOpen, legendOpen, snapshot } = this.current;
    if (dialog || (stage === this.main && (sessionsOpen || settingsOpen || legendOpen))) return null;
    const { tab } = dragged;
    const surface = this.surfaceIn(stage);
    const here = !!surface?.tabs.some((t) => t.id === tab);
    const project = this.projectOfTab(tab);
    if (!here && stage === this.main && (project?.id !== snapshot?.activeProjectId || !activeTab(surface))) {
      // To its own project, which comes up, and to no other.
      if (this.windowOfTab(tab) === MAIN || !stage.size) return null;
      return { rect: { x: 0, y: 0, ...stage.size }, run: () => void this.moveToMain(tab) };
    }
    const drop = this.dropPlace(at, dragged, stage, tab);
    if (!drop) return null;
    return {
      rect: drop.rect,
      run: () =>
        void this.carry(tab, () => {
          this.bringToFront(stage.window);
          return drop.op.type === "split"
            ? this.splitPane(drop.target, drop.op.side, tab)
            : this.placeTab(drop.target, tab);
        }, stage.window),
    };
  }

  /**
   * A tab from another window let go on the bar of `stage`: in a secondary window before that
   * tab; in the main one where `move` says, if its project is the one on screen.
   */
  async dropOnBar(tabId: string, stage: Stage, before: string | null, move?: Move): Promise<void> {
    if (stage === this.main) {
      if (this.windowOfTab(tabId) !== MAIN) await this.moveToMain(tabId);
      if (move) await this.move(move);
      return;
    }
    await this.moveToWindow(tabId, stage.window);
    await this.moveInWindow(tabId, before);
  }

  /** To a secondary window that is there. The program goes on, and the keyboard follows it. */
  async moveToWindow(tabId: string, window: string): Promise<void> {
    const from = this.windowOfTab(tabId);
    if (from === window) {
      this.bringToFront(window);
      return this.focusTerminal(this.stages.find((s) => s.window === window));
    }
    const change = () => this.command(this.backend.tabToWindow(tabId, { window }));
    await this.carry(tabId, () => {
      this.bringToFront(window);
      return this.focusing.run(change, from, window);
    }, window);
  }

  /** The window an element, a document or an event target is in; the main one if in none. */
  stageOf(target: EventTarget | null): Stage {
    return this.stages.find((s) => s.holds(target)) ?? this.main;
  }

  /** The window that shows the surface, or would; undefined while that window is not there. */
  private stageFor(id: SurfaceId): Stage | undefined {
    const window = windowOf(id);
    return this.stages.find((s) => s.window === window);
  }

  private stageOfTab(tabId: string): Stage | undefined {
    const surface = this.surfaceWith(tabId);
    return surface && this.stageFor(surface.id);
  }

  private surfaceIn(stage: Stage): Surface | undefined {
    return stage.surface(this.current.snapshot);
  }

  private surfaceWith(tabId: string): Surface | undefined {
    return surfaceWith(this.current.snapshot, tabId);
  }

  /** The window with that tab on its surface, and the surface, if that is on screen. */
  private staged(tabId: string): { stage: Stage; surface: Surface } | null {
    for (const stage of this.stages) {
      const surface = this.surfaceIn(stage);
      if (surface?.tabs.some((t) => t.id === tabId)) return { stage, surface };
    }
    return null;
  }

  private activeIn(stage: Stage): Tab | undefined {
    return activeTab(this.surfaceIn(stage));
  }

  /** The window whose panes can show the tab; the main one for what is no tab. */
  windowOfTab(tabId: string): string {
    const surface = this.surfaceWith(tabId);
    return surface ? windowOf(surface.id) : MAIN;
  }

  /** The Sessions view lies over the panes of the main window only. */
  private uncover(stage: Stage | undefined): void {
    if (stage === this.main) this.hideSessions();
  }

  /** Counted again, and left so until the user has been away from the tab and is back. */
  async markUnread(tabId: string): Promise<void> {
    this.looks.unread(tabId);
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
      await this.backend.onMinimised(({ window, minimised }) => {
        const page = window ? this.stages.find((s) => s.window === window)?.page : document;
        page?.documentElement.toggleAttribute("data-minimised", minimised);
      });
      await this.backend.onHistoryFlush(() => void this.flushHistory());
      await this.workspace.start();
      const { snapshot, settings, windowsBuild, notices, statuses, builtinSchemes } =
        await this.backend.appBootstrap();
      const current = () => this.current.settings!;
      const shown = () => this.fontZoom.over(current());
      const environment = (tabId: string, window: string): Environment => ({
        tabId,
        host: (this.stages.find((s) => s.window === window) ?? this.main).host!,
        // Read at every use: settings can be saved while the page is open.
        get settings() {
          return shown();
        },
        windowsBuild,
        schemes: builtinSchemes,
        claudeTab: () => this.isClaudeTab(tabId),
        openUrl: (url) => void this.guard(this.backend.openUrl(url)),
        copy: (text) => this.copyText(text),
        pasteClipboard: () => void this.pasteClipboard(tabId),
        zoom: (zoom) => this.zoom(zoom),
        resolvePaths: (candidates) => this.resolvePaths(tabId, candidates),
        openPath: (target) => this.openPath(tabId, target),
      });
      this.terminals = new TerminalManager(
        this.backend,
        (tabId, events, size, window) => this.createView(tabId, events, size, environment(tabId, window)),
        {
          restart: (tabId) => void this.start(tabId),
          paste: (tabId, text, hasImage) => this.onPaste(tabId, text, hasImage),
          error: (message) => this.notify(message),
        },
        settings.webglLimit,
        (window) => this.stages.find((s) => s.window === window)?.host ?? null,
      );
      this.terminals.focusWindow(this.keyboard.window);
      // An event that overtook the answer is the newer word.
      const known = Object.fromEntries(statuses.map((s) => [s.tabId, s]));
      this.patch({
        settings,
        fontSize: settings.fontSize,
        schemes: builtinSchemes,
        sidebarWidth: snapshot.panels.sidebarWidth,
        sections: withSections(snapshot.panels, snapshot.panels.sections).sections,
        statuses: { ...known, ...this.current.statuses },
      });
      for (const notice of notices) this.onNotice(notice);
      // The first fit must see the final layout, or every launch resizes the shells.
      await tick();
      this.holdStarts = true;
      this.apply(snapshot);
      if (this.early) this.apply(this.early);
      this.early = null;
      afterPaint(() => this.releasePast());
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
      this.windowsDue = true;
      if (this.current.snapshot) this.followWindows(this.current.snapshot);
    });
  }

  /** The area of the terminals changed its size. */
  resized(stage = this.main): void {
    this.terminals?.refit(stage.window);
    if (stage === this.main) this.onResized?.();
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
    if (!isNewer(this.received, snapshot)) return;
    this.focusing.follow(this.received, snapshot);
    this.received = snapshot;
    this.render(this.focusing.over(snapshot));
  }

  /** `pressed`: the user pressed in a pane there, and that press moves the keyboard by itself. */
  private render(snapshot: Snapshot, pressed: Stage | null = null): void {
    if (!this.terminals) return;
    const previous = this.current.snapshot;
    const active = snapshot.activeProjectId;
    if (active && previous?.activeProjectId !== active) this.setProjectOpen(active, true);
    this.paneOrder.follow(previous, snapshot);
    this.syncFiles(snapshot, previous);
    this.patch({ snapshot, maximised: this.stillMaximised(previous, snapshot) });
    this.past.setProject(snapshot.activeProjectId);
    this.search.setProject(snapshot);
    if (this.panelsTimer === undefined && !this.panelsSending) {
      const { sidebarWidth } = snapshot.panels;
      const { sections } = withSections(snapshot.panels, snapshot.panels.sections);
      this.patch({ sidebarWidth, sections });
      this.syncPast();
    }
    const inMain = (this.current.quickOpen?.window ?? MAIN) === MAIN;
    if (previous?.activeProjectId !== active && inMain) this.patch({ quickOpen: null });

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
    if (project && !project.missing) this.shown.add(projectSurface(project.id));
    const terminals = this.terminals;
    const visible = () => this.stages.map((s) => terminals.visibleIn(s.window)?.tabId);
    const before = visible();
    // The terminals on screen go first: nothing may start with a size it will not have.
    this.place();
    const after = visible();
    const activated = this.followFile(snapshot);
    this.stages.forEach((stage, i) => {
      const surface = stage.surface(snapshot);
      const tab = activeTab(surface);
      const moved = activeTab(stage.surface(previous))?.id !== tab?.id;
      const newFile = !!tab?.file && (stage === this.keyboard ? activated : moved);
      if (moved && pressed !== stage && surface?.panes) this.leavePanesBut(stage, tab?.id);
      if (pressed !== stage && (before[i] !== after[i] || newFile)) this.focusTerminal(stage);
      const shownFile = tab?.file ? `${tab.id} ${tab.file.path}` : "";
      if (shownFile === stage.shownFile) return;
      stage.shownFile = shownFile;
      if (!tab?.file) return;
      if (stage === this.main) this.tree.follow(tab.file.path);
      this.noteRecent(this.projectOfTab(tab.id)!.id, tab.file.path);
    });

    this.startDue();
    this.followWindows(snapshot);
    this.followCarried(tabs);
  }

  /** The active file of the workspace is that of the window with the keyboard; true when it changed. */
  private followFile(snapshot: Snapshot | null): boolean {
    const tab = activeTab(this.keyboard.surface(snapshot));
    const file = tab?.file ? tab.id : null;
    if (get(this.workspace.state).active === file) return false;
    this.workspace.activate(file);
    return true;
  }

  // Panes

  private stillMaximised(previous: Snapshot | null, next: Snapshot): Record<string, boolean> {
    const { maximised } = this.current;
    if (!Object.keys(maximised).length) return maximised;
    const [was, now] = [surfacesOf(previous), surfacesOf(next)];
    const kept = Object.keys(maximised).filter((id) => {
      const [before, after] = [was, now].map((all) => all.find((s) => s.id === id));
      return before && after && staysMaximised(before, after);
    });
    return kept.length === Object.keys(maximised).length
      ? maximised
      : Object.fromEntries(kept.map((id) => [id, true]));
  }

  /** The windows that show something; a secondary one is ready once it has a host and a size. */
  private ready(): Stage[] {
    return this.stages.filter((s) => s === this.main || (s.host && s.size));
  }

  /** Puts what is on every surface on screen into its panes. */
  private place(): void {
    const { terminals } = this;
    if (!terminals) return;
    const { snapshot, maximised } = this.current;
    const missing = missingTabs(snapshot);
    const views = this.ready().map((stage) => {
      const surface = stage.surface(snapshot);
      const onScreen = tabsOnScreen(surface, maximised);
      const tabs = surface?.tabs.filter((t) => onScreen.includes(t.id)) ?? [];
      return { stage, surface, tabs, active: activeTab(surface)?.id ?? null };
    });
    const secondary = views.filter(({ stage }) => stage !== this.main);
    const homes = secondary.flatMap(({ stage, surface }) => surface?.tabs.map((t) => [t.id, stage.window] as const) ?? []);
    for (const { surface } of secondary) if (surface) this.shown.add(surface.id);
    terminals.assign(new Map(homes));
    const tabs = views.flatMap((v) => v.tabs);
    for (const { id, file } of tabs) if (!file && !missing.has(id)) terminals.ensure(id);
    this.showFiles(tabs.flatMap((t) => (t.file ? [t.id] : [])));

    terminals.showAll(
      views.map(({ stage, surface, active }) => {
        const { window, size } = stage;
        // Not measured yet: one pane fills the host whatever its size.
        if (!size) return { window, rects: null, focused: active && terminals.get(active) ? active : null };
        const { dragged } = stage;
        const under = dragged && surfaceOf(snapshot, dragged.surface);
        if (dragged && (!under || keyOfPanes(under.panes) !== dragged.key)) stage.dragged = null;
        const panes = surface ? panesOnScreen(surface, stage.dragged) : null;
        const full = !!surface && !!maximised[surface.id];
        const key = surface ? rectsKey(surface, panes, full, size) : "";
        if (key !== stage.placed) {
          stage.placed = key;
          stage.rects.set(surface ? contentRects(surface, panes, full, size) : {});
        }
        return { window, rects: panes ? stage.besideQuestions() : get(stage.rects), focused: active };
      }),
    );

    const onScreen = tabs.map((t) => t.id);
    const gone = new Set<SurfaceId>(snapshot?.projects.filter((p) => p.missing).map((p) => projectSurface(p.id)));
    const running = surfacesOf(snapshot).filter((s) => this.shown.has(s.id) && !gone.has(s.id));
    const expected: Rects = {};
    for (const { stage } of views) {
      const { window, size, dragged } = stage;
      const here = running.filter((s) => windowOf(s.id) === window);
      if (size) Object.assign(expected, expectedRects(here, onScreen, (s) => panesOnScreen(s, dragged), size));
    }
    const text = JSON.stringify(expected);
    if (text === this.expected) return;
    this.expected = text;
    terminals.expect(expected);
  }

  /** A file that comes on screen is read or looked at again, focused or not. */
  private showFiles(ids: string[]): void {
    // The one with the keyboard is activated.
    const active = this.activeIn(this.keyboard)?.id;
    for (const id of ids) if (id !== active && !this.filesOnScreen.has(id)) this.workspace.show(id);
    this.filesOnScreen = new Set(ids);
  }

  /** The size of the area of the terminals. One without a size, as in a hidden window, says nothing. */
  setArea({ width, height }: AreaSize, stage = this.main): void {
    const { size, window } = stage;
    if (width > 0 && height > 0 && (size?.width !== width || size.height !== height)) {
      stage.size = { width, height };
      this.place();
      // What is on screen was fitted by being placed; with nothing there, the hidden ones are sized here.
      if (!this.terminals?.visibleIds(window).length) this.terminals?.refit(window);
      if (stage === this.main) this.onResized?.();
      // The first size of a secondary window brings its tabs on screen.
      else if (!size) this.startDue();
      return;
    }
    this.resized(stage);
  }

  /** The question at the top of the pane of `tab` has that height; 0 without one. */
  setAsking(tab: string, height: number, stage: Stage): void {
    if ((stage.asking.get(tab) ?? 0) === height) return;
    if (height) stage.asking.set(tab, height);
    else stage.asking.delete(tab);
    this.place();
  }

  /** The user pressed in the pane of `tab`, or the keyboard went there. */
  focusPane(tab: string): void {
    const { stage, surface } = this.staged(tab) ?? {};
    // Also while a hidden tab is on its way into this pane: the press is meant for that one.
    if (!stage || !surface?.panes || activeTab(surface)?.id === tab || !tabsInPanes(surface).includes(tab)) return;
    const aim = this.aim(stage, surface.id, tab, true);
    void this.focusing.run(async () => {
      if (inPane(this.received!, aim)) await this.command(this.backend.tabActivate(aim.tab));
      this.settle(aim);
    }, stage.window);
  }

  private aim(stage: Stage, surface: SurfaceId, tab: string, pressed: boolean): Aim {
    const aim = this.focusing.aim(surface, tab, pressed);
    this.render(this.focusing.over(this.received!), pressed ? stage : null);
    if (!pressed) this.focusTerminal(stage);
    return aim;
  }

  /** The command of the aim has ended. When it changed nothing, the focus goes back. */
  private settle(aim: Aim): void {
    this.focusing.release(aim);
    const next = this.focusing.over(this.received!);
    const activeIn = (s: Snapshot | null) => surfaceOf(s, aim.surface)?.activeTabId;
    if (activeIn(next) !== activeIn(this.current.snapshot)) this.render(next);
  }

  // A tab that is asked for goes to the pane the user was in, however late the answer is, and
  // takes the keyboard only if the user is still there.

  /** Sends what makes a tab, with that pane; it may be another, or gone, by the time of the answer. */
  private async sendToPane(wanted: Asked, send: (at?: OpenAt) => Promise<Snapshot>): Promise<Snapshot | undefined> {
    let pane = paneNow(wanted, this.current.snapshot);
    for (;;) {
      try {
        return await send(pane === null ? undefined : { pane });
      } catch (error) {
        await this.focusing.idle();
        const next = paneNow(wanted, this.current.snapshot);
        // A refusal for another reason.
        if (next === pane) return void this.notify(String(error));
        pane = next;
      }
    }
  }

  /** Applies the answer that brought the new tab; false when the user has gone elsewhere. */
  private async takeNewTab(wanted: Asked, snapshot: Snapshot): Promise<boolean> {
    const user = goneTo(wanted, this.current.snapshot);
    const window = windowOf(wanted.surface);
    const aim = user ? this.focusing.aim(wanted.surface, user, true) : null;
    this.apply(snapshot);
    if (aim) await this.focusing.run(() => this.stayOn(aim), window);
    return !user && (window !== MAIN || this.current.snapshot!.activeProjectId === wanted.from);
  }

  /** Tells the backend that the user is still on the tab of `aim`; only as a task of the queue. */
  private async stayOn(aim: Aim): Promise<void> {
    const active = surfaceOf(this.received, aim.surface)?.activeTabId;
    if (inPane(this.received!, aim) && active !== aim.tab) await this.command(this.backend.tabActivate(aim.tab));
    this.settle(aim);
  }

  /** In turn with the focus, for what is quick: the backend's active pane is then the one asked from. */
  private inTurn(send: () => Promise<Snapshot>, stage = this.main): Promise<Snapshot | undefined> {
    return this.focusing.run(() => this.guard(send()), stage.window);
  }

  /** Whether the user is on another tab there than the one `snapshot` brought to the front. */
  private movedFrom(snapshot: Snapshot, stage = this.main): boolean {
    return activeTab(stage.surface(snapshot))?.id !== this.activeIn(stage)?.id;
  }

  /**
   * The tab `made` for a file goes, another tab having that file. The pane it took gets back the
   * `earlier` tab. `onIt`: the keyboard is meant to be on the file.
   */
  private async giveWay(snapshot: Snapshot, made: string, earlier: string, kept: string, onIt: boolean) {
    const surface = surfaceWith(snapshot, made)!;
    const shown = tabsInPanes(surface);
    const has = (id: string) => surface.tabs.some((t) => t.id === id);
    const stage = this.stageFor(surface.id);
    const user = onIt || !stage ? null : this.activeIn(stage)?.id;
    const aim = user && user !== made ? this.focusing.aim(surface.id, user, true) : null;
    // Where the keyboard stays elsewhere, a file in no pane still comes to the one asked for.
    const put = aim && has(kept) && !shown.includes(kept) ? kept : earlier;
    await this.focusing.run(async () => {
      if (shown.includes(made) && !shown.includes(put) && has(put)) {
        await this.command(this.backend.panePlace(made, put));
      }
      await this.command(this.backend.tabClose(made));
      if (aim) await this.stayOn(aim);
    }, windowOf(surface.id));
    if (onIt) await this.activateTab(kept);
  }

  /** Whether the pane of `target` has room for `tab` on that side; `target` itself: it is split. */
  canSplit(target: string, side: Side, tab = target): boolean {
    return this.roomIn(this.staged(target)?.surface, target, side, tab);
  }

  /** `tab` may be one that does not exist yet. */
  private roomIn(surface: Surface | undefined, target: string, side: Side, tab: string): boolean {
    const stage = surface && this.stageFor(surface.id);
    if (!surface || !stage?.size) return false;
    const { tabs, active } = areaOf(surface);
    const panes = panesOnScreen(surface, stage.dragged);
    const area = { tabs: tabs.includes(tab) ? tabs : [...tabs, tab], active, panes };
    return canSplit(area, { x: 0, y: 0, ...stage.size }, target, side, tab);
  }

  /**
   * What "Split right" and "Split down" on a tab do. A hidden one goes beside the focused pane.
   * One in a pane stays, and the next hidden tab comes beside it, or a new terminal.
   */
  private splitPlan(tabId: string, side: "right" | "down") {
    const project = this.projectOfTab(tabId);
    const surface = this.surfaceWith(tabId);
    if (!project || !surface || !this.stageFor(surface.id)) return null;
    const { tabs, active } = areaOf(surface);
    if (active === null || !tabs.includes(active)) return null;
    const shown = tabsInPanes(surface);
    const small = "Not enough room: a pane would get too small";
    const run = (target: string, to: Side, tab: string) => ({
      surface,
      refused: this.roomIn(surface, target, to, tab) ? null : small,
      run: () => this.splitPane(target, to, tab),
    });
    if (!shown.includes(tabId)) return run(active, side, tabId);
    // `split` of a tab with itself moves it to that side: the other one, so that it stays.
    if (tabs.some((id) => !shown.includes(id))) return run(tabId, side === "right" ? "left" : "up", tabId);
    const room = this.roomIn(surface, tabId, side, "new");
    return {
      surface,
      refused: project.missing ? "The folder of this project was not found" : room ? null : small,
      run: async () => {
        if (this.splitting) return;
        this.splitting = true;
        try {
          await this.newTab(null, null, project.id, undefined, { split: { target: tabId, side } });
        } finally {
          this.splitting = false;
        }
      },
    };
  }

  /** Null for a tab that no pane can show. */
  paneOptions(tabId: string): PaneOptions | null {
    const right = this.splitPlan(tabId, "right");
    const down = this.splitPlan(tabId, "down");
    if (!right || !down) return null;
    const { surface } = right;
    return {
      right: right.refused,
      down: down.refused,
      split: !!surface.panes && tabsInPanes(surface).includes(tabId),
      maximised: !!this.current.maximised[surface.id],
    };
  }

  /** The pane items may be chosen on a tab of another project, which then comes up first. */
  private async bringUp(tabId: string): Promise<void> {
    const project = this.projectOfTab(tabId);
    if (this.windowOfTab(tabId) !== MAIN) return;
    if (project && project.id !== this.current.snapshot?.activeProjectId) await this.activateProject(project.id);
  }

  async splitFrom(tabId: string, side: "right" | "down"): Promise<void> {
    await this.bringUp(tabId);
    const plan = this.splitPlan(tabId, side);
    if (plan && !plan.refused) await plan.run();
  }

  async maximiseFrom(tabId: string): Promise<void> {
    await this.bringUp(tabId);
    this.toggleMaximised(tabId);
  }

  async closePaneFrom(tabId: string): Promise<void> {
    await this.bringUp(tabId);
    await this.closePane(tabId);
  }

  /** Every split of the area gets equal shares. */
  async evenPanes(stage = this.keyboard): Promise<void> {
    await this.changePanes(stage.window, async () => {
      const id = this.surfaceIn(stage)?.id;
      const of = () => id && surfaceOf(this.current.snapshot, id);
      const panes = (of() || undefined)?.panes;
      if (!id || !panes) return;
      for (const path of splitPaths(panes)) {
        const now = (of() || undefined)?.panes;
        const node = now && nodeAt(now, path);
        if (!node || !isSplit(node)) continue;
        const sizes = node.children.map(() => 1 / node.children.length);
        if (node.sizes.every((size, i) => Math.abs(size - sizes[i]) < 1e-9)) continue;
        await this.command(this.backend.panesResize(areaIdOf(id), path, sizes));
      }
    });
  }

  /** The panes of a surface, where they are on screen or would be. */
  private paneRects(surface: Surface) {
    const { size, dragged } = this.stageFor(surface.id) ?? this.main;
    const box = { x: 0, y: 0, ...(size ?? { width: 1, height: 1 }) };
    return layout(panesOnScreen(surface, dragged), activeTab(surface)?.id ?? null, box).panes;
  }

  private nextPane(side: Side, stage: Stage): string | null {
    const surface = this.surfaceIn(stage);
    const tab = activeTab(surface);
    return surface?.panes && tab ? neighbour(this.paneRects(surface), tab.id, side) : null;
  }

  /** Shows `tab` beside `target`, if there is room. */
  async splitPane(target: string, side: Side, tab = target): Promise<void> {
    await this.changePanes(this.windowOfTab(target), async () => {
      if (this.canSplit(target, side, tab)) await this.command(this.backend.paneSplit(target, side, tab));
    }, tab);
  }

  /** Shows `tab` in the pane of `target`; two tabs on screen change places. */
  async placeTab(target: string, tab: string): Promise<void> {
    await this.changePanes(this.windowOfTab(target), () => this.command(this.backend.panePlace(target, tab)), tab);
  }

  /** `joining`: a tab of another window, which counts as one of this surface. */
  private dropPlace(
    at: { x: number; y: number },
    dragged: PaneDragged,
    stage: Stage,
    joining?: string,
  ): PaneDrop | null {
    const { maximised, sessionsOpen } = this.current;
    const surface = this.surfaceIn(stage);
    if (!surface || !stage.size || (sessionsOpen && stage === this.main)) return null;
    const area = { ...areaOf(surface), panes: panesOnScreen(surface, stage.dragged) };
    if (joining && !area.tabs.includes(joining)) area.tabs = [...area.tabs, joining];
    return paneDropAt(area, !!maximised[surface.id], stage.size, at, dragged);
  }

  /** What a drag that ends on the panes of that window needs. */
  panesOf(stage: Stage) {
    type Point = { x: number; y: number };
    return {
      hoverPane: (at: Point | null, dragged?: PaneDragged) => this.hoverPane(at, dragged, stage),
      paneSizeAt: (at: Point) => this.paneSizeAt(at, stage),
      dropOnPane: (at: Point, dragged: PaneDragged) => this.dropOnPane(at, dragged, stage),
      focusTerminal: () => this.focusTerminal(stage),
    };
  }

  /** The size of the pane at `at`, a point of the area; null between panes. */
  paneSizeAt({ x, y }: { x: number; y: number }, stage = this.main): AreaSize | null {
    const surface = this.surfaceIn(stage);
    if (!stage.size) return null;
    const full = !surface?.panes || !!this.current.maximised[surface.id];
    if (full) return stage.size;
    const inside = ({ box }: { box: Box }) =>
      x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height;
    return this.paneRects(surface).find(inside)?.box ?? null;
  }

  /** Shows where a release at `at`, a point of the area, would put what is dragged. */
  hoverPane(at: { x: number; y: number } | null, dragged?: PaneDragged, stage = this.main): void {
    const drop =
      at && dragged && (this.comesHome(dragged, stage) ? this.awayDrop(at, dragged, stage) : this.dropPlace(at, dragged, stage));
    stage.paneDrop.set(drop?.rect || null);
  }

  /** A tab of another window, dragged from the bar or the tree of the main one onto its panes. */
  private comesHome({ tab }: PaneDragged, stage: Stage): boolean {
    return stage === this.main && this.windowOfTab(tab) !== MAIN;
  }

  /** The keyboard goes to the pane of what was dropped. */
  dropOnPane(at: { x: number; y: number }, dragged: PaneDragged, stage = this.main): void {
    if (this.comesHome(dragged, stage)) {
      const home = this.awayDrop(at, dragged, stage);
      return home ? home.run() : this.focusTerminal(stage);
    }
    const drop = this.dropPlace(at, dragged, stage);
    if (drop?.op.type === "split") void this.splitPane(drop.target, drop.op.side, dragged.tab);
    else if (drop) void this.placeTab(drop.target, dragged.tab);
    else this.focusTerminal(stage);
  }

  /** The tab stays open. */
  async closePane(tab: string): Promise<void> {
    await this.changePanes(this.windowOfTab(tab), () => this.command(this.backend.paneClose(tab)));
  }

  /** In turn with the focus, which these commands move too, also in the window `tab` comes from. */
  private async changePanes(window: string, change: () => Promise<void>, tab?: string): Promise<void> {
    if (window === MAIN) this.hideSessions();
    await this.focusing.run(change, window, ...(tab === undefined ? [] : [this.windowOfTab(tab)]));
    this.focusTerminal(this.stages.find((s) => s.window === window));
  }

  /** The pane of `tab` fills the area, or all of them are shown again. */
  toggleMaximised(tab = this.activeIn(this.keyboard)?.id): void {
    const { stage, surface } = (tab && this.staged(tab)) || {};
    if (!surface?.panes || !tab || !tabsInPanes(surface).includes(tab)) return;
    const on = !this.current.maximised[surface.id];
    if (on) this.focusPane(tab);
    const { [surface.id]: _, ...others } = this.current.maximised;
    this.patch({ maximised: on ? { ...others, [surface.id]: true } : others });
    this.place();
    this.focusTerminal(stage);
  }

  /** A separator starts to move, or is let go. */
  setResizing(on: boolean, stage = this.main): void {
    const surface = this.surfaceIn(stage);
    stage.dragging = on && surface ? keyOfPanes(surface.panes) : null;
    if (on) this.terminals?.beginResize(stage.window);
    else this.terminals?.endResize(stage.window);
  }

  /** The sizes while a separator is dragged; not stored. */
  dragPanes(path: number[], sizes: number[], stage = this.main): void {
    this.drag(path, sizes, stage);
  }

  private drag(path: number[], sizes: number[], stage: Stage): Dragged | null {
    const surface = this.surfaceIn(stage);
    if (!surface || !fitsSplit(surface.panes, path, sizes)) return null;
    const key = keyOfPanes(surface.panes);
    // The tree changed, or another project came up, under the pointer.
    if (stage.dragging !== null && stage.dragging !== key) return null;
    const dragged = { surface: surface.id, key, path, sizes };
    stage.dragged = dragged;
    this.place();
    return dragged;
  }

  /** Stores the sizes of a split; false when that failed, and the old ones are back. */
  async resizePanes(path: number[], sizes: number[], stage = this.main): Promise<boolean> {
    const surface = this.surfaceIn(stage)?.id;
    const dragged = this.drag(path, sizes, stage);
    if (!dragged || !surface) return false;
    const snapshot = await this.guard(this.backend.panesResize(areaIdOf(surface), path, sizes));
    if (snapshot) this.apply(snapshot);
    // The new tree has replaced them, unless there is none.
    if (stage.dragged === dragged) {
      stage.dragged = null;
      this.place();
    }
    return !!snapshot;
  }

  /**
   * Starts the terminals of the projects shown so far that have none. While the size of the
   * window is yet to come, only those on screen.
   */
  private startDue(): void {
    const { snapshot } = this.current;
    if (!snapshot || !this.terminals) return;
    const onScreen = this.terminals.visibleIds();
    const missing = missingTabs(snapshot);
    const due = surfacesOf(snapshot)
      .filter((s) => this.shown.has(s.id))
      .flatMap((s) => s.tabs)
      .filter((t) => !t.file && !missing.has(t.id) && !this.current.runtime[t.id])
      .filter((t) => !this.holdStarts || onScreen.includes(t.id));
    // With a file in front no terminal of that window has been fitted to it as it is now.
    const first = new Map([...due].reverse().map((t) => [this.windowOfTab(t.id), t.id]));
    for (const id of first.values()) this.terminals.measure(id);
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
  private async stopChosen(behind: Behind | undefined, window: string, closing?: string[]): Promise<boolean> {
    if (!behind?.stop) return true;
    const items = behind.items.filter((i) => !closing || i.tabIds.some((id) => closing.includes(id)));
    if (!items.length) return true;
    let given = false;
    const progress: Question = {
      dialog: { type: "stopping", count: items.length },
      window: this.windowFor(window),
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
    if (this.polling || !snapshot || !settings) return;
    if (this.stages.every((s) => s.page?.visibilityState === "hidden")) return;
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
    const session = this.terminals?.get(tabId);
    // A profile's program that ended before anything was typed leaves its output to be read.
    const unread = !!session && !session.used && this.runsOwnShell(tabId);
    if (code === 0 && !unread) void this.closeExited(tabId, generation);
    else session?.stop(`process exited with code ${code}`);
  }

  private runsOwnShell(tabId: string): boolean {
    const { snapshot, settings } = this.current;
    const tab = snapshot?.projects.flatMap((p) => p.tabs).find((t) => t.id === tabId);
    const profile = tab && settings ? profileOf(settings.profiles, tab.profileId) : undefined;
    return !!profile?.ownShell && profile.kind !== "claude";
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
      this.displaced.delete(id);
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

  /** The project whose files and new tabs a window means: that of the tab it shows. */
  private projectIn(stage: Stage): Project | undefined {
    if (stage === this.main) return activeProject(this.current.snapshot);
    const tab = this.activeIn(stage);
    return tab && this.projectOfTab(tab.id);
  }

  /**
   * In the tab that has the file, or in a new one of the project of that window, shown `where` it
   * says.
   */
  async openFile(
    path: string,
    at: { line?: number; column?: number } = {},
    where?: OpenAt,
    stage = this.keyboard,
  ): Promise<void> {
    const known = this.workspace.find(path);
    if (known) {
      this.workspace.open(path, at);
      return this.activateTab(known);
    }
    const project = this.projectIn(stage);
    const surface = this.surfaceIn(stage)?.id;
    if (!project || !surface) return;
    this.uncover(stage);
    const id = crypto.randomUUID();
    const wanted = where ? null : asked(this.current.snapshot, surface);
    let earlier = where && typeof where === "object" && "pane" in where ? where.pane : undefined;
    let moved = false;
    this.opening.add(id);
    try {
      this.workspace.open(path, { tabId: id, ...at });
      const whole: [OpenAt?] = stage === this.main ? [] : [{ window: stage.window }];
      const place = where ? [where] : whole;
      const send = () => this.backend.fileTabOpen(project.id, path, null, id, ...place);
      let snapshot: Snapshot | undefined;
      if (wanted) {
        snapshot = await this.inTurn(() => {
          earlier = surfaceOf(this.received, surface)?.activeTabId ?? undefined;
          return send();
        }, stage);
      } else {
        if (this.focusing.busy) await this.focusing.idle();
        snapshot = await this.guard(send());
      }
      const kept = this.merged.get(id);
      if (kept !== undefined) {
        moved = !!wanted && !!goneTo(wanted, this.current.snapshot);
        if (snapshot && hasTab(snapshot, id)) {
          if (earlier) return await this.giveWay(snapshot, id, earlier, kept, !moved);
          await this.command(this.backend.tabClose(id));
        }
        return await this.activateTab(kept);
      }
      if (snapshot) this.apply(snapshot);
      moved = !!wanted && !!snapshot && this.movedFrom(snapshot, stage);
      const made = this.current.snapshot?.projects.some((p) => p.tabs.some((t) => t.id === id));
      if (made && earlier) this.displaced.set(id, earlier);
      if (made) return;
      this.files.delete(id);
      await this.workspace.discard(id);
      // Another tab had it after all.
      const other = snapshot && activeTab(stage.surface(snapshot));
      if (other?.file && pathKey(other.file.path) === pathKey(path)) this.workspace.open(other.file.path, at);
    } finally {
      this.opening.delete(id);
      this.merged.delete(id);
      if (!moved) this.focusTerminal(stage);
    }
  }

  /** An open file turned out to be the one of another tab. */
  private async replaced(tabId: string, kept: string): Promise<void> {
    // Its tab may not be made yet: `openFile` sees to it.
    if (this.opening.has(tabId)) return void this.merged.set(tabId, kept);
    const snapshot = this.current.snapshot!;
    const on = this.staged(tabId);
    const onIt = !!on && activeTab(on.surface)?.id === tabId;
    const earlier = this.displaced.get(tabId);
    this.displaced.delete(tabId);
    if (earlier && hasTab(snapshot, tabId)) return this.giveWay(snapshot, tabId, earlier, kept, onIt);
    if (onIt) await this.activateTab(kept);
    await this.command(this.backend.tabClose(tabId));
  }

  async revealFile(path: string): Promise<void> {
    await this.guard(this.filesBackend.pathReveal(path));
  }

  /**
   * Only for a menu entry or a button. Never for anything that text in a terminal leads to: any
   * program can write that text.
   */
  async openInDefaultApp(path: string): Promise<void> {
    const window = this.askedIn;
    const open = this.workspace.find(path);
    if (open && this.workspace.document(open)?.dirty) {
      this.notify(`${nameOf(path)} has unsaved changes: what is opened is the file on disk.`);
    }
    const answer = await this.openDefault(path, false);
    if (answer?.kind !== "runs") return;
    // The path may be a short 8.3 name: the question shows the one that will be opened.
    const found = answer.path;
    this.ask({
      dialog: { type: "runFile", path: found },
      confirm: async () => void (await this.openDefault(found, true)),
      relevant: () => true,
      window,
    });
  }

  private async openDefault(path: string, run: boolean): Promise<OpenedDefault | undefined> {
    const answer = await this.guard(this.filesBackend.pathOpenDefault(path, run));
    if (answer?.kind === "missing") this.notify(`${nameOf(path)} does not exist anymore.`);
    if (answer?.kind === "noApp") this.notify("No app is set for this type of file.");
    return answer;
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
    const origin = this.main.page?.activeElement as HTMLElement | null | undefined;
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
  openQuickOpen(stage = this.keyboard): boolean {
    const { dialog, settingsOpen, legendOpen, quickOpen } = this.current;
    const project = this.projectIn(stage);
    if (quickOpen?.window === stage.window) return true;
    // Without files the box still leads to other projects, and to their tabs.
    const root = project && !project.missing ? project.path : null;
    const elsewhere = this.current.snapshot?.projects.some((p) => p.id !== project?.id);
    if ((root === null && !elsewhere) || dialog || ((settingsOpen || legendOpen) && stage === this.main)) return false;
    if (quickOpen) {
      // The backend keeps one list: that of the other window ends first.
      this.patch({ quickOpen: null });
      void tick().then(() => this.openQuickOpen(stage));
      return true;
    }
    const projectId = project?.id ?? null;
    const recent = this.recent.get(projectId ?? "") ?? [];
    this.patch({ quickOpen: { root, projectId, recent, window: stage.window } });
    return true;
  }

  closeQuickOpen(): void {
    const stage = this.stages.find((s) => s.window === this.current.quickOpen?.window) ?? this.main;
    this.patch({ quickOpen: null });
    // What had the focus before the box may be gone, or never had it.
    setTimeout(() => {
      if (stage.page && stage.page.activeElement === stage.page.body) this.focusContent(stage);
    });
  }

  // Sidebar sections

  toggleSection(id: SectionId): void {
    const { collapsed } = sectionOf(this.current.sections, id);
    this.pastHeld = false;
    this.setSections(patchSection(this.current.sections, id, { collapsed: !collapsed }));
  }

  /** Set by the sidebar: puts the keyboard in its project filter. */
  filterField: (() => void) | null = null;
  /** Set by the sidebar too: empties the filter, so that every row is there again. */
  clearProjectFilter: (() => void) | null = null;

  /** From any window, to the one with the sidebar. */
  async focusProjectFilter(): Promise<void> {
    const { dialog, settingsOpen } = this.current;
    if (dialog || settingsOpen) return;
    this.bringToFront();
    this.hideSessions();
    await this.showSection("projects");
    this.filterField?.();
  }

  /** For whatever takes the keyboard into a section: resolves once it is on screen. */
  async showSection(id: SectionId): Promise<void> {
    if (!sectionOpen(this.current.sections, id)) {
      this.pastHeld = false;
      this.setSections(patchSection(this.current.sections, id, { collapsed: false, hidden: false }));
    }
    await tick();
  }

  setSectionHidden(id: SectionId, hidden: boolean): void {
    if (id === "projects") return;
    this.pastHeld = false;
    this.setSections(patchSection(this.current.sections, id, { hidden }));
  }

  moveSection(id: SectionId, target: SectionId, side: "before" | "after"): void {
    this.setSections(moveSection(this.current.sections, id, target, side));
  }

  restoreSectionOrder(): void {
    this.setSections(defaultOrder(this.current.sections));
  }

  resizeSection(id: SectionId, height: number): void {
    this.patch({ sections: patchSection(this.current.sections, id, { height: clampHeight(height) }) });
    this.savePanels();
  }

  private setSections(sections: SidebarSection[]): void {
    this.patch({ sections });
    this.syncPast();
    this.savePanels(true);
  }

  private releasePast(): void {
    this.pastHeld = false;
    this.syncPast();
  }

  /** The past sessions are read only while their list is on screen. */
  private syncPast(): void {
    const open = !this.pastHeld && sectionOpen(this.current.sections, "past");
    this.past.setOpen(open);
    // A list that is put away takes its search with it.
    if (!open) this.search.close();
  }

  private async resolvePaths(tabId: string, candidates: string[]): Promise<(ResolvedPath | null)[]> {
    const tab = this.allTabs().find((t) => t.id === tabId);
    if (!tab) return candidates.map(() => null);
    return this.filesBackend.pathsResolve(tab.cwd, candidates);
  }

  private openPath(clicked: string, { path, kind, line, column }: FileTarget): void {
    const at = { line: line ?? undefined, column: column ?? undefined };
    if (kind === "file") void this.openFromTerminal(clicked, path, at);
    else void this.revealFolder(path);
  }

  /** `clicked` is the tab of the terminal with the link. */
  private async openFromTerminal(clicked: string, path: string, at: { line?: number; column?: number }) {
    // The press that came with the click may still be moving the focus.
    if (this.focusing.busy) await this.focusing.idle();
    const { stage, surface } = this.staged(clicked) ?? {};
    const shown = tabsInPanes(surface);
    if (!surface || shown.length < 2 || !shown.includes(clicked)) return this.openFile(path, at, undefined, stage);
    if (!this.current.settings?.openFilesBeside) return this.openFile(path, at, { pane: clicked }, stage);
    const known = this.workspace.find(path);
    // Shown where it is, also in a tab of another project or window.
    if (known && (shown.includes(known) || !surface.tabs.some((t) => t.id === known))) {
      return this.openFile(path, at, undefined, stage);
    }
    const isFile = (id: string) => surface.tabs.some((t) => t.id === id && t.file);
    const target = paneBeside(this.paneRects(surface), clicked, isFile, this.paneOrder.of(surface.id))!;
    // Beside, so both are to be seen.
    if (this.current.maximised[surface.id]) {
      const { [surface.id]: _, ...others } = this.current.maximised;
      this.patch({ maximised: others });
      this.place();
    }
    if (!known) return this.openFile(path, at, { pane: target }, stage);
    this.workspace.open(path, at);
    await this.placeTab(target, known);
  }

  /** In the tree when it is of the active project, otherwise in Explorer. */
  private async revealFolder(path: string): Promise<void> {
    const project = activeProject(this.current.snapshot);
    const top = project && pathKey(path) === pathKey(project.path);
    if (!project || project.missing || !(top || isInside(path, project.path))) return this.revealFile(path);
    await this.showSection("files");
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
  async dragOut(paths: string[], from: "tree" | "tab", stage = this.main): Promise<void> {
    if (this.own && this.own.ended === null) return;
    const own = { keys: dragKeys(paths), from, ended: null as number | null };
    this.own = own;
    try {
      this.leaving = this.backend.dragOut(paths, stage === this.main ? null : stage.window);
      await this.leaving;
    } catch (error) {
      this.notify(`Cannot drag: ${error}`);
    } finally {
      own.ended = Date.now();
    }
  }

  private leaving: Promise<unknown> = Promise.resolve();
  /** Resolves when the file that is being dragged out has landed or was given up. */
  fileDragged(): Promise<unknown> {
    return this.leaving;
  }

  /** A tab dragged off the bar of `stage`: true when its file left, false when it cannot. */
  dragTabOut(tabId: string, stage = this.main): boolean | null {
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
    void this.dragOut([path], "tab", stage);
    return true;
  }

  onFileDrag(handler: (drag: FileDrag) => void, stage = this.main) {
    return this.backend.onFileDrag(handler, stage === this.main ? undefined : stage.window);
  }

  async localKinds(paths: string[]): Promise<PathKind[] | null> {
    return (await this.guard(this.backend.pathKindsLocal(paths))) ?? null;
  }

  dropOffer(
    zone: ZoneKind,
    count: number,
    menuOpen: boolean,
    drag: {
      own?: DragSource;
      kinds?: PathKind[] | null;
      folder?: string | null;
      /** The pane under the pointer, of an area split in panes, and whether on its header. */
      pane?: { tab: string; header: boolean };
      /** The window they are over; the main one unless told. */
      stage?: Stage;
      /** The project group under the pointer, on the list of projects. */
      projectGroup?: string;
    } = {},
  ): DropOffer | null {
    const { dialog, settingsOpen, legendOpen, quickOpen, sessionsOpen, runtime } = this.current;
    const { pane, stage = this.main } = drag;
    const project = this.projectIn(stage);
    const surface = this.surfaceIn(stage);
    const tab = pane ? surface?.tabs.find((t) => t.id === pane.tab) : activeTab(surface);
    const active = !tab
      ? null
      : tab.file || pane?.header
        ? { id: tab.id, kind: "file" as const }
        : {
            id: tab.id,
            kind: "terminal" as const,
            running: runtime[tab.id]?.status === "running" && !this.terminals?.get(tab.id)?.stopped,
          };
    const context = {
      blocked: menuOpen || !!dialog || ((settingsOpen || legendOpen) && stage === this.main) || quickOpen?.window === stage.window,
      contentCovered: sessionsOpen && stage === this.main,
      hasProject: !!project,
      active,
      own: drag.own ?? null,
      kinds: drag.kinds ?? null,
      folder: project && !project.missing ? (drag.folder ?? null) : null,
      copying: this.copyRunning,
      projectGroup: this.current.snapshot?.projectGroups.find((g) => g.id === drag.projectGroup) ?? null,
    };
    const offer = offerFor(zone, context, count);
    return pane && offer?.action === "open" ? { ...offer, pane: pane.tab } : offer;
  }

  /** Does what the offer said; resolves with why nothing was done, if so. */
  async dropFiles(
    offer: DropOffer,
    paths: string[],
    own: DragSource = null,
    stage = this.main,
  ): Promise<string | null> {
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
      // They open in the focused pane, so the one dropped on takes the focus first.
      if (files.length && offer.pane) this.focusPane(offer.pane);
      for (const path of files) await this.openFile(path, {}, undefined, stage);
      return files.length ? null : "Only files can be opened";
    }
    if (offer.action === "addProject") {
      const folders = of("dir");
      if (!folders.length) return "Only folders can be added";
      // Something else may have asked meanwhile.
      if (!this.current.dialog) this.askToAddProjects(folders, offer.groupId);
    }
    return null;
  }

  private insertPaths(tabId: string, paths: string[], own: DragSource): void {
    const tab = this.allTabs().find((t) => t.id === tabId);
    const { settings } = this.current;
    if (!tab || !settings) return;
    const profile = profileOf(settings.profiles, tab.profileId);
    const claudeTab = profile?.kind === "claude";
    const program = !claudeTab && profile?.ownShell ? profile.command : null;
    const wsl = !claudeTab && (startsWsl(profile?.command) || (!program && startsWsl(settings.shell)));
    const shell = program ? ownShellOf(program) : shellOf(claudeTab ? null : profile?.command, settings.shell);
    const claude = claudeIn(claudeTab, this.current.statuses[tabId]?.state, this.current.busy[tabId]);
    const style = { wsl, from: own ? tab.cwd : null, shell, claude, wholeImages: claude !== "no" };
    this.onPaste(tabId, terminalPaths(paths, style), false);
    // Dragged here from another window of ours: the keyboard comes along.
    if (own) this.bringToFront(this.windowOfTab(tabId));
    this.focusPane(tabId);
    this.focusTerminal(this.stageOfTab(tabId));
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

  private askToAddProjects(paths: string[], groupId?: string): void {
    this.ask({
      dialog: { type: "addProjects", paths, ...(groupId && { groupId }) },
      confirm: async () => {
        // A drop switches no tab: the project that was on screen stays.
        const shown = this.current.snapshot?.activeProjectId;
        let next: Snapshot | undefined;
        for (const path of paths) next = (await this.guard(this.backend.projectAdd(path, groupId))) ?? next;
        if (next && shown) next = (await this.guard(this.backend.projectActivate(shown))) ?? next;
        if (next) this.apply(next);
        this.focusTerminal();
      },
      relevant: () => true,
    });
  }

  // Projects

  async addProject(groupId?: string): Promise<void> {
    const path = await this.guard(this.backend.pickFolder());
    if (path) {
      this.hideSessions();
      await this.command(this.backend.projectAdd(path, groupId));
    }
    this.focusTerminal();
  }

  async activateProject(id: string): Promise<void> {
    this.hideSessions();
    this.bringToFront();
    await this.focusing.run(() => this.command(this.backend.projectActivate(id)));
    this.focusTerminal(this.main);
  }

  setProjectOpen(id: string, open: boolean): void {
    this.patch({ openProjects: { ...this.current.openProjects, [id]: open } });
  }

  async renameProject(id: string, name: string): Promise<void> {
    const trimmed = name.trim();
    if (trimmed) await this.command(this.backend.projectRename(id, trimmed));
  }

  /** One step up or down in the tree, into or out of a project group on the way. */
  async stepProject(id: string, by: -1 | 1): Promise<void> {
    const { projects, groups } = this.projectList();
    const move = stepProjectMove(projects, groups, id, by);
    if (move) await this.move(move);
  }

  // Project groups

  private projectList() {
    const { snapshot } = this.current;
    return { projects: snapshot?.projects ?? [], groups: snapshot?.projectGroups ?? [] };
  }

  /** With a name and a colour of its own, to be renamed right away. Resolves with its id. */
  async createProjectGroup(projectIds: string[]): Promise<string | null> {
    const { groups } = this.projectList();
    const known = new Set(groups.map((g) => g.id));
    await this.command(
      this.backend.projectGroupCreate(nextProjectGroupName(groups), nextColor(groups), projectIds),
    );
    return this.projectList().groups.find((g) => !known.has(g.id))?.id ?? null;
  }

  async renameProjectGroup(id: string, name: string): Promise<void> {
    const trimmed = name.trim();
    if (trimmed) await this.command(this.backend.projectGroupUpdate(id, { name: trimmed }));
  }

  async setProjectGroupColor(id: string, color: string | null): Promise<void> {
    await this.command(this.backend.projectGroupUpdate(id, { color }));
  }

  async setProjectGroupCollapsed(id: string, collapsed: boolean): Promise<void> {
    await this.command(this.backend.projectGroupUpdate(id, { collapsed }));
  }

  /** The projects stay, in no group, and nothing closes. */
  async deleteProjectGroup(id: string): Promise<void> {
    await this.command(this.backend.projectGroupDelete(id));
    this.focusTerminal();
  }

  async stepProjectGroup(id: string, by: -1 | 1): Promise<void> {
    const { projects, groups } = this.projectList();
    const move = stepProjectGroupMove(projects, groups, id, by);
    if (move) await this.move(move);
  }

  async removeProject(id: string): Promise<void> {
    await this.askToRemoveProject(id, false);
  }

  /** `again` when a file was deleted after the user was asked. */
  private async askToRemoveProject(id: string, again: boolean, window = this.askedIn): Promise<void> {
    const project = this.current.snapshot?.projects.find((p) => p.id === id);
    if (!project) return;
    // As they are when it is read: a file may be opened while the others are saved.
    const tabs = () => this.current.snapshot?.projects.find((p) => p.id === id)?.tabs.map((t) => t.id) ?? [];
    let named: string[] = [];
    const news = async () => (await this.workspace.deletedOnly(tabs())).some((t) => !named.includes(t));
    let changed = false;
    const askAgain = async () => {
      changed = true;
      // Confirmed in the dialog, nothing else is under way to ask from.
      if (!this.closing.has(id)) await this.askToRemoveProject(id, true, window);
    };
    await this.unlessBusy(
      id,
      tabs,
      (items, found) => {
        if (found) named = found.gone;
        return { type: "removeProject", items };
      },
      (snapshot) => snapshot.projects.some((p) => p.id === id),
      async (stop) => {
        if (await news()) return askAgain();
        const stopped = await stop();
        if (!stopped) return;
        // A stop takes seconds.
        if (stopped.length && (await news())) return askAgain();
        await this.command(this.backend.projectRemove(id));
        this.focusTerminal();
      },
      undefined,
      false,
      window,
      again,
    );
    // Removed without a question, and held back: that call is over now.
    if (changed) await this.askToRemoveProject(id, true, window);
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
    at?: OpenAt,
  ): Promise<void> {
    const project = this.current.snapshot?.projects.find((p) => p.id === projectId);
    if (!project || project.missing) return;
    // Beside or in the place of a tab, or only in a window: then in the pane that has the focus there.
    const beside = typeof at === "object" && !("window" in at) ? ("pane" in at ? at.pane : at.split.target) : null;
    const window = typeof at === "object" && "window" in at ? at.window : beside ? this.windowOfTab(beside) : MAIN;
    const surface = window === MAIN ? projectSurface(project.id) : windowSurface(window);
    const wanted = beside || at === "active" ? null : asked(this.current.snapshot, surface);
    if (window === MAIN) this.hideSessions();
    if (this.focusing.busy) await this.focusing.idle();
    const create = (where = at) => {
      const more: [string?, OpenAt?] = where ? [cwd, where] : cwd ? [cwd] : [];
      return this.backend.tabCreate(project.id, profileId, groupId, ...more);
    };
    if (wanted) {
      const snapshot = await this.sendToPane(wanted, create);
      if (!snapshot || !(await this.takeNewTab(wanted, snapshot))) return;
    } else await this.command(create());
    if (window === MAIN && this.current.snapshot?.activeProjectId !== project.id) {
      await this.focusing.run(() => this.command(this.backend.projectActivate(project.id)));
    }
    this.focusTerminal(this.stageFor(surface));
  }

  /** On the surface of that window, in the project it means. */
  async newTabIn(stage: Stage, profileId: string | null = null): Promise<void> {
    if (stage === this.main) return this.newTab(profileId);
    const project = this.projectIn(stage);
    if (project) await this.newTab(profileId, null, project.id, undefined, { window: stage.window });
  }

  async activateTab(id: string): Promise<void> {
    if (this.carried?.tab !== id) this.keyboardTaken();
    const window = this.windowOfTab(id);
    if (window === MAIN) this.hideSessions();
    // Activating again asks again for a draft that could not be read.
    if (this.files.has(id)) this.workspace.activate(id);
    const { stage, surface } = this.staged(id) ?? {};
    // In a pane already: the focus is there at once.
    const there = !!surface?.panes && activeTab(surface)?.id !== id && tabsInPanes(surface).includes(id);
    const aim = there ? this.aim(stage!, surface.id, id, false) : null;
    await this.focusing.run(async () => {
      await this.command(this.backend.tabActivate(id));
      if (aim) this.settle(aim);
      // In this order another project comes up with the tab already chosen.
      const owner = this.projectOfTab(id);
      if (window === MAIN && owner && owner.id !== this.current.snapshot!.activeProjectId) {
        await this.command(this.backend.projectActivate(owner.id));
      }
    }, window);
    this.bringToFront(this.windowOfTab(id));
    this.focusTerminal(this.stageOfTab(id));
  }

  /** From a pane header, which has no field of its own: the tab bar takes the name. */
  async askRename(id: string): Promise<void> {
    if (this.projectOfTab(id)) await this.activateTab(id);
    this.renameAsked.set(id);
  }

  async renameTab(id: string, title: string): Promise<void> {
    await this.command(this.backend.tabRename(id, title.trim() || null));
  }

  async move(move: Move): Promise<void> {
    if (move.type === "project") {
      return this.command(this.backend.projectMove(move.id, move.groupId, move.beforeProjectId));
    }
    if (move.type === "projectGroup") {
      return this.command(this.backend.projectGroupMove(move.id, move.beforeProjectId));
    }
    if (move.type === "group") return this.command(this.backend.groupMove(move.id, move.beforeTabId));
    await this.command(this.backend.tabMove(move.id, move.groupId, move.beforeTabId));
  }

  /** Null where there is no step; the bar of a secondary window has an order of its own. */
  private stepInWindow(id: string, by: -1 | 1, stage: Stage): { before: string | null } | null {
    const tabs = this.surfaceIn(stage)?.tabs.map((t) => t.id) ?? [];
    const at = tabs.indexOf(id);
    if (at < 0 || at + by < 0 || at + by >= tabs.length) return null;
    return { before: tabs[by < 0 ? at - 1 : at + 2] ?? null };
  }

  canStepTab(id: string, by: -1 | 1, stage = this.main): boolean {
    const project = this.projectOfTab(id);
    return !!(stage === this.main ? project && stepTabMove(project, id, by) : this.stepInWindow(id, by, stage));
  }

  async moveInWindow(id: string, beforeTabId: string | null): Promise<void> {
    await this.command(this.backend.windowTabMove(id, beforeTabId));
  }

  /** One step left or right in the bar of that window, or up or down in the tree. */
  async stepTab(id: string, by: -1 | 1, stage = this.main): Promise<void> {
    if (stage !== this.main) {
      const step = this.stepInWindow(id, by, stage);
      if (step) await this.moveInWindow(id, step.before);
      return;
    }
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
      this.backend.groupCreate(projectId, nextGroupName(before), nextColor(before.groups), tabIds),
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
  private async askToCloseGroup(id: string, again: boolean, window = this.askedIn): Promise<void> {
    const project = this.projectOfGroup(id);
    const group = project?.groups.find((g) => g.id === id);
    if (!project || !group) return;
    const tabs = project.tabs.filter((t) => t.groupId === id).map((t) => t.id);
    const mixed = project.tabs.some((t) => t.groupId === id && t.file);
    let asked: Shown | undefined;
    const question = (_: BusyItem[], found?: Found): Dialog => {
      if (found) asked = this.shownFor(tabs, found);
      return {
        ...{ type: "closeGroup", name: group.name, tabs: tabs.length, kinds: asked?.kinds ?? [] },
        ...(tabs.some((t) => this.isClaudeTab(t)) && { claude: true }),
        ...(mixed && { mixed }),
        ...(again && { changed: true }),
      };
    };
    const stands: Question["relevant"] = (snapshot) =>
      snapshot.projects.some((p) => p.groups.some((g) => g.id === id));
    const needs = async (ids: string[]) => !!asked && !!(await this.cameToNeed(ids, asked)).length;
    let changed = false;
    const close = async (stop: Stop) => {
      // As when its members change: nothing in it closes unasked.
      if (await needs(tabs)) return this.askToCloseGroup(id, true, window);
      const stopped = await stop();
      if (!stopped) return;
      // A stop takes seconds.
      if (stopped.length && (await needs(tabs.filter((t) => !stopped.includes(t))))) {
        return this.askToCloseGroup(id, true, window);
      }
      try {
        this.apply(await this.backend.groupClose(id, tabs));
        this.focusTerminal();
      } catch (error) {
        if (!String(error).includes(GROUP_CHANGED)) this.notify(String(error));
        else changed = true;
        // Confirmed in the dialog, nothing else is under way to ask from.
        if (changed && !this.closing.has(id)) await this.askToCloseGroup(id, true, window);
      }
    };
    const always = again || tabs.length > ASK_ABOVE;
    const worth = this.withSessionsAtWork(() => tabs);
    await this.unlessBusy(id, () => tabs, question, stands, close, worth, always, window, again);
    // Closed without a question, and refused: that call is over now.
    if (changed) await this.askToCloseGroup(id, true, window);
  }

  /** Every tab of a project, which need not be on screen; the project stays. */
  async closeProjectTabs(projectId: string): Promise<void> {
    const project = this.current.snapshot?.projects.find((p) => p.id === projectId);
    if (!project) return;
    await this.askToCloseTabs(`all:${projectId}`, project.tabs.map((t) => t.id), project.name);
  }

  /** In order, what the bar of that window lists: the main one has all the tabs of the project. */
  tabsInBar(tabId: string, stage = this.main): string[] {
    if (stage !== this.main) return this.surfaceIn(stage)?.tabs.map((t) => t.id) ?? [];
    const project = this.projectOfTab(tabId);
    return project ? barOrder(project) : [];
  }

  async closeOtherTabs(tabId: string, stage = this.main): Promise<void> {
    await this.askToCloseTabs(`others:${tabId}`, otherTabs(this.tabsInBar(tabId, stage), tabId));
  }

  /** Those right of the tab in the bar, below it in the tree. */
  async closeTabsAfter(tabId: string, stage = this.main): Promise<void> {
    await this.askToCloseTabs(`after:${tabId}`, tabsAfter(this.tabsInBar(tabId, stage), tabId));
  }

  /** One question for all of `ids`; only those close, whatever is opened meanwhile. */
  private async askToCloseTabs(key: string, ids: string[], name?: string): Promise<void> {
    if (!ids.length) return;
    const there = () => ids.filter((id) => hasTab(this.current.snapshot!, id));
    let asked: Shown | undefined;
    const question = (_: BusyItem[], found?: Found): Dialog => {
      const tabs = there();
      if (found) asked = this.shownFor(tabs, found);
      return {
        ...{ type: "closeTabs", tabs: tabs.length, kinds: asked?.kinds ?? [] },
        ...(name !== undefined && { name }),
        ...(tabs.some((id) => this.isClaudeTab(id)) && { claude: true }),
      };
    };
    const close = async (stop: Stop) => {
      const left = asked ? await this.cameToNeed(there(), asked) : [];
      const goes = (id: string) => !left.includes(id);
      const stopped = await stop(there().filter(goes));
      if (!stopped) return;
      // A stop takes seconds. What is left of the stopped sessions is no news.
      const rest = there().filter((id) => goes(id) && !stopped.includes(id));
      if (asked && stopped.length) left.push(...(await this.cameToNeed(rest, asked)));
      const going = there().filter(goes);
      // Named before the others are gone, which may change the titles.
      const names = this.labels(left.filter((id) => there().includes(id)));
      if (going.length) await this.command(this.backend.tabsClose(going));
      if (names.length) this.notify(`Left open, changed while you were asked: ${names.join(", ")}.`);
      this.focusTerminal();
    };
    const stands: Question["relevant"] = (snapshot) => ids.some((id) => hasTab(snapshot, id));
    const worth = this.withSessionsAtWork(there);
    await this.unlessBusy(key, there, question, stands, close, worth, ids.length > ASK_ABOVE);
  }

  /**
   * For the closing of several tabs: a session that works or asks is worth the question, whether
   * or not a process was found in it.
   */
  private withSessionsAtWork(tabIds: () => string[]): Worth {
    return (busy, listed) => {
      const rows = new Map(this.sessions().map((r) => [r.id, r]));
      const told = new Set([...busy, ...listed].map((b) => b.tabId));
      const unfound = tabIds().filter((id) => interrupts(rows.get(id)) && !told.has(id));
      return [...busy, ...unfound.map((tabId) => ({ tabId, processes: ["claude"] }))];
    };
  }

  private shownFor(tabIds: string[], { busy, gone, listed }: Found): Shown {
    const sessions = new Map(this.sessions().map((r) => [r.id, r]));
    const unsaved = this.dirtyOf(tabIds);
    const label = (id: string) => this.label(id);
    const behind = new Set(listed.map((l) => l.tabId));
    return { sessions, behind, kinds: kindsOf({ tabIds, sessions, behind, busy, unsaved, gone, label }) };
  }

  private async cameToNeed(tabIds: string[], asked: Shown): Promise<string[]> {
    const found = await this.lookInto(tabIds);
    const gone = await this.workspace.deletedOnly(tabIds);
    return changedSince(tabIds, asked, this.shownFor(tabIds, { ...found, gone }), Date.now());
  }

  /**
   * What runs in those tabs, and their background sessions, which closing does not stop. Where the
   * first cannot be told, ask rather than kill something.
   */
  private async lookInto(
    tabIds: string[],
    worthAsking: Worth = (busy) => busy,
  ): Promise<{ busy: BusyTab[]; listed: BackgroundListed[] }> {
    const live = tabIds.filter((id) => this.isLive(id));
    const found = live.length ? await this.guard(this.backend.ptyBusy(live)) : [];
    const listed = await this.behindOf(tabIds);
    const unknown = () => live.map((tabId) => ({ tabId, processes: ["unknown process"] }));
    return { busy: found ? worthAsking(withoutClients(found, listed), listed) : unknown(), listed };
  }

  async closeTab(id: string): Promise<void> {
    await this.unlessBusy(
      id,
      () => [id],
      (items) => ({ type: "closeTab", items }),
      (snapshot) => hasTab(snapshot, id),
      async (stop) => {
        if (!(await stop())) return;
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
    this.bringToFront();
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
    this.focusTerminal(this.main);
  }

  toggleSessions(): void {
    // Open, but behind the window of the keyboard: to it.
    if (this.current.sessionsOpen && this.keyboard !== this.main) return this.bringToFront();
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
      async (stop) => {
        if (await stop()) await this.command(this.backend.tabClose(id));
      },
      (busy, listed) => {
        const row = this.sessions().find((r) => r.id === id);
        if (!row) return busy;
        if (kindOf(row.indicator) !== "rests") {
          // In the background it goes on: only what else runs is stopped.
          if (listed.length) return busy;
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

  /** `again` waits its turn behind another question instead of being dropped. */
  private async askToCloseSessions(
    ids: string[],
    hours: number | null,
    window = this.askedIn,
    again = false,
  ): Promise<void> {
    if (!ids.length || (this.current.dialog && !again) || this.closing.has("sessions")) return;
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
        confirm: () => this.closeListed(items, hours, window, listed),
        relevant: (snapshot) => items.some((i) => hasTab(snapshot, i.id)),
        window,
      });
    } finally {
      this.closing.delete("sessions");
    }
  }

  /** The sessions went on while the dialog was open: only what still qualifies is closed. */
  private async closeListed(
    items: ListedSession[],
    hours: number | null,
    window: string,
    behind?: Behind,
  ): Promise<void> {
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
    if (!(await this.stopChosen(behind, window, close))) return;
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
    if (began.length) await this.askToCloseSessions(began, null, window, true);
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
    dialog: (items: BusyItem[], found?: Found) => Dialog,
    relevant: Question["relevant"],
    /** Closes, after `stop`. */
    action: (stop: Stop) => Promise<void>,
    worthAsking?: Worth,
    /** Ask even when nothing is busy. */
    always = false,
    window = this.askedIn,
    /** Asked again, which waits its turn behind another question instead of being dropped. */
    again = false,
  ): Promise<void> {
    if ((this.current.dialog && !again) || this.closing.has(key) || this.saving.has(key)) return;
    this.closing.add(key);
    try {
      if (this.focusing.busy) await this.focusing.idle();
      const { busy, listed } = await this.lookInto(tabIds(), worthAsking);
      // A restored tab counts once its draft has been asked for.
      await Promise.all(tabIds().map((id) => this.reading.get(id)));
      // One tab closed by itself already says that its file is gone.
      const several = dialog([]).type !== "closeTab";
      const gone = several ? await this.workspace.deletedOnly(tabIds()) : [];
      // The shell may have ended, taking the tab with it, while the question was out.
      if (!relevant(this.current.snapshot!)) return;
      const unsaved = this.dirtyOf(tabIds());
      const behind = this.behindDialog(listed);
      const question = () => {
        const made = dialog(this.describe(busy), { busy, gone, listed }) as DialogOfTabs;
        return {
          ...made,
          // A list of kinds has them already.
          ...(!("kinds" in made) && gone.length && { gone: this.labels(gone) }),
          ...(behind && { behind }),
        };
      };
      const act = () =>
        action(async (closing) => {
          if (!(await this.stopChosen(behind, window, closing))) return null;
          return behind?.stop ? behind.items.flatMap((i) => i.tabIds) : [];
        });
      if (unsaved.length) {
        const news = async () =>
          this.dirtyOf(tabIds()).length > 0 ||
          (several && (await this.workspace.deletedOnly(tabIds())).some((id) => !gone.includes(id)));
        this.ask({
          dialog: { ...question(), files: this.labels(unsaved) },
          confirm: () =>
            this.saveThen(key, unsaved, news, act, () =>
              this.unlessBusy(key, tabIds, dialog, relevant, action, worthAsking, always, window, true),
            ),
          discard: act,
          relevant,
          window,
        });
      } else if (busy.length || gone.length || always || (behind && worthAQuestion(behind.items))) {
        this.ask({ dialog: question(), confirm: act, relevant, window });
      } else await act();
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

  private async onCloseRequested({ round, busy, behind = [] }: CloseRequested): Promise<void> {
    this.closeRound = round;
    this.search.stop();
    void this.guard(this.backend.closeAck(round));
    await this.askToClose(round, busy, false, behind);
  }

  /**
   * `round` is that of the request: once a later one has come, nothing here closes or asks, as that
   * one has a question or a closing of its own. `busy` is the list as it came. `behindNow`: the
   * background sessions, when whoever asks to close has looked already.
   */
  private async askToClose(
    round: number,
    busy: BusyTab[],
    lost = false,
    behindNow?: BackgroundListed[],
  ): Promise<void> {
    const stale = () => round !== this.closeRound;
    if (this.reading.size) await Promise.all(this.reading.values());
    const all = this.allTabs().map((t) => t.id);
    // A text is kept for next time only as far as the state is kept with it.
    let keep: "off" | "failed" | "lost" | undefined;
    // The text of a deleted file is lost as well, and only its draft would have kept it.
    // Without a file the question is there at once.
    const late = new Set<string>();
    const gone = this.allTabs().some((t) => t.file) ? await this.workspace.deletedOnly(all, late) : [];
    let goneLost: string[] = [];
    if (this.dirtyOf(all).length || gone.length) {
      keep = await this.persisted();
      const failed = keep === "off" ? [] : await this.unwritten(gone);
      // Of a file that did not answer nothing is certain: it is named.
      goneLost = keep ? gone : gone.filter((id) => failed.includes(id) || late.has(id));
      if (keep !== "off" && (lost || goneLost.some((id) => failed.includes(id)) || this.dirtyOf(failed).length)) {
        keep = "lost";
      }
    }
    const listed = behindNow ?? (await this.behindOf(all));
    if (stale()) return;
    const running = withoutClients(busy, listed);
    const behind = this.behindDialog(listed);
    const unsaved = this.dirtyOf(all);
    const nothing = !running.length && !unsaved.length && !goneLost.length;
    if (nothing && !(behind && worthAQuestion(behind.items))) return this.finishClose(round, busy);
    // A later request has a dialog of its own, which a cancel would leave without effect.
    const cancel = () => {
      if (!stale()) void this.guard(this.backend.closeCancel(round));
    };
    const stopped = async (then: () => Promise<void>) => {
      if (stale()) return;
      if (!(await this.stopChosen(behind, MAIN))) cancel();
      else if (!stale()) await then();
    };
    // Once told that the text is lost, nothing may keep the window open.
    const close = () => stopped(() => this.finishClose(round, busy, goneLost, keep === "off" || keep === "lost"));
    const dialog: Dialog = {
      type: "closeApp",
      items: this.describe(running),
      ...(behind && { behind }),
      ...(goneLost.length && { gone: this.labels(goneLost), ...(keep && { keep }) }),
    };
    this.ask({
      dialog: unsaved.length
        ? { ...dialog, files: this.labels(unsaved), ...(keep && { keep }) }
        : dialog,
      confirm: unsaved.length
        ? () => {
            const news = () => this.dirtyOf(all).length > 0;
            const then = () => stopped(() => this.finishClose(round, busy, goneLost));
            return this.saveThen("app", unsaved, news, then, () => this.askToClose(round, busy), cancel);
          }
        : close,
      ...(unsaved.length && {
        discard: async () => {
          if (!keep) {
            await this.saveViews();
            // Offered as kept, and it cannot be: asked again, with that said.
            if (await this.persisted()) return this.askToClose(round, busy);
          }
          await close();
        },
      }),
      cancel,
      relevant: () => true,
      window: MAIN,
    });
    // It may be minimised, or under the others.
    void this.backend.windowFocus(null).catch(() => {});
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

  /** The tabs whose draft cannot be written, or is not within a while; `gone` then counts too. */
  private async unwritten(gone: string[]): Promise<string[]> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<string[]>((done) => {
      const late = () => done([...this.workspace.dirtyFiles().map((f) => f.tabId), ...gone]);
      timer = setTimeout(late, DRAFT_WAIT_MS);
    });
    const failed = await Promise.race([this.workspace.flush(), late]);
    clearTimeout(timer);
    return failed;
  }

  /**
   * Closes once every unsaved text is in its draft, or the user has been told it is lost. `told`:
   * the deleted files the question has named as such.
   */
  private async finishClose(round: number, busy: BusyTab[], told: string[] = [], lose = false): Promise<void> {
    await this.saveViews();
    let lost = false;
    let silent = false;
    if (!lose) {
      const late = new Set<string>();
      const gone = await this.workspace.deletedOnly(this.allTabs().map((t) => t.id), late);
      silent = [...late].some((id) => !told.includes(id));
      const failed = await this.unwritten(gone);
      // One deleted while the question was open has not been named.
      const untold = gone.filter((id) => !told.includes(id) && (this.savingOff || failed.includes(id)));
      lost = this.dirtyOf(failed).length > 0 || untold.length > 0;
    }
    if (round !== this.closeRound) return;
    if (lost || silent) return this.askToClose(round, busy, lost);
    await this.guard(this.backend.closeConfirm(round));
  }

  // Dialogs

  /**
   * The window with the focus, where the user asks for something; a question that comes by itself
   * goes to the main one when none has it. Noted before anything is waited for.
   */
  private get askedIn(): string {
    const { window } = this.keyboard;
    return this.current.focused[window] ? window : MAIN;
  }

  /** The main one, when that window has gone meanwhile. */
  private windowFor(window: string): string {
    return this.stages.some((s) => s.window === window) ? window : MAIN;
  }

  /** Questions wait their turn, except that closing the application goes first. */
  private ask(question: Question): void {
    question.window = this.windowFor(question.window ?? this.askedIn);
    if (question.dialog.type === "closeApp") {
      const others = this.questions.filter((q) => q.dialog.type !== "closeApp");
      this.questions = [question, ...others];
    } else this.questions.push(question);
    this.showQuestion();
  }

  private showQuestion(): void {
    const { dialog = null, window: dialogIn = MAIN } = this.questions[0] ?? {};
    if (dialog !== this.current.dialog) this.patch({ dialog, dialogIn, ...(dialog && { quickOpen: null }) });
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
    const question = this.answer();
    question?.cancel?.();
    // The one it went ahead of may wait in a window under the main one.
    if (question?.dialog.type === "closeApp" && this.current.dialog) this.bringToFront(this.current.dialogIn);
  }

  /** Deferred, so that the page has finished removing whatever had the focus. */
  focusTerminal(stage = this.keyboard): void {
    setTimeout(() => {
      if (this.contentMayFocus(stage)) this.focusContent(stage);
    });
  }

  /** Whether nothing that keeps the keyboard is in the way of the terminal or the editor. */
  private contentMayFocus(stage: Stage): boolean {
    const { page } = stage;
    // An open menu keeps the keyboard until it is closed.
    if (page?.querySelector("[role='menu']")) return false;
    const { dialog, settingsOpen, legendOpen, sessionsOpen, quickOpen } = this.current;
    const active = page?.activeElement;
    const surface = this.surfaceIn(stage);
    const tab = activeTab(surface);
    // A field of an editor is left behind when a terminal or another pane comes up.
    const editor = active?.closest<HTMLElement>(".editing");
    const left = editor && (!tab?.file || (surface?.panes && editor.dataset.tab !== tab.id));
    const typing = !!active?.matches("input, select") && !left;
    const covered = stage === this.main && (settingsOpen || legendOpen || sessionsOpen);
    return !this.carried && !typing && !dialog && !covered && quickOpen?.window !== stage.window;
  }

  /** The editor of a file tab, otherwise the terminal. */
  focusContent(stage = this.keyboard): void {
    if (this.activeIn(stage)?.file) stage.editorFocus?.();
    else this.terminals?.focusVisible(stage.window);
  }

  /** What is out of sight loses the keyboard by itself; in another pane it would go on getting it. */
  private leavePanesBut(stage: Stage, tabId: string | undefined): void {
    const { page } = stage;
    const focused = page?.activeElement as HTMLElement | null | undefined;
    const pane = focused?.closest<HTMLElement>("[data-tab]");
    if (!pane || pane.dataset.tab === tabId) return;
    // Given in this task where it can be, so that no key is typed into nothing.
    if (this.contentMayFocus(stage)) this.focusContent(stage);
    // What cannot take it yet gets it later, from `focusTerminal`.
    if (page!.activeElement === focused) focused!.blur();
  }

  // Settings and Claude sessions

  openSettings(at: AppState["settingsAt"] = null): void {
    this.bringToFront();
    this.patch({ settingsOpen: true, settingsAt: at, quickOpen: null });
  }

  closeSettings(): void {
    if (!this.current.settingsOpen) return;
    this.patch({ settingsOpen: false });
    this.focusTerminal();
  }

  openLegend(): void {
    this.patch({ legendOpen: true, quickOpen: null });
  }

  closeLegend(): void {
    this.patch({ legendOpen: false });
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

  /** The shells of the machine, for Settings to offer as profiles. */
  async foundShells(): Promise<FoundShell[]> {
    return (await this.guard(this.backend.shellsFound())) ?? [];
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
    const split = !!asked(this.current.snapshot, projectSurface(projectId));
    this.hideSessions();
    const send = () => this.backend.sessionOpen(projectId, profileId, sessionId);
    let moved = false;
    try {
      if (split) {
        const snapshot = await this.inTurn(send);
        if (snapshot) this.apply(snapshot);
        moved = !!snapshot && this.movedFrom(snapshot);
      } else {
        if (this.focusing.busy) await this.focusing.idle();
        await this.command(send());
      }
    } finally {
      this.openingSession = false;
    }
    if (!moved) this.focusTerminal();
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
    return Math.max(0, this.past.rows().indexOf(id));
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
    this.search.forget((results ?? []).filter((r) => !r.error).map((r) => r.id));
    this.past.clearSelection();
    await this.past.load();
    this.past.focusRow(Math.min(row, this.past.rows().length - 1));
  }

  /** Of the window with the keyboard: only that one may use it. */
  private get clipboard(): Clipboard {
    const own = this.keyboard === this.main ? null : this.keyboard.page?.defaultView;
    return (own ?? globalThis).navigator.clipboard;
  }

  copyText(text: string): void {
    void this.clipboard.writeText(text).catch((e) => this.notify(`Could not copy: ${e}`));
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
    const window = this.askedIn;
    const found = await this.guard(readClipboard(this.clipboard));
    if (found) this.onPaste(tabId, found.text, found.hasImage, window);
  }

  private onPaste(tabId: string, raw: string, hasImage: boolean, window = this.askedIn): void {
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
        window,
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

  /** On the surface of the window where the keys were pressed. */
  async run(shortcut: Shortcut, stage = this.keyboard): Promise<void> {
    const { snapshot } = this.current;
    const project = this.projectIn(stage);
    const surface = this.surfaceIn(stage);
    // Behind the Sessions view there is no tab the user means to close.
    const covered = this.current.sessionsOpen && stage === this.main;
    const tab = shortcut.type === "closeTab" && covered ? undefined : activeTab(surface);
    if (shortcut.type === "zoom") this.zoom(shortcut.zoom);
    else if (shortcut.type === "newTab") await this.newTabIn(stage);
    else if (shortcut.type === "closeTab" && tab) await this.closeTab(tab.id);
    else if (shortcut.type === "stepTab" && project && surface && tab) {
      // Through what the bar shows: the hidden tabs of a collapsed group are passed over.
      const here = stage === this.main ? visibleTabs(project, tab.id) : surface.tabs;
      const shown = here.filter((t) => surface.tabs.some((own) => own.id === t.id));
      const count = shown.length;
      const next = shown[(shown.findIndex((t) => t.id === tab.id) + shortcut.by + count) % count];
      await this.activateTab(next.id);
    } else if (shortcut.type === "project") {
      // Those on screen: a collapsed project group hides all but the active one.
      const { projects, groups } = this.projectList();
      const target = visibleProjects(projects, groups, snapshot?.activeProjectId ?? null)[shortcut.index];
      if (target) await this.activateProject(target.id);
    } else if (shortcut.type === "splitPane" && tab) await this.splitFrom(tab.id, shortcut.side);
    else if (shortcut.type === "focusPane") {
      const next = this.nextPane(shortcut.side, stage);
      if (next) await this.activateTab(next);
    } else if (shortcut.type === "movePane" && tab) {
      const next = this.nextPane(shortcut.side, stage);
      if (next) await this.placeTab(next, tab.id);
    } else if (shortcut.type === "maximisePane") this.toggleMaximised(tab?.id);
    else if (shortcut.type === "closePane" && tab) await this.closePane(tab.id);
    else if (shortcut.type === "evenPanes") await this.evenPanes(stage);
  }

  resizeSidebar(width: number): void {
    const sidebarWidth = Math.round(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, width)));
    this.patch({ sidebarWidth });
    this.savePanels();
  }

  /** At once for what is done in one step; a drag is saved when it rests. */
  private savePanels(now = false): void {
    clearTimeout(this.panelsTimer);
    const send = () => {
      this.panelsTimer = undefined;
      const { snapshot, sidebarWidth, sections } = this.current;
      if (!snapshot?.panels) return;
      const panels = withSections({ ...snapshot.panels, sidebarWidth }, sections);
      this.panelsSending += 1;
      void this.command(this.backend.panelsSet(panels)).finally(() => (this.panelsSending -= 1));
    };
    if (now) send();
    else this.panelsTimer = setTimeout(send, PANELS_DEBOUNCE_MS);
  }
}

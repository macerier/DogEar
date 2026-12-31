// An in-memory stand-in for the Rust side, used by the tests and by the `?fake` dev page.
import type {
  BackgroundListed,
  TabBackground,
  Minimised,
  WindowTarget,
  UnderPointer,
  AreaId,
  CopyCheck,
  CopyReport,
  OnConflict,
  AboutInfo,
  AppearanceImport,
  Backend,
  Bootstrap,
  BusyTab,
  ClaudeCapabilities,
  CloseRequested,
  DeletePlan,
  DetectedClaude,
  ColorScheme,
  FileDrag,
  Group,
  GroupPatch,
  HookAction,
  HookApplied,
  HookPreview,
  HookStatus,
  Notice,
  NoticeCleared,
  OpenAt,
  PastSession,
  SearchMessage,
  SearchRequest,
  Panels,
  Profile,
  ProfilePreview,
  ProfilesImport,
  Project,
  PtyExit,
  PtyRef,
  Settings,
  StartKind,
  Seen,
  Snapshot,
  Tab,
  TabStatus,
  UpdateAnswer,
} from "../contract";
import { isInside, parentOf, pathKey } from "../files/paths";
import { GROUP_CHANGED } from "../contract";
import type { Side } from "../panes/tree";
import {
  activate,
  asSent,
  closeWindow,
  moveToMain,
  moveInWindow,
  moveToWindow,
  onPanes,
  removeTabs,
  resizePanes,
  setBounds,
  showNew,
  type Bounds,
} from "./fakeWindows";
import { defaultSections, withSections } from "../state/sections";

export function makeTab(id: string, extra: Partial<Tab> = {}): Tab {
  return {
    id,
    profileId: "shell",
    cwd: "C:\\work",
    title: null,
    claudeSessionId: null,
    sessionTitle: null,
    hadConversation: false,
    groupId: null,
    file: null,
    ...extra,
  };
}

export function makeFileTab(id: string, path: string, extra: Partial<Tab> = {}): Tab {
  const file = { path, line: 1, column: 1, topLine: 1 };
  return makeTab(id, { cwd: parentOf(path), file, ...extra });
}

export function makeProject(id: string, tabs: Tab[] = [], extra: Partial<Project> = {}): Project {
  return {
    id,
    name: id,
    path: `C:\\work\\${id}`,
    activeTabId: tabs[0]?.id ?? null,
    tabs,
    groups: [],
    missing: false,
    projectGroupId: null,
    lastClaudeProfileId: null,
    panes: null,
    ...extra,
  };
}

export function makeGroup(id: string, extra: Partial<Group> = {}): Group {
  return { id, name: id, color: null, collapsed: false, ...extra };
}

/** An invented scheme; the real ones come from the backend. */
export function makeScheme(name: string, background = "#101114", foreground = "#d6d7db"): ColorScheme {
  const colors = { black: "#000000", red: "#cc0000", green: "#4e9a06", yellow: "#c4a000" };
  const more = { blue: "#3465a4", purple: "#75507b", cyan: "#06989a", white: "#d3d7cf" };
  const bright = {
    brightBlack: "#555753",
    brightRed: "#ef2929",
    brightGreen: "#8ae234",
    brightYellow: "#fce94f",
    brightBlue: "#729fcf",
    brightPurple: "#ad7fa8",
    brightCyan: "#34e2e2",
    brightWhite: "#eeeeec",
  };
  const own = { name, background, foreground, cursor: foreground, selection: "#3a4a6b" };
  return { ...own, ...colors, ...more, ...bright };
}

export function makeSettings(extra: Partial<Settings> = {}): Settings {
  const profile = { command: null, launchTemplate: null, resumeTemplate: null, color: null, icon: null, env: {} };
  return {
    version: 3,
    shell: null,
    defaultProfileId: "shell",
    scrollback: 5000,
    webglLimit: 8,
    fontFamily: "Cascadia Mono, Consolas, monospace",
    fontSize: 14,
    fontWeight: "normal",
    colorScheme: "DogEar",
    customSchemes: [],
    cursorShape: "block",
    copyOnSelect: false,
    cleanCopiedText: true,
    trimClaudeIndent: true,
    appearanceImported: true,
    confirmMultilinePaste: true,
    saveTerminalHistory: true,
    idleAfterMinutes: 60,
    ctrlPOpensFiles: true,
    openFilesBeside: true,
    profiles: [
      { ...profile, id: "shell", name: "Shell", kind: "command" },
      {
        ...profile,
        id: "claude",
        name: "Claude",
        command: "claude",
        kind: "claude",
      },
    ],
    ...extra,
  };
}

const HOOK_ENTRY = `      { "hooks": [{ "type": "command", "command": "C:/DogEar/hook/dogear-hook.exe", "args": [], "timeout": 5 }] }`;

/** What holds the group of a tab, or of a project. */
type GroupKey = "groupId" | "projectGroupId";
type Member<K extends GroupKey> = { id: string } & Record<K, string | null>;

/** Puts the members of each group together, where the first of them is, as the backend does. */
function grouped<K extends GroupKey, T extends Member<K>>(list: T[], groups: Group[], key: K): T[] {
  for (const item of list) {
    if (item[key] && !groups.some((g) => g.id === item[key])) item[key] = null as T[K];
  }
  const result: T[] = [];
  for (const item of list) {
    if (!item[key]) result.push(item);
    else if (!result.includes(item)) result.push(...list.filter((i) => i[key] === item[key]));
  }
  return result;
}

/** Where an item added to the group goes; the end of the list without one. */
function endIn<K extends GroupKey>(list: Member<K>[], groupId: string | null, key: K): number {
  const last = groupId ? list.map((i): string | null => i[key]).lastIndexOf(groupId) : -1;
  return last < 0 ? list.length : last + 1;
}

/** The first member of the group that the item at `at` is in, or `at`. */
function startIn<K extends GroupKey>(list: Member<K>[], at: number, key: K): number {
  const groupId: string | null = list[at][key];
  return groupId ? list.findIndex((i) => i[key] === groupId) : at;
}

/** As `tabMove` and `projectMove` do it; the item, the group and `beforeId` are known to be there. */
function moveIn<K extends GroupKey, T extends Member<K>>(
  list: T[],
  groups: Group[],
  key: K,
  id: string,
  groupId: string | null,
  beforeId: string | null,
): T[] {
  const index = list.findIndex((i) => i.id === id);
  // Before itself means where it is.
  const before = beforeId === id ? (list[index + 1]?.id ?? null) : beforeId;
  const [item] = list.splice(index, 1);
  item[key] = groupId as T[K];
  const members = !!groupId && list.some((i) => i[key] === groupId);
  let at = endIn(list, groupId, key);
  if (before) {
    const found = list.findIndex((i) => i.id === before);
    // An item outside a group says nothing about the place inside it.
    if (!members) at = startIn(list, found, key);
    else if (list[found][key] === groupId) at = found;
  }
  list.splice(at, 0, item);
  return grouped(list, groups, key);
}

/** The members of a group together before an item or its group, as `groupMove` does. */
function moveBlockIn<K extends GroupKey, T extends Member<K>>(
  list: T[],
  key: K,
  groupId: string,
  beforeId: string | null,
): T[] {
  if (beforeId && list.find((i) => i.id === beforeId)?.[key] === groupId) return list;
  const block = list.filter((i) => i[key] === groupId);
  const rest = list.filter((i) => i[key] !== groupId);
  const at = beforeId ? startIn(rest, rest.findIndex((i) => i.id === beforeId), key) : rest.length;
  rest.splice(at, 0, ...block);
  return rest;
}

function regroup(project: Project): void {
  project.tabs = grouped(project.tabs, project.groups, "groupId");
}

/** Where a tab added to the group goes; the end of the tabs without one. */
function endOf(project: Project, groupId: string | null): number {
  return endIn(project.tabs, groupId, "groupId");
}

function tabIndex(project: Project, id: string): number {
  const index = project.tabs.findIndex((t) => t.id === id);
  if (index < 0) throw new Error("unknown tab");
  return index;
}

function requireGroup(project: Project, id: string | null): void {
  if (id && !project.groups.some((g) => g.id === id)) throw new Error("unknown group");
}

function patchGroup(group: Group, patch: GroupPatch): void {
  if (patch.name !== undefined && !patch.name.trim()) throw new Error("the name is empty");
  if (patch.name !== undefined) group.name = patch.name.trim();
  if (patch.color !== undefined) group.color = patch.color?.trim() || null;
  group.collapsed = patch.collapsed ?? group.collapsed;
}

/** The part of the backend's validation the interface can run into. */
function invalid({ profiles, customSchemes }: Settings): string | null {
  const names = customSchemes.map((s) => s.name.trim());
  if (names.includes("")) return "a color scheme has no name";
  if (new Set(names).size < names.length) return "more than one color scheme has the same name";
  for (const { name, ...colors } of customSchemes) {
    if (!Object.values(colors).every((c) => /^#[0-9a-f]{6}$/i.test(c))) {
      return `the colors of the scheme "${name}" must look like #rrggbb`;
    }
  }
  if (new Set(profiles.map((p) => p.id)).size < profiles.length) return "Two profiles have the same id.";
  for (const p of profiles) {
    if (!p.name.trim()) return "A profile needs a name.";
    if (p.kind !== "claude") continue;
    if (!p.command?.trim()) return `Profile "${p.name}" needs a command to start Claude Code.`;
    if (p.resumeTemplate && !p.resumeTemplate.includes("{session_id}")) {
      return `The resume command of "${p.name}" must contain {session_id}.`;
    }
  }
  return null;
}

export interface FakePty extends PtyRef {
  cols: number;
  rows: number;
  send(text: string | Uint8Array): void;
}

export class FakeBackend implements Backend {
  snapshot: Snapshot;
  settings: Settings;
  notices: Bootstrap["notices"] = [];
  calls: [string, ...unknown[]][] = [];
  ptys: FakePty[] = [];
  writes: { tabId: string; generation: number; text: string }[] = [];
  acks: { tabId: string; generation: number; bytes: number }[] = [];
  busy: Record<string, string[]> = {};
  /** The tabs whose session runs as a background session. */
  behind: BackgroundListed[] = [];
  /** What `claude stop` says for a tab whose session it does not stop. */
  stopFails: Record<string, string> = {};
  /** Whether it is the command that failed then. */
  stopCommandFails = true;
  private backgroundHandlers: ((event: TabBackground) => void)[] = [];
  async backgroundSessions(tabIds: string[]) {
    this.call("backgroundSessions", tabIds);
    return this.behind.filter((b) => tabIds.includes(b.tabId));
  }
  async backgroundStop(tabIds: string[]) {
    this.call("backgroundStop", tabIds);
    const failed = tabIds.filter((id) => this.stopFails[id]);
    this.behind = this.behind.filter((b) => !tabIds.includes(b.tabId) || failed.includes(b.tabId));
    return failed.map((tabId) => ({ tabId, error: this.stopFails[tabId], command: this.stopCommandFails }));
  }
  async backgroundAttach(tabId: string) {
    this.call("backgroundAttach", tabId);
  }
  async onTabBackground(handler: (event: TabBackground) => void) {
    this.backgroundHandlers.push(handler);
    return () => {};
  }
  emitBackground(event: TabBackground) {
    for (const handler of this.backgroundHandlers) handler(event);
  }
  picked: string | null = "C:\\work\\picked";
  pickedFile: string | null = "C:\\work\\picked.json";
  preview: ProfilePreview = { start: "claude", resume: "claude --resume <session id>", files: [], problems: [] };
  capabilities: ClaudeCapabilities = {
    version: null,
    options: null,
    permissionModes: [],
    noFlickerSince: "2.1.358",
    defaultShellSince: "2.1.358",
  };
  /** Where an export goes; null as when the dialog is cancelled. */
  exportPath: string | null = "C:\\work\\profiles.json";
  /** What an import would read. */
  importFile: ProfilesImport | null = null;
  hook: HookStatus = {
    state: "missing",
    settingsPath: "C:\\Users\\you\\.claude\\settings.json",
    detail: "",
    hooksDisabled: false,
  };
  builtinSchemes: ColorScheme[] = [makeScheme("DogEar")];
  /** What the bootstrap says. */
  statuses: TabStatus[] = [];
  private statusHandlers: ((status: TabStatus) => void)[] = [];
  about: AboutInfo = {
    version: "0.0.0",
    buildDate: null,
    commit: null,
    dataDir: "C:\\Users\\you\\AppData\\Roaming\\DogEar",
  };
  claude: DetectedClaude = { found: true, version: "2.1.358", outdated: false, minimum: "2.1.139" };
  update: UpdateAnswer = { kind: "current" };
  /** What an import from Windows Terminal would find. */
  importPreview: AppearanceImport | null = null;
  /** By project id. */
  sessions: Record<string, PastSession[]> = {};
  /** By session id: what a plan to delete it says besides the usual. */
  deletePlans: Record<string, Partial<DeletePlan>> = {};
  /** By session id: why deleting it fails. */
  deleteErrors: Record<string, string> = {};
  /** By session id: what was said in it, which a search finds besides the title. */
  said: Record<string, string> = {};
  /** The searches asked for; with `searchesHeld` a test sends their messages itself. */
  searches: { id: number; request: SearchRequest; send: (message: SearchMessage) => void }[] = [];
  searchesHeld = false;
  private hookFile = 1;
  private settingsHandlers: ((settings: Settings) => void)[] = [];
  /** What `settings.json` holds after someone else changed it. */
  changedOnDisk: Settings | null = null;
  private noticeClearedHandlers: ((cleared: NoticeCleared) => void)[] = [];
  /** Command names that reject. */
  failing = new Set<string>();
  private counter = 0;
  private exitHandlers: ((exit: PtyExit) => void)[] = [];
  private closeHandlers: ((request: CloseRequested) => void)[] = [];
  private snapshotHandlers: ((snapshot: Snapshot) => void)[] = [];
  private noticeHandlers: ((notice: Notice) => void)[] = [];

  constructor(projects: Project[] = [], settings: Settings = makeSettings()) {
    this.settings = settings;
    this.snapshot = {
      revision: 1,
      version: 3,
      activeProjectId: projects[0]?.id ?? null,
      projectGroups: [],
      projects,
      panels: { sidebarWidth: 240, bottomVisible: false, bottomHeight: 200, filesHeight: 220, sections: defaultSections() },
      windows: [],
    };
  }

  private call(name: string, ...args: unknown[]): void {
    this.calls.push([name, ...args]);
    if (this.failing.has(name)) throw new Error(`${name} failed`);
  }

  async statePersist(): Promise<void> {
    this.call("statePersist");
  }

  private async mutate(name: string, args: unknown[], change: (s: Snapshot) => void): Promise<Snapshot> {
    this.call(name, ...args);
    const before = structuredClone(this.snapshot);
    try {
      change(this.snapshot);
    } catch (error) {
      this.snapshot = before;
      throw error;
    }
    this.snapshot.revision += 1;
    return asSent(this.snapshot);
  }

  private find(tabId: string) {
    for (const project of this.snapshot.projects) {
      const index = project.tabs.findIndex((t) => t.id === tabId);
      if (index >= 0) return { project, index, tab: project.tabs[index] };
    }
    throw new Error("unknown tab");
  }

  /** One that is open already: in its window, or with its project in the main one. */
  private showOpen(s: Snapshot, id: string): void {
    activate(s, id);
    if (!s.windows.some((w) => w.tabs.includes(id))) s.activeProjectId = this.find(id).project.id;
  }

  private project(id: string): Project {
    const found = this.snapshot.projects.find((p) => p.id === id);
    if (!found) throw new Error("unknown project");
    return found;
  }

  async appBootstrap(): Promise<Bootstrap> {
    this.call("appBootstrap");
    return structuredClone({
      snapshot: asSent(this.snapshot),
      settings: this.settings,
      windowsBuild: 26100,
      notices: this.notices,
      builtinSchemes: this.builtinSchemes,
      statuses: this.statuses,
    });
  }
  async pickFolder() {
    this.call("pickFolder");
    return this.picked;
  }
  async pickFile() {
    this.call("pickFile");
    return this.pickedFile;
  }
  async profilePreview(profile: Profile) {
    this.call("profilePreview", profile);
    return structuredClone(this.preview);
  }
  async claudeCapabilities(executable: string, path: string | null) {
    this.call("claudeCapabilities", executable, path);
    return structuredClone(this.capabilities);
  }
  async profilesExport(ids: string[], withVariables: boolean) {
    this.call("profilesExport", ids, withVariables);
    return this.exportPath;
  }
  async profilesImportRead() {
    this.call("profilesImportRead");
    return structuredClone(this.importFile);
  }
  projectAdd(path: string, groupId?: string) {
    return this.mutate("projectAdd", groupId ? [path, groupId] : [path], (s) => {
      if (groupId) this.projectGroup(groupId);
      const listed = s.projects.find((p) => pathKey(p.path) === pathKey(path));
      if (listed) return void (s.activeProjectId = listed.id);
      const id = `p${++this.counter}-new`;
      const name = path.split("\\").pop() ?? path;
      const project = makeProject(id, [], { path, name, projectGroupId: groupId ?? null });
      s.projects.splice(endIn(s.projects, project.projectGroupId, "projectGroupId"), 0, project);
      s.activeProjectId = id;
    });
  }
  projectRename(id: string, name: string) {
    return this.mutate("projectRename", [id, name], () => (this.project(id).name = name));
  }
  projectRemove(id: string) {
    return this.mutate("projectRemove", [id], (s) => {
      removeTabs(s, this.project(id).tabs.map((t) => t.id));
      s.projects = s.projects.filter((p) => p.id !== id);
      if (s.activeProjectId === id) s.activeProjectId = s.projects[0]?.id ?? null;
    });
  }
  projectActivate(id: string) {
    return this.mutate("projectActivate", [id], (s) => (s.activeProjectId = id));
  }
  projectMove(id: string, groupId: string | null, beforeProjectId: string | null) {
    return this.mutate("projectMove", [id, groupId, beforeProjectId], (s) => {
      this.project(id);
      if (groupId) this.projectGroup(groupId);
      if (beforeProjectId) this.project(beforeProjectId);
      s.projects = moveIn(s.projects, s.projectGroups, "projectGroupId", id, groupId, beforeProjectId);
    });
  }
  private projectGroup(id: string): Group {
    const group = this.snapshot.projectGroups.find((g) => g.id === id);
    if (!group) throw new Error("unknown project group");
    return group;
  }
  projectGroupCreate(name: string, color: string | null, projectIds: string[]) {
    return this.mutate("projectGroupCreate", [name, color, projectIds], (s) => {
      if (!name.trim()) throw new Error("the name is empty");
      for (const id of projectIds) this.project(id);
      const id = `pg${++this.counter}-new`;
      s.projectGroups.push(makeGroup(id, { name: name.trim(), color: color?.trim() || null }));
      const first = s.projects.findIndex((p) => projectIds.includes(p.id));
      if (first < 0) return;
      const block = s.projects.filter((p) => projectIds.includes(p.id));
      for (const project of block) project.projectGroupId = id;
      s.projects = s.projects.filter((p) => !projectIds.includes(p.id));
      s.projects.splice(first, 0, ...block);
      s.projects = grouped(s.projects, s.projectGroups, "projectGroupId");
    });
  }
  projectGroupUpdate(id: string, patch: GroupPatch) {
    return this.mutate("projectGroupUpdate", [id, patch], () => patchGroup(this.projectGroup(id), patch));
  }
  projectGroupDelete(id: string) {
    return this.mutate("projectGroupDelete", [id], (s) => {
      this.projectGroup(id);
      s.projectGroups = s.projectGroups.filter((g) => g.id !== id);
      s.projects = grouped(s.projects, s.projectGroups, "projectGroupId");
    });
  }
  projectGroupMove(id: string, beforeProjectId: string | null) {
    return this.mutate("projectGroupMove", [id, beforeProjectId], (s) => {
      this.projectGroup(id);
      if (beforeProjectId) this.project(beforeProjectId);
      s.projects = moveBlockIn(s.projects, "projectGroupId", id, beforeProjectId);
    });
  }
  tabCreate(projectId: string, profileId: string | null, groupId: string | null, cwd?: string, at?: OpenAt) {
    const args = [projectId, profileId, groupId, ...(at ? [cwd, at] : cwd ? [cwd] : [])];
    return this.mutate("tabCreate", args, (s) => {
      const project = this.project(projectId);
      requireGroup(project, groupId);
      const id = `t${++this.counter}-new`;
      const tab = makeTab(id, { profileId: profileId ?? this.settings.defaultProfileId, groupId });
      tab.cwd = cwd ?? project.path;
      project.tabs.splice(endOf(project, groupId), 0, tab);
      showNew(s, projectId, id, at);
    });
  }
  tabClose(id: string) {
    return this.mutate("tabClose", [id], (s) => (this.find(id), removeTabs(s, [id])));
  }
  tabsClose(ids: string[]) {
    return this.mutate("tabsClose", [ids], (s) => {
      for (const id of ids) this.find(id);
      removeTabs(s, ids);
    });
  }
  tabActivate(id: string) {
    return this.mutate("tabActivate", [id], (s) => (this.find(id), activate(s, id)));
  }
  paneSplit(target: string, side: Side, tab: string) {
    return this.mutate("paneSplit", [target, side, tab], (s) =>
      onPanes(s, target, { type: "split", target, side, tab }),
    );
  }
  panePlace(target: string, tab: string) {
    return this.mutate("panePlace", [target, tab], (s) =>
      onPanes(s, target, { type: "place", target, tab }),
    );
  }
  paneClose(tab: string) {
    return this.mutate("paneClose", [tab], (s) => onPanes(s, tab, { type: "closePane", tab }));
  }
  panesResize(area: AreaId, path: number[], sizes: number[]) {
    return this.mutate("panesResize", [area, path, sizes], (s) => resizePanes(s, area, path, sizes));
  }
  tabToWindow(id: string, target: WindowTarget | null) {
    const made = `w${++this.counter}-new`;
    const beside = { new: { x: 48, y: 48, width: 900, height: 600, maximized: false } };
    return this.mutate("tabToWindow", [id, target], (s) => moveToWindow(s, id, target ?? beside, made));
  }
  /** What `windowAt` answers; a test may make it late. */
  under: (from: string | null, x: number, y: number) => UnderPointer | null | Promise<UnderPointer | null> =
    () => null;
  async windowAt(from: string | null, x: number, y: number) {
    this.call("windowAt", from, x, y);
    return this.under(from, x, y);
  }
  tabDropOutside(id: string, from: string | null, x: number, y: number, size: [number, number] | null) {
    const [width, height] = size ?? [900, 600];
    const bounds = { x, y, width, height, maximized: false };
    const made = crypto.randomUUID();
    return this.mutate("tabDropOutside", [id, from, x, y, size], (s) => {
      // A window with nothing else moves instead.
      if (s.windows.some((w) => w.tabs.length === 1 && w.tabs[0] === id)) return;
      moveToWindow(s, id, { new: bounds }, made);
    });
  }
  windowTabMove(id: string, beforeTabId: string | null) {
    return this.mutate("windowTabMove", [id, beforeTabId], (s) => moveInWindow(s, id, beforeTabId));
  }
  async windowReady(id: string, focus: boolean): Promise<[number, number]> {
    this.call("windowReady", id, focus);
    return [1024, 768];
  }
  async windowDestroy(id: string) {
    this.call("windowDestroy", id);
  }
  async windowFocus(id: string | null) {
    this.call("windowFocus", id);
  }
  async windowTitle(id: string, title: string) {
    this.call("windowTitle", id, title);
  }
  tabToMain(id: string) {
    return this.mutate("tabToMain", [id], (s) => moveToMain(s, id));
  }
  windowClose(id: string) {
    return this.mutate("windowClose", [id], (s) => closeWindow(s, id));
  }
  /** Done by the backend itself, when the user moves the window. */
  windowBounds(id: string, bounds: Bounds) {
    return this.mutate("windowBounds", [id, bounds], (s) => setBounds(s, id, bounds));
  }
  tabSeen(id: string, seen: Seen | null) {
    return this.mutate("tabSeen", [id, seen], () => (this.find(id).tab.seen = seen));
  }

  tabRename(id: string, title: string | null) {
    return this.mutate("tabRename", [id, title], () => (this.find(id).tab.title = title));
  }
  tabMove(id: string, groupId: string | null, beforeTabId: string | null) {
    return this.mutate("tabMove", [id, groupId, beforeTabId], () => {
      const { project } = this.find(id);
      requireGroup(project, groupId);
      if (beforeTabId) tabIndex(project, beforeTabId);
      project.tabs = moveIn(project.tabs, project.groups, "groupId", id, groupId, beforeTabId);
    });
  }
  private group(id: string) {
    for (const project of this.snapshot.projects) {
      const group = project.groups.find((g) => g.id === id);
      if (group) return { project, group };
    }
    throw new Error("unknown group");
  }
  groupCreate(projectId: string, name: string, color: string | null, tabIds: string[]) {
    return this.mutate("groupCreate", [projectId, name, color, tabIds], () => {
      const project = this.project(projectId);
      if (!name.trim()) throw new Error("the name is empty");
      for (const id of tabIds) tabIndex(project, id);
      const id = `g${++this.counter}-new`;
      project.groups.push(makeGroup(id, { name: name.trim(), color: color?.trim() || null }));
      const first = project.tabs.findIndex((t) => tabIds.includes(t.id));
      if (first < 0) return;
      const block = project.tabs.filter((t) => tabIds.includes(t.id));
      for (const tab of block) tab.groupId = id;
      project.tabs = project.tabs.filter((t) => !tabIds.includes(t.id));
      project.tabs.splice(first, 0, ...block);
      regroup(project);
    });
  }
  groupUpdate(id: string, patch: GroupPatch) {
    return this.mutate("groupUpdate", [id, patch], () => {
      patchGroup(this.group(id).group, patch);
    });
  }
  groupDelete(id: string) {
    return this.mutate("groupDelete", [id], () => {
      const { project } = this.group(id);
      project.groups = project.groups.filter((g) => g.id !== id);
      regroup(project);
    });
  }
  groupClose(id: string, tabIds: string[]) {
    return this.mutate("groupClose", [id, tabIds], (s) => {
      const { project } = this.group(id);
      const members = project.tabs.filter((t) => t.groupId === id).map((t) => t.id);
      if ([...members].sort().join() !== [...tabIds].sort().join()) throw new Error(GROUP_CHANGED);
      removeTabs(s, members);
      project.groups = project.groups.filter((g) => g.id !== id);
    });
  }
  groupMove(id: string, beforeTabId: string | null) {
    return this.mutate("groupMove", [id, beforeTabId], () => {
      const { project } = this.group(id);
      if (beforeTabId) tabIndex(project, beforeTabId);
      project.tabs = moveBlockIn(project.tabs, "groupId", id, beforeTabId);
    });
  }
  async appearanceImportPreview() {
    this.call("appearanceImportPreview");
    return structuredClone(this.importPreview);
  }
  panelsSet(panels: Panels) {
    return this.mutate("panelsSet", [panels], (s) => (s.panels = withSections(panels, panels.sections)));
  }

  async ptyStart(pty: PtyRef, cols: number, rows: number, onData: (chunk: Uint8Array) => void) {
    const tabs = this.snapshot.projects.flatMap((p) => p.tabs);
    if (tabs.find((t) => t.id === pty.tabId)?.file) throw new Error("That tab has no terminal.");
    this.call("ptyStart", pty, cols, rows);
    const tab = this.snapshot.projects.flatMap((p) => p.tabs).find((t) => t.id === pty.tabId);
    if (tab && !this.settings.profiles.some((p) => p.id === tab.profileId)) {
      this.emitNotice({ code: "profile_missing", detail: "", tabId: tab.id });
    }
    this.ptys.push({
      ...pty,
      cols,
      rows,
      send: (data) => onData(typeof data === "string" ? new TextEncoder().encode(data) : data),
    });
    return this.startKinds[pty.tabId] ?? "plain";
  }
  /** The latest start of a tab. */
  pty(tabId: string): FakePty | undefined {
    return [...this.ptys].reverse().find((p) => p.tabId === tabId);
  }
  async ptyWrite({ tabId, generation }: PtyRef, data: Uint8Array) {
    this.call("ptyWrite", tabId);
    this.writes.push({ tabId, generation, text: new TextDecoder().decode(data) });
  }
  async ptyResize(pty: PtyRef, cols: number, rows: number) {
    this.call("ptyResize", pty, cols, rows);
  }
  async ptyAck({ tabId, generation }: PtyRef, bytes: number) {
    this.acks.push({ tabId, generation, bytes });
  }
  async ptyBusy(tabIds: string[]): Promise<BusyTab[]> {
    this.call("ptyBusy", tabIds);
    return tabIds.filter((id) => this.busy[id]).map((tabId) => ({ tabId, processes: this.busy[tabId] }));
  }
  async openUrl(url: string) {
    this.call("openUrl", url);
  }
  async aboutInfo() {
    return structuredClone(this.about);
  }
  async aboutClaude() {
    return structuredClone(this.claude);
  }
  async openDataFolder() {
    this.call("openDataFolder");
  }
  async updateCheck() {
    this.call("updateCheck");
    return structuredClone(this.update);
  }
  /** The answers to a question about closing, with the number each one names. */
  closeAnswers: [string, number][] = [];
  private closeRounds = 0;
  async closeAck(round: number) {
    this.call("closeAck");
    this.closeAnswers.push(["ack", round]);
  }
  async closeConfirm(round: number) {
    this.call("closeConfirm");
    this.closeAnswers.push(["confirm", round]);
  }
  async closeCancel(round: number) {
    this.call("closeCancel");
    this.closeAnswers.push(["cancel", round]);
  }
  async onPtyExit(handler: (exit: PtyExit) => void) {
    this.exitHandlers.push(handler);
    return () => {};
  }
  async onCloseRequested(handler: (request: CloseRequested) => void) {
    this.closeHandlers.push(handler);
    return () => {};
  }
  async settingsSave(settings: Settings) {
    this.call("settingsSave", settings);
    if (this.changedOnDisk) {
      this.settings = this.changedOnDisk;
      this.changedOnDisk = null;
      for (const handler of this.settingsHandlers) handler(structuredClone(this.settings));
      throw "settings.json was changed outside DogEar. It has been loaded again; repeat the change.";
    }
    const error = invalid(settings);
    if (error) throw error;
    this.settings = structuredClone(settings);
    return structuredClone(settings);
  }
  async onSettings(handler: (settings: Settings) => void) {
    this.settingsHandlers.push(handler);
    return () => {};
  }
  /** What `shellsFound` answers; `present` goes by the command, as a stand-in for the program. */
  found: Profile[] = [
    { id: "found-cmd", name: "Command Prompt", command: "cmd" },
    { id: "found-bash", name: "Git Bash", command: "& 'C:\\Program Files\\Git\\bin\\bash.exe' --login -i" },
  ].map((p) => ({ ...p, ownShell: true, kind: "command" as const, env: {}, color: null, icon: null, launchTemplate: null, resumeTemplate: null }));
  async shellsFound() {
    this.call("shellsFound");
    const used = this.settings.profiles.map((p) => p.command);
    return this.found.map((profile) => ({ profile: structuredClone(profile), present: used.includes(profile.command) }));
  }
  async shellsAvailable() {
    this.call("shellsAvailable");
    return ["pwsh", "powershell", "cmd"];
  }
  async hookStatus() {
    this.call("hookStatus");
    return { ...this.hook };
  }
  /** Something else edits Claude's settings file. */
  hookFileChanged(): void {
    this.hookFile += 1;
  }
  async hookPreview(action: HookAction): Promise<HookPreview> {
    this.call("hookPreview", action);
    const kind = action === "install" ? "add" : "remove";
    const same = (text: string) => ({ kind: "same" as const, text });
    return {
      action,
      settingsPath: this.hook.settingsPath,
      creates: false,
      fingerprint: String(this.hookFile),
      lines: [
        same("{"),
        same(`  "hooks": {`),
        same(`    "SessionStart": [`),
        { kind, text: HOOK_ENTRY },
        same("    ],"),
        same(`    "SessionEnd": [`),
        { kind, text: HOOK_ENTRY },
        same("    ]"),
        same("  }"),
        same("}"),
      ],
    };
  }
  async hookApply(action: HookAction, fingerprint: string): Promise<HookApplied> {
    this.call("hookApply", action, fingerprint);
    if (fingerprint !== String(this.hookFile)) throw "The file has changed since the preview.";
    this.hookFile += 1;
    this.hook = { ...this.hook, state: action === "install" ? "installed" : "missing" };
    return {
      status: { ...this.hook },
      backupPath: `${this.hook.settingsPath}.dogear-backup-20261227-120000`,
    };
  }
  async sessionsList(projectId: string) {
    this.call("sessionsList", projectId);
    const tabs = this.snapshot.projects.flatMap((p) => p.tabs);
    return (this.sessions[projectId] ?? []).map((s) => ({
      ...s,
      tabId: tabs.find((t) => t.claudeSessionId === s.id)?.id ?? null,
    }));
  }
  async sessionsDeletePlan(ids: string[]) {
    this.call("sessionsDeletePlan", ids);
    const listed = Object.values(this.sessions).flat();
    return ids.map((id) => {
      const session = listed.find((s) => s.id === id);
      return {
        id,
        title: session?.title ?? null,
        lastActivity: session?.lastActivity ?? null,
        transcript: `C:\\Users\\you\\.claude\\projects\\demo\\${id}.jsonl`,
        others: [],
        size: 2048,
        blocked: null,
        tabId: null,
        heldByTab: false,
        ...this.deletePlans[id],
      };
    });
  }
  async sessionsDelete(ids: string[]) {
    this.call("sessionsDelete", ids);
    for (const [project, list] of Object.entries(this.sessions)) {
      this.sessions[project] = list.filter((s) => !ids.includes(s.id) || s.id in this.deleteErrors);
    }
    return ids.map((id) => ({ id, error: this.deleteErrors[id] ?? null }));
  }
  async sessionReveal(id: string) {
    this.call("sessionReveal", id);
  }
  async sessionsSearch(id: number, request: SearchRequest, send: (message: SearchMessage) => void) {
    this.call("sessionsSearch", id, request);
    this.searches.push({ id, request, send });
    if (this.searchesHeld) return;
    const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
    const query = fold(request.query);
    const spans = (text: string) => {
      const start = fold(text).indexOf(query);
      return start < 0 ? [] : [{ start, end: start + query.length }];
    };
    const { projects } = this.snapshot;
    const own = projects.find((p) => p.id === request.projectId);
    const inScope = projects.filter(
      (p) =>
        request.scope === "all" ||
        p === own ||
        (request.scope === "group" && !!own?.projectGroupId && p.projectGroupId === own.projectGroupId),
    );
    for (const project of inScope) {
      for (const session of this.sessions[project.id] ?? []) {
        const text = this.said[session.id] ?? "";
        const titleSpans = spans(session.title ?? "");
        const found = spans(text);
        if (!titleSpans.length && !found.length) continue;
        send({
          kind: "found",
          id,
          result: {
            project: project.id,
            session: session.id,
            title: session.title,
            titleSpans,
            lastActivity: session.lastActivity,
            snippets: found.length ? [{ source: "claude", text, spans: found }] : [],
            matches: found.length,
          },
        });
      }
    }
    send({ kind: "done", id, unreadable: 0, unreadableFolders: 0, longLines: 0 });
  }
  async sessionsSearchCancel(id: number) {
    this.call("sessionsSearchCancel", id);
  }
  sessionOpen(projectId: string, profileId: string, sessionId: string) {
    return this.mutate("sessionOpen", [projectId, profileId, sessionId], (s) => {
      for (const project of s.projects) {
        const open = project.tabs.find((t) => t.claudeSessionId === sessionId);
        if (!open) continue;
        this.showOpen(s, open.id);
        return;
      }
      const project = this.project(projectId);
      const id = `t${++this.counter}-new`;
      const title = this.sessions[projectId]?.find((p) => p.id === sessionId)?.title ?? null;
      project.tabs.push(
        makeTab(id, { profileId, claudeSessionId: sessionId, sessionTitle: title, hadConversation: true }),
      );
      showNew(s, projectId, id);
      project.lastClaudeProfileId = profileId;
    });
  }
  /** What is stored for each tab, and what a start of a tab says it runs. */
  histories: Record<string, { text: string; savedAt: number }> = {};
  startKinds: Record<string, StartKind> = {};
  flushed = 0;
  private flushHandlers: (() => void)[] = [];
  async historyLoad(tabId: string) {
    this.call("historyLoad", tabId);
    return this.histories[tabId] ?? null;
  }
  async historySave(tabId: string, text: string) {
    this.call("historySave", tabId, text);
    this.histories[tabId] = { text, savedAt: Date.now() };
  }
  async historyClear() {
    this.call("historyClear");
    this.histories = {};
  }
  async historyFlushed() {
    this.call("historyFlushed");
    this.flushed += 1;
  }
  async onHistoryFlush(handler: () => void) {
    this.flushHandlers.push(handler);
    return () => {};
  }
  emitHistoryFlush() {
    for (const handler of this.flushHandlers) handler();
  }
  /** The window is still to take its size when shown. */
  maximized = false;
  async appReady() {
    this.call("appReady");
    return this.maximized;
  }
  async windowBadge(waiting: number, asking: boolean) {
    this.call("windowBadge", waiting, asking);
  }
  private minimisedHandlers: ((change: Minimised) => void)[] = [];
  private dragHandlers: { handler: (drag: FileDrag) => void; window?: string }[] = [];
  /** What `pathKinds` finds; a path that is not here does not exist. */
  kinds: Record<string, "dir" | "file"> = {};
  async onFileDrag(handler: (drag: FileDrag) => void, window?: string) {
    const listening = { handler, window };
    this.dragHandlers.push(listening);
    return () => {
      this.dragHandlers = this.dragHandlers.filter((h) => h !== listening);
    };
  }
  emitFileDrag(drag: FileDrag, window?: string) {
    for (const each of this.dragHandlers) if (each.window === window) each.handler(drag);
  }
  async pathKinds(paths: string[]) {
    this.calls.push(["pathKinds", paths]);
    return paths.map((path) => this.kinds[path] ?? null);
  }
  /** A network path is never looked at. */
  async pathKindsLocal(paths: string[]) {
    this.calls.push(["pathKindsLocal", paths]);
    return paths.map((path) => (path.startsWith("\\\\") ? null : (this.kinds[path] ?? null)));
  }
  /** Set to end the outward drag later, or with an error. */
  dragging: Promise<boolean> | null = null;
  async dragOut(paths: string[], window: string | null) {
    this.call("dragOut", paths, ...(window ? [window] : []));
    return this.dragging ?? false;
  }
  checked: CopyCheck = { conflicts: [], merged: [], refused: [], links: [], cancelled: false };
  copied: CopyReport | Promise<CopyReport> = { sources: [], cancelled: false };
  written = 0;
  async copyCheck(dir: string, sources: string[]) {
    this.call("copyCheck", dir, sources);
    return this.checked;
  }
  async copyInto(dir: string, sources: string[], onConflict: OnConflict, conflicts: string[]) {
    this.call("copyInto", dir, sources, onConflict, conflicts);
    return this.copied;
  }
  async copyProgress() {
    return this.written;
  }
  async copyCancel() {
    this.call("copyCancel");
  }

  async onMinimised(handler: (change: Minimised) => void) {
    this.minimisedHandlers.push(handler);
    return () => {};
  }
  emitMinimised(minimised: boolean, window: string | null = null) {
    for (const handler of this.minimisedHandlers) handler({ window, minimised });
  }
  async onTabStatus(handler: (status: TabStatus) => void) {
    this.statusHandlers.push(handler);
    return () => {};
  }
  emitStatus(status: TabStatus) {
    for (const handler of this.statusHandlers) handler(status);
  }
  async onSnapshot(handler: (snapshot: Snapshot) => void) {
    this.snapshotHandlers.push(handler);
    return () => {};
  }
  async onNotice(handler: (notice: Notice) => void) {
    this.noticeHandlers.push(handler);
    return () => {};
  }
  async onNoticeCleared(handler: (cleared: NoticeCleared) => void) {
    this.noticeClearedHandlers.push(handler);
    return () => {};
  }
  emitNoticeCleared(cleared: NoticeCleared) {
    for (const handler of this.noticeClearedHandlers) handler(cleared);
  }
  emitSnapshot(snapshot: Snapshot) {
    for (const handler of this.snapshotHandlers) handler(snapshot);
  }
  emitNotice(notice: Notice) {
    for (const handler of this.noticeHandlers) handler(notice);
  }
  emitExit(tabId: string, code: number, generation = this.pty(tabId)?.generation ?? 0) {
    for (const handler of this.exitHandlers) handler({ tabId, generation, code });
  }
  emitClose(request: Omit<CloseRequested, "round">) {
    const round = ++this.closeRounds;
    for (const handler of this.closeHandlers) handler({ round, ...request });
  }

  fileTabOpen(projectId: string, path: string, groupId: string | null, tabId: string, at?: OpenAt) {
    return this.mutate("fileTabOpen", [projectId, path, groupId, tabId, ...(at ? [at] : [])], (s) => {
      if (path.split(/[\\/]/).some((part) => /[. ]$/.test(part) && part !== "." && part !== "..")) {
        throw new Error("Windows drops a dot or a space at the end of a name.");
      }
      for (const project of s.projects) {
        const open = project.tabs.find((t) => t.file && pathKey(t.file.path) === pathKey(path));
        if (!open) continue;
        this.showOpen(s, open.id);
        return;
      }
      const project = this.project(projectId);
      requireGroup(project, groupId);
      project.tabs.splice(endOf(project, groupId), 0, makeFileTab(tabId, path, { groupId }));
      if (showNew(s, projectId, tabId, at)) s.activeProjectId = projectId;
    });
  }
  async fileTabView(tabId: string, line: number, column: number, topLine: number) {
    this.call("fileTabView", tabId, line, column, topLine);
    const { file } = this.find(tabId).tab;
    if (file) Object.assign(file, { line, column, topLine });
  }
  fileTabsRenamed(from: string, to: string) {
    return this.mutate("fileTabsRenamed", [from, to], (s) => {
      for (const tab of s.projects.flatMap((p) => p.tabs)) {
        const path = tab.file?.path;
        if (!path || (pathKey(path) !== pathKey(from) && !isInside(path, from))) continue;
        tab.file!.path = to + path.slice(from.length);
        tab.cwd = parentOf(tab.file!.path);
      }
    });
  }
}

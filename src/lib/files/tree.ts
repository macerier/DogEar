// The file tree of the active project. What was expanded is kept per project while the app runs.
import { writable, type Readable } from "svelte/store";
import type { DirEntry, FilesBackend, FilesChanged } from "./contract";
import { isInside, messageOf, nameOf, parentOf, pathKey } from "./paths";

export interface TreeRow {
  /** `new` is the place of the name being typed; `note` is why a folder could not be read. */
  kind: "dir" | "file" | "new" | "note";
  path: string;
  name: string;
  /** From 1, for the entries of the root. */
  level: number;
  /** Place among its siblings, from 1. */
  at: number;
  of: number;
  ignored: boolean;
  expanded: boolean;
  loading: boolean;
}

/** The height of a row of the tree, in CSS pixels. */
export const ROW_HEIGHT = 22;

export type TreeEdit = {
  /** What the input starts with: the old name, or the one that failed. */
  value: string;
  error: string | null;
  /** Grows with every failure, so that the input is made again. */
  attempt: number;
} & ({ kind: "new"; dir: string } | { kind: "rename"; path: string });

export type TreeDone = { kind: "new"; path: string } | { kind: "rename"; from: string; path: string };

export interface FileTreeState {
  root: string | null;
  rows: TreeRow[];
  selected: string | null;
  showIgnored: boolean;
  /** The root is being read for the first time. */
  loading: boolean;
  error: string | null;
  edit: TreeEdit | null;
  /** Grows when the selected row has to be scrolled into view. */
  revealed: number;
}

interface Load {
  again: boolean;
  done: Promise<void>;
}

interface Project {
  root: string;
  /** Key to path. */
  expanded: Map<string, string>;
  children: Map<string, DirEntry[]>;
  failed: Map<string, string>;
  loads: Map<string, Load>;
  selected: string | null;
  scrollTop: number;
}

export interface FileTreeStore extends Readable<FileTreeState> {
  /** Of the current project; the view writes it. */
  scrollTop: number;
  setRoot(root: string | null): Promise<void>;
  expand(dir: string): Promise<void>;
  collapse(dir: string): void;
  toggle(dir: string): Promise<void>;
  select(path: string | null): void;
  /** Selects the path if its folders are expanded already; nothing is opened for it. */
  follow(path: string): void;
  setShowIgnored(show: boolean): void;
  /** Reads again everything shown. */
  refresh(): Promise<void>;
  /** Expands down to the path and selects it; false when it is not in this project. */
  reveal(path: string): Promise<boolean>;
  startNew(dir: string): Promise<void>;
  startRename(path: string): void;
  /** Null gives up. Resolves to what was done, or null. */
  commit(name: string | null): Promise<TreeDone | null>;
  recycle(path: string): Promise<boolean>;
  showInExplorer(path: string): Promise<void>;
  dismissError(): void;
  /** The folders whose entries are on screen, for the watcher; none without a project. */
  shownFolders(): string[];
  /** Called when they change; a folder is not listed before what it returns has resolved. */
  onShownChanged(handler: (folders: string[]) => void | Promise<void>): void;
  /** Forgets a project that was removed. */
  dropRoot(root: string): void;
  dispose(): void;
}

export function createFileTree(files: FilesBackend): FileTreeStore {
  const projects = new Map<string, Project>();
  let current: Project | null = null;
  let showIgnored = true;
  let edit: TreeEdit | null = null;
  let operationError: string | null = null;
  let revealed = 0;
  let disposed = false;

  const state = writable<FileTreeState>(build());

  function build(): FileTreeState {
    const project = current;
    const rows: TreeRow[] = [];
    if (project) addRows(rows, project, project.root, 1);
    const rootKey = project ? pathKey(project.root) : "";
    return {
      root: project?.root ?? null,
      rows,
      selected: project?.selected ?? null,
      showIgnored,
      loading: !!project && !project.children.has(rootKey) && !project.failed.has(rootKey),
      error: operationError ?? project?.failed.get(rootKey) ?? null,
      edit,
      revealed,
    };
  }

  let watching: ((folders: string[]) => void | Promise<void>) | null = null;
  let told = "";
  let telling: Promise<void> | null = null;

  const onScreen = () => (current ? shownFolders(current) : []);

  /** Tells the watcher of another set of folders; resolves when it has taken the latest. */
  function tell(): Promise<void> | null {
    if (!watching) return null;
    const folders = onScreen();
    const listed = folders.join("\n");
    if (listed === told) return telling;
    told = listed;
    const mine = (telling = Promise.resolve(watching(folders))
      .catch((error) => console.error("Folders not watched", error))
      .then(() => {
        if (telling === mine) telling = null;
      }));
    return mine;
  }

  const publish = () => {
    void tell();
    state.set(build());
  };

  const visible = (project: Project, dir: string) =>
    (project.children.get(pathKey(dir)) ?? []).filter((entry) => showIgnored || !entry.ignored);

  function addRows(rows: TreeRow[], project: Project, dir: string, level: number): void {
    const plain = { ignored: false, expanded: false, loading: false, at: 1, of: 1 };
    if (edit?.kind === "new" && pathKey(edit.dir) === pathKey(dir)) {
      rows.push({ ...plain, kind: "new", path: `${dir}\\`, name: "", level });
    }
    const entries = visible(project, dir);
    entries.forEach((entry, i) => {
      const key = pathKey(entry.path);
      const expanded = entry.kind === "dir" && project.expanded.has(key);
      rows.push({
        kind: entry.kind,
        path: entry.path,
        name: entry.name,
        level,
        at: i + 1,
        of: entries.length,
        ignored: entry.ignored,
        expanded,
        loading: expanded && project.loads.has(key) && !project.children.has(key),
      });
      if (!expanded) return;
      const failed = project.failed.get(key);
      if (failed) rows.push({ ...plain, kind: "note", path: `${entry.path}\\?`, name: failed, level: level + 1 });
      else addRows(rows, project, entry.path, level + 1);
    });
  }

  /** One listing of a folder at a time; a request made meanwhile reads it once more. */
  function load(project: Project, dir: string): Promise<void> {
    const key = pathKey(dir);
    const running = project.loads.get(key);
    if (running) {
      running.again = true;
      return running.done;
    }
    const mine: Load = { again: false, done: Promise.resolve() };
    project.loads.set(key, mine);
    mine.done = (async () => {
      try {
        do {
          mine.again = false;
          try {
            const watched = tell();
            if (watched) await watched;
            const entries = await files.dirList(project.root, dir);
            if (current !== project || disposed) return;
            project.failed.delete(key);
            apply(project, dir, entries);
          } catch (error) {
            if (current !== project || disposed) return;
            project.children.delete(key);
            project.failed.set(key, messageOf(error));
          }
        } while (mine.again);
      } finally {
        project.loads.delete(key);
        if (current === project) publish();
      }
    })();
    return mine.done;
  }

  function apply(project: Project, dir: string, entries: DirEntry[]): void {
    const key = pathKey(dir);
    const before = project.children.get(key) ?? [];
    project.children.set(key, entries);
    const now = new Set(entries.map((entry) => pathKey(entry.path)));
    const gone = before.filter((entry) => !now.has(pathKey(entry.path)));
    for (const entry of gone) {
      const lost = project.selected;
      if (lost && (pathKey(lost) === pathKey(entry.path) || isInside(lost, entry.path))) {
        const later = before.slice(before.indexOf(entry) + 1).find((e) => now.has(pathKey(e.path)));
        const next = later ?? [...before.slice(0, before.indexOf(entry))].reverse().find((e) => now.has(pathKey(e.path)));
        project.selected = next?.path ?? (key === pathKey(project.root) ? null : dir);
      }
      forget(project, entry.path);
    }
    if (edit?.kind === "rename" && gone.some((entry) => pathKey(entry.path) === pathKey((edit as { path: string }).path))) {
      edit = null;
    }
  }

  function forget(project: Project, path: string): void {
    const key = pathKey(path);
    for (const map of [project.expanded, project.children, project.failed]) {
      for (const at of [...map.keys()]) if (at === key || at.startsWith(`${key}\\`)) map.delete(at);
    }
  }

  /** The folder is on screen: it and everything above it is expanded. */
  function isShown(project: Project, dir: string): boolean {
    for (let at = dir; pathKey(at) !== pathKey(project.root); at = parentOf(at)) {
      if (!project.expanded.has(pathKey(at))) return false;
      if (!isInside(at, project.root)) return false;
    }
    return true;
  }

  const shownFolders = (project: Project) =>
    [project.root, ...project.expanded.values()].filter((dir) => isShown(project, dir));

  function changed({ paths, rescan }: FilesChanged): void {
    const project = current;
    if (!project) return;
    const shown = new Map(shownFolders(project).map((dir) => [pathKey(dir), dir]));
    const wanted = new Set<string>(rescan ? shown.keys() : []);
    for (const path of paths) {
      wanted.add(pathKey(parentOf(path)));
      wanted.add(pathKey(path));
      // The ignore rules of everything below may have changed.
      const rules = nameOf(path).toLowerCase() === ".gitignore" || /[\\/]\.git[\\/]info[\\/]exclude$/i.test(path);
      if (!rules) continue;
      const top = /exclude$/i.test(path) ? project.root : parentOf(path);
      for (const [key, dir] of shown) if (key === pathKey(top) || isInside(dir, top)) wanted.add(key);
    }
    for (const key of wanted) {
      const dir = shown.get(key);
      if (dir !== undefined) void load(project, dir);
    }
  }

  let unlisten: (() => void) | null = null;
  void files.onFilesChanged(changed).then((off) => (disposed ? off() : (unlisten = off)));

  function find(path: string): DirEntry | undefined {
    const key = pathKey(path);
    return current?.children.get(pathKey(parentOf(path)))?.find((entry) => pathKey(entry.path) === key);
  }

  async function expand(dir: string): Promise<void> {
    const project = current;
    if (!project) return;
    project.expanded.set(pathKey(dir), dir);
    // Folders expanded below were not followed while this one was closed.
    const below = shownFolders(project).filter((path) => isInside(path, dir));
    const loading = Promise.all([dir, ...below].map((path) => load(project, path)));
    publish();
    await loading;
  }

  function collapse(dir: string): void {
    if (!current) return;
    current.expanded.delete(pathKey(dir));
    if (current.selected && isInside(current.selected, dir)) current.selected = dir;
    if (edit?.kind === "new" && (pathKey(edit.dir) === pathKey(dir) || isInside(edit.dir, dir))) edit = null;
    publish();
  }

  function select(path: string | null): void {
    if (!current) return;
    current.selected = path;
    publish();
  }

  async function reveal(path: string): Promise<boolean> {
    const project = current;
    if (!project || !isInside(path, project.root)) return false;
    const chain: string[] = [];
    for (let at = path; isInside(at, project.root); at = parentOf(at)) chain.unshift(at);
    let dir = project.root;
    let hidden = false;
    for (const [i, step] of chain.entries()) {
      if (!find(step)) await load(project, dir);
      if (current !== project) return false;
      const entry = find(step);
      if (!entry) return false;
      hidden ||= entry.ignored;
      dir = entry.path;
      if (i < chain.length - 1) {
        if (entry.kind !== "dir") return false;
        project.expanded.set(pathKey(dir), dir);
      }
    }
    if (hidden) showIgnored = true;
    project.selected = dir;
    revealed++;
    publish();
    return true;
  }

  async function commit(typed: string | null): Promise<TreeDone | null> {
    const project = current;
    const pending = edit;
    if (!project || !pending) return null;
    const name = typed?.trim() ?? "";
    const unchanged = pending.kind === "rename" ? nameOf(pending.path) : "";
    // The same name that has just failed means giving up.
    if (!name || name === unchanged || (pending.error && name === pending.value)) {
      edit = null;
      publish();
      return null;
    }
    try {
      let done: TreeDone;
      if (pending.kind === "new") {
        done = { kind: "new", path: await files.fileCreate(pending.dir, name) };
      } else {
        done = { kind: "rename", from: pending.path, path: await files.pathRename(pending.path, name) };
      }
      if (edit === pending) edit = null;
      if (done.kind === "rename") carry(project, done.from, done.path);
      const parent = pending.kind === "new" ? pending.dir : parentOf(pending.path);
      await load(project, parent);
      await reveal(done.path);
      publish();
      return done;
    } catch (error) {
      if (edit === pending) {
        edit = { ...pending, value: name, error: messageOf(error), attempt: pending.attempt + 1 };
        publish();
      }
      return null;
    }
  }

  /** What was expanded and selected under a renamed folder goes along. */
  function carry(project: Project, from: string, to: string): void {
    const moved = (path: string) =>
      pathKey(path) === pathKey(from) || isInside(path, from) ? to + path.slice(from.length) : path;
    const expanded = [...project.expanded.values()].map(moved);
    const cached = [...project.children].map(([key, entries]) => {
      const dir = moved(key);
      return [pathKey(dir), entries.map((e) => ({ ...e, path: moved(e.path) }))] as const;
    });
    project.expanded = new Map(expanded.map((path) => [pathKey(path), path]));
    project.children = new Map(cached);
    // The old name stays in the parent until it is read again.
    const siblings = project.children.get(pathKey(parentOf(from)));
    siblings?.forEach((e, i) => {
      if (pathKey(e.path) === pathKey(to)) siblings[i] = { ...e, name: nameOf(to) };
    });
    if (project.selected) project.selected = moved(project.selected);
  }

  return {
    subscribe: state.subscribe,
    get scrollTop() {
      return current?.scrollTop ?? 0;
    },
    set scrollTop(value: number) {
      if (current) current.scrollTop = value;
    },
    async setRoot(root) {
      if ((root && pathKey(root)) === (current && pathKey(current.root))) return;
      edit = null;
      operationError = null;
      if (!root) {
        current = null;
        publish();
        return;
      }
      let project = projects.get(pathKey(root));
      if (!project) {
        const fresh = { expanded: new Map(), children: new Map(), failed: new Map(), loads: new Map() };
        project = { root, ...fresh, selected: null, scrollTop: 0 };
        projects.set(pathKey(root), project);
      }
      current = project;
      const mine = project;
      const loading = Promise.all(shownFolders(mine).map((dir) => load(mine, dir)));
      publish();
      await loading;
    },
    expand,
    collapse,
    async toggle(dir) {
      if (current?.expanded.has(pathKey(dir))) collapse(dir);
      else await expand(dir);
    },
    select,
    follow(path) {
      const project = current;
      if (!project || !isInside(path, project.root) || !isShown(project, parentOf(path))) return;
      project.selected = find(path)?.path ?? path;
      revealed++;
      publish();
    },
    shownFolders: onScreen,
    onShownChanged(handler) {
      watching = handler;
      told = "";
      void tell();
    },
    dropRoot(root) {
      projects.delete(pathKey(root));
      if (!current || pathKey(current.root) !== pathKey(root)) return;
      current = null;
      edit = null;
      publish();
    },
    setShowIgnored(show) {
      showIgnored = show;
      publish();
    },
    async refresh() {
      const project = current;
      if (!project) return;
      operationError = null;
      publish();
      await Promise.all(shownFolders(project).map((dir) => load(project, dir)));
    },
    reveal,
    async startNew(dir) {
      const project = current;
      if (!project) return;
      edit = { kind: "new", dir, value: "", error: null, attempt: 0 };
      operationError = null;
      if (pathKey(dir) === pathKey(project.root)) publish();
      else await expand(dir);
    },
    startRename(path) {
      edit = { kind: "rename", path, value: nameOf(path), error: null, attempt: 0 };
      operationError = null;
      publish();
    },
    commit,
    async recycle(path) {
      const project = current;
      if (!project) return false;
      operationError = null;
      try {
        await files.pathRecycle(path);
      } catch (error) {
        operationError = messageOf(error);
        publish();
        return false;
      }
      await load(project, parentOf(path));
      return true;
    },
    async showInExplorer(path) {
      try {
        await files.pathReveal(path);
      } catch (error) {
        operationError = messageOf(error);
        publish();
      }
    },
    dismissError() {
      operationError = null;
      publish();
    },
    dispose() {
      disposed = true;
      unlisten?.();
    },
  };
}

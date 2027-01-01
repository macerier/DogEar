// The open files, by the id of their tab, and the drafts that carry unsaved text to the next run.
import { writable, type Readable } from "svelte/store";
import type { Encoding, Eol, FilesBackend, FilesChanged } from "./contract";
import { isInside, pathKey } from "./paths";
import { FileDocument, type DocumentStatus, type Problem, type SaveOutcome, type ViewState } from "./document";

/** What the interface shows of a file. */
export interface FileInfo {
  tabId: string;
  path: string;
  name: string;
  status: DocumentStatus;
  dirty: boolean;
  conflict: boolean;
  /** The version on disk is a text, so the two can be compared. */
  comparable: boolean;
  deleted: boolean;
  saving: boolean;
  readOnly: "large" | "attribute" | null;
  encoding: Encoding | null;
  eol: Eol | null;
  mixedEol: boolean;
  problem: Problem | null;
  size: number;
  /** Of a picture. */
  image: { mime: string; modified: number } | null;
  /** Grows when the text is taken from the disk. */
  revision: number;
  /** Grows with every request to show a line. */
  reveal: number;
}

export interface WorkspaceState {
  active: string | null;
  files: Record<string, FileInfo>;
}

export interface Position {
  line: number;
  column: number;
}

interface Entry {
  id: string;
  doc: FileDocument;
  view: ViewState | null;
  target: Position | null;
  reveal: number;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** Draft writes that failed in a row. */
  failures: number;
  moved: ReturnType<typeof setTimeout> | undefined;
  /** How many times the draft was asked for and not given. */
  tries: number;
  retry: ReturnType<typeof setTimeout> | undefined;
  /** A tab of the last run reads its file once it is shown. */
  wanted: boolean;
  /** Ends when the draft of a restored tab has been asked for. */
  reading: Promise<void>;
  /** Its path changed, so the stored draft has to be written again. */
  renamed: boolean;
  /** What `onViewChanged` was last told. */
  told: string;
  /** Draft calls of one tab happen in order. */
  writing: Promise<void>;
  drafted: boolean;
  shown: string;
}

/** How long after a failure a draft is asked for again; activating the tab asks too. */
const RETRIES = [100, 500, 2000];
/** A draft is sent whole: of a text longer than this, `LARGE_SLOWER` times less often. */
const LARGE_DRAFT = 1024 * 1024;
const LARGE_SLOWER = 5;
/** A failed draft write is tried again after twice as long each time, up to this many debounces. */
const BACKOFF_MOST = 16;
/** How long closing waits for the disk to say whether a file is gone. */
const LOOK_WAIT_MS = 1500;

export interface WorkspaceOptions {
  debounce?: number;
  /** For `onViewChanged`. */
  viewDebounce?: number;
  newId?: () => string;
}

export function createWorkspace(backend: FilesBackend, options: WorkspaceOptions = {}) {
  const { debounce = 1000, viewDebounce = 500, newId = () => crypto.randomUUID() } = options;
  const entries = new Map<string, Entry>();
  let current: WorkspaceState = { active: null, files: {} };
  const state = writable(current);
  let unlisten: (() => void) | null = null;

  const watchers = new Set<(paths: string[]) => void>();
  const viewers = new Set<(tabId: string, view: ViewState) => void>();
  const replacers = new Set<(tabId: string, kept: string) => void>();
  const paths = () => [...entries.values()].map((e) => e.doc.path);
  /** Tabs whose draft cannot be written. */
  const failing = new Set<string>();
  const troubled = new Set<(path: string | null) => void>();
  let disposed = false;

  function failed(entry: Entry, failure: boolean) {
    if (failing.has(entry.id) === failure) return;
    if (failure) failing.add(entry.id);
    else failing.delete(entry.id);
    const [other] = failing;
    const named = failure ? entry : entries.get(other);
    for (const handler of troubled) handler(named?.doc.path ?? null);
  }
  let listed = "";

  function set(next: WorkspaceState) {
    state.set((current = next));
    const open = paths();
    if (open.join("\n") === listed) return;
    listed = open.join("\n");
    for (const watcher of watchers) watcher(open);
  }

  function infoOf({ id, doc, reveal }: Entry): FileInfo {
    return {
      tabId: id,
      path: doc.path,
      name: doc.path.slice(Math.max(doc.path.lastIndexOf("\\"), doc.path.lastIndexOf("/")) + 1),
      status: doc.status,
      dirty: doc.dirty,
      conflict: !!doc.conflict,
      comparable: doc.conflict?.disk.kind === "text",
      deleted: doc.deleted,
      saving: doc.saving,
      readOnly: doc.readOnly,
      encoding: doc.format?.encoding ?? null,
      eol: doc.format?.eol ?? null,
      mixedEol: !!doc.format?.oddBreaks.length,
      problem: doc.problem,
      size: doc.size,
      image: doc.image,
      revision: doc.revision,
      reveal,
    };
  }

  /** Tells of a file when something shown of it changed; typing mostly changes nothing. */
  function publish(entry: Entry) {
    if (entries.get(entry.id) !== entry) return;
    const info = infoOf(entry);
    const shown = JSON.stringify(info);
    if (shown === entry.shown) return;
    entry.shown = shown;
    set({ ...current, files: { ...current.files, [entry.id]: info } });
  }

  /** False when the draft could not be written. */
  function write(entry: Entry): Promise<boolean> {
    clearTimeout(entry.timer);
    entry.timer = undefined;
    const done = entry.writing.then(async () => {
      const { doc } = entry;
      // A draft that was not read says nothing about what is stored.
      if (entries.get(entry.id) !== entry || !doc.draftKnown) return true;
      // Of a tab not shown yet, the stored draft is already the right one.
      if (doc.status === "loading" && !entry.renamed) return true;
      try {
        const draft = doc.draft();
        if (draft) {
          await backend.draftSave(entry.id, draft);
          entry.drafted = true;
        } else if (entry.drafted) {
          await backend.draftDelete(entry.id);
          entry.drafted = false;
        }
        entry.renamed = false;
        entry.failures = 0;
        failed(entry, false);
        return true;
      } catch (error) {
        console.error("Draft not written", error);
        if (disposed || entries.get(entry.id) !== entry) return false;
        clearTimeout(entry.timer);
        const delay = debounce * Math.min(2 ** entry.failures++, BACKOFF_MOST);
        entry.timer = setTimeout(() => void write(entry), delay);
        failed(entry, true);
        return false;
      }
    });
    entry.writing = done.then(() => {});
    return done;
  }

  function changed(entry: Entry) {
    publish(entry);
    if (entry.timer !== undefined || !(entry.doc.keeps || entry.drafted)) return;
    const delay = entry.doc.length > LARGE_DRAFT ? debounce * LARGE_SLOWER : debounce;
    entry.timer = setTimeout(() => void write(entry), delay);
  }

  function moved(entry: Entry) {
    clearTimeout(entry.moved);
    entry.moved = setTimeout(() => {
      const view = entry.doc.viewState();
      const told = JSON.stringify(view);
      if (!view || told === entry.told || entries.get(entry.id) !== entry) return;
      entry.told = told;
      for (const viewer of viewers) viewer(entry.id, view);
    }, viewDebounce);
  }

  function add(id: string, path: string): Entry {
    const entry: Entry = {
      id,
      doc: new FileDocument(backend, path, () => changed(entry)),
      view: null,
      target: null,
      reveal: 0,
      timer: undefined,
      failures: 0,
      moved: undefined,
      tries: 0,
      retry: undefined,
      wanted: false,
      reading: Promise.resolve(),
      renamed: false,
      writing: Promise.resolve(),
      drafted: false,
      shown: "",
      told: "",
    };
    entry.doc.onMoved = () => moved(entry);
    entries.set(id, entry);
    publish(entry);
    return entry;
  }

  const find = (path: string) =>
    [...entries.values()].find((e) => pathKey(e.doc.path) === pathKey(path))?.id ?? null;

  function drop(entry: Entry) {
    clearTimeout(entry.timer);
    clearTimeout(entry.moved);
    clearTimeout(entry.retry);
    entry.doc.dispose();
    failed(entry, false);
    entries.delete(entry.id);
    const { [entry.id]: _, ...files } = current.files;
    set({ active: current.active === entry.id ? null : current.active, files });
  }

  /** The draft goes too: the text was saved, or given up. */
  async function remove(entry: Entry): Promise<void> {
    drop(entry);
    await entry.writing;
    await backend.draftDelete(entry.id);
  }

  /** Another spelling may have turned out to be a file that has a tab already. */
  function merge(entry: Entry) {
    if (entries.get(entry.id) !== entry || entry.doc.dirty) return;
    const path = pathKey(entry.doc.path);
    // One that is being read merges itself; a tab not shown yet never reads by itself.
    const other = [...entries.values()].find(
      (e) => e !== entry && !(e.doc.status === "loading" && e.wanted) && pathKey(e.doc.path) === path,
    );
    if (!other) return;
    if (entry.target) {
      other.target = entry.target;
      other.reveal++;
      publish(other);
    }
    const shown = current.active === entry.id;
    drop(entry);
    if (shown) activate(other.id);
    for (const replacer of replacers) replacer(entry.id, other.id);
  }

  async function load(entry: Entry): Promise<void> {
    await entry.doc.load();
    retry(entry);
  }

  function retry(entry: Entry) {
    if (entry.doc.status !== "draftUnread" || entries.get(entry.id) !== entry) return;
    const delay = RETRIES[entry.tries++];
    if (delay === undefined) return;
    clearTimeout(entry.retry);
    entry.retry = setTimeout(async () => {
      if (!(await entry.doc.readDraft())) return retry(entry);
      entry.drafted = !!entry.doc.draft();
      if (entry.wanted) await load(entry);
    }, delay);
  }

  /** The file of a tab is needed: it is read the first time, and looked at again after. */
  function show(entry: Entry) {
    entry.wanted = true;
    const { status } = entry.doc;
    if (status === "loading" || status === "draftUnread") {
      void entry.reading.then(() => load(entry)).then(() => {
        entry.drafted ||= !!entry.doc.draft();
      });
    } else void entry.doc.check();
  }

  function activate(tabId: string | null) {
    if (current.active !== tabId) set({ ...current, active: tabId });
    const entry = tabId ? entries.get(tabId) : undefined;
    if (entry) show(entry);
  }

  function filesChanged({ paths, rescan }: FilesChanged) {
    const changed = paths.map(pathKey);
    for (const { doc } of entries.values()) {
      const own = pathKey(doc.path);
      if (rescan || changed.some((p) => own === p || own.startsWith(`${p}\\`))) void doc.check();
    }
  }

  /** The open files at `path` or below it. */
  const under = (path: string) =>
    [...entries.values()].filter((e) => pathKey(e.doc.path) === pathKey(path) || isInside(e.doc.path, path));

  return {
    backend,
    state: { subscribe: state.subscribe } as Readable<WorkspaceState>,

    /** Opens a file, or goes to the tab that has it already; returns the id of the tab. */
    open(path: string, at: { tabId?: string; line?: number; column?: number } = {}): string {
      let id = find(path);
      const known = id !== null;
      id ??= at.tabId ?? newId();
      const entry = entries.get(id) ?? add(id, path);
      if (at.line !== undefined) {
        entry.target = { line: at.line, column: at.column ?? 1 };
        entry.reveal++;
        publish(entry);
      }
      if (!known) {
        entry.wanted = true;
        void load(entry).then(() => merge(entry));
      }
      if (current.active !== id) set({ ...current, active: id });
      if (known) show(entry);
      return id;
    },

    /**
     * A tab of the last run. Only its draft is read now, so that it counts as dirty at once;
     * the file is read when the tab is first activated. Resolves when the draft was asked for.
     */
    restore(tabId: string, path: string, view: ViewState | null = null): Promise<void> {
      const entry = add(tabId, path);
      entry.view = view;
      entry.reading = entry.doc
        .readDraft(async () => {
          const draft = await backend.draftLoad(tabId);
          entry.drafted = !!draft;
          // Renamed before it was read.
          return draft && entry.renamed ? { ...draft, path: entry.doc.path } : draft;
        })
        .then(() => retry(entry));
      return entry.reading;
    },

    activate,

    /** A tab that comes on screen without being the active one. */
    show(tabId: string) {
      const entry = entries.get(tabId);
      if (entry) show(entry);
    },

    /** For whoever shows a tab: reads its file when that has not happened. */
    load(tabId: string) {
      const entry = entries.get(tabId);
      if (entry && entry.doc.status === "loading") show(entry);
    },

    /** Closes a tab with nothing to lose; false, and nothing happens, when it is dirty. */
    async close(tabId: string): Promise<boolean> {
      const entry = entries.get(tabId);
      if (!entry) return true;
      await entry.reading;
      if (entry.doc.dirty) return false;
      if (entries.get(tabId) === entry) await remove(entry);
      return true;
    },

    /** Saves, and closes only if that left nothing unsaved. */
    async saveAndClose(tabId: string, how?: { encoding?: Encoding }): Promise<SaveOutcome> {
      const entry = entries.get(tabId);
      if (!entry) return "unavailable";
      await entry.reading;
      // A restored tab that was never shown.
      if (entry.doc.status === "loading" && entry.doc.dirty) await load(entry);
      const outcome = entry.doc.dirty ? await entry.doc.save(how) : "clean";
      if (!entry.doc.dirty && entries.get(tabId) === entry) await remove(entry);
      return outcome;
    },

    /** The user gives the text up: tab and draft go. */
    async discard(tabId: string): Promise<void> {
      const entry = entries.get(tabId);
      if (entry) await remove(entry);
    },

    /** A restored tab that was never shown is read first. */
    async save(tabId: string, how?: { encoding?: Encoding }): Promise<SaveOutcome> {
      const entry = entries.get(tabId);
      if (!entry) return "unavailable";
      await entry.reading;
      if (entry.doc.status === "loading" && entry.doc.dirty) await load(entry);
      return entry.doc.save(how);
    },
    keepMine: (tabId: string) => entries.get(tabId)?.doc.keepMine(),
    reload: (tabId: string) => entries.get(tabId)?.doc.reload(),
    document: (tabId: string): FileDocument | undefined => entries.get(tabId)?.doc,
    find,

    /** The files to ask about before closing. */
    dirtyFiles: () =>
      [...entries.values()].filter((e) => e.doc.dirty).map((e) => ({ tabId: e.id, path: e.doc.path })),

    /**
     * Of these tabs, those of a deleted file whose text is nowhere else and was not edited. With
     * `unanswered`, a look is waited for only a while: what has not answered counts too, and is
     * noted there.
     */
    async deletedOnly(tabIds: string[], unanswered?: Set<string>): Promise<string[]> {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeUp = unanswered && new Promise<false>((done) => (timer = setTimeout(() => done(false), LOOK_WAIT_MS)));
      const found = await Promise.all(
        tabIds.map(async (id) => {
          const entry = entries.get(id);
          if (!entry) return [];
          const look = async () => {
            await entry.reading;
            // Only the disk says whether the file of a tab not shown yet is still gone.
            if (entry.doc.status === "loading" && entry.doc.keeps) await load(entry);
            return true;
          };
          const answered = await (timeUp ? Promise.race([look(), timeUp]) : look());
          if (entry.doc.dirty) return [];
          if (answered) return entry.doc.deleted ? [id] : [];
          unanswered!.add(id);
          return [id];
        }),
      );
      clearTimeout(timer);
      return found.flat();
    },

    /** Of all open files, for the watcher. */
    paths,

    /** Calls back with `paths()` each time the list changes. */
    onPathsChanged(handler: (paths: string[]) => void): () => void {
      watchers.add(handler);
      return () => void watchers.delete(handler);
    },

    filesChanged,

    async start(): Promise<void> {
      unlisten = await backend.onFilesChanged(filesChanged);
    },

    /** Writes every draft now; returns the tabs whose draft could not be written. */
    async flush(): Promise<string[]> {
      const all = [...entries.values()];
      const written = await Promise.all(all.map(write));
      return all.filter((_, i) => !written[i]).map((e) => e.id);
    },

    /** An open file, or a folder above open files, has another name now. */
    renamed(from: string, to: string) {
      for (const entry of under(from)) {
        entry.renamed = true;
        void entry.doc.rename(to + entry.doc.path.slice(from.length)).then(() => changed(entry));
        changed(entry);
      }
    },

    /** A file or folder was deleted; returns the tabs that had something of it. Their text stays. */
    removed(path: string): string[] {
      return under(path).map((entry) => {
        void entry.doc.check();
        return entry.id;
      });
    },

    /** Calls back a moment after the cursor or the scroll of an open file moved. */
    onViewChanged(handler: (tabId: string, view: ViewState) => void): () => void {
      viewers.add(handler);
      return () => void viewers.delete(handler);
    },

    /** Calls back when `open` turned out to name a file of another tab, which takes its place. */
    onReplaced(handler: (tabId: string, kept: string) => void): () => void {
      replacers.add(handler);
      return () => void replacers.delete(handler);
    },

    /** Calls back when the failing drafts change: a path of one of them, or null when none is left. */
    onDraftTrouble(handler: (path: string | null) => void): () => void {
      troubled.add(handler);
      return () => void troubled.delete(handler);
    },

    /** Where the cursor and the scroll are, to be kept with the tab. */
    viewState(tabId: string): ViewState | null {
      const entry = entries.get(tabId);
      return entry ? (entry.doc.viewState() ?? entry.view) : null;
    },

    /** The line `open` was asked to show, once. */
    takeReveal(tabId: string): Position | null {
      const entry = entries.get(tabId);
      const target = entry?.target ?? null;
      if (entry) entry.target = null;
      return target;
    },

    dispose() {
      disposed = true;
      unlisten?.();
      for (const entry of entries.values()) {
        clearTimeout(entry.timer);
        clearTimeout(entry.moved);
        clearTimeout(entry.retry);
      }
    },
  };
}

export type Workspace = ReturnType<typeof createWorkspace>;

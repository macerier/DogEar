// An in-memory `FilesBackend`, for the tests and for previewing in a browser.
import type { Unlisten } from "../contract";
import type {
  DirEntry,
  DiskStamp,
  Draft,
  FilesBackend,
  FilesChanged,
  Opened,
  OpenedDefault,
  QuickOpenList,
  QuickOpenMatch,
  ResolvedPath,
  SaveResult,
  TextFormat,
} from "../files/contract";
import { EDIT_LIMIT, OPEN_LIMIT } from "../files/contract";

export interface FakeFile {
  text: string;
  format: TextFormat;
  /** Counts writes, so that every change gives a new stamp. */
  modified: number;
  binary: boolean;
  /** The type of a picture, whose bytes are `text`. */
  image: string | null;
  /** The read-only attribute. */
  locked: boolean;
  /** Overrides the length of `text`, to try the size limits. */
  size: number | null;
}

function checkTabId(id: string): void {
  if (!/^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) throw new Error("That is not a tab id.");
}

export function makeFormat(extra: Partial<TextFormat> = {}): TextFormat {
  return { encoding: "utf-8", eol: "lf", oddBreaks: [], ...extra };
}

/** Backslashes, no trailing one, `.` and `..` folded. */
function normal(path: string): string {
  const parts: string[] = [];
  for (const part of path.replaceAll("/", "\\").split("\\")) {
    if (part === "..") parts.pop();
    else if (part !== "." && (part !== "" || parts.length < 2)) parts.push(part);
  }
  while (parts.length > 1 && parts.at(-1) === "") parts.pop();
  return parts.join("\\");
}

/** Windows paths are compared without regard to case. */
const key = (path: string) => normal(path).toLowerCase();
const parentOf = (path: string) => path.slice(0, path.lastIndexOf("\\"));
const nameOf = (path: string) => path.slice(path.lastIndexOf("\\") + 1);
const isUnder = (path: string, folder: string) => key(path).startsWith(`${key(folder)}\\`);
/** What Windows keeps as written, and the names of devices, as `is_good_name` in Rust. */
const isGoodName = (name: string) =>
  name !== "" &&
  !/[. ]$|[\u0000-\u001f<>:"/\\|?*]/.test(name) &&
  !/^(con|prn|aux|nul|conin\$|conout\$|(com|lpt)[0-9¹²³])$/i.test(name.split(".")[0].trimEnd());

/** Windows drops a dot or a space at the end of a name; Rust refuses such a path. */
function exact(path: string): void {
  if (normal(path).split("\\").some((part) => /[. ]$/.test(part))) {
    throw new Error(`Windows drops a dot or a space at the end of a name, so it would act on another file than "${path}"`);
  }
}

const byName = (a: string, b: string) => a.localeCompare(b, "en", { sensitivity: "base" });

function hashOf(text: string): string {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(16);
}

/** The offsets of `query` as a subsequence of `text`, in the name first; null when it is not one. */
function match(text: string, query: string): number[] | null {
  const low = text.toLowerCase();
  const wanted = query.toLowerCase().replaceAll("\\", "/").replaceAll(" ", "");
  const from = (start: number): number[] | null => {
    const positions: number[] = [];
    let at = start;
    for (const char of wanted) {
      at = low.indexOf(char, at);
      if (at < 0) return null;
      positions.push(at);
      at += char.length;
    }
    return positions;
  };
  return from(low.lastIndexOf("/") + 1) ?? from(0);
}

/** Stands for the bytes of the file: the text with its line breaks, and the encoding. */
function bytesOf({ text, format }: { text: string; format: TextFormat }): string {
  const odd = new Map(format.oddBreaks);
  const written = { lf: "\n", crlf: "\r\n", cr: "\r" };
  let line = 0;
  const bytes = text.replaceAll("\n", () => written[odd.get(line++) ?? format.eol]);
  // Plain ASCII is the same bytes in both.
  const same = format.encoding === "windows-1252" && !/[^\u0000-\u007f]/.test(text);
  return `${same ? "utf-8" : format.encoding}\0${bytes}`;
}

export class FakeFiles implements FilesBackend {
  calls: [string, ...unknown[]][] = [];
  /** Method names that reject until removed. */
  failing = new Set<string>();
  private failOnce = new Map<string, unknown>();
  private files = new Map<string, FakeFile & { path: string }>();
  private folders = new Map<string, string>();
  private ignoredKeys = new Set<string>();
  private handlers: ((change: FilesChanged) => void)[] = [];
  private clock = 1;
  watched: { root: string | null; files: string[]; shown: string[] } = { root: null, files: [], shown: [] };
  drafts = new Map<string, Draft>();
  /** Watched folders that are not there now. */
  private lost = new Set<string>();
  recycled: string[] = [];
  revealed: string[] = [];
  /** What `~` stands for in `pathsResolve`. */
  home = "C:\\Users\\you";
  /** The quick open list takes this many files. */
  listLimit = 100_000;
  private list: string[] | null = null;
  private listRoot = "";

  /** Files by absolute path; the folders above them exist. */
  constructor(files: Record<string, string | Partial<FakeFile>> = {}) {
    for (const [path, file] of Object.entries(files)) {
      this.put(normal(path), typeof file === "string" ? { text: file } : file);
    }
  }

  // Changes made by someone else. Each one is reported when the watch covers it.

  write(path: string, text: string, extra: Partial<FakeFile> = {}): void {
    const made = this.missingFolders(parentOf(normal(path)));
    const full = this.put(normal(path), { ...extra, text });
    this.revive();
    this.emit([...made, full]);
  }

  mkdir(path: string): void {
    this.folder(normal(path));
    this.revive();
    this.emit([normal(path)]);
  }

  remove(path: string): void {
    const gone = this.drop(path);
    if (gone) this.gone([gone], gone);
  }

  rename(from: string, to: string): void {
    const old = this.move(normal(from), normal(to));
    this.gone([old, normal(to)], old);
    this.revive();
  }

  /** A watched folder that goes takes its watch with it, after saying that it is lost. */
  private gone(paths: string[], old: string): void {
    const { root, files } = this.watched;
    const folders = [root, ...files.map((file) => parentOf(normal(file)))].filter(
      (folder): folder is string => folder !== null && (key(folder) === key(old) || isUnder(folder, old)),
    );
    this.emit(paths);
    for (const folder of folders) {
      if (this.lost.has(key(folder))) continue;
      this.lost.add(key(folder));
      for (const handler of [...this.handlers]) handler({ paths: [folder], rescan: true });
    }
  }

  /** A lost watch starts again when its folder is back; anything may have happened meanwhile. */
  private revive(): void {
    for (const lost of this.lost) {
      const folder = this.folders.get(lost);
      if (folder === undefined) continue;
      this.lost.delete(lost);
      for (const handler of [...this.handlers]) handler({ paths: [folder], rescan: true });
    }
  }

  ignore(path: string): void {
    this.ignoredKeys.add(key(path));
  }

  /** Reports what of these paths the watch sends, as the one in Rust picks it. */
  emit(paths: string[], rescan = false): void {
    const { root, files, shown } = this.watched;
    const open = new Set(files.map(key));
    const listed = new Set(shown.map(key));
    const above = new Set<string>();
    for (const each of [...open, ...listed]) {
      for (let at = parentOf(each); at; at = parentOf(at)) above.add(at);
    }
    const watched = (path: string) =>
      (root !== null && !this.lost.has(key(root)) && (key(path) === key(root) || isUnder(path, root))) ||
      files.some((file) => {
        const folder = key(parentOf(normal(file)));
        return !this.lost.has(folder) && folder === key(parentOf(normal(path)));
      });
    const seen = paths.filter((path) => {
      const at = key(path);
      return watched(path) && (open.has(at) || above.has(at) || listed.has(at) || listed.has(parentOf(at)));
    });
    if (!seen.length && !rescan) return;
    for (const handler of [...this.handlers]) handler({ paths: seen, rescan });
  }

  text(path: string): string | null {
    return this.files.get(key(path))?.text ?? null;
  }

  exists(path: string): boolean {
    return this.files.has(key(path)) || this.folders.has(key(path));
  }

  /** The next call of this method rejects. */
  fail(method: keyof FilesBackend, error: unknown = new Error(`${method} failed`)): void {
    this.failOnce.set(method, error);
  }

  private call(name: keyof FilesBackend, ...args: unknown[]): void {
    this.calls.push([name, ...args]);
    if (this.failOnce.has(name)) {
      const error = this.failOnce.get(name);
      this.failOnce.delete(name);
      throw error;
    }
    if (this.failing.has(name)) throw new Error(`${name} failed`);
  }

  /** The watcher reports after the command that made the change has answered. */
  private later(paths: string[]): void {
    setTimeout(() => this.emit(paths));
  }

  private missingFolders(path: string): string[] {
    const missing: string[] = [];
    for (let at = path; at.includes("\\") && !this.folders.has(key(at)); at = parentOf(at)) missing.unshift(at);
    return missing;
  }

  private folder(path: string): void {
    for (let at = path; at; at = parentOf(at)) {
      if (!this.folders.has(key(at))) this.folders.set(key(at), at);
      if (!at.includes("\\")) break;
    }
  }

  private put(path: string, extra: Partial<FakeFile>): string {
    const old = this.files.get(key(path));
    const full = old?.path ?? path;
    this.folder(parentOf(full));
    this.files.set(key(path), {
      format: makeFormat(),
      binary: false,
      image: null,
      locked: false,
      size: null,
      text: "",
      ...old,
      ...extra,
      modified: extra.modified ?? this.clock++,
      path: full,
    });
    return full;
  }

  private drop(path: string): string | null {
    const file = this.files.get(key(path));
    const folder = this.folders.get(key(path));
    if (file) this.files.delete(key(path));
    if (folder !== undefined) {
      for (const map of [this.files, this.folders]) {
        for (const at of [...map.keys()]) if (isUnder(at, path)) map.delete(at);
      }
      this.folders.delete(key(path));
    }
    return file?.path ?? folder ?? null;
  }

  private move(from: string, to: string): string {
    const file = this.files.get(key(from));
    const folder = this.folders.get(key(from));
    if (!file && folder === undefined) throw new Error("It is not there anymore.");
    if (file) {
      this.files.delete(key(from));
      this.folder(parentOf(to));
      this.files.set(key(to), { ...file, path: to });
      return file.path;
    }
    const inside = [...this.files.values()].filter((f) => isUnder(f.path, from));
    const folders = [...this.folders.values()].filter((f) => isUnder(f, from));
    this.drop(from);
    this.folder(to);
    for (const each of folders) this.folder(to + each.slice(folder!.length));
    for (const each of inside) {
      const path = to + each.path.slice(folder!.length);
      this.files.set(key(path), { ...each, path });
    }
    return folder!;
  }

  private stampOf(file: FakeFile): DiskStamp {
    return { modified: file.modified, size: file.size ?? file.text.length, hash: hashOf(bytesOf(file)) };
  }

  private isIgnored(path: string): boolean {
    for (let at = normal(path); at.includes("\\"); at = parentOf(at)) {
      if (nameOf(at) === ".git" || this.ignoredKeys.has(key(at))) return true;
    }
    return false;
  }

  async dirList(root: string, dir: string): Promise<DirEntry[]> {
    this.call("dirList", root, dir);
    exact(dir);
    const at = this.folders.get(key(dir));
    if (at === undefined) throw new Error("The folder is not there anymore.");
    const inside = (path: string) => path !== at && key(parentOf(path)) === key(at);
    const entry = (kind: DirEntry["kind"]) => (path: string): DirEntry => ({
      name: nameOf(path),
      path,
      kind,
      ignored: this.isIgnored(path),
    });
    const sorted = (entries: DirEntry[]) => entries.sort((a, b) => byName(a.name, b.name));
    return [
      ...sorted([...this.folders.values()].filter(inside).map(entry("dir"))),
      ...sorted([...this.files.values()].map((f) => f.path).filter(inside).map(entry("file"))),
    ];
  }

  async fileOpen(path: string): Promise<Opened> {
    this.call("fileOpen", path);
    exact(path);
    const file = this.files.get(key(path));
    if (!file) return { kind: "missing", path: normal(path) };
    const size = this.stampOf(file).size;
    if (size > OPEN_LIMIT) return { kind: "tooLarge", path: file.path, size };
    if (file.image) {
      return { kind: "image", path: file.path, size, modified: file.modified, mime: file.image };
    }
    if (file.binary) return { kind: "binary", path: file.path, size };
    return {
      kind: "text",
      path: file.path,
      text: file.text,
      format: structuredClone(file.format),
      stamp: this.stampOf(file),
      readOnly: size > EDIT_LIMIT ? "large" : file.locked ? "attribute" : null,
    };
  }

  async imageRead(path: string): Promise<ArrayBuffer> {
    this.call("imageRead", path);
    exact(path);
    const file = this.files.get(key(path));
    if (!file?.image) throw new Error("not a picture DogEar can show");
    return new TextEncoder().encode(file.text).buffer as ArrayBuffer;
  }

  async fileStamp(path: string): Promise<(DiskStamp & { readOnly: boolean }) | null> {
    this.call("fileStamp", path);
    exact(path);
    const file = this.files.get(key(path));
    return file ? { ...this.stampOf(file), readOnly: !!file.locked } : null;
  }

  async fileSave(path: string, text: string, format: TextFormat, expected: DiskStamp | null): Promise<SaveResult> {
    this.call("fileSave", path, text, format, expected);
    exact(path);
    const file = this.files.get(key(path));
    const same = expected ? file && this.stampOf(file).hash === expected.hash : !file;
    if (!same) return { kind: "changed" };
    if (file?.locked) throw new Error("The file is read-only.");
    const limit = format.encoding === "windows-1252" ? /[^\u0000-\u00ff€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]/u : null;
    const character = limit?.exec(text)?.[0];
    if (character) return { kind: "unencodable", character };
    const full = this.put(normal(path), { text, format: structuredClone(format), size: null });
    this.later([full]);
    return { kind: "saved", stamp: this.stampOf(this.files.get(key(full))!) };
  }

  async fileCreate(dir: string, name: string): Promise<string> {
    this.call("fileCreate", dir, name);
    exact(dir);
    if (!name.split(/[\\/]/).every(isGoodName)) {
      throw new Error("That is not a valid file name.");
    }
    const path = normal(`${dir}\\${name}`);
    if (this.exists(path)) throw new Error(`${nameOf(path)} already exists.`);
    this.put(path, { text: "" });
    this.later([path]);
    return path;
  }

  async pathRename(path: string, name: string): Promise<string> {
    this.call("pathRename", path, name);
    exact(path);
    if (!isGoodName(name)) throw new Error("That is not a valid file name.");
    const from = normal(path);
    const to = `${parentOf(from)}\\${name}`;
    if (key(to) !== key(from) && this.exists(to)) throw new Error(`${name} already exists.`);
    const old = this.move(from, to);
    this.later([old, to]);
    return to;
  }

  async pathRecycle(path: string): Promise<void> {
    this.call("pathRecycle", path);
    exact(path);
    // Rust knows the folders of all projects; here only the watched one is known.
    if (this.watched.root !== null && key(path) === key(this.watched.root)) {
      throw new Error("A project folder cannot be deleted.");
    }
    const gone = this.drop(path);
    if (!gone) throw new Error("It is not there anymore.");
    this.recycled.push(gone);
    this.later([gone]);
  }

  async pathReveal(path: string): Promise<void> {
    this.call("pathReveal", path);
    this.revealed.push(path);
  }

  /** What would have been started. */
  readonly openedDefault: string[] = [];
  /** Extensions no program is set for. */
  readonly noApp = new Set<string>();

  async pathOpenDefault(path: string, run: boolean): Promise<OpenedDefault> {
    this.call("pathOpenDefault", path, run);
    exact(path);
    if (!this.exists(path)) return { kind: "missing" };
    if (!run && /\.(exe|com|bat|cmd|ps1|msi|lnk|js)$/i.test(path)) return { kind: "runs", path };
    if (this.noApp.has(path.slice(path.lastIndexOf(".") + 1).toLowerCase())) return { kind: "noApp" };
    this.openedDefault.push(path);
    return { kind: "opened" };
  }

  async filesWatch(root: string | null, files: string[], shown: string[]): Promise<void> {
    this.call("filesWatch", root, files, shown);
    this.watched = { root, files: [...files], shown: [...shown] };
    this.lost.clear();
    for (const file of files) {
      const folder = parentOf(normal(file));
      if (!this.folders.has(key(folder))) this.lost.add(key(folder));
    }
    if (root !== null && !this.folders.has(key(root))) {
      this.lost.add(key(root));
      throw new Error("The folder is not there anymore.");
    }
  }

  async onFilesChanged(handler: (change: FilesChanged) => void): Promise<Unlisten> {
    this.handlers.push(handler);
    return () => void (this.handlers = this.handlers.filter((h) => h !== handler));
  }

  async quickOpenStart(root: string): Promise<QuickOpenList> {
    this.call("quickOpenStart", root);
    if (!this.folders.has(key(root))) throw new Error("The folder is not there anymore.");
    const all = [...this.files.values()]
      .filter((file) => isUnder(file.path, root) && !this.isIgnored(file.path))
      .map((file) => file.path)
      .sort((a, b) => byName(nameOf(a), nameOf(b)));
    this.listRoot = normal(root);
    this.list = all.slice(0, this.listLimit);
    return { count: this.list.length, truncated: all.length > this.listLimit };
  }

  async quickOpenQuery(query: string, limit: number): Promise<QuickOpenMatch[]> {
    this.call("quickOpenQuery", query, limit);
    if (!this.list) throw new Error("The list is not open.");
    const found: (QuickOpenMatch & { score: number })[] = [];
    for (const path of this.list) {
      const relative = path.slice(this.listRoot.length + 1).replaceAll("\\", "/");
      const words = query.split(/\s+/).filter(Boolean).map((word) => match(relative, word));
      if (words.includes(null)) continue;
      const positions = [...new Set(words.flat() as number[])].sort((a, b) => a - b);
      // In the name before in the folders, then the closest together, then the shortest.
      const inName = !positions.length || positions[0] > relative.lastIndexOf("/");
      const spread = positions.length ? positions.at(-1)! - positions[0] : 0;
      const score = query ? (inName ? 0 : 100_000) + spread * 100 + relative.length : 0;
      found.push({ path, relative, positions, score });
    }
    found.sort((a, b) => a.score - b.score);
    return found.slice(0, limit).map(({ score, ...rest }) => rest);
  }

  async quickOpenEnd(): Promise<void> {
    this.call("quickOpenEnd");
    this.list = null;
  }

  async pathsResolve(cwd: string, candidates: string[]): Promise<(ResolvedPath | null)[]> {
    this.call("pathsResolve", cwd, candidates);
    return candidates.map((candidate) => {
      const relative = !/^([a-z]:|[\\/]|~($|[\\/]))/i.test(candidate);
      if (/^[\\/]{2}/.test(candidate) || (relative && /^[\\/]{2}/.test(cwd))) return null;
      const posix = /^\/([a-z])(\/.*)?$/i.exec(candidate);
      const full = posix
        ? `${posix[1].toUpperCase()}:${posix[2] ?? "\\"}`
        : /^~(?=$|[\\/])/.test(candidate)
          ? this.home + candidate.slice(1)
          : /^[a-z]:/i.test(candidate)
            ? candidate
            : `${cwd}\\${candidate}`;
      const parts = normal(full).split("\\").slice(1);
      if (!parts.every(isGoodName)) return null;
      const file = this.files.get(key(full));
      if (file) return { path: file.path, kind: "file" };
      const folder = this.folders.get(key(full));
      return folder === undefined ? null : { path: folder, kind: "dir" };
    });
  }

  async draftLoad(tabId: string): Promise<Draft | null> {
    this.call("draftLoad", tabId);
    checkTabId(tabId);
    return structuredClone(this.drafts.get(tabId) ?? null);
  }

  async draftSave(tabId: string, draft: Draft): Promise<void> {
    this.call("draftSave", tabId, draft);
    checkTabId(tabId);
    this.drafts.set(tabId, structuredClone(draft));
  }

  async draftDelete(tabId: string): Promise<void> {
    this.call("draftDelete", tabId);
    checkTabId(tabId);
    this.drafts.delete(tabId);
  }
}

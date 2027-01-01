// What the interface needs from the file system. The Rust side is the crate `dogear-files`.
import type { Unlisten } from "../contract";

export type Encoding = "utf-8" | "utf-8-bom" | "utf-16le" | "utf-16be" | "windows-1252";
export type Eol = "lf" | "crlf" | "cr";

/** What a file was like when read. The hash tells a real change from a touched file. */
export interface DiskStamp {
  modified: number;
  size: number;
  hash: string;
}

/** How to write a text back as it was. */
export interface TextFormat {
  encoding: Encoding;
  /** The most frequent line ending; the one Windows uses for a file without any. */
  eol: Eol;
  /** Line breaks that differ from `eol`: the 0-based line each one ends, in order. */
  oddBreaks: [line: number, eol: Eol][];
}

export interface OpenedText {
  kind: "text";
  /** Absolute, as written on disk. */
  path: string;
  /** Lines are separated by `\n`. */
  text: string;
  format: TextFormat;
  stamp: DiskStamp;
  /** `large` files open without highlighting; `attribute` is the read-only flag of the file. */
  readOnly: "large" | "attribute" | null;
}

export type Opened =
  | OpenedText
  | { kind: "binary"; path: string; size: number }
  /** A picture by its content; `imageRead` gives its bytes. */
  | { kind: "image"; path: string; size: number; modified: number; mime: string }
  | { kind: "tooLarge"; path: string; size: number }
  | { kind: "missing"; path: string };

export type SaveResult =
  | { kind: "saved"; stamp: DiskStamp }
  /** The file is no longer the one that was read (or is gone); nothing was written. */
  | { kind: "changed" }
  /** The encoding of the file lacks this character; nothing was written. */
  | { kind: "unencodable"; character: string };

/**
 * `runs`: Windows would run the file and that was not agreed to; nothing was started. `path` is the
 * one that would be opened, spelled as on disk.
 */
export type OpenedDefault = { kind: "opened" | "missing" | "noApp" } | { kind: "runs"; path: string };

export interface DirEntry {
  name: string;
  path: string;
  kind: "dir" | "file";
  /** By a `.gitignore`, or the `.git` folder itself. */
  ignored: boolean;
}

export interface FilesChanged {
  /** Files and folders that were created, changed, renamed or removed; absolute. */
  paths: string[];
  /** Changes were lost: everything shown has to be read again. */
  rescan: boolean;
}

export interface QuickOpenList {
  count: number;
  /** The project has more files than the list takes. */
  truncated: boolean;
}

export interface QuickOpenMatch {
  path: string;
  /** To the project folder, with `/`. */
  relative: string;
  /** UTF-16 offsets in `relative` of the characters that matched. */
  positions: number[];
}

export interface ResolvedPath {
  path: string;
  kind: "dir" | "file";
}

/** Text not saved yet, kept between runs of the application. */
export interface Draft {
  path: string;
  text: string;
  format: TextFormat;
  /** Of the file the edits were made on; null when it was gone. */
  base: DiskStamp | null;
}

export interface FilesBackend {
  /** Folders first, then by name. Of one folder, not of what is under it. */
  dirList(root: string, dir: string): Promise<DirEntry[]>;
  fileOpen(path: string): Promise<Opened>;
  /** The bytes of one picture; fails for anything else. */
  imageRead(path: string): Promise<ArrayBuffer>;
  /** Null when there is no such file. `readOnly` is the flag, which changes no stamp. */
  fileStamp(path: string): Promise<(DiskStamp & { readOnly?: boolean }) | null>;
  /** `expected` is the file the edits were made on; null: there must be none, else `changed`. */
  fileSave(path: string, text: string, format: TextFormat, expected: DiskStamp | null): Promise<SaveResult>;
  /** `name` may hold folders (`a/b.txt`), which are made. Fails when it exists. Returns the path. */
  fileCreate(dir: string, name: string): Promise<string>;
  pathRename(path: string, name: string): Promise<string>;
  /** To the Recycle Bin. */
  pathRecycle(path: string): Promise<void>;
  pathReveal(path: string): Promise<void>;
  /** With the program Windows has for it, as a double click does. A file, never a folder. */
  pathOpenDefault(path: string, run: boolean): Promise<OpenedDefault>;
  /**
   * Replaces what was watched. Changes are told of `files` (all the open ones, inside `root` or not)
   * and of what is directly in the folders `shown`; the rest of `root` stays silent.
   */
  filesWatch(root: string | null, files: string[], shown: string[]): Promise<void>;
  onFilesChanged(handler: (change: FilesChanged) => void): Promise<Unlisten>;
  /** Lists the files that are not ignored; the list lives until `quickOpenEnd`. */
  quickOpenStart(root: string): Promise<QuickOpenList>;
  /** Best first. An empty query gives the first files by name. */
  quickOpenQuery(query: string, limit: number): Promise<QuickOpenMatch[]>;
  quickOpenEnd(): Promise<void>;
  /** For each candidate, what exists there. Network and device paths are never looked at. */
  pathsResolve(cwd: string, candidates: string[]): Promise<(ResolvedPath | null)[]>;
  draftLoad(tabId: string): Promise<Draft | null>;
  draftSave(tabId: string, draft: Draft): Promise<void>;
  draftDelete(tabId: string): Promise<void>;
}

/** Up to here a file can be edited; above it opens read-only. Same as in `dogear-files`. */
export const EDIT_LIMIT = 5 * 1024 * 1024;
/** Above this a file is not opened at all. */
export const OPEN_LIMIT = 50 * 1024 * 1024;

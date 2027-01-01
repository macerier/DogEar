// One open file: what is on disk, what is in the editor, and how the two are kept apart. No
// CodeMirror here: the text lives in a buffer, a plain string until an editor takes it over.
// A draft and the disk version it clashes with are both kept until the user says otherwise.
import type { DiskStamp, Draft, Encoding, FilesBackend, Opened, OpenedText, TextFormat } from "./contract";
import { changesBetween, type TextChange } from "./diff";

export type { TextChange };

/** A text that can be compared without being turned into a string. */
export interface Content {
  readonly length: number;
  toString(): string;
  eq(other: Content): boolean;
}

export interface ViewState {
  /** Of the cursor, from 1. */
  line: number;
  column: number;
  /** The first line on screen. */
  topLine: number;
}

export interface Buffer {
  content(): Content;
  /** Of the same kind as `content()`, so that comparing the two is cheap. */
  contentOf(text: string): Content;
  oddBreaks(): TextFormat["oddBreaks"];
  /** A change that came from the disk, with the odd line breaks of the result. */
  apply(changes: TextChange[], oddBreaks: TextFormat["oddBreaks"]): void;
  viewState?(): ViewState;
  setReadOnly?(readOnly: boolean): void;
  setPath?(path: string): void;
  /** Set by the document: the cursor or the scroll moved. */
  onMoved?: () => void;
}

const contentOf = (text: string): Content => ({
  length: text.length,
  toString: () => text,
  eq: (other) => other.length === text.length && other.toString() === text,
});

function stringBuffer(text: string, odd: TextFormat["oddBreaks"]): Buffer {
  let content = contentOf(text);
  return {
    content: () => content,
    contentOf,
    oddBreaks: () => odd,
    apply(changes, oddBreaks) {
      content = contentOf(
        [...changes].reverse().reduce((t, c) => t.slice(0, c.from) + c.insert + t.slice(c.to), content.toString()),
      );
      odd = oddBreaks;
    },
  };
}

/** The odd breaks of `base`, where its lines are in `mine`; those of lines edited away are gone. */
function carryBreaks(base: string, mine: string, odd: TextFormat["oddBreaks"]): TextFormat["oddBreaks"] {
  if (!odd.length) return [];
  const changes = changesBetween(base, mine);
  const carried: TextFormat["oddBreaks"] = [];
  let at = -1;
  let line = -1;
  let change = 0;
  let shift = 0;
  let counted = 0;
  let lines = 0;
  for (const [wanted, eol] of odd) {
    while (line < wanted) {
      at = base.indexOf("\n", at + 1);
      if (at < 0) return carried;
      line++;
    }
    while (change < changes.length && changes[change].to <= at) {
      const c = changes[change++];
      shift += c.insert.length - (c.to - c.from);
    }
    if (change < changes.length && changes[change].from <= at) continue;
    for (let next = mine.indexOf("\n", counted); next >= 0 && next < at + shift; next = mine.indexOf("\n", counted)) {
      counted = next + 1;
      lines++;
    }
    carried.push([lines, eol]);
  }
  return carried;
}

/** `draftUnread` is a tab whose draft could not be read: nothing is done until it can. */
export type DocumentStatus =
  | "loading" | "text" | "image" | "binary" | "tooLarge" | "missing" | "error" | "draftUnread";
export type Problem =
  | { kind: "unencodable"; character: string }
  | { kind: "error"; message: string }
  /** A save was asked of a file that cannot be written any more. */
  | { kind: "readOnly" };
export type SaveOutcome =
  | "saved" | "clean" | "changed" | "conflict" | "unencodable" | "failed" | "readOnly" | "unavailable";

export interface Conflict {
  /** What is on disk now. */
  disk: Exclude<Opened, { kind: "missing" }>;
  stamp: DiskStamp | null;
}

/** How long a picture may look broken or gone while a program writes it again. */
export const IMAGE_SETTLE_MS = 1500;

/** How a picture is looked at. Kept while DogEar runs, not saved. */
export interface PictureLook {
  /** Screen pixels of the page for one of the picture; null: fitted. */
  zoom: number | null;
  x: number;
  y: number;
}

export type DraftSource = () => Promise<Draft | null>;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The base in the draft of a file that was deleted and never edited: kept, but not unsaved. */
const UNEDITED: DiskStamp = { modified: 0, size: 0, hash: "" };
const unedited = (draft: Draft) => draft.base?.hash === UNEDITED.hash;

export class FileDocument {
  status: DocumentStatus = "loading";
  path: string;
  /** Of a picture, a binary file or one too large to open. */
  size = 0;
  /** Of a picture: its type and when it was written. */
  image: { mime: string; modified: number } | null = null;
  /** Grows when the text is taken from the disk. */
  revision = 0;
  readonly pictureLook: PictureLook = { zoom: null, x: 0, y: 0 };
  /** An SVG is shown as a picture, not as its text. */
  preview = false;
  /** Since when a picture has looked like something else. */
  private doubted: number | null = null;
  private lookAgain: ReturnType<typeof setTimeout> | undefined;
  format: TextFormat | null = null;
  readOnly: OpenedText["readOnly"] = null;
  conflict: Conflict | null = null;
  deleted = false;
  saving = false;
  problem: Problem | null = null;
  buffer: Buffer | null = null;
  /** The cursor or the scroll of the editor moved. */
  onMoved: () => void = () => {};

  /** Of the file the edits were made on. */
  private stamp: DiskStamp | null = null;
  /** The text of the file `stamp` belongs to; null when it is not known, so nothing counts as saved. */
  private saved: Content | null = contentOf("");
  /** `saved` is not known yet: it is read when the disk still holds the base of the draft. */
  private readBase = false;
  /** The text of a draft is shown, and the file it was made on could not be read yet. */
  private unread = false;
  /** Where the draft comes from, until it has been read. */
  private source: DraftSource | null = null;
  /** A draft that was read and waits for the file to be opened. */
  private pending: Draft | null = null;
  private differs = false;
  private queue: Promise<unknown> = Promise.resolve();
  private checking: Promise<void> | null = null;

  constructor(
    private backend: FilesBackend,
    path: string,
    private onChange: () => void = () => {},
  ) {
    this.path = path;
  }

  /** Its tab is gone: nothing is to be looked at any more. */
  dispose() {
    clearTimeout(this.lookAgain);
  }

  /** Holds something that is not on disk, or may: an unread draft counts. */
  get dirty(): boolean {
    if (this.pending) return !unedited(this.pending);
    if (this.status === "draftUnread") return true;
    return this.status === "text" && this.differs;
  }

  /** There is text a draft should keep: unsaved, or of a file that is gone. */
  get keeps(): boolean {
    if (this.pending || this.status === "draftUnread") return true;
    return this.status === "text" && (this.differs || this.deleted);
  }

  get length(): number {
    return this.buffer?.content().length ?? 0;
  }

  /** What `draft()` answers can be written over the stored draft. */
  get draftKnown(): boolean {
    return !!this.pending || !["loading", "error", "draftUnread"].includes(this.status);
  }

  text(): string {
    return this.buffer?.content().toString() ?? "";
  }

  viewState(): ViewState | null {
    return this.buffer?.viewState?.() ?? null;
  }

  /** An editor takes over the text. */
  attach(buffer: Buffer) {
    if (this.saved) this.saved = buffer.contentOf(this.saved.toString());
    this.buffer = buffer;
    buffer.onMoved = () => this.onMoved();
    this.refresh();
  }

  /** The text of the buffer was changed by the user. */
  edited() {
    this.refresh();
  }

  /** Reads the draft and holds it, leaving the file alone until `load`. False when it cannot be read. */
  readDraft(source?: DraftSource): Promise<boolean> {
    if (source) this.source = source;
    return this.serial(async () => {
      const read = await this.takeDraft();
      this.refresh();
      return read;
    });
  }

  load(draft: Draft | DraftSource | null = null): Promise<void> {
    if (typeof draft === "function") this.source = draft;
    else if (draft) this.pending = draft;
    return this.serial(async () => {
      if (this.status !== "loading" && this.status !== "draftUnread") return;
      if (!(await this.takeDraft())) return this.refresh();
      const held = this.pending;
      try {
        if (held) {
          this.hold(held);
          await this.look();
        } else this.adopt(await this.backend.fileOpen(this.path));
      } catch (error) {
        if (!held) this.status = "error";
        this.problem = { kind: "error", message: message(error) };
      }
      this.refresh();
    });
  }

  /** The path the file has now; text, history and dirty state stay. */
  rename(path: string): Promise<void> {
    const apply = () => {
      this.path = path;
      if (this.pending) this.pending = { ...this.pending, path };
      if (this.conflict) this.conflict = { ...this.conflict, disk: { ...this.conflict.disk, path } };
      this.buffer?.setPath?.(path);
    };
    apply();
    this.onChange();
    return this.serial(async () => {
      // A read that was under way may have answered for the old name.
      apply();
      await this.checkNow().catch(() => {});
      this.refresh();
    });
  }

  /** Looks at the disk again; several calls in a row look once. */
  check(): Promise<void> {
    return (this.checking ??= this.serial(async () => {
      this.checking = null;
      // What cannot be read now is looked at again with the next change.
      await this.checkNow().catch(() => {});
      this.refresh();
    }));
  }

  save({ encoding }: { encoding?: Encoding } = {}): Promise<SaveOutcome> {
    return this.serial(async (): Promise<SaveOutcome> => {
      if (this.status !== "text" || !this.buffer) return "unavailable";
      try {
        if (this.unread) await this.look();
        // It may have come back without the watcher having said so yet.
        else if (this.deleted && (await this.backend.fileStamp(this.path))) await this.checkNow();
        // Once more when only the way the file is written had changed.
        for (let attempt = 1; ; attempt++) {
          if (this.readOnly) {
            this.problem = { kind: "readOnly" };
            return "readOnly";
          }
          if (this.conflict) return "conflict";
          if (!this.differs && !this.deleted && !encoding) return "clean";
          const content = this.buffer.content();
          const format: TextFormat = {
            ...this.format!,
            encoding: encoding ?? this.format!.encoding,
            oddBreaks: this.buffer.oddBreaks(),
          };
          this.saving = true;
          this.onChange();
          const deleted = this.deleted;
          const result = await this.backend.fileSave(
            this.path,
            content.toString(),
            format,
            deleted ? null : this.stamp,
          );
          if (result.kind === "saved") {
            this.saved = content;
            this.readBase = false;
            this.stamp = result.stamp;
            this.format = format;
            this.deleted = false;
            this.problem = null;
            return "saved";
          }
          if (result.kind === "unencodable") {
            this.problem = { kind: "unencodable", character: result.character };
            return "unencodable";
          }
          if (deleted) {
            // It came back: what it holds now is compared with the editor's text, not taken.
            this.saved = null;
            this.stamp = null;
            this.readBase = false;
          }
          await this.checkNow();
          if (attempt > 1 || this.conflict || this.deleted !== deleted || this.status !== "text") return "changed";
        }
      } catch (error) {
        this.problem = { kind: "error", message: message(error) };
        // It may have been made read-only, which no stamp shows.
        await this.readFlag();
        return "failed";
      } finally {
        this.saving = false;
        this.refresh();
      }
    });
  }

  /** The conflict ends with the text of the editor; the next save writes over the disk. */
  keepMine() {
    if (!this.conflict || !this.buffer) return;
    const { disk, stamp } = this.conflict;
    this.stamp = stamp;
    const same =
      disk.kind === "text" &&
      disk.format.encoding === this.format!.encoding &&
      disk.format.eol === this.format!.eol &&
      String(disk.format.oddBreaks) === String(this.buffer.oddBreaks());
    this.saved = same ? this.buffer.contentOf(disk.text) : null;
    this.readBase = false;
    this.conflict = null;
    this.refresh();
  }

  /** The text of the disk replaces that of the editor, where it can be undone. */
  reload(): Promise<void> {
    return this.serial(async () => {
      try {
        const opened = await this.backend.fileOpen(this.path);
        this.unread = false;
        if (opened.kind === "missing") {
          this.conflict = null;
          this.problem = null;
          this.deleted = true;
        } else if (opened.kind === "text" && this.buffer) this.take(opened);
        else this.adopt(opened);
      } catch (error) {
        this.problem = { kind: "error", message: message(error) };
      }
      this.refresh();
    });
  }

  /** What has to be kept for the next run; null when the disk has it all, or `draftKnown` is false. */
  draft(): Draft | null {
    if (this.pending) return this.pending;
    if (this.status !== "text" || !this.keeps || !this.buffer) return null;
    return {
      path: this.path,
      text: this.text(),
      format: { ...this.format!, oddBreaks: this.buffer.oddBreaks() },
      base: !this.deleted ? this.stamp : this.differs ? null : UNEDITED,
    };
  }

  private serial<T>(task: () => Promise<T>): Promise<T> {
    const done = this.queue.then(task);
    this.queue = done.catch(() => {});
    return done;
  }

  private refresh() {
    this.differs = !!this.buffer && !(this.saved && this.buffer.content().eq(this.saved));
    if (!this.readOnly && this.problem?.kind === "readOnly") this.problem = null;
    this.buffer?.setReadOnly?.(!!this.readOnly);
    this.onChange();
  }

  private async takeDraft(): Promise<boolean> {
    if (!this.source) return true;
    try {
      this.pending = await this.source();
      this.source = null;
      this.status = "loading";
      this.problem = null;
      return true;
    } catch (error) {
      this.status = "draftUnread";
      this.problem = { kind: "error", message: `The unsaved text could not be read: ${message(error)}` };
      return false;
    }
  }

  /** The text of a draft goes into the buffer; the disk is looked at next. */
  private hold(draft: Draft) {
    this.pending = null;
    this.status = "text";
    this.image = null;
    this.format = draft.format;
    this.buffer = stringBuffer(draft.text, draft.format.oddBreaks);
    this.stamp = draft.base;
    this.saved = null;
    this.readBase = true;
    this.unread = true;
    this.deleted = false;
    if (!unedited(draft)) return;
    this.stamp = null;
    this.saved = this.buffer.content();
    this.readBase = false;
    this.deleted = true;
  }

  /** The file as read, with nothing of ours to keep. */
  private adopt(opened: Opened) {
    this.path = opened.path;
    this.conflict = null;
    this.deleted = false;
    this.problem = null;
    this.readBase = false;
    this.unread = false;
    this.status = opened.kind;
    this.doubted = null;
    this.image = opened.kind === "image" ? { mime: opened.mime, modified: opened.modified } : null;
    if (opened.kind === "text") {
      this.revision++;
      this.buffer = stringBuffer(opened.text, opened.format.oddBreaks);
      this.saved = this.buffer.content();
      this.format = opened.format;
      this.stamp = opened.stamp;
      this.readOnly = opened.readOnly;
      return;
    }
    this.buffer = null;
    this.stamp = null;
    this.readOnly = null;
    this.size = opened.kind === "missing" ? 0 : opened.size;
  }

  /** The buffer takes the text of the disk, changing only what differs. */
  private take(disk: OpenedText) {
    const buffer = this.buffer!;
    buffer.apply(changesBetween(buffer.content().toString(), disk.text), disk.format.oddBreaks);
    this.revision++;
    this.saved = buffer.content();
    this.readBase = false;
    this.unread = false;
    this.format = disk.format;
    this.stamp = disk.stamp;
    this.readOnly = disk.readOnly;
    this.conflict = null;
    this.deleted = false;
    this.problem = null;
  }

  /** The read-only flag changes without the content. */
  private async readFlag() {
    try {
      const opened = await this.backend.fileOpen(this.path);
      if (opened.kind === "text") this.readOnly = opened.readOnly;
    } catch {
      // Told of with the next change.
    }
  }

  private async checkNow() {
    if (this.status === "loading" || this.status === "draftUnread") return;
    if (this.status !== "text") {
      const opened = await this.backend.fileOpen(this.path);
      if (this.status === "image" && this.passing(opened)) return;
      this.adopt(opened);
      return;
    }
    if (this.unread) return this.look();
    const found = await this.backend.fileStamp(this.path);
    if (!found) {
      this.deleted = true;
      return;
    }
    const { readOnly, ...stamp } = found;
    const known = this.conflict ? this.conflict.stamp : this.readBase ? null : this.stamp;
    if (stamp.hash === known?.hash) {
      // Only touched, or back to what it was.
      if (this.conflict) this.conflict.stamp = stamp;
      else this.stamp = stamp;
      this.deleted = false;
      // A large file stays read-only whatever the flag says.
      if (readOnly !== undefined && this.readOnly !== "large") this.readOnly = readOnly ? "attribute" : null;
      return;
    }
    this.see(await this.backend.fileOpen(this.path), stamp);
  }

  /**
   * A picture that is being written again can be gone, empty or half there for a moment. It is
   * kept, and looked at once more, so that no other screen comes in between.
   */
  private passing(opened: Opened): boolean {
    const partial =
      opened.kind === "missing" || opened.kind === "binary" || (opened.kind === "text" && opened.stamp.size === 0);
    if (!partial) {
      this.doubted = null;
      return false;
    }
    if (this.doubted === null) {
      this.doubted = Date.now();
      // A little later, so that the time is over when it looks.
      this.lookAgain = setTimeout(() => void this.check(), IMAGE_SETTLE_MS + 50);
    }
    return Date.now() - this.doubted < IMAGE_SETTLE_MS;
  }

  /** The first look at the file under the text of a draft. */
  private async look() {
    const opened = await this.backend.fileOpen(this.path);
    let stamp: DiskStamp | null = null;
    if (opened.kind === "text") stamp = opened.stamp;
    else if (opened.kind !== "missing") stamp = await this.backend.fileStamp(this.path);
    this.path = opened.path;
    this.unread = false;
    this.problem = null;
    this.see(opened, stamp);
  }

  /** The disk holds something that may be new. A conflict is only brought up to date. */
  private see(opened: Opened, stamp: DiskStamp | null) {
    if (opened.kind === "missing") {
      this.deleted = true;
      return;
    }
    this.deleted = false;
    if (opened.kind === "text") this.readOnly = opened.readOnly;
    if (this.conflict) {
      this.conflict = { disk: opened, stamp };
      return;
    }
    const differs = !(this.saved && this.buffer!.content().eq(this.saved));
    if (opened.kind !== "text") {
      if (differs) this.conflict = { disk: opened, stamp };
      else this.adopt(opened);
      return;
    }
    const mine = this.text();
    if (opened.text === mine || !differs) this.take(opened);
    else if (this.readBase && opened.stamp.hash === this.stamp?.hash) {
      this.saved = this.buffer!.contentOf(opened.text);
      this.readBase = false;
      this.stamp = opened.stamp;
    } else if (opened.text === this.saved?.toString()) {
      // Only the way it is written changed.
      const { eol, oddBreaks } = opened.format;
      if (eol !== this.format!.eol || String(oddBreaks) !== String(this.format!.oddBreaks)) {
        this.buffer!.apply([], carryBreaks(opened.text, mine, oddBreaks));
      }
      this.format = opened.format;
      this.stamp = opened.stamp;
    } else this.conflict = { disk: opened, stamp };
  }
}

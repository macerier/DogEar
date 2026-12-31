// The "Past sessions" list of the sidebar: when it is read and what it shows.
import { get, writable } from "svelte/store";
import type { PastSession, Profile } from "../contract";

export interface PastState {
  open: boolean;
  projectId: string | null;
  status: "idle" | "loading" | "ready" | "error";
  sessions: PastSession[];
  error: string;
  /** When the list was read; the relative dates count from here. */
  loadedAt: number;
  /** Ids of the rows picked with Ctrl or Shift. */
  selected: string[];
  /** Where a range starts. */
  anchor: string | null;
  /** The row to give the keyboard to; -1 is the heading. */
  focus: number | null;
}

export class PastSessions {
  readonly state = writable<PastState>({
    open: false,
    projectId: null,
    status: "idle",
    sessions: [],
    error: "",
    loadedAt: 0,
    selected: [],
    anchor: null,
    focus: null,
  });
  /** Only the answer to the latest question counts. */
  private asked = 0;
  /** The sessions of the rows when search results are shown instead of the list. */
  private shown: string[] | null = null;

  constructor(private list: (projectId: string) => Promise<PastSession[]>) {}

  private patch(change: Partial<PastState>): void {
    this.state.update((s) => ({ ...s, ...change }));
  }

  setProject(projectId: string | null): void {
    if (projectId === get(this.state).projectId) return;
    this.asked += 1;
    this.patch({ projectId, status: "idle", sessions: [], error: "" });
    this.clearSelection();
    this.patch({ focus: null });
    if (get(this.state).open) void this.load();
  }

  /** Whether the list is on screen; it is read each time it comes there. */
  setOpen(open: boolean): void {
    if (open === get(this.state).open) return;
    this.patch({ open });
    if (open) void this.load();
  }

  /** What the rows are, top to bottom. */
  rows(): string[] {
    return this.shown ?? get(this.state).sessions.map((s) => s.id);
  }

  /** Null: the list again. What is no longer a row leaves the selection. */
  setShown(shown: string[] | null): void {
    if (!shown && !this.shown) return;
    this.shown = shown;
    const { selected } = get(this.state);
    const rows = new Set(this.rows());
    const kept = selected.filter((id) => rows.has(id));
    if (kept.length !== selected.length) this.patch({ selected: kept });
  }

  clearSelection(): void {
    this.patch({ selected: [], anchor: null });
  }

  /** Ctrl+click: puts the row in or takes it out. */
  pick(id: string): void {
    const { selected } = get(this.state);
    const next = selected.includes(id) ? selected.filter((s) => s !== id) : [...selected, id];
    this.patch({ selected: next, anchor: id });
  }

  /** Shift+click: everything from the anchor, or from `from` when there is none, to the row. */
  pickTo(id: string, from: string = id): void {
    const { anchor } = get(this.state);
    const rows = this.rows();
    const start = anchor !== null && rows.includes(anchor) ? anchor : from;
    const ends = [start, id].map((end) => rows.indexOf(end));
    const range = rows.slice(Math.min(...ends), Math.max(...ends) + 1);
    this.patch({ selected: range, anchor: start });
  }

  focusRow(row: number | null): void {
    this.patch({ focus: row });
  }

  async load(): Promise<void> {
    const { projectId } = get(this.state);
    if (!projectId) return;
    const asked = ++this.asked;
    this.patch({ status: "loading", error: "" });
    try {
      const sessions = await this.list(projectId);
      if (asked !== this.asked) return;
      const listed = new Set(sessions.map((s) => s.id));
      this.patch({
        status: "ready",
        sessions,
        loadedAt: Date.now(),
        // Search results are not of this list alone.
        selected: get(this.state).selected.filter((id) => !!this.shown || listed.has(id)),
      });
    } catch (error) {
      if (asked === this.asked) this.patch({ status: "error", sessions: [], error: String(error) });
    }
  }
}

/** The "Open with" choices: what was picked here, else the project's last one, else the first. */
export function openWith(
  profiles: Profile[],
  last: string | null,
  picked: string | null,
): { choices: Profile[]; selected: string | null } {
  const choices = profiles.filter((p) => p.kind === "claude");
  const known = (id: string | null) => choices.find((p) => p.id === id)?.id;
  return { choices, selected: known(picked) ?? known(last) ?? choices[0]?.id ?? null };
}

const UNITS: [number, string][] = [
  [365 * 86400, "y"],
  [30 * 86400, "mo"],
  [86400, "d"],
  [3600, "h"],
  [60, "min"],
];

export function relativeDate(iso: string | null, now: number): string {
  const at = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(at)) return "";
  const seconds = (now - at) / 1000;
  const unit = UNITS.find(([size]) => seconds >= size);
  return unit ? `${Math.floor(seconds / unit[0])} ${unit[1]} ago` : "just now";
}

/** Made once: making one costs far more than using it. */
const EXACT = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" });

export function exactDate(iso: string | null): string {
  const at = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(at)) return "";
  return EXACT.format(at);
}

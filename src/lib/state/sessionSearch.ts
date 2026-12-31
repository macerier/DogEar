// The search of the "Past sessions" list: when it runs and what it has found. Nothing of it
// is kept outside this object, and closing the search drops it.
import { get, writable } from "svelte/store";
import type { Backend, SearchMessage, SearchResult, SearchScope, SearchSnippet, Snapshot } from "../contract";

/** Shorter, without spaces and quotes, is not searched. */
export const SEARCH_FROM = 2;
export const SEARCH_PAUSE = 250;
/** Results that arrive together are drawn together. */
const DRAWN_EVERY = 30;
/** Once a page is full only the count changes on screen, which can wait longer. */
const COUNTED_EVERY = 250;
/** Results drawn at first, and added by "Show more". */
export const PAGE = 200;

export interface SearchState {
  text: string;
  /** Kept while the application runs; what applies is `scopeOf`. */
  scope: SearchScope;
  toolOutput: boolean;
  /** `stopped`: ended before its end, with what it had found. */
  status: "idle" | "searching" | "done" | "stopped" | "error";
  results: SearchResult[];
  /** How many of them are drawn, from the top. */
  limit: number;
  /** The results are of an earlier text, shown until the first of the new one. */
  stale: boolean;
  /** When the search was asked for; the relative dates of the results count from here. */
  searchedAt: number;
  unreadable: number;
  unreadableFolders: number;
  longLines: number;
  projectId: string | null;
  groupId: string | null;
}

export const searchable = (text: string) => text.replace(/["\s]/g, "").length >= SEARCH_FROM;

/** A group scope applies only where the project is in a group. */
export const scopeOf = (s: SearchState): SearchScope => (s.scope === "group" && !s.groupId ? "project" : s.scope);

export class SessionSearch {
  readonly state = writable<SearchState>({
    text: "",
    scope: "project",
    toolOutput: false,
    status: "idle",
    results: [],
    limit: PAGE,
    stale: false,
    searchedAt: 0,
    unreadable: 0,
    unreadableFolders: 0,
    longLines: 0,
    projectId: null,
    groupId: null,
  });
  /** The id of the search whose messages count; 0 when none runs. */
  private running = 0;
  private lastId = 0;
  private pause: ReturnType<typeof setTimeout> | undefined;
  private drawing: ReturnType<typeof setTimeout> | undefined;
  private found: SearchResult[] = [];
  /** The text the last search was asked for. */
  private sought: string | null = null;
  /** What Enter asked for before there was a result of the present text. */
  private awaiting: ((first: SearchResult) => void) | undefined;
  /** The projects as last seen, which say what the scope covers. */
  private projects: Snapshot["projects"] | null = null;

  constructor(private backend: Pick<Backend, "sessionsSearch" | "sessionsSearchCancel">) {}

  private patch(change: Partial<SearchState>): void {
    this.state.update((s) => ({ ...s, ...change }));
  }

  /** Typing: what runs ends at once, the next starts after a pause. */
  setText(text: string): void {
    if (searchable(text) && text.trim() === this.sought) return this.patch({ text });
    if (!searchable(text)) return this.drop(text);
    this.cancel();
    this.sought = text.trim();
    this.patch({ text, status: "searching", stale: true, limit: PAGE });
    this.pause = setTimeout(() => this.start(), SEARCH_PAUSE);
  }

  setScope(scope: SearchScope): void {
    this.patch({ scope });
    this.again();
  }

  setToolOutput(toolOutput: boolean): void {
    this.patch({ toolOutput });
    this.again();
  }

  private again(): void {
    const { text } = get(this.state);
    if (!searchable(text)) return;
    this.cancel();
    this.sought = text.trim();
    this.patch({ status: "searching", results: [], limit: PAGE });
    this.start();
  }

  more(): void {
    this.patch({ limit: get(this.state).limit + PAGE });
  }

  /** The first result of the text in the field, now or when it comes; never one of an earlier text. */
  first(open: (result: SearchResult) => void): void {
    const { results, stale, status } = get(this.state);
    if (!stale && results.length) open(results[0]);
    else if (status === "searching") this.awaiting = open;
  }

  private covers(projectId: string): boolean {
    if (!this.projects) return true;
    const project = this.projects.find((p) => p.id === projectId);
    if (!project) return false;
    const s = get(this.state);
    const scope = scopeOf(s);
    if (scope === "all" || projectId === s.projectId) return true;
    return scope === "group" && project.projectGroupId === s.groupId;
  }

  private start(): void {
    this.pause = undefined;
    const s = get(this.state);
    if (!s.projectId) return;
    // Past those of a page loaded before, whose ids the application still knows.
    const id = (this.lastId = Math.max(Date.now(), this.lastId + 1));
    this.running = id;
    this.patch({ stale: true, searchedAt: Date.now() });
    const request = { query: s.text.trim(), projectId: s.projectId, scope: scopeOf(s), toolOutput: s.toolOutput };
    void this.backend
      .sessionsSearch(id, request, (message) => this.take(message))
      .catch(() => {
        if (id !== this.running) return;
        this.cancel();
        // Not the error's own words: they could quote what was searched.
        this.patch({ status: "error", results: [], stale: false });
        this.sought = null;
      });
  }

  private take(message: SearchMessage): void {
    if (message.id !== this.running) return;
    if (message.kind === "found") {
      this.found.push(message.result);
      const { results, limit, stale } = get(this.state);
      const wait = stale || results.length < limit ? DRAWN_EVERY : COUNTED_EVERY;
      this.drawing ??= setTimeout(() => this.draw(), wait);
      return;
    }
    this.draw();
    if (get(this.state).stale) this.patch({ results: [], stale: false });
    this.running = 0;
    this.awaiting = undefined;
    const { unreadable, unreadableFolders, longLines } = message;
    this.patch({ status: "done", unreadable, unreadableFolders, longLines });
  }

  /** Adds what has arrived, under what is there, so that no row moves. */
  private draw(): void {
    clearTimeout(this.drawing);
    this.drawing = undefined;
    if (!this.found.length) return;
    const s = get(this.state);
    const results = s.stale ? [] : s.results;
    // A session may be written under two folders; a row is named by its session.
    const listed = new Set(results.map((r) => r.session));
    const added = this.found
      .splice(0)
      .filter((r) => this.covers(r.project) && !listed.has(r.session) && !!listed.add(r.session));
    // Nothing within the scope: the earlier rows stay, and stay of the earlier text.
    if (s.stale && !added.length) return;
    this.patch({ results: [...results, ...added], stale: false });
    const open = this.awaiting;
    if (open && results.length + added.length) {
      this.awaiting = undefined;
      open((results[0] ?? added[0]) as SearchResult);
    }
  }

  private cancel(): void {
    clearTimeout(this.pause);
    clearTimeout(this.drawing);
    this.pause = this.drawing = undefined;
    this.found = [];
    this.awaiting = undefined;
    if (this.running) void this.backend.sessionsSearchCancel(this.running).catch(() => {});
    this.running = 0;
  }

  private drop(text: string): void {
    this.cancel();
    this.sought = null;
    const none = { results: [], limit: PAGE, stale: false, unreadable: 0, unreadableFolders: 0, longLines: 0 };
    this.patch({ text, status: "idle", ...none });
  }

  /** Ends the search and forgets it; the choices stay. */
  close(): void {
    const { text, results, status } = get(this.state);
    if (text || results.length || status !== "idle") this.drop("");
  }

  /** Ends what runs and keeps what it found. */
  stop(): void {
    if (get(this.state).status !== "searching") return;
    if (!get(this.state).stale) this.draw();
    const { stale } = get(this.state);
    this.cancel();
    this.sought = null;
    this.patch({ status: "stopped", stale: false, ...(stale && { results: [] }) });
  }

  /**
   * Another project closes the search, unless the scope holds that one too: then what is
   * searched is the same and the search goes on. A result goes when its project is gone or
   * no longer within the scope.
   */
  setProject(snapshot: Snapshot): void {
    const before = get(this.state);
    const projectId = snapshot.activeProjectId;
    const groupId = snapshot.projects.find((p) => p.id === projectId)?.projectGroupId ?? null;
    if (projectId !== before.projectId) {
      const scope = scopeOf(before);
      const stays = !!projectId && (scope === "all" || (scope === "group" && groupId === before.groupId));
      if (!stays) this.close();
    }
    this.projects = snapshot.projects;
    if (projectId !== before.projectId || groupId !== before.groupId) this.patch({ projectId, groupId });
    const { results } = get(this.state);
    const kept = results.filter((r) => this.covers(r.project));
    if (kept.length !== results.length) this.patch({ results: kept });
  }

  /** Sessions that are deleted leave the results. */
  forget(sessions: string[]): void {
    const gone = new Set(sessions);
    this.found = this.found.filter((r) => !gone.has(r.session));
    const { results } = get(this.state);
    if (results.some((r) => gone.has(r.session))) this.patch({ results: results.filter((r) => !gone.has(r.session)) });
  }
}

/** Characters kept before the first match: the sidebar is narrow. */
const LEAD = 14;

/** The snippet cut so that its first match is near the start. */
export function leadIn({ text, spans }: SearchSnippet): { text: string; spans: SearchSnippet["spans"] } {
  const first = spans[0]?.start ?? 0;
  if (first <= LEAD) return { text, spans };
  let from = first - LEAD;
  const space = text.indexOf(" ", from);
  if (space >= 0 && space < first) from = space + 1;
  // Not between the two halves of a character.
  else if (/[\uDC00-\uDFFF]/.test(text[from])) from += 1;
  return {
    text: `…${text.slice(from)}`,
    spans: spans.map((s) => ({ start: s.start - from + 1, end: s.end - from + 1 })),
  };
}

/** The offsets that `pieces` marks. */
export const marked = (spans: SearchSnippet["spans"]) =>
  spans.flatMap((s) => Array.from({ length: s.end - s.start }, (_, i) => s.start + i));

/** How many matches there are in all, when the snippets do not show each. */
export function unshown(result: SearchResult): number {
  const shown = result.snippets.reduce((n, s) => n + s.spans.length, 0);
  return result.matches > shown ? result.matches : 0;
}

/** What is said under the field. */
export function searchSummary(s: SearchState): string {
  if (s.status === "searching") return "Searching…";
  if (s.status === "error") return "The search failed.";
  if (s.status === "idle") return "";
  const count = s.results.length;
  const sessions = `${count} ${count === 1 ? "session" : "sessions"}`;
  if (s.status === "stopped") return `Stopped early: ${sessions}`;
  return [
    count ? sessions : "Nothing found",
    s.unreadable ? "Some files could not be read." : "",
    s.unreadableFolders ? "Some folders could not be read." : "",
    s.longLines ? "Some very long lines were skipped." : "",
  ]
    .filter(Boolean)
    .join(". ")
    .replace("..", ".");
}

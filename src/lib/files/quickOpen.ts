// What the Ctrl+P box shows. One instance for each time the box is open.
import { writable, type Readable } from "svelte/store";
import type { FilesBackend } from "./contract";
import { messageOf, nameOf, pathKey, relativeTo } from "./paths";

export const RESULT_LIMIT = 50;

export interface QuickItem {
  path: string;
  name: string;
  /** To the project folder, with `/`; empty for a file at the top. */
  folder: string;
  nameMatches: number[];
  folderMatches: number[];
  recent: boolean;
}

export interface QuickOpenState {
  query: string;
  items: QuickItem[];
  active: number;
  count: number;
  truncated: boolean;
  /** The list is still being made. */
  loading: boolean;
  error: string | null;
}

export interface QuickChoice {
  path: string;
  line: number | null;
  column: number | null;
}

export interface QuickOpenBox extends Readable<QuickOpenState> {
  /** The first results are in. */
  ready: Promise<void>;
  setQuery(typed: string): Promise<void>;
  /** Goes round at the ends unless `wrap` is false. */
  move(by: number, wrap?: boolean): void;
  setActive(index: number): void;
  /** Waits for the results of what was typed. */
  accept(): Promise<QuickChoice | null>;
  close(): Promise<void>;
}

/** `name:42` and `name:42:7` name a line and a column. */
export function parseQuery(typed: string): { query: string; line: number | null; column: number | null } {
  const [, query, line, column] = /^(.*?)(?::(\d+)(?::(\d+))?)?:?$/.exec(typed.trim())!;
  return { query, line: line ? Number(line) : null, column: column ? Number(column) : null };
}

function itemOf(path: string, relative: string, positions: number[], recent: boolean): QuickItem {
  const start = relative.lastIndexOf("/") + 1;
  return {
    path,
    name: start ? relative.slice(start) : nameOf(relative),
    folder: start ? relative.slice(0, start - 1) : "",
    nameMatches: positions.filter((at) => at >= start).map((at) => at - start),
    folderMatches: positions.filter((at) => at < start - 1),
    recent,
  };
}

export function createQuickOpen(files: FilesBackend, root: string, recent: string[]): QuickOpenBox {
  let current: QuickOpenState = {
    query: "",
    items: [],
    active: 0,
    count: 0,
    truncated: false,
    loading: true,
    error: null,
  };
  const state = writable(current);
  const update = (patch: Partial<QuickOpenState>) => state.set((current = { ...current, ...patch }));

  let typed = parseQuery("");
  let asked = 0;
  let closed: Promise<void> | null = null;
  // Called at once, as `quickOpenEnd` is: the backend takes them in that order and an end stops the listing.
  const started = files.quickOpenStart(root).then(
    ({ count, truncated }) => {
      update({ count, truncated, loading: false });
      return true;
    },
    (error) => {
      update({ error: messageOf(error), loading: false });
      return false;
    },
  );

  async function search(query: string): Promise<void> {
    const mine = ++asked;
    if (!(await started) || mine !== asked || closed) return;
    try {
      const found = await files.quickOpenQuery(query, RESULT_LIMIT);
      if (mine !== asked || closed) return;
      const matches = found.map((m) => itemOf(m.path, m.relative, m.positions, false));
      let items = matches;
      if (!query) {
        const used = recent.slice(0, RESULT_LIMIT);
        const seen = new Set(used.map(pathKey));
        const first = used.map((path) => itemOf(path, relativeTo(root, path).replaceAll("\\", "/"), [], true));
        items = [...first, ...matches.filter((item) => !seen.has(pathKey(item.path)))].slice(0, RESULT_LIMIT);
      }
      update({ items, active: 0, error: null });
    } catch (error) {
      if (mine === asked && !closed) update({ items: [], active: 0, error: messageOf(error) });
    }
  }

  let pending = search("");

  return {
    subscribe: state.subscribe,
    ready: pending,
    setQuery(text) {
      const next = parseQuery(text);
      const same = next.query === typed.query;
      typed = next;
      update({ query: text });
      if (!same) pending = search(next.query);
      return pending;
    },
    move(by, wrap = true) {
      const last = current.items.length - 1;
      if (last < 0) return;
      let to = current.active + by;
      if (wrap) to = (to + current.items.length) % current.items.length;
      update({ active: Math.max(0, Math.min(last, to)) });
    },
    setActive(index) {
      if (index !== current.active) update({ active: index });
    },
    async accept() {
      let waited;
      do {
        waited = pending;
        await waited;
      } while (waited !== pending);
      const item = current.items[current.active];
      return item ? { path: item.path, line: typed.line, column: typed.column } : null;
    },
    close() {
      closed ??= files.quickOpenEnd().catch(() => {});
      return closed;
    },
  };
}

// What the Ctrl+P box shows. One instance for each time the box is open.
import { writable, type Readable } from "svelte/store";
import { prepare, rank } from "../state/nameMatch";
import type { Place } from "../state/quickPlaces";
import type { FilesBackend } from "./contract";
import { messageOf, nameOf, pathKey, relativeTo } from "./paths";

export const RESULT_LIMIT = 50;
/** Of projects, and of tabs, under the files. */
export const PLACE_LIMIT = 3;

export interface QuickItem {
  path: string;
  name: string;
  /** To the project folder, with `/`; empty for a file at the top. */
  folder: string;
  nameMatches: number[];
  folderMatches: number[];
  recent: boolean;
}

export interface PlaceItem extends Place {
  nameMatches: number[];
  detailMatches: number[][];
}

export interface QuickOpenState {
  query: string;
  items: QuickItem[];
  /** The projects, then the tabs and groups. */
  places: PlaceItem[];
  /** In `items`, and after them in `places`. */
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
  /** From the files to the projects and tabs, and back. */
  jump(): void;
  setPlaces(places: Place[]): void;
  /** Waits for the results of what was typed. */
  accept(): Promise<QuickChoice | Place | null>;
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

/** Without a `root` there are no files, only places. */
export function createQuickOpen(
  files: FilesBackend,
  root: string | null,
  recent: string[],
  places: Place[] = [],
): QuickOpenBox {
  let current: QuickOpenState = {
    query: "",
    items: [],
    places: [],
    active: 0,
    count: 0,
    truncated: false,
    loading: root !== null,
    error: null,
  };
  const state = writable(current);
  const update = (patch: Partial<QuickOpenState>) => state.set((current = { ...current, ...patch }));

  let typed = parseQuery("");
  let asked = 0;
  let closed: Promise<void> | null = null;
  // Called at once, as `quickOpenEnd` is: the backend takes them in that order and an end stops the listing.
  const started =
    root === null
      ? Promise.resolve(false)
      : files.quickOpenStart(root).then(
          ({ count, truncated }) => {
            update({ count, truncated, loading: false });
            return true;
          },
          (error) => {
            update({ error: messageOf(error), loading: false });
            return false;
          },
        );

  const prepared = (list: Place[]) => list.map((item) => ({ item, candidate: prepare(item.name, item.details) }));
  let entries = prepared(places);
  /** The place the user went to; it stays chosen when the files arrive. */
  let chosen: string | null = null;

  /** With files, a short list once something is typed; a line is asked of a file. */
  function findPlaces(): PlaceItem[] {
    const { query, line } = typed;
    if (root !== null && (!query || line !== null)) return [];
    const limit = root === null ? RESULT_LIMIT : PLACE_LIMIT;
    return [true, false].flatMap((projects) =>
      rank(
        entries.filter((e) => (e.item.kind === "project") === projects),
        query,
        limit,
        // By its project's name alone, every tab of the project would come.
        !projects,
      ).map(({ item, name, others }) => ({ ...item, nameMatches: name, detailMatches: others })),
    );
  }

  /** Where `chosen` is, or the best: the first file, else the first place. */
  function placed(items: QuickItem[], found: PlaceItem[]): number {
    const at = found.findIndex((p) => p.key === chosen);
    return at < 0 ? 0 : items.length + at;
  }

  const total = () => current.items.length + current.places.length;
  function choose(active: number) {
    chosen = current.places[active - current.items.length]?.key ?? null;
    update({ active });
  }

  async function search(query: string): Promise<void> {
    const mine = ++asked;
    if (root === null || !(await started) || mine !== asked || closed) return;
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
      update({ items, active: placed(items, current.places), error: null });
    } catch (error) {
      if (mine === asked && !closed) {
        update({ items: [], active: placed([], current.places), error: messageOf(error) });
      }
    }
  }

  update({ places: findPlaces() });
  let pending = search("");

  return {
    subscribe: state.subscribe,
    ready: pending,
    setQuery(text) {
      const next = parseQuery(text);
      const same = next.query === typed.query;
      typed = next;
      chosen = null;
      const found = findPlaces();
      // The files are still those of before: stay among them until the new ones are in.
      const active = Math.max(0, Math.min(current.active, current.items.length - 1));
      update({ query: text, places: found, active });
      if (!same) pending = search(next.query);
      return pending;
    },
    move(by, wrap = true) {
      const count = total();
      if (!count) return;
      let to = current.active + by;
      if (wrap) to = (to + count) % count;
      choose(Math.max(0, Math.min(count - 1, to)));
    },
    jump() {
      const files = current.items.length;
      if (files && current.places.length) choose(current.active < files ? files : 0);
    },
    setActive(index) {
      if (index !== current.active) choose(index);
    },
    setPlaces(list) {
      entries = prepared(list);
      const found = findPlaces();
      const last = current.items.length + found.length - 1;
      const active = chosen ? placed(current.items, found) : Math.max(0, Math.min(current.active, last));
      update({ places: found, active });
    },
    async accept() {
      let waited;
      do {
        waited = pending;
        await waited;
      } while (waited !== pending);
      const place = current.places[current.active - current.items.length];
      if (place) return place;
      const item = current.items[current.active];
      return item ? { path: item.path, line: typed.line, column: typed.column } : null;
    },
    close() {
      closed ??= root === null ? Promise.resolve() : files.quickOpenEnd().catch(() => {});
      return closed;
    },
  };
}

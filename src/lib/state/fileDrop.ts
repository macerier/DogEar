// Files dragged over the window: which target is under the pointer, what a release there would do,
// and how their paths are written into a terminal. Nothing here touches the page or the disk.
import type { PathKind } from "../contract";
import { nameOf, parentOf, pathKey, relativeTo } from "../files/paths";
import type { TreeRow } from "../files/tree";
import { quotePath, type Claude, type Shell } from "./pathQuote";

export { claudeIn, ownShellOf, shellOf } from "./pathQuote";

/** The parts of the window that say something about a drop; `data-drop-zone` in the markup. */
export type ZoneKind = "content" | "tabs" | "projects" | "tree";

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface Zone {
  kind: ZoneKind;
  box: Box;
  /** The pane, where the content is split, and the height of its header. */
  tab?: string;
  head?: number;
}

/** What of this window is dragged, when the drag started here; null for one from outside. */
export type DragSource = "tree" | "tab" | null;

/** What the window shows at the time, as far as it matters to a drop. */
export interface DropContext {
  /** A dialog, the settings, the quick open box or a menu is up. */
  blocked: boolean;
  /** The sessions list lies over the terminals and the editor. */
  contentCovered: boolean;
  hasProject: boolean;
  /** The tab on screen: a file, or a terminal that does or does not take input. */
  active: { id: string; kind: "file" } | { id: string; kind: "terminal"; running: boolean } | null;
  own: DragSource;
  /** Of the dragged paths, null where not looked at; null as a whole until that is known. */
  kinds: PathKind[] | null;
  /** The folder of the tree under the pointer, for a drop on the tree. */
  folder: string | null;
  copying: boolean;
  /** The project group under the pointer, on the list of projects. */
  projectGroup?: { id: string; name: string } | null;
}

export type DropOffer = { zone: ZoneKind; label: string } & (
  | { action: "insert"; tabId: string }
  | { action: "open"; pane?: string }
  | { action: "addProject"; groupId?: string }
  | { action: "copy"; dir: string }
  | { action: null }
);

export function zoneAt(zones: Zone[], x: number, y: number): Zone | null {
  return (
    zones.find(({ box }) => x >= box.left && x < box.right && y >= box.top && y < box.bottom) ?? null
  );
}

/** Null where there is nothing to say; an offer without an action is shown as not accepting. */
export function offerFor(zone: ZoneKind, context: DropContext, count: number): DropOffer | null {
  const { active, own, kinds, folder } = context;
  if (context.blocked) return null;
  /** False only when all that is dragged is known to be of the other kind. */
  const may = (kind: "dir" | "file") => !kinds || kinds.some((k) => k === null || k === kind);
  const open = (): DropOffer =>
    may("file")
      ? { zone, action: "open", label: "Open" }
      : { zone, action: null, label: "Only files can be opened" };
  switch (zone) {
    case "content":
      if (context.contentCovered || !active) return null;
      if (active.kind === "file") return open();
      return active.running
        ? { zone, action: "insert", tabId: active.id, label: count > 1 ? "Insert paths" : "Insert path" }
        : { zone, action: null, label: "Terminal not running" };
    case "tabs":
      // A tab back on the bar it came from stays where it was.
      return context.hasProject && own !== "tab" ? open() : null;
    case "projects": {
      if (!may("dir")) return { zone, action: null, label: "Only folders can be added" };
      const group = context.projectGroup;
      return group
        ? { zone, action: "addProject", groupId: group.id, label: `Add project to ${group.name}` }
        : { zone, action: "addProject", label: "Add project" };
    }
    case "tree":
      // Moving inside the tree is not done by dragging.
      if (own || !folder) return null;
      return context.copying
        ? { zone, action: null, label: "A copy is still running" }
        : { zone, action: "copy", dir: folder, label: `Copy to ${nameOf(folder)}` };
  }
}

/** A folder of the tree as a target; `from` and `to` are its rows, `from` -1 for the root. */
export interface TreeSpot {
  dir: string;
  from: number;
  to: number;
}

/** The target at a row of the tree: a folder, the folder of a file, or the root elsewhere. */
export function treeSpot(
  rows: Pick<TreeRow, "kind" | "path" | "level">[],
  index: number,
  root: string,
): TreeSpot {
  const all = { dir: root, from: -1, to: rows.length };
  const row = rows[index];
  if (!row) return all;
  const dir = row.kind === "dir" ? row.path : parentOf(row.path);
  const key = pathKey(dir);
  if (key === pathKey(root)) return all;
  let from = index;
  while (from >= 0 && !(rows[from].kind === "dir" && pathKey(rows[from].path) === key)) from--;
  if (from < 0) return all;
  let to = from + 1;
  while (to < rows.length && rows[to].level > rows[from].level) to++;
  return { dir: rows[from].path, from, to };
}

export interface PathStyle {
  /** Written for a WSL shell, as Windows Terminal writes them for its WSL profiles. */
  wsl: boolean;
  /** Paths inside this folder are written relative to it. */
  from: string | null;
  /** Images are written in full: Claude Code attaches a pasted image only by its whole path. */
  wholeImages?: boolean;
  shell?: Shell;
  claude?: Claude;
}

/** What Claude Code attaches as an image. */
const IMAGE = /\.(png|jpe?g|gif|webp)$/i;

function wslPath(path: string): string {
  let out = path.replaceAll("\\", "/").replaceAll("'", "'\\''");
  if (/^[a-z]:/i.test(out)) return `/mnt/${out[0].toLowerCase()}${out.slice(2)}`;
  const share = /^\/\/(wsl\.localhost|wsl\$)\//i.exec(out);
  if (share) {
    const inside = out.indexOf("/", share[0].length);
    out = inside < 0 ? "/" : out.slice(inside);
  }
  return out;
}

/** Several paths as one line of text, without an Enter. */
export function terminalPaths(paths: string[], style: PathStyle): string {
  const { wsl, from, wholeImages, shell = "other", claude = "no" } = style;
  return paths
    .map((full) => {
      const whole = from === null || (wholeImages && IMAGE.test(full));
      const relative = whole ? full : relativeTo(from, full);
      const path = relative === full ? full : relative.replaceAll("/", "\\");
      if (wsl) return `'${wslPath(path)}'`;
      return quotePath(path, shell, claude);
    })
    .join(" ");
}

/** Whether a command line, or the setting of the shell, starts `wsl.exe`. */
export function startsWsl(command: string | null | undefined): boolean {
  const line = command?.trim().replace(/^&\s*/, "") ?? "";
  const quote = line[0] === '"' || line[0] === "'" ? line[0] : "";
  const program = quote ? line.slice(1, line.indexOf(quote, 1)) : line.split(/\s/)[0];
  // An unquoted path with spaces, as the shell setting allows.
  return [program, line].some((text) => /(^|[\\/])wsl(\.exe)?$/i.test(text));
}

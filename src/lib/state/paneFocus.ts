// Which pane has the focus while the backend is still being told. The focus moves on screen at the
// press; the commands follow one at a time, in the order asked, because the backend may take two
// that are under way in either order. Until its command has ended, a focus is held over every
// snapshot that arrives, so that a late answer to an earlier one does not take the keyboard back.
// Each window has a queue of its own, and each surface its own focus.
import type { Snapshot } from "../contract";
import type { Panes } from "../panes/tree";
import { leaves } from "../panes/tree";
import { followPane } from "./paneArea";
import { MAIN, surfaceOf, withActive, type SurfaceId } from "./surface";

/** A tab in a pane that the user moved to. */
export interface Aim {
  readonly surface: SurfaceId;
  /** With `ofPane`, whatever tab has taken the pane since. */
  tab: string;
  /** The user pressed in a pane, rather than chose a tab. */
  readonly ofPane: boolean;
}

export class PaneFocus {
  private aims: Aim[] = [];
  /** By window, the end of its queue. */
  private last = new Map<string, Promise<void>>();

  /**
   * After everything asked before in `windows`; at once when nothing is under way there. What
   * changes two of them waits for both, and both wait for it.
   */
  run<T>(task: () => Promise<T>, ...windows: string[]): Promise<T> {
    const queues = windows.length ? [...new Set(windows)] : [MAIN];
    const before = queues.flatMap((w) => this.last.get(w) ?? []);
    const result = !before.length ? task() : (before.length === 1 ? before[0] : Promise.all(before)).then(task);
    const done = result.then(
      () => {},
      () => {},
    );
    for (const w of queues) this.last.set(w, done);
    void done.then(() => {
      for (const w of queues) if (this.last.get(w) === done) this.last.delete(w);
    });
    return result;
  }

  get busy(): boolean {
    return this.last.size > 0;
  }

  /** Resolves once nothing that changes the focus is under way in any window. */
  async idle(): Promise<void> {
    while (this.last.size) await [...this.last.values()][0];
  }

  aim(surface: SurfaceId, tab: string, ofPane: boolean): Aim {
    const aim = { surface, tab, ofPane };
    this.aims.push(aim);
    return aim;
  }

  /** Its command has ended, one way or the other: the snapshots tell again. */
  release(aim: Aim): void {
    this.aims = this.aims.filter((a) => a !== aim);
  }

  /** A pane keeps the focus asked for it when another tab takes it meanwhile. */
  follow(before: Snapshot | null, after: Snapshot): void {
    for (const aim of this.aims) {
      if (!aim.ofPane) continue;
      aim.tab = followPane(panesOf(before, aim.surface), panesOf(after, aim.surface), aim.tab) ?? aim.tab;
    }
  }

  /** The snapshot with the focus where the user has moved it; the same one when that is there. */
  over(snapshot: Snapshot): Snapshot {
    const last = new Map(this.aims.map((aim) => [aim.surface, aim]));
    const held = [...last.values()].filter((aim) => inPane(snapshot, aim));
    return held.length ? withActive(snapshot, new Map(held.map((a) => [a.surface, a.tab]))) : snapshot;
  }
}

/** The pane that had the focus when a tab was asked for, on a surface that is split. */
export interface Asked {
  readonly surface: SurfaceId;
  /** The project on screen then. */
  readonly from: string | null;
  readonly panes: Panes;
  readonly tab: string;
}

const panesOf = (snapshot: Snapshot | null, id: SurfaceId): Panes => surfaceOf(snapshot, id)?.panes ?? null;

export function asked(snapshot: Snapshot | null, id: SurfaceId): Asked | null {
  const { panes = null, activeTabId: tab } = surfaceOf(snapshot, id) ?? {};
  return panes && tab ? { surface: id, from: snapshot!.activeProjectId, panes, tab } : null;
}

/** The tab now in that pane; null when the pane is gone. */
export const paneNow = ({ surface, panes, tab }: Asked, snapshot: Snapshot | null): string | null =>
  followPane(panes, panesOf(snapshot, surface), tab);

/** The tab the user has moved to on that surface, if that is in another pane than the one asked for. */
export function goneTo(wanted: Asked, snapshot: Snapshot | null): string | null {
  const pane = paneNow(wanted, snapshot);
  const user = surfaceOf(snapshot, wanted.surface)?.activeTabId;
  return pane && user && user !== pane ? user : null;
}

/** Whether the tab is in a pane of its surface. */
export function inPane(snapshot: Snapshot, { surface, tab }: Pick<Aim, "surface" | "tab">): boolean {
  const panes = panesOf(snapshot, surface);
  return !!panes && leaves(panes).includes(tab);
}

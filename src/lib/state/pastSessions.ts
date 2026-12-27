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
}

export class PastSessions {
  readonly state = writable<PastState>({
    open: false,
    projectId: null,
    status: "idle",
    sessions: [],
    error: "",
    loadedAt: 0,
  });
  /** Only the answer to the latest question counts. */
  private asked = 0;

  constructor(private list: (projectId: string) => Promise<PastSession[]>) {}

  private patch(change: Partial<PastState>): void {
    this.state.update((s) => ({ ...s, ...change }));
  }

  setProject(projectId: string | null): void {
    if (projectId === get(this.state).projectId) return;
    this.asked += 1;
    this.patch({ projectId, status: "idle", sessions: [], error: "" });
    if (get(this.state).open) void this.load();
  }

  toggle(): void {
    const open = !get(this.state).open;
    this.patch({ open });
    if (open) void this.load();
  }

  async load(): Promise<void> {
    const { projectId } = get(this.state);
    if (!projectId) return;
    const asked = ++this.asked;
    this.patch({ status: "loading", error: "" });
    try {
      const sessions = await this.list(projectId);
      if (asked === this.asked) this.patch({ status: "ready", sessions, loadedAt: Date.now() });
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

export function exactDate(iso: string | null): string {
  const at = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(at)) return "";
  return new Date(at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
}

// Installing and removing the optional global Claude hook: nothing is written without a preview and a confirmation.
import { get, writable } from "svelte/store";
import type { Backend, DiffLine, HookAction, HookApplied, HookPreview, HookStatus } from "../contract";

export interface HookState {
  status: HookStatus | null;
  preview: HookPreview | null;
  /** The file changed under the preview of this action; a new one is needed. */
  stale: HookAction | null;
  applied: (HookApplied & { action: HookAction }) | null;
  error: string;
  busy: boolean;
}

type HookBackend = Pick<Backend, "hookStatus" | "hookPreview" | "hookApply">;

export class HookPanel {
  readonly state = writable<HookState>({
    status: null,
    preview: null,
    stale: null,
    applied: null,
    error: "",
    busy: false,
  });

  constructor(private backend: HookBackend) {}

  private patch(change: Partial<HookState>): void {
    this.state.update((s) => ({ ...s, ...change }));
  }

  private async run(work: () => Promise<void>, change: Partial<HookState> = { error: "" }): Promise<void> {
    if (get(this.state).busy) return;
    this.patch({ busy: true, ...change });
    try {
      await work();
    } catch (error) {
      this.patch({ error: String(error) });
    }
    this.patch({ busy: false });
  }

  load(): Promise<void> {
    return this.run(async () => this.patch({ status: await this.backend.hookStatus() }));
  }

  /** For a view that opens: the outcome of the last action stays. */
  refresh(): Promise<void> {
    return this.run(async () => this.patch({ status: await this.backend.hookStatus() }), {});
  }

  preview(action: HookAction): Promise<void> {
    return this.run(async () => {
      this.patch({ preview: null, stale: null, applied: null });
      this.patch({ preview: await this.backend.hookPreview(action) });
    });
  }

  confirm(): Promise<void> {
    const { preview } = get(this.state);
    if (!preview) return Promise.resolve();
    const { action, fingerprint } = preview;
    return this.run(async () => {
      try {
        const applied = await this.backend.hookApply(action, fingerprint);
        this.patch({ preview: null, status: applied.status, applied: { ...applied, action } });
      } catch (error) {
        // The refusal is only text: a new preview tells whether the file is still the same.
        const now = await this.backend.hookPreview(action).catch(() => null);
        if (now?.fingerprint !== fingerprint) this.patch({ preview: null, stale: action });
        throw error;
      }
    });
  }

  cancel(): void {
    // What is being written can not be called back.
    if (get(this.state).busy) return;
    this.patch({ preview: null, stale: null, error: "" });
  }
}

export interface HookDescription {
  text: string;
  warning: string;
  actions: [HookAction, string][];
}

export function describeHook({ state, hooksDisabled }: HookStatus): HookDescription {
  const install: [HookAction, string] = ["install", state === "outdated" ? "Update" : "Install"];
  const uninstall: [HookAction, string] = ["uninstall", "Uninstall"];
  const [text, actions]: [string, [HookAction, string][]] = {
    missing: ["Off. Claude tabs are followed without it.", [install]],
    installed: ["On. A Claude started by hand in a Claude tab is followed too.", [uninstall]],
    outdated: [
      "Needs an update: the hook in Claude's settings or its program does not match this version of DogEar.",
      [install, uninstall],
    ],
    unreadable: [
      "Claude's settings file could not be read or has an unexpected structure, so nothing can be changed. Fix the file, then check again.",
      [],
    ],
  }[state] as [string, [HookAction, string][]];
  // Nothing to warn about while it is off: an unrecorded tab has its own notice.
  const warning = hooksDisabled && state !== "missing"
    ? "All hooks are turned off (disableAllHooks is true in Claude's settings), so sessions are not followed. Remove that setting to have them recorded."
    : "";
  return { text, warning, actions };
}

/** The changed lines with `around` lines on each side; null stands for what is left out. */
export function withContext(lines: DiffLine[], around: number): (DiffLine | null)[] {
  const changed = lines.flatMap((line, i) => (line.kind === "same" ? [] : [i]));
  if (!changed.length) return [];
  const shown: (DiffLine | null)[] = [];
  lines.forEach((line, i) => {
    if (changed.some((at) => Math.abs(at - i) <= around)) shown.push(line);
    else if (!shown.length || shown.at(-1) !== null) shown.push(null);
  });
  return shown;
}

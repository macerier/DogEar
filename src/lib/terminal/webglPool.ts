// Browsers allow only so many WebGL contexts: the most recently shown terminals get them.
import type { Disposable, TerminalView } from "./view";

export class WebglPool {
  private recent: string[] = [];
  private attached = new Map<string, Disposable>();

  /** `lost` reports a terminal that fell back to the other renderer on its own. */
  constructor(
    public limit: number,
    private lost: (id: string) => void = () => {},
  ) {}

  shown(id: string, view: TerminalView): void {
    this.recent = [id, ...this.recent.filter((other) => other !== id)];
    const keep = this.recent.slice(0, this.limit);
    for (const other of [...this.attached.keys()]) {
      if (!keep.includes(other)) this.detach(other);
    }
    if (!keep.includes(id) || this.attached.has(id)) return;
    const addon = view.attachWebgl(() => {
      this.detach(id);
      this.lost(id);
    });
    if (addon) this.attached.set(id, addon);
  }

  remove(id: string): void {
    this.recent = this.recent.filter((other) => other !== id);
    this.detach(id);
  }

  private detach(id: string): void {
    const addon = this.attached.get(id);
    this.attached.delete(id);
    addon?.dispose();
  }
}

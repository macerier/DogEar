// Browsers allow only so many WebGL contexts: the terminals on screen get them first, the
// focused one before the others, then the most recently shown.
import type { Renderer, TerminalView } from "./view";

export class WebglPool {
  /** The one that has the strongest claim first. */
  private recent: string[] = [];
  private attached = new Map<string, Renderer>();
  private visible = new Set<string>();
  private focused: string | null = null;
  /** Lost or never started: tried again only when newly shown or focused. */
  private failed = new Set<string>();

  /** `lost` reports a terminal that fell back to the other renderer on its own. */
  constructor(
    public limit: number,
    private lost: (id: string) => void = () => {},
  ) {}

  /** All the terminals on screen. Returns those whose renderer changed. */
  show(views: ReadonlyMap<string, TerminalView>, focused: string | null): string[] {
    for (const id of views.keys()) {
      if (!this.visible.has(id) || (id === focused && id !== this.focused)) this.failed.delete(id);
    }
    this.visible = new Set(views.keys());
    this.focused = focused;
    // One that has a context keeps it, so that moving the focus swaps nothing needlessly.
    const claim = (id: string) => {
      const age = this.recent.indexOf(id);
      return id === focused ? -2 : this.attached.has(id) ? -1 : age < 0 ? this.recent.length : age;
    };
    const age = (id: string) => this.recent.indexOf(id);
    const first = [...views.keys()].sort((a, b) => claim(a) - claim(b) || age(a) - age(b));
    const changed = this.rank([...first, ...this.recent.filter((id) => !views.has(id))]);
    for (const [id, view] of views) if (this.attach(id, view)) changed.push(id);
    return changed;
  }

  /** A terminal laid out unseen for one fit: it takes nothing from those on screen. */
  measuring(id: string, view: TerminalView): void {
    this.failed.delete(id);
    const first = this.recent.filter((other) => this.visible.has(other) && other !== id);
    const rest = this.recent.filter((other) => !this.visible.has(other) && other !== id);
    this.rank([...first, id, ...rest]);
    this.attach(id, view);
  }

  /** In another window now: a context that went with the old one is made anew when it is shown. */
  moved(id: string): void {
    this.failed.delete(id);
    if (this.attached.get(id)?.lost?.()) this.detach(id);
  }

  remove(id: string): void {
    this.recent = this.recent.filter((other) => other !== id);
    this.visible.delete(id);
    this.failed.delete(id);
    this.detach(id);
  }

  private rank(order: string[]): string[] {
    this.recent = order;
    const keep = order.slice(0, this.limit);
    const dropped = [...this.attached.keys()].filter((id) => !keep.includes(id));
    for (const id of dropped) this.detach(id);
    return dropped;
  }

  private attach(id: string, view: TerminalView): boolean {
    const place = this.recent.indexOf(id);
    if (place >= this.limit || this.attached.has(id) || this.failed.has(id)) return false;
    const addon = view.attachWebgl(() => {
      this.detach(id);
      this.failed.add(id);
      this.lost(id);
    });
    if (addon) this.attached.set(id, addon);
    else this.failed.add(id);
    return !!addon;
  }

  private detach(id: string): void {
    const addon = this.attached.get(id);
    this.attached.delete(id);
    addon?.dispose();
  }
}

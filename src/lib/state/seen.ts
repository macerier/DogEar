// Which waits the user has seen. A seen wait is not counted until the session waits anew. It is
// kept as the moment it was seen: whatever began later is new, and a resumed session, which
// waits since its last activity, is not.
import type { Seen, Tab, TabStatus } from "../contract";

/** How long a tab has to be in front of the user, so that passing over it marks nothing. */
export const SEEN_AFTER_MS = 1000;

export function hasSeen(mark: Seen | null | undefined, tab: Tab, since: number | null): boolean {
  // No session ID: the session was marked before it was known.
  if (!mark || (mark.sessionId && mark.sessionId !== tab.claudeSessionId)) return false;
  return since === null || since <= mark.at;
}

/** The tab that is in front of the user, and since when. */
export class Look {
  private tabId: string | null = null;
  private since = 0;
  private dwelt = false;
  /** When it was marked unread, which holds for as long as this look. */
  private held: number | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;

  /** `dwell`: the look has lasted long enough for what waited before it. */
  constructor(private dwell: () => void) {}

  at(tabId: string | null): void {
    if (tabId === this.tabId) return;
    clearTimeout(this.timer);
    this.tabId = tabId;
    this.since = Date.now();
    this.dwelt = false;
    this.held = null;
    if (!tabId) return;
    this.timer = setTimeout(() => {
      this.dwelt = true;
      this.dwell();
    }, SEEN_AFTER_MS);
  }

  unread(tabId: string): void {
    if (tabId === this.tabId) this.held = Date.now();
  }

  /**
   * Whether the wait of the tab looked at is now seen. One that begins under the user's eyes is
   * at once.
   */
  sees(since: number | null): boolean {
    if (this.held !== null && (since === null || since <= this.held)) return false;
    return this.dwelt || (since !== null && since >= this.since);
  }
}

/** Every tab in a pane, each looked at since it came on screen; the focus plays no part. */
export class Looks {
  private looks = new Map<string, Look>();

  constructor(private dwell: () => void) {}

  /** All the tabs in front of the user now; none while the window is away or covered. */
  at(tabIds: readonly string[]): void {
    for (const [tabId, look] of this.looks) {
      if (tabIds.includes(tabId)) continue;
      look.at(null);
      this.looks.delete(tabId);
    }
    for (const tabId of tabIds) {
      if (this.looks.has(tabId)) continue;
      const look = new Look(this.dwell);
      look.at(tabId);
      this.looks.set(tabId, look);
    }
  }

  unread(tabId: string): void {
    this.looks.get(tabId)?.unread(tabId);
  }

  sees(tabId: string, since: number | null): boolean {
    return this.looks.get(tabId)?.sees(since) ?? false;
  }
}

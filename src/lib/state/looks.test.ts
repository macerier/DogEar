import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Looks, SEEN_AFTER_MS } from "./seen";

beforeEach(() => void vi.useFakeTimers({ now: 10_000 }));
afterEach(() => void vi.useRealTimers());

const after = (ms: number) => vi.advanceTimersByTime(ms);

describe("Looks", () => {
  it("sees every tab on screen after the same time, each by its own clock", () => {
    const dwell = vi.fn();
    const looks = new Looks(dwell);
    const before = Date.now() - 1;
    looks.at(["a", "b"]);
    after(SEEN_AFTER_MS / 2);
    // The focus moves (same tabs, other order), then one pane shows another tab.
    looks.at(["b", "a"]);
    looks.at(["a", "c"]);
    after(SEEN_AFTER_MS / 2);
    expect(dwell).toHaveBeenCalledTimes(1);
    expect(looks.sees("a", before)).toBe(true);
    expect(looks.sees("b", before)).toBe(false);
    expect(looks.sees("c", before)).toBe(false);
    after(SEEN_AFTER_MS / 2);
    expect(looks.sees("c", before)).toBe(true);
    expect(dwell).toHaveBeenCalledTimes(2);
  });

  it("sees at once a wait that begins on screen, never one of a tab that is not", () => {
    const looks = new Looks(() => {});
    looks.at(["a"]);
    after(10);
    expect(looks.sees("a", Date.now())).toBe(true);
    expect(looks.sees("b", Date.now())).toBe(false);
  });

  it("starts over after the window was away, and holds what was marked unread", () => {
    const dwell = vi.fn();
    const looks = new Looks(dwell);
    looks.at(["a", "b"]);
    after(SEEN_AFTER_MS);
    looks.unread("a");
    expect(looks.sees("a", Date.now())).toBe(false);
    expect(looks.sees("b", 0)).toBe(true);
    looks.at([]);
    expect(looks.sees("b", 0)).toBe(false);
    looks.at(["a"]);
    after(SEEN_AFTER_MS - 1);
    expect(looks.sees("a", 0)).toBe(false);
    after(1);
    expect(looks.sees("a", 0)).toBe(true);
  });
});

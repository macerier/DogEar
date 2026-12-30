import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkWindows, type LetGo } from "./workWindows";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** Windows that open when the test says so. */
function setup() {
  const log: string[] = [];
  const doors = new Map<string, { open(): void; fail(): void; signal: AbortSignal }>();
  const failed = vi.fn();
  const windows = new WorkWindows((id, signal) => {
    log.push(`open ${id}`);
    return new Promise<LetGo>((done, refuse) => {
      const letGo = async () => void log.push(`let go ${id}`);
      doors.set(id, { open: () => done(letGo), fail: () => refuse(new Error("no")), signal });
    });
  }, failed);
  const settle = () => vi.advanceTimersByTimeAsync(0);
  return { windows, log, doors, failed, settle };
}

describe("the windows on screen", () => {
  it("are opened once and let go once, however often they are named", async () => {
    const { windows, log, doors, settle } = setup();
    windows.follow(["a", "b"]);
    windows.follow(["a", "b"]);
    doors.get("a")!.open();
    doors.get("b")!.open();
    await settle();
    windows.follow(["a", "b"]);
    windows.follow(["b"]);
    windows.follow(["b"]);
    await settle();
    expect(log).toEqual(["open a", "open b", "let go a"]);
    windows.follow([]);
    await settle();
    expect(log.at(-1)).toBe("let go b");
  });

  it("go when they are no longer wanted before they are open", async () => {
    const { windows, log, doors, settle } = setup();
    windows.follow(["a"]);
    windows.follow([]);
    expect(doors.get("a")!.signal.aborted).toBe(true);
    doors.get("a")!.open();
    await settle();
    expect(log).toEqual(["open a", "let go a"]);
  });

  it("are tried again, and given up after that", async () => {
    const { windows, log, doors, failed, settle } = setup();
    windows.follow(["a"]);
    for (const wait of [200, 1000]) {
      doors.get("a")!.fail();
      await vi.advanceTimersByTimeAsync(wait);
    }
    expect(log).toHaveLength(3);
    expect(failed).not.toHaveBeenCalled();
    doors.get("a")!.fail();
    await settle();
    windows.follow(["a"]);
    expect([log.length, failed.mock.calls.length, failed.mock.calls[0][0]]).toEqual([3, 1, "a"]);
  });

  it("are not tried again, nor reported, once unwanted", async () => {
    const { windows, log, doors, failed } = setup();
    windows.follow(["a"]);
    doors.get("a")!.fail();
    windows.follow([]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(log).toEqual(["open a"]);
    expect(failed).not.toHaveBeenCalled();
  });
});

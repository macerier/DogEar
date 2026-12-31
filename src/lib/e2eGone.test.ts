// @vitest-environment node
// @ts-nocheck: a script of Node, whose types the page does not have.
import { describe, expect, it } from "vitest";
import { waitGone, WEBVIEW_LIMIT_MS } from "../../scripts/e2e/lib/gone.mjs";

const webview = { pid: 2, name: "msedgewebview2.exe" };
const shell = { pid: 3, name: "cmd.exe" };

/** A clock that only the sleeps move, and processes that each end at a moment of it. */
function wait(...processes: [{ pid: number; name: string }, number][]) {
  let at = 0;
  const clock = { now: () => at, sleep: async (ms: number) => void (at += ms) };
  const alive = async () => processes.filter(([, until]) => at < until).map(([p]) => p);
  return waitGone(alive, 15_000, clock);
}

describe("waiting for the processes of a test to end", () => {
  it("names what is left, and waits no longer for anything but WebView2", async () => {
    await expect(wait([shell, Infinity], [webview, 20_000])).rejects.toThrow(
      /left: cmd\.exe \(3\), msedgewebview2\.exe \(2\)$/,
    );
    await expect(wait([shell, 20_000])).rejects.toThrow("left: cmd.exe (3)");
  });

  it("gives WebView2 longer, and still fails on one that stays", async () => {
    await expect(wait([webview, 36_000], [shell, 1_000])).resolves.toBe(36_000);
    await expect(wait([webview, WEBVIEW_LIMIT_MS + 1_000])).rejects.toThrow("left: msedgewebview2.exe (2)");
  });
});

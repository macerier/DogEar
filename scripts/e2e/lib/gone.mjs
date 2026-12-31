// Waiting for processes to end, and saying which did not.

// WebView2's processes end by themselves after the application, and late where every processor is
// busy (36 s measured). Only they get longer; one that is still there then is a leak.
export const WEBVIEW_LIMIT_MS = 60_000;

const isWebview = (p) => p.name.toLowerCase() === "msedgewebview2.exe";

/**
 * Resolves with the milliseconds it took, once `alive()` lists nothing. Fails after `timeout` when
 * anything but WebView2 is left, and after the longer limit when only that is.
 */
export async function waitGone(alive, timeout, { now = Date.now, sleep, every = 500 }) {
  const start = now();
  let left;
  let failure;
  for (;;) {
    try {
      left = await alive();
      failure = undefined;
      if (!left.length) return now() - start;
    } catch (error) {
      failure = error;
    }
    const limit = left?.length && left.every(isWebview) ? Math.max(timeout, WEBVIEW_LIMIT_MS) : timeout;
    if (now() - start > limit) break;
    await sleep(every);
  }
  const named = left?.map((p) => `${p.name} (${p.pid})`).join(", ");
  throw new Error(
    `timed out waiting for processes to end${named ? `, left: ${named}` : ""}${failure ? `: ${failure.message}` : ""}`,
  );
}

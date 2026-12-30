// Drives the page of an e2e build over the Chrome DevTools Protocol, on localhost only.
import { check, E2E_EXE, freePort, launch, mainWindow, tree, until, waitExit, win } from "./harness.mjs";

class Cdp {
  constructor(socket) {
    this.socket = socket;
    this.id = 0;
    this.pending = new Map();
    /** Console errors, uncaught exceptions and CSP violations. */
    this.problems = [];
    socket.addEventListener("message", ({ data }) => this.receive(JSON.parse(data)));
    socket.addEventListener("close", () => {
      for (const { fail } of this.pending.values()) fail(new Error("the debugging connection closed"));
    });
  }

  receive({ id, result, error, method, params }) {
    if (id) {
      const call = this.pending.get(id);
      this.pending.delete(id);
      if (error) call?.fail(new Error(error.message));
      else call?.done(result);
    } else if (method === "Runtime.exceptionThrown") {
      this.problems.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text);
    } else if (method === "Runtime.consoleAPICalled" && ["error", "assert"].includes(params.type)) {
      this.problems.push(params.args.map((a) => a.value ?? a.description).join(" "));
    } else if (method === "Log.entryAdded" && (params.entry.level === "error" || /Content Security Policy/i.test(params.entry.text))) {
      this.problems.push(params.entry.text);
    }
  }

  send(method, params = {}) {
    return new Promise((done, fail) => {
      // Sent on a closed socket, it would never be answered nor fail.
      if (this.socket.readyState !== WebSocket.OPEN) return fail(new Error("the debugging connection closed"));
      this.pending.set(++this.id, { done, fail });
      this.socket.send(JSON.stringify({ id: this.id, method, params }));
    });
  }
}

const isMain = (target) => target.url.includes("tauri.localhost");

async function connect(port, wanted = isMain) {
  const target = await until("the debugging port", async () => {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    return list.find((t) => t.type === "page" && wanted(t));
  });
  const cdp = await opened(target.webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await cdp.send("Log.enable");
  return cdp;
}

/**
 * A secondary window, by its id in the state: it takes the place of the application in whatever
 * looks at a page or sends input to it.
 */
export async function windowOf(one, id) {
  const page = await connect(one.port, (t) => t.url === `about:blank#${id}`);
  const there = { ...one, page, id };
  await until("the window to be drawn", () => evaluate(there, "!!document.querySelector('[data-pane-area]')"));
  await evaluate(there, "void Object.assign(window, { __dogear: opener.__dogear, __ui: opener.__ui })");
  return there;
}

/** After its page was lost: to the new one. */
export async function reconnect(one) {
  one.page = await connect(one.port);
  await ready(one);
}

/** The process that draws the pages of the application, asked of its own browser. */
export async function rendererOf(one) {
  const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${one.port}/json/version`)).json();
  const browser = await opened(webSocketDebuggerUrl);
  const { processInfo } = await browser.send("SystemInfo.getProcessInfo");
  browser.socket.close();
  return processInfo.filter((p) => p.type === "renderer").map((p) => p.id);
}

async function opened(url) {
  const socket = new WebSocket(url);
  await new Promise((done, fail) => {
    socket.addEventListener("open", done);
    socket.addEventListener("error", () => fail(new Error("cannot connect to the page")));
  });
  return new Cdp(socket);
}

/** Starts the e2e build and waits for its first state. */
export async function start(stateDir, options = {}) {
  const port = await freePort();
  // Off screen (see harness.mjs) Chromium would take the page for hidden and slow it down.
  const background = process.env.DOGEAR_E2E_BACKGROUND === "1";
  const unthrottled = background
    ? " --disable-features=CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows --disable-renderer-backgrounding"
    : "";
  const app = launch(options.exe ?? E2E_EXE, {
    ...options,
    stateDir,
    env: {
      ...options.env,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1${unthrottled}`,
    },
  });
  const launched = Date.now();
  app.window = await mainWindow(app);
  app.shownAfter = Date.now() - launched;
  app.port = port;
  app.page = await connect(port);
  // The page of a window that was not activated behaves as if it had the focus.
  if (background) await app.page.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await ready(app);
  return app;
}

export async function evaluate(app, expression) {
  const { result, exceptionDetails } = await app.page.send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  return result.value;
}

export const ready = (app) =>
  until("the page to load", () => evaluate(app, "!!window.__dogear && !!__ui().snapshot").catch(async (error) => {
    await evaluate(app, "window.__ui = () => { let s; window.__dogear.state.subscribe((v) => (s = v))(); return s; }");
    throw error;
  }));

export const ui = (app) => evaluate(app, "__ui()");

export async function command(app, name, ...args) {
  const list = args.map((a) => JSON.stringify(a)).join(",");
  await evaluate(app, `__dogear.backend.${name}(${list}).then((s) => __dogear.apply(s))`);
  return (await ui(app)).snapshot;
}

export const project = (snapshot, name) => snapshot.projects.find((p) => p.name === name);

export const running = (app, ids) =>
  until("terminals to run", async () => {
    const { runtime } = await ui(app);
    return ids.every((id) => runtime[id]?.status === "running");
  });

/**
 * What the page hears when the window gets or loses the focus. A window outside the screen has no
 * focus of its own to lose, so the events are sent by hand.
 */
export const windowFocus = (app, focused) =>
  evaluate(app, `void window.dispatchEvent(new Event("${focused ? "focus" : "blur"}"))`);

/** The terminal with the focus. With panes, several are on screen. */
const focused = `document.querySelector('.host > div.terminal[data-tab="' + window.__dogear.terminals?.visibleId + '"]')`;

/** The text of the focused terminal, scrollback included. */
export const screen = (app) =>
  evaluate(
    app,
    `(() => {
      const element = ${focused};
      if (!element) return "";
      const buffer = element.__terminal.buffer.active;
      return Array.from({ length: buffer.length }, (_, i) => buffer.getLine(i).translateToString(true)).join("\\n");
    })()`,
  );

export const sees = (app, pattern, timeout) =>
  until(`${pattern} on screen`, async () => pattern.test(await screen(app)), timeout);

export async function type(app, text) {
  await evaluate(app, "__dogear.focusTerminal(); new Promise((r) => setTimeout(r, 50))");
  await app.page.send("Input.insertText", { text });
  const enter = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 };
  await app.page.send("Input.dispatchKeyEvent", { type: "keyDown", text: "\r", ...enter });
  await app.page.send("Input.dispatchKeyEvent", { type: "keyUp", ...enter });
}

/** One key press through the debugging protocol; `text` makes it also type, as a real key does. */
export async function press(app, key, code, vk, { modifiers = 0, text } = {}) {
  const event = { key, code, windowsVirtualKeyCode: vk, modifiers };
  await app.page.send("Input.dispatchKeyEvent", text ? { type: "keyDown", text, ...event } : { type: "rawKeyDown", ...event });
  await app.page.send("Input.dispatchKeyEvent", { type: "keyUp", ...event });
}

/** As a paste would arrive, without the clipboard. */
export const paste = (app, text) =>
  evaluate(
    app,
    `(async () => {
      __dogear.focusTerminal();
      await new Promise((r) => setTimeout(r, 50));
      const data = new DataTransfer();
      data.setData("text/plain", ${JSON.stringify(text)});
      document.activeElement.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    })()`,
  );

/** Evaluates `body` with `element` and `terminal` of the focused terminal. */
export const onTerminal = (app, body) =>
  evaluate(app, `(() => { const element = ${focused}; const terminal = element.__terminal; ${body} })()`);

/** The buffer of the terminal on screen as the lines that were written: wrapped rows are joined. */
export const logicalLines = (app) =>
  onTerminal(
    app,
    `const buffer = terminal.buffer.active;
     const lines = [];
     for (let i = 0; i < buffer.length; i++) {
       const line = buffer.getLine(i);
       const next = buffer.getLine(i + 1);
       const text = line.translateToString(!next?.isWrapped);
       if (line.isWrapped && lines.length) lines[lines.length - 1] += text;
       else lines.push(text);
     }
     return lines.map((l) => l.trimEnd());`,
  );

export const size = (app) => onTerminal(app, "return { cols: terminal.cols, rows: terminal.rows };");

export async function ctrlC(app) {
  const c = { key: "c", code: "KeyC", windowsVirtualKeyCode: 67, modifiers: 2 };
  await app.page.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...c });
  await app.page.send("Input.dispatchKeyEvent", { type: "keyUp", ...c });
}

/** Shells the application runs in terminals. */
export async function shells(app, name = "cmd.exe") {
  return (await tree(app.pid)).filter((p) => p.name.toLowerCase() === name);
}

export const askToClose = (app) => win("close", app.window.hwnd);

/** Closes an idle application and checks that nothing is left and the page had no problems. */
export async function quit(app) {
  checkPage(app);
  const all = await tree(app.pid);
  await askToClose(app);
  check((await waitExit(app)) === 0, `exit code ${app.exitCode}`);
  return all;
}

export function checkPage(app) {
  check(app.page.problems.length === 0, `page problems: ${app.page.problems.slice(0, 3).join(" | ")}`);
}

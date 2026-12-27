import { Terminal } from "@xterm/xterm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeBackend } from "../testing/fakeBackend";
import { FakeView } from "../testing/fakeView";
import { ACK_STEP, TerminalSession } from "./session";

function setup(backend = new FakeBackend()) {
  const restart = vi.fn();
  const fail = vi.fn();
  let view!: FakeView;
  const session = new TerminalSession("t1", backend, (events) => (view = new FakeView(events)), {
    restart,
    paste: vi.fn(),
    error: fail,
  });
  return { backend, session, view, restart, fail };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("TerminalSession writes", () => {
  it("sends input in order, one call at a time, after the start", async () => {
    const backend = new FakeBackend();
    const order: string[] = [];
    let release!: () => void;
    backend.ptyWrite = async (_, data) => {
      const text = new TextDecoder().decode(data);
      if (text === "a") await new Promise<void>((r) => (release = r));
      order.push(text);
    };
    const { session, view } = setup(backend);
    void session.start(1);
    view.type("a");
    view.type("b");
    await flush();
    expect(order).toEqual([]);
    release();
    await flush();
    expect(order).toEqual(["a", "b"]);
  });

  it("writes a big paste once", async () => {
    const { backend, session, view } = setup();
    await session.start(1);
    const text = "x".repeat(2_000_000);
    session.paste(text);
    await flush();
    expect(backend.writes).toHaveLength(1);
    expect(backend.writes[0].text.length).toBe(text.length);
    expect(view.pasted).toHaveLength(1);
  });
});

describe("TerminalSession output", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("acks parsed bytes in steps and never leaves a remainder behind", async () => {
    const { backend, session, view } = setup();
    await session.start(1);
    const pty = backend.pty("t1")!;
    pty.send(new Uint8Array(ACK_STEP));
    expect(backend.acks).toHaveLength(0);
    view.parse();
    expect(backend.acks.map((a) => a.bytes)).toEqual([ACK_STEP]);
    pty.send(new Uint8Array(100));
    view.parse();
    expect(backend.acks).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(backend.acks.map((a) => a.bytes)).toEqual([ACK_STEP, 100]);
  });

  it("does not ack what an older generation left to parse", async () => {
    const { backend, session, view } = setup();
    await session.start(1);
    backend.pty("t1")!.send(new Uint8Array(ACK_STEP));
    await session.start(2);
    view.parse();
    await vi.advanceTimersByTimeAsync(200);
    expect(backend.acks).toEqual([]);
  });

  it("ignores data of an older generation", async () => {
    const { backend, session, view } = setup();
    await session.start(1);
    const old = backend.pty("t1")!;
    await session.start(2);
    view.written = [];
    old.send("stale");
    backend.pty("t1")!.send("fresh");
    expect(view.written).toEqual(["fresh"]);
  });

  it("ignores data and parse callbacks arriving after disposal", async () => {
    const { backend, session, view } = setup();
    await session.start(1);
    const pty = backend.pty("t1")!;
    pty.send("before");
    session.dispose();
    pty.send("late");
    view.parse();
    await vi.advanceTimersByTimeAsync(200);
    expect(view.disposed).toBe(true);
    expect(view.written).not.toContain("late");
    expect(backend.acks).toHaveLength(0);
  });
});

describe("TerminalSession after the shell ended", () => {
  it("shows a message and restarts on Enter only", async () => {
    const { backend, session, view, restart } = setup();
    await session.start(1);
    session.stop("process exited with code 3");
    expect(view.written.join("")).toContain("process exited with code 3");
    view.type("x");
    await flush();
    expect(restart).not.toHaveBeenCalled();
    view.type("\r");
    expect(restart).toHaveBeenCalledWith("t1");
    expect(backend.writes).toHaveLength(0);
  });

  it("forwards resizes only while running", async () => {
    const { backend, session, view } = setup();
    await session.start(1);
    view.fit();
    await flush();
    session.stop("gone");
    view.fitsTo = { cols: 10, rows: 10 };
    view.fit();
    await flush();
    expect(backend.calls.filter((c) => c[0] === "ptyResize")).toHaveLength(1);
  });
});

describe("TerminalSession resizes", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const sizes = (backend: FakeBackend) =>
    backend.calls.filter((c) => c[0] === "ptyResize").map((c) => c[2]);
  async function running() {
    const all = setup();
    await all.session.start(1);
    const drag = async (cols: number, ms: number) => {
      all.view.fitsTo = { cols, rows: 24 };
      all.view.fit();
      await vi.advanceTimersByTimeAsync(ms);
    };
    return { ...all, drag };
  }

  it("coalesces a drag and always sends the final size", async () => {
    const { backend, drag } = await running();
    for (let cols = 81; cols <= 110; cols++) await drag(cols, 5);
    await vi.advanceTimersByTimeAsync(200);
    const sent = sizes(backend);
    expect(sent.at(-1)).toBe(110);
    expect(sent.length).toBeLessThanOrEqual(5);
  });

  it("sends nothing when the size ends where it was", async () => {
    const { backend, drag } = await running();
    await drag(80, 100);
    expect(sizes(backend)).toEqual([]);
    await drag(90, 10);
    await drag(100, 10);
    await drag(90, 100);
    expect(sizes(backend)).toEqual([90]);
  });
});

describe("TerminalSession restart", () => {
  it("keeps the scrollback and switches off what the dead program left on", async () => {
    const { session, view } = setup();
    await session.start(1);
    const terminal = new Terminal({ cols: 80, rows: 5, allowProposedApi: true });
    const replay = async () => {
      for (const data of view.written.splice(0)) {
        await new Promise<void>((done) => terminal.write(data, done));
      }
    };
    view.written.push("old output\r\n\x1b[?2004h\x1b[?1000h\x1b[?1049h full screen");
    session.stop("process exited with code 1");
    await replay();
    expect(terminal.buffer.active.type).toBe("normal");
    expect(terminal.modes.bracketedPasteMode).toBe(false);
    expect(terminal.modes.mouseTrackingMode).toBe("none");
    await session.start(2);
    await replay();
    const buffer = terminal.buffer.active;
    const lines = Array.from({ length: buffer.length }, (_, i) =>
      buffer.getLine(i)!.translateToString(true),
    );
    expect(lines.join("\n")).toMatch(/old output[^]*exited with code 1[^]*restarted/);
    // The screen the new shell clears holds none of it.
    expect(lines.slice(buffer.baseY).join("")).toBe("");
    expect(buffer.cursorY).toBe(0);
    terminal.dispose();
  });
});

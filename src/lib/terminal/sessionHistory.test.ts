import { describe, expect, it, vi } from "vitest";
import type { StartKind } from "../contract";
import { FakeBackend } from "../testing/fakeBackend";
import { FakeView } from "../testing/fakeView";
import { TerminalManager } from "./manager";

const flush = () => new Promise((r) => setTimeout(r, 0));

async function setup(kind: StartKind = "plain", backend = new FakeBackend()) {
  let view!: FakeView;
  backend.startKinds.t1 = kind;
  const manager = new TerminalManager(
    backend,
    (_, events) => (view = new FakeView(events)),
    { restart: () => {}, paste: () => {}, error: () => {} },
    1,
  );
  const session = manager.ensure("t1");
  await session.start(1);
  const output = async (text: string) => {
    view.text += text;
    backend.pty("t1")!.send(text);
    await manager.saveHistory();
  };
  const run = async () => {
    view.type("\r");
    await flush();
  };
  const stored = () => backend.histories.t1?.text;
  return { backend, manager, session, view, output, run, stored };
}

describe("saved history", () => {
  it("writes the old text before the shell is started", async () => {
    const backend = new FakeBackend();
    backend.histories.t1 = { text: "old", savedAt: 0 };
    const { view } = await setup("plain", backend);
    expect(view.written[0]).toContain("old");
    expect(backend.calls.map((c) => c[0])).toEqual(["historyLoad", "ptyStart"]);
  });

  it("is not read again when the shell restarts in the same terminal", async () => {
    const { backend, session } = await setup();
    await session.start(2);
    expect(backend.calls.filter((c) => c[0] === "historyLoad")).toHaveLength(1);
  });

  it("saves a shell only once something was run in it", async () => {
    const { output, run, stored } = await setup();
    await output("greeting");
    expect(stored()).toBeUndefined();
    await run();
    await output(" more");
    expect(stored()).toBe("greeting more");
  });

  it("saves only when there is new output", async () => {
    const { backend, manager, output, run } = await setup();
    await run();
    await output("a");
    await manager.saveHistory();
    expect(backend.calls.filter((c) => c[0] === "historySave")).toHaveLength(1);
  });

  it("saves the command of a profile without input, and never Claude", async () => {
    const command = await setup("command");
    await command.output("built");
    expect(command.stored()).toBe("built");
    const claude = await setup("claude");
    await claude.run();
    await claude.output("conversation");
    expect(claude.stored()).toBeUndefined();
  });

  it("saves a Claude tab that is left as a shell because the resume failed", async () => {
    const { session, manager, output, stored } = await setup("claude");
    await output("error: no conversation");
    session.resumeFailed(true);
    await manager.saveHistory();
    expect(stored()).toBe("error: no conversation");
  });

  it("reads a tab with a slow read less often, but always at the close", async () => {
    const { backend, manager, view, output, run } = await setup();
    let now = 100_000;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    view.history = async () => {
      now += 1000;
      return view.text;
    };
    const saves = () => backend.calls.filter((c) => c[0] === "historySave").length;
    await run();
    await output("a");
    expect(saves()).toBe(1);
    now += 10_000;
    await output("b");
    expect(saves()).toBe(1);
    now += 40_000;
    await manager.saveHistory();
    expect(saves()).toBe(2);
    await output("c");
    await manager.saveHistory(true);
    expect(saves()).toBe(3);
    clock.mockRestore();
  });

  it("saves the tab on screen first", async () => {
    const { backend, manager, view } = await setup();
    backend.startKinds.t2 = "command";
    const second = manager.ensure("t2");
    await second.start(1);
    manager.show("t2");
    view.type("\r");
    await flush();
    view.text = "behind";
    backend.pty("t1")!.send("x");
    (second.view as FakeView).text = "shown";
    backend.pty("t2")!.send("y");
    await manager.saveHistory();
    expect(backend.calls.filter((c) => c[0] === "historySave").map((c) => c[1])).toEqual(["t2", "t1"]);
  });

  it("does not bring back what was cleared", async () => {
    const { backend, manager, view, output, run, stored } = await setup();
    await run();
    await output("secret");
    await manager.clearHistory(() => backend.historyClear());
    await output("");
    expect(view.forgotten).toBe(1);
    expect(stored()).toBeUndefined();
    await run();
    await output("after");
    expect(stored()).toBe("after");
  });
});

// The fake backend with enough content and a toy shell to look at the interface in a browser.
import type { PtyRef } from "../contract";
import { FakeBackend, makeProject, makeScheme, makeSettings, makeTab } from "./fakeBackend";

export function createDevBackend(): FakeBackend {
  const backend = new FakeBackend(
    [
      makeProject("website", [makeTab("a"), makeTab("b", { profileId: "claude" }), makeTab("c")]),
      makeProject("api-server", [makeTab("d")]),
      makeProject("notes"),
      makeProject("old-archive", [], { missing: true }),
    ],
    makeSettings(),
  );
  backend.busy = { b: ["node.exe", "git.exe"] };
  backend.importPreview = {
    path: "C:\\Users\\you\\AppData\\Local\\Packages\\Invented\\LocalState\\settings.json",
    appearance: {
      fontFamily: "Consolas, monospace",
      fontSize: 16,
      fontWeight: "normal",
      colorScheme: "Invented Light",
      cursorShape: "bar",
      copyOnSelect: true,
      scheme: makeScheme("Invented Light", "#f5f5f0", "#202020"),
    },
  };
  const hour = 3_600_000;
  backend.sessions.website = Array.from({ length: 300 }, (_, i) => ({
    id: `session-${i}`,
    title: i % 7 === 3 ? null : `Invented session ${i + 1}: tidy the checkout form and its tests`,
    lastActivity: new Date(Date.now() - i * i * hour).toISOString(),
    tabId: null,
  }));
  backend.notices = [{ code: "state_corrupt", detail: "A copy was kept next to the state file." }];

  const start = backend.ptyStart.bind(backend);
  backend.ptyStart = async (pty, cols, rows, onData) => {
    const kind = await start(pty, cols, rows, onData);
    const out = backend.pty(pty.tabId)!;
    out.send(`Fake shell of tab ${pty.tabId} (${cols}x${rows})\r\n`);
    out.send("Commands: exit, fail. See https://example.com/docs\r\n> ");
    return kind;
  };
  const lines = new Map<string, string>();
  const write = backend.ptyWrite.bind(backend);
  backend.ptyWrite = async (pty: PtyRef, data: Uint8Array) => {
    await write(pty, data);
    const text = new TextDecoder().decode(data);
    const out = backend.pty(pty.tabId)!;
    if (text !== "\r") {
      lines.set(pty.tabId, (lines.get(pty.tabId) ?? "") + text);
      out.send(text.replaceAll("\x1b", "^[").replaceAll("\r", "\r\n"));
      return;
    }
    const line = lines.get(pty.tabId);
    lines.set(pty.tabId, "");
    if (line === "exit") backend.emitExit(pty.tabId, 0);
    else if (line === "fail") backend.emitExit(pty.tabId, 1);
    else out.send("\r\n> ");
  };
  return backend;
}

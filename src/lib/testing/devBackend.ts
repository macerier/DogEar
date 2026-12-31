// The fake backend with enough content and a toy shell to look at the interface in a browser.
import type { PtyRef } from "../contract";
import { FakeBackend, makeFileTab, makeGroup, makeProject, makeScheme, makeSettings, makeTab } from "./fakeBackend";
import { FakeFiles, makeFormat } from "./fakeFiles";

const SITE = "C:\\work\\website";
const INDEX = `${SITE}\\src\\index.ts`;
const ROUTES = `${SITE}\\src\\routes\\index.ts`;
const STYLES = `${SITE}\\src\\styles.css`;
const README = `${SITE}\\README.md`;
/** Ids of file tabs are UUIDs, as drafts require. */
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

/** A few invented files; the README is unsaved, the routes are unsaved and changed on disk. */
function devFiles(): FakeFiles {
  const files = new FakeFiles({
    [INDEX]: 'import { routes } from "./routes";\n\nexport function start(port = 3000) {\n  console.log(`listening on ${port}`, routes);\n}\n',
    [ROUTES]: 'export const routes = [\n  { path: "/", name: "home" },\n  { path: "/cart", name: "cart" },\n];\n',
    [STYLES]: ".cart {\n  display: grid;\n  gap: 8px;\n}\n",
    [README]: "# Website\n\nAn invented shop, for looking at the interface.\n",
    "C:\\work\\api-server\\main.py": 'print("ready")\n',
    "C:\\work\\notes\\todo.md": "- water the plants\n",
  });
  const draft = (tab: string, path: string, text: string, hash: string) =>
    files.drafts.set(tab, { path, text, format: makeFormat(), base: { modified: 0, size: text.length, hash } });
  void files.fileStamp(README).then((stamp) => {
    draft(id(3), README, "# Website\n\nAn invented shop. Not saved yet.\n", stamp!.hash);
  });
  draft(id(2), ROUTES, 'export const routes = [\n  { path: "/", name: "start" },\n];\n', "stale");
  return files;
}

export function createDevBackend(): { backend: FakeBackend; files: FakeFiles } {
  const tabs = [
    makeTab("a"),
    makeTab("b", { profileId: "claude", groupId: "shop" }),
    makeFileTab(id(1), INDEX, { groupId: "shop" }),
    makeFileTab(id(2), ROUTES, { groupId: "shop" }),
    makeFileTab(id(3), README),
    makeTab("c"),
    makeFileTab(id(4), STYLES),
  ];
  const backend = new FakeBackend(
    [
      makeProject("website", tabs, {
        activeTabId: id(2),
        groups: [makeGroup("shop", { name: "shop", color: "#5fae7a" })],
      }),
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
  for (let i = 0; i < 300; i += 3) {
    backend.said[`session-${i}`] =
      "The coupon field loses its value when the basket is emptied; the ședință notes say to keep it.";
  }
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
  // From the console: `__fake.emitClose({ busy: [] })` asks to close the window.
  Object.assign(globalThis, { __fake: backend });
  return { backend, files: devFiles() };
}

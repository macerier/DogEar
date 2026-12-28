import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Draft, TextFormat } from "./contract";
import { createTauriFiles } from "./tauri";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

const format: TextFormat = { encoding: "utf-8", eol: "lf", oddBreaks: [] };
const draft: Draft = { path: "C:\\p\\a", text: "x", format, base: null };

beforeEach(() => vi.mocked(invoke).mockClear());

describe("the file backend over Tauri", () => {
  it("names every command and argument as Rust does", async () => {
    const files = createTauriFiles();
    await files.dirList("r", "d");
    await files.fileOpen("p");
    await files.fileStamp("p");
    await files.fileSave("p", "t", format, null);
    await files.fileCreate("d", "n");
    await files.pathRename("p", "n");
    await files.pathRecycle("p");
    await files.pathReveal("p");
    await files.filesWatch(null, ["f"], ["s"]);
    await files.quickOpenStart("r");
    await files.quickOpenQuery("q", 5);
    await files.quickOpenEnd();
    await files.pathsResolve("c", ["x"]);
    await files.draftLoad("id");
    await files.draftSave("id", draft);
    await files.draftDelete("id");
    expect(vi.mocked(invoke).mock.calls).toEqual([
      ["dir_list", { root: "r", dir: "d" }],
      ["file_open", { path: "p" }],
      ["file_stamp", { path: "p" }],
      ["file_save", { path: "p", text: "t", format, expected: null }],
      ["file_create", { dir: "d", name: "n" }],
      ["path_rename", { path: "p", name: "n" }],
      ["path_recycle", { path: "p" }],
      ["path_reveal", { path: "p" }],
      ["files_watch", { root: null, files: ["f"], shown: ["s"] }],
      ["quick_open_start", { root: "r" }],
      ["quick_open_query", { query: "q", limit: 5 }],
      ["quick_open_end"],
      ["paths_resolve", { cwd: "c", candidates: ["x"] }],
      ["draft_load", { tabId: "id" }],
      ["draft_save", { tabId: "id", draft }],
      ["draft_delete", { tabId: "id" }],
    ]);
  });

  it("sends one watch at a time, so that the last one asked for wins", async () => {
    let finish!: (reason: unknown) => void;
    vi.mocked(invoke).mockImplementationOnce(() => new Promise((_, fail) => (finish = fail)));
    const files = createTauriFiles();
    const first = files.filesWatch("a", [], []).catch((error) => error);
    const second = files.filesWatch("b", [], []);
    await Promise.resolve();
    expect(invoke).toHaveBeenCalledTimes(1);
    finish("gone");
    expect(await first).toBe("gone");
    await second;
    expect(invoke).toHaveBeenLastCalledWith("files_watch", { root: "b", files: [], shown: [] });
  });

  describe("quick open", () => {
    const sent = () => vi.mocked(invoke).mock.calls.map(([name]) => name);
    const later = () => {
      let done!: (value?: unknown) => void;
      vi.mocked(invoke).mockImplementationOnce(() => new Promise((answer) => (done = answer)));
      return (value?: unknown) => done(value);
    };
    const turn = () => new Promise((done) => setTimeout(done));

    it("sends an end at once, and the next start only after it", async () => {
      const files = createTauriFiles();
      later();
      void files.quickOpenStart("a");
      const ended = later();
      void files.quickOpenEnd();
      expect(sent()).toEqual(["quick_open_start", "quick_open_end"]);
      const next = files.quickOpenStart("b");
      await turn();
      expect(sent()).toHaveLength(2);
      ended();
      await next;
      expect(invoke).toHaveBeenLastCalledWith("quick_open_start", { root: "b" });
    });

    it("does not send a start that was ended while it waited", async () => {
      const files = createTauriFiles();
      const ended = later();
      void files.quickOpenEnd();
      const given = files.quickOpenStart("a").catch((error) => error);
      void files.quickOpenEnd();
      ended();
      expect(await given).toBe("cancelled");
      expect(sent()).toEqual(["quick_open_end", "quick_open_end"]);
    });

    it("ends again a list that came although it had been ended", async () => {
      const files = createTauriFiles();
      const listed = later();
      const started = files.quickOpenStart("a");
      await files.quickOpenEnd();
      listed({ count: 1, truncated: false });
      await started;
      expect(sent()).toEqual(["quick_open_start", "quick_open_end", "quick_open_end"]);
    });

    it("leaves a newer list alone when an older one comes late", async () => {
      const files = createTauriFiles();
      const listed = later();
      const first = files.quickOpenStart("a");
      await files.quickOpenEnd();
      await files.quickOpenStart("b");
      listed({ count: 1, truncated: false });
      await first;
      expect(sent()).toEqual(["quick_open_start", "quick_open_end", "quick_open_start"]);
    });
  });

  it("hands over the payload of a change", async () => {
    const handler = vi.fn();
    await createTauriFiles().onFilesChanged(handler);
    const [name, listener] = vi.mocked(listen).mock.calls[0];
    listener({ payload: { paths: ["a"], rescan: false } } as never);
    expect(name).toBe("files-changed");
    expect(handler).toHaveBeenCalledWith({ paths: ["a"], rescan: false });
  });
});

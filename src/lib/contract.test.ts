import { invoke } from "@tauri-apps/api/core";
import { describe, expect, it, vi } from "vitest";
import { tauriBackend } from "./contract";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), Channel: class {} }));

describe("tauriBackend", () => {
  it("sends terminal input as a raw body with identifying headers", async () => {
    const data = new Uint8Array([1, 2, 3]);
    await tauriBackend.ptyWrite({ tabId: "tab", generation: 2 }, data);
    expect(invoke).toHaveBeenCalledWith("pty_write", data, {
      headers: { "x-tab": "tab", "x-generation": "2" },
    });
  });

  it("names the arguments of the pane commands as Rust does", async () => {
    const sent = async (call: Promise<unknown>) => (await call, vi.mocked(invoke).mock.lastCall);
    expect(await sent(tauriBackend.paneSplit("t", "left", "n"))).toEqual([
      "pane_split",
      { target: "t", side: "left", tab: "n" },
    ]);
    expect(await sent(tauriBackend.panePlace("t", "n"))).toEqual(["pane_place", { target: "t", tab: "n" }]);
    expect(await sent(tauriBackend.paneClose("n"))).toEqual(["pane_close", { tab: "n" }]);
    expect(await sent(tauriBackend.panesResize({ project: "p" }, [0], [0.5, 0.5]))).toEqual([
      "panes_resize",
      { area: { project: "p" }, path: [0], sizes: [0.5, 0.5] },
    ]);
    const at = { split: { target: "t", side: "down" } } as const;
    expect(await sent(tauriBackend.tabCreate("p", null, null, undefined, at))).toEqual([
      "tab_create",
      { projectId: "p", profileId: null, groupId: null, cwd: undefined, at },
    ]);
    expect(await sent(tauriBackend.fileTabOpen("p", "C:\\f", null, "n", "active"))).toEqual([
      "file_tab_open",
      { projectId: "p", path: "C:\\f", groupId: null, tabId: "n", at: "active" },
    ]);
  });
});

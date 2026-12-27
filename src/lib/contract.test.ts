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
});

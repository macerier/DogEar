import { describe, expect, it } from "vitest";
import { get } from "svelte/store";
import { FakeBackend } from "../testing/fakeBackend";
import { describeHook, HookPanel, withContext } from "./hookPanel";

async function setup() {
  const backend = new FakeBackend();
  const panel = new HookPanel(backend);
  await panel.load();
  return { backend, panel, state: () => get(panel.state) };
}
const applies = (b: FakeBackend) => b.calls.filter((c) => c[0] === "hookApply").length;

describe("HookPanel", () => {
  it("previews, applies on confirmation and reports the backup", async () => {
    const { backend, panel, state } = await setup();
    expect(state().status?.state).toBe("missing");
    await panel.preview("install");
    expect(state().preview?.action).toBe("install");
    expect(applies(backend)).toBe(0);
    await panel.confirm();
    expect(state().status?.state).toBe("installed");
    expect(state().preview).toBeNull();
    expect(state().applied?.backupPath).toContain("dogear-backup");
  });

  it("can not be cancelled while it works", async () => {
    const { panel, state } = await setup();
    await panel.preview("install");
    const applying = panel.confirm();
    panel.cancel();
    expect(state().preview).not.toBeNull();
    await applying;
    expect(state().applied?.action).toBe("install");
  });

  it("writes nothing when cancelled", async () => {
    const { backend, panel, state } = await setup();
    await panel.preview("install");
    panel.cancel();
    await panel.confirm();
    expect(state().preview).toBeNull();
    expect(applies(backend)).toBe(0);
  });

  it("offers a new preview when the file changed since the last one", async () => {
    const { backend, panel, state } = await setup();
    await panel.preview("install");
    backend.hookFileChanged();
    await panel.confirm();
    expect(state()).toMatchObject({ preview: null, stale: "install" });
    expect(state().error).toContain("changed");
    await panel.preview("install");
    expect(state()).toMatchObject({ stale: null, error: "" });
    await panel.confirm();
    expect(state().status?.state).toBe("installed");
  });

  it("keeps the preview and the error when applying fails for another reason", async () => {
    const { backend, panel, state } = await setup();
    await panel.preview("install");
    backend.failing.add("hookApply");
    await panel.confirm();
    expect(state().error).toContain("hookApply failed");
    expect(state().preview).not.toBeNull();
    expect(state().stale).toBeNull();
    expect(state().busy).toBe(false);
  });

  it("shows why the status or the preview could not be read", async () => {
    const { backend, panel, state } = await setup();
    backend.failing.add("hookPreview");
    await panel.preview("install");
    expect(state().error).toContain("hookPreview failed");
    backend.failing.add("hookStatus");
    await panel.load();
    expect(state().error).toContain("hookStatus failed");
  });
});

describe("describeHook", () => {
  const status = { settingsPath: "p", detail: "", hooksDisabled: false };

  it("says what each state means and which actions make sense", () => {
    expect(describeHook({ ...status, state: "missing" }).actions).toEqual([["install", "Install"]]);
    expect(describeHook({ ...status, state: "installed" }).actions).toEqual([["uninstall", "Uninstall"]]);
    expect(describeHook({ ...status, state: "outdated" }).actions).toEqual([
      ["install", "Update"],
      ["uninstall", "Uninstall"],
    ]);
    expect(describeHook({ ...status, state: "unreadable" }).actions).toEqual([]);
  });

  it("is neutral while it is not installed", () => {
    const off = describeHook({ ...status, state: "missing", hooksDisabled: true });
    expect(off.text).toContain("Off.");
    expect(off.warning).toBe("");
  });

  it("warns that nothing runs while hooks are disabled", () => {
    expect(describeHook({ ...status, state: "installed", hooksDisabled: true }).warning).toContain(
      "disableAllHooks",
    );
    expect(describeHook({ ...status, state: "installed" }).warning).toBe("");
  });
});

describe("withContext", () => {
  const same = (n: number) => Array.from({ length: n }, (_, i) => ({ kind: "same" as const, text: `${i}` }));

  it("keeps a few lines around each change and marks what is left out", () => {
    const lines = [...same(10), { kind: "add" as const, text: "new" }, ...same(10)];
    const shown = withContext(lines, 2).map((l) => (l ? l.text : "..."));
    expect(shown).toEqual(["...", "8", "9", "new", "0", "1", "..."]);
  });

  it("is empty when nothing changes", () => {
    expect(withContext(same(5), 2)).toEqual([]);
  });
});

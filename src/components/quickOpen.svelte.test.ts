import { mount, tick, unmount } from "svelte";
import { describe, expect, it, vi } from "vitest";
import type { Snapshot } from "../lib/contract";
import { FakeFiles } from "../lib/testing/fakeFiles";
import QuickOpen from "./QuickOpen.svelte";

const settle = async () => {
  await new Promise((done) => setTimeout(done, 5));
  await tick();
};

describe("QuickOpen", () => {
  it("highlights matches, opens on Enter, gives the focus back and ends the list", async () => {
    const outside = document.body.appendChild(document.createElement("button"));
    outside.focus();
    const files = new FakeFiles({ "C:\\app\\src\\main.ts": "" });
    const onopen = vi.fn(() => expect(document.activeElement).toBe(outside));
    const onclose = vi.fn();
    const box = mount(QuickOpen, {
      target: document.body,
      props: { files, root: "C:\\app", onopen, onclose },
    });
    await settle();
    const input = document.querySelector("input")!;
    expect(document.activeElement).toBe(input);
    input.value = "main:4";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
    expect(document.querySelector("mark")!.textContent).toBe("main");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await settle();
    expect(onclose).toHaveBeenCalled();
    expect(onopen).toHaveBeenCalledWith({ path: "C:\\app\\src\\main.ts", line: 4, column: null });
    unmount(box);
    await settle();
    expect(files.calls.at(-1)![0]).toBe("quickOpenEnd");
    document.body.innerHTML = "";
  });

  it("lists projects and tabs under the files, jumps to them with Tab and goes there", async () => {
    const files = new FakeFiles({ "C:\\app\\shop.ts": "" });
    const project = (id: string, tabs: object[]) =>
      ({ id, name: id, path: `C:\\${id}`, activeTabId: null, tabs, groups: [], projectGroupId: null });
    const tab = { id: "t", profileId: "shell", title: "shop server", groupId: null, file: null };
    const snapshot = { projectGroups: [], projects: [project("app", [tab]), project("shop", [])] } as unknown as Snapshot;
    const onopen = vi.fn();
    const ongo = vi.fn();
    const box = mount(QuickOpen, {
      target: document.body,
      props: { files, root: "C:\\app", snapshot, projectId: "app", onopen, ongo, onclose: () => {} },
    });
    await settle();
    const input = document.querySelector("input")!;
    const press = (key: string) => input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    const chosen = () => document.querySelector("[aria-selected='true']")!.textContent!.replace(/\s+/g, " ").trim();
    expect(document.querySelectorAll("[role=group]")).toHaveLength(1);
    input.value = "shop";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
    expect([...document.querySelectorAll("[role=group]")].map((g) => g.getAttribute("aria-label"))).toEqual([
      "Files",
      "Projects",
      "Tabs",
    ]);
    expect(chosen()).toContain("shop.ts");
    press("Tab");
    await tick();
    expect(chosen()).toContain("C:\\shop");
    press("Enter");
    await settle();
    expect(ongo).toHaveBeenCalledWith(expect.objectContaining({ key: "project:shop" }));
    expect(onopen).not.toHaveBeenCalled();
    unmount(box);
    document.body.innerHTML = "";
  });
});

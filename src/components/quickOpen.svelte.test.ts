import { mount, tick, unmount } from "svelte";
import { describe, expect, it, vi } from "vitest";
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
});

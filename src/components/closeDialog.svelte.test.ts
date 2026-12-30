// The buttons of a question that took the place of another, and its texts for one.
import { describe, expect, it } from "vitest";
import { mount, tick } from "svelte";
import { FakeBackend, makeProject, makeTab } from "../lib/testing/fakeBackend";
import { FakeFiles } from "../lib/testing/fakeFiles";
import { FakeView } from "../lib/testing/fakeView";
import { AppController } from "../lib/state/controller";
import Dialogs from "./Dialogs.svelte";

async function shown() {
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  const backend = new FakeBackend([makeProject("p", [makeTab("a")])]);
  const app = new AppController(backend, (_, events, size) => new FakeView(events, size), new FakeFiles());
  await app.boot();
  document.body.innerHTML = "";
  mount(Dialogs, { target: document.body, props: { app } });
  const ask = async (dialog: object) => {
    app.state.update((s) => ({ ...s, dialog: dialog as never }));
    await tick();
  };
  const click = (label: string, detail: number) =>
    [...document.querySelectorAll<HTMLButtonElement>("dialog button")]
      .find((b) => b.textContent!.trim() === label)!
      .dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail }));
  const text = () => document.querySelector("dialog")!.textContent!.replace(/\s+/g, " ");
  return { app, ask, click, text };
}

describe("the question about closing", () => {
  it("is not answered by the second click of a double click", async () => {
    const all = await shown();
    let answered = 0;
    all.app.discardDialog = async () => void answered++;
    await all.ask({ type: "closeApp", items: [], files: ["a.txt"], keep: "failed" });
    all.click("Close without saving", 2);
    expect(answered).toBe(0);
    all.click("Close without saving", 1);
    // By the keyboard.
    all.click("Close without saving", 0);
    expect(answered).toBe(2);
  });

  it("speaks of one process, and says what becomes of a deleted text", async () => {
    const all = await shown();
    await all.ask({ type: "closeApp", items: [{ label: "p: Terminal", processes: ["node.exe"] }] });
    expect(all.text()).toContain("This process is still running and will be stopped:");
    await all.ask({ type: "closeApp", items: [], gone: ["p: one.txt"], keep: "lost" });
    expect(all.text()).toContain("closing loses this text.");
  });

  it("speaks of one session", async () => {
    const all = await shown();
    const item = { id: "a", name: "A", project: "p", indicator: "working", label: "Working", idle: null, processes: [] };
    await all.ask({ type: "closeSessions", hours: null, items: [item] });
    expect(all.text()).toContain("It is still working or needs your answer.");
  });
});

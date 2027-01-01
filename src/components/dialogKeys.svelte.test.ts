// Which button of a question has the focus, and which keys may answer it.
import { afterEach, describe, expect, it, vi } from "vitest";
import { mount, tick, unmount } from "svelte";
import { FakeBackend, makeProject, makeTab } from "../lib/testing/fakeBackend";
import { FakeFiles } from "../lib/testing/fakeFiles";
import { FakeView } from "../lib/testing/fakeView";
import { AppController } from "../lib/state/controller";
import Dialogs from "./Dialogs.svelte";
import { SETTLE_MS } from "./dialogKeys";

let mounted: Record<string, unknown> | undefined;
afterEach(() => {
  if (mounted) void unmount(mounted);
  mounted = undefined;
  vi.restoreAllMocks();
});

async function shown(dialog: object) {
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  const clock = vi.spyOn(window.performance, "now").mockReturnValue(1000);
  const backend = new FakeBackend([makeProject("p", [makeTab("a")])]);
  const app = new AppController(backend, (_, events, size) => new FakeView(events, size), new FakeFiles());
  await app.boot();
  document.body.innerHTML = "";
  mounted = mount(Dialogs, { target: document.body, props: { app } });
  app.state.update((s) => ({ ...s, dialog: dialog as never }));
  await tick();
  const focused = () => document.activeElement!.textContent!.trim();
  let pressedAt = 1000;
  const later = () => {
    pressedAt = 1000 + SETTLE_MS;
    clock.mockReturnValue(pressedAt);
  };
  /** True when the key is left to do what it does. */
  const key = (type: "keydown" | "keyup", name: string, extra: KeyboardEventInit = {}, at = pressedAt) => {
    const event = new KeyboardEvent(type, { key: name, bubbles: true, cancelable: true, ...extra });
    Object.defineProperty(event, "timeStamp", { value: at });
    return document.activeElement!.dispatchEvent(event);
  };
  return { app, focused, later, key };
}

const closeTab = { type: "closeTab", items: [{ label: "p: Terminal", processes: ["node.exe"] }] };

describe("the keys of a question", () => {
  it("start on the action, or on Cancel where the action must be meant", async () => {
    expect((await shown(closeTab)).focused()).toBe("Close terminal");
    expect((await shown({ type: "runFile", path: "C:\\a\\b.cmd" })).focused()).toBe("Cancel");
    expect((await shown({ type: "closeApp", items: [], files: ["a.txt"] })).focused()).toBe("Save all and close");
  });

  it("shows the name of a file that would run with nothing hidden in it", async () => {
    await shown({ type: "runFile", path: "C:\\a\\x\u202Etxt.exe" });
    const dialog = document.querySelector("dialog")!;
    expect(dialog.querySelector("h1")!.textContent!.trim()).toBe("This will run the file");
    expect(dialog.querySelector("strong")!.textContent).toBe("x[U+202E]txt.exe");
    expect([...dialog.querySelectorAll("button")].map((b) => b.textContent!.trim())).toEqual(["Cancel", "Run"]);
  });

  it("ignore Enter and Space that come too soon or repeat", async () => {
    const all = await shown(closeTab);
    for (const name of ["Enter", " "]) {
      expect(all.key("keydown", name)).toBe(false);
      expect(all.key("keyup", name)).toBe(false);
    }
    // Held since before the question: only repeats, then the release.
    all.later();
    for (const name of ["Enter", " "]) {
      expect(all.key("keydown", name, { repeat: true })).toBe(false);
      expect(all.key("keyup", name)).toBe(false);
    }
    for (const name of ["Enter", " "]) {
      expect(all.key("keydown", name)).toBe(true);
      expect(all.key("keyup", name)).toBe(true);
    }
  });

  it("are judged by when they were pressed, not by when the page came to them", async () => {
    const all = await shown(closeTab);
    all.later();
    expect(all.key("keydown", "Enter", {}, 1050)).toBe(false);
    expect(all.key("keyup", "Enter")).toBe(false);
  });

  it("do not count a press that began too soon when it is let go late", async () => {
    const all = await shown(closeTab);
    all.key("keydown", " ");
    all.later();
    expect(all.key("keyup", " ")).toBe(false);
  });

  it("leave Escape and Tab alone", async () => {
    const all = await shown(closeTab);
    expect(all.key("keydown", "Escape")).toBe(true);
    expect(all.key("keydown", "Tab")).toBe(true);
  });

  it("stay where they are when a choice is made about background sessions", async () => {
    const behind = { items: [{ label: "p: Claude", activity: "working", tabIds: ["a"] }], stop: false };
    await shown({ ...closeTab, behind });
    const radio = document.querySelectorAll<HTMLInputElement>("dialog input[type=radio]")[1];
    radio.focus();
    radio.click();
    await tick();
    expect(document.activeElement).toBe(radio);
    expect(radio.isConnected).toBe(true);
  });
});

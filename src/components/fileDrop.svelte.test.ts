// A refusal that comes late over a newer drag, and what the question of a copy says.
import { flushSync, mount, unmount } from "svelte";
import { writable } from "svelte/store";
import { afterEach, describe, expect, it } from "vitest";
import type { FileDrag } from "../lib/contract";
import type { AppController } from "../lib/state/controller";
import Dialogs from "./Dialogs.svelte";
import FileDrop from "./FileDrop.svelte";

let component: Record<string, unknown> | undefined;
afterEach(async () => {
  if (component) await unmount(component);
  component = undefined;
  document.body.innerHTML = "";
});

describe("a slow refusal of a drop", () => {
  it.each([false, true])("is said unless another drag came meanwhile: %s", async (meanwhile) => {
    let emit!: (drag: FileDrag) => void;
    let refuse!: (refusal: string) => void;
    const app = {
      state: writable({}),
      main: { page: document },
      tree: {},
      onFileDrag: async (handler: (drag: FileDrag) => void) => {
        emit = handler;
        return () => {};
      },
      ownDragOf: () => null,
      localKinds: async () => null,
      dropOffer: (zone: string) => ({ zone, action: "open", label: "Open" }),
      dropFiles: () => new Promise<string>((done) => (refuse = done)),
    };
    const zone = document.body.appendChild(document.createElement("div"));
    zone.dataset.dropZone = "tabs";
    zone.getBoundingClientRect = () => ({ left: 0, top: 0, right: 100, bottom: 100 }) as DOMRect;
    component = mount(FileDrop, { target: document.body, props: { app: app as unknown as AppController } });
    flushSync();

    const at = { x: 10, y: 10 };
    emit({ type: "enter", paths: ["C:\\a"], ...at });
    emit({ type: "drop", paths: ["C:\\a"], ...at });
    if (meanwhile) emit({ type: "enter", paths: ["C:\\b"], ...at });
    refuse("Only files can be opened");
    await new Promise((done) => setTimeout(done));
    flushSync();
    const hint = document.querySelector(".drop-target")?.textContent?.trim();
    expect(hint).toBe(meanwhile ? "Open" : "Only files can be opened");
  });
});

describe("the question of a copy", () => {
  it("names the files with unsaved text and says it is kept", async () => {
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.open = true;
    };
    const dialog = {
      type: "copyInto",
      name: "src",
      conflicts: ["C:\\p\\src\\pic.png", "C:\\p\\src\\note.txt"],
      merged: [],
      refused: [],
      dirty: ["C:\\p\\src\\note.txt"],
    };
    const app = { state: writable({ dialog }) } as unknown as AppController;
    component = mount(Dialogs, { target: document.body, props: { app } });
    flushSync();
    const warning = document.querySelector("dialog .warning")!;
    expect(warning.textContent).toContain("stays in the tab");
    expect(warning.nextElementSibling!.textContent!.trim()).toBe("note.txt");
  });
});

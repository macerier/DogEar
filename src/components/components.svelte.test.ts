// Behaviour that lives in the components themselves.
import { flushSync, mount, unmount } from "svelte";
import { get } from "svelte/store";
import { afterEach, describe, expect, it } from "vitest";
import { AppController } from "../lib/state/controller";
import { FakeBackend } from "../lib/testing/fakeBackend";
import { FakeView } from "../lib/testing/fakeView";
import Dialogs from "./Dialogs.svelte";
import HookSettings from "./HookSettings.svelte";
import ProfileSettings from "./ProfileSettings.svelte";
import RenameInput from "./RenameInput.svelte";
import { FakeFiles } from "../lib/testing/fakeFiles";

const flush = async () => {
  await new Promise((r) => setTimeout(r, 0));
  flushSync();
};
const mounted: Record<string, unknown>[] = [];
// jsdom has neither.
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.open = true;
};
globalThis.CSS ??= { escape: (text: string) => text } as typeof CSS;
afterEach(async () => {
  for (const component of mounted.splice(0)) await unmount(component);
  document.body.innerHTML = "";
});

const button = (label: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent!.trim() === label)!;

/** A backend whose next `hookApply` waits to be released. */
function slowApply() {
  const backend = new FakeBackend();
  const apply = backend.hookApply.bind(backend);
  let release = () => {};
  backend.hookApply = async (action, fingerprint) => {
    await new Promise<void>((r) => (release = r));
    return apply(action, fingerprint);
  };
  const app = new AppController(backend, (_, events, size) => new FakeView(events, size), new FakeFiles());
  return { app, backend, release: () => release() };
}

async function open(app: AppController) {
  const component = mount(HookSettings, { target: document.body, props: { app } });
  mounted.push(component);
  await flush();
  return component;
}

describe("RenameInput", () => {
  it("keeps what is being typed when the automatic title changes", async () => {
    const props = $state({ value: "Claude 1", label: "Tab title", done: () => {} });
    mounted.push(mount(RenameInput, { target: document.body, props }));
    await flush();
    const input = document.querySelector("input")!;
    input.value = "My name";
    props.value = "Claude";
    flushSync();
    expect(input.value).toBe("My name");
  });
});

describe("HookSettings", () => {
  async function confirming() {
    const slow = slowApply();
    const component = await open(slow.app);
    button("Install").click();
    await flush();
    button("Confirm installation").click();
    await flush();
    return { ...slow, component };
  }

  it("starts the focus on the button that confirms", async () => {
    await open(slowApply().app);
    button("Install").focus();
    button("Install").click();
    await flush();
    await flush();
    expect(document.activeElement).toBe(button("Confirm installation"));
  });

  it("can not be cancelled while it writes", async () => {
    const { release } = await confirming();
    expect(button("Cancel").disabled).toBe(true);
    release();
    await flush();
  });

  it("still shows the outcome after the view was closed and opened again", async () => {
    const { app, release } = await confirming();
    await unmount(mounted.pop()!);
    release();
    await flush();
    await open(app);
    expect(document.body.textContent).toContain("Done.");
  });

  it("still shows a refusal after the view was closed and opened again", async () => {
    const { app, backend, release } = await confirming();
    await unmount(mounted.pop()!);
    backend.hookFileChanged();
    release();
    await flush();
    await open(app);
    expect(document.body.textContent).toContain("Nothing was written");
    expect(document.querySelector("[role=alert]")).not.toBeNull();
  });

  it("leaves the focus where the user is typing", async () => {
    const { app } = slowApply();
    await open(app);
    const input = document.body.appendChild(document.createElement("input"));
    button("Check again").click();
    input.focus();
    await flush();
    await flush();
    expect(document.activeElement).toBe(input);
    expect(get(app.state).settingsOpen).toBe(false);
  });
});

describe("ProfileSettings", () => {
  async function shown() {
    const backend = new FakeBackend();
    const app = new AppController(backend, (_, events, size) => new FakeView(events, size), new FakeFiles());
    await app.boot();
    await flush();
    const component = mount(ProfileSettings, { target: document.body, props: { app } });
    mounted.push(component, mount(Dialogs, { target: document.body, props: { app } }));
    await flush();
    return { app, backend, component };
  }
  const labelled = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
  const type = (input: HTMLInputElement, value: string) => {
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
  };
  const names = () => [...document.querySelectorAll("li .name")].map((n) => n.textContent);

  it("adds and removes variables, offers a custom colour and saves", async () => {
    const { app, backend } = await shown();
    backend.settings.profiles[1].color = "#123456";
    await app.saveSettings(structuredClone(backend.settings));
    labelled("Edit Claude").click();
    await flush();
    expect(labelled("Custom #123456")).not.toBeNull();
    button("+ Add variable").click();
    await flush();
    expect(document.activeElement).toBe(labelled("Name of variable 1"));
    type(labelled("Name of variable 1") as HTMLInputElement, "A");
    type(labelled("Value of variable 1") as HTMLInputElement, "1");
    button("+ Add variable").click();
    await flush();
    labelled("Remove variable 2").click();
    await flush();
    button("Save profile").click();
    await flush();
    await flush();
    expect(get(app.state).settings!.profiles[1]).toMatchObject({ env: { A: "1" }, color: "#123456" });
    expect(document.querySelector("form")).toBeNull();
    expect(document.activeElement).toBe(labelled("Edit Claude"));
  });

  it("keeps the templates under a closed Advanced part unless one was changed", async () => {
    const { app, backend } = await shown();
    const advanced = () => document.querySelector("details")!;
    labelled("Edit Claude").click();
    await flush();
    expect(advanced().open).toBe(false);
    expect(advanced().textContent).toContain("{claude_args}");
    button("Cancel").click();
    await flush();
    backend.settings.profiles[1].launchTemplate = "{command}";
    await app.saveSettings(structuredClone(backend.settings));
    labelled("Edit Claude").click();
    await flush();
    expect(advanced().open).toBe(true);
  });

  it("gives Shell no command and no way to be deleted", async () => {
    await shown();
    expect((labelled("Delete Shell") as HTMLButtonElement).disabled).toBe(true);
    labelled("Edit Shell").click();
    await flush();
    expect(document.querySelector("form")!.textContent).not.toContain("Command");
  });

  it("reorders with its buttons and keeps the keyboard on the moved row", async () => {
    await shown();
    labelled("Move Claude up").click();
    await flush();
    await flush();
    expect(names()).toEqual(["Claude", "Shell"]);
    // It can go no further up, so the other button takes the focus.
    expect(document.activeElement).toBe(labelled("Move Claude down"));
  });

  it("returns the focus when a deletion is cancelled", async () => {
    const { app } = await shown();
    labelled("Delete Claude").click();
    await flush();
    expect(document.body.textContent).toContain("No open tab uses it.");
    app.cancelDialog();
    await flush();
    await flush();
    expect(document.activeElement).toBe(labelled("Delete Claude"));
  });
});

describe("closing with unsaved text", () => {
  it.each([
    [undefined, "Close and keep for next time", "comes back when DogEar starts again"],
    ["off" as const, "Close and lose the unsaved text", "would not come back"],
    ["failed" as const, "Close without saving", "may not come back"],
    ["lost" as const, "Close without saving", "closing without saving loses it"],
  ])("says what happens to it when keeping is %s", async (keep, label, words) => {
    const app = new AppController(new FakeBackend(), (_, events, size) => new FakeView(events, size), new FakeFiles());
    await app.boot();
    await flush();
    mounted.push(mount(Dialogs, { target: document.body, props: { app } }));
    app.state.update((s) => ({ ...s, dialog: { type: "closeApp", items: [], files: ["a.txt"], keep } }));
    await flush();
    expect(button(label)).toBeDefined();
    expect(document.querySelector("dialog")!.textContent).toContain(words);
  });

  it("lists the files whose only copy would go", async () => {
    const app = new AppController(new FakeBackend(), (_, events, size) => new FakeView(events, size), new FakeFiles());
    await app.boot();
    await flush();
    mounted.push(mount(Dialogs, { target: document.body, props: { app } }));
    const rows = (...labels: string[]) => labels.map((label) => ({ id: label, label }));
    const kind = (...labels: string[]) => ({
      ...{ kind: "gone" as const, title: "These files were deleted on disk. Their text exists only here, and closing loses it:" },
      ...{ alone: "was deleted on disk. Its text exists only here, and closing loses it.", rows: rows(...labels) },
    });
    const dialog = { type: "closeGroup" as const, name: "g", tabs: 2, kinds: [kind("a.txt")] };
    app.state.update((s) => ({ ...s, dialog }));
    await flush();
    expect(document.querySelector("dialog")!.textContent).toContain("a.txt was deleted on disk. Its text exists only here, and closing loses it.");
    expect(button("Close group")).toBeDefined();
    expect(button("Cancel")).toBeDefined();
    app.state.update((s) => ({ ...s, dialog: { ...dialog, kinds: [kind("a.txt", "b.txt")] } }));
    await flush();
    expect(document.querySelector("dialog")!.textContent).toContain("Their text exists only here, and closing loses it:");
  });
});

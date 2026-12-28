// What the settings screen holds while it is closed, and what it saves.
import { get } from "svelte/store";
import { describe, expect, it } from "vitest";
import type { Settings } from "../contract";
import { FakeBackend, makeProject, makeScheme, makeSettings, makeTab } from "../testing/fakeBackend";
import { FakeView } from "../testing/fakeView";
import { AppController } from "./controller";
import { appearanceFrom, importChanges, importedSettings, NEW_PROFILE } from "./settingsForms";
import { FakeFiles } from "../testing/fakeFiles";

const flush = () => new Promise((r) => setTimeout(r, 0));

async function setup(backend = new FakeBackend()) {
  const app = new AppController(backend, (_, events, size) => new FakeView(events, size), new FakeFiles());
  await app.boot();
  await flush();
  const forms = app.settingsForms;
  const state = () => get(forms.state);
  const values = (id: string) => state().drafts[id].values;
  const type = (id: string, change: object) => forms.change(id, { ...values(id), ...change });
  const settings = () => get(app.state).settings!;
  return { app, backend, forms, state, values, type, settings };
}
const saves = (backend: FakeBackend) => backend.calls.filter(([name]) => name === "settingsSave").length;
const ids = (settings: Settings) => settings.profiles.map((p) => p.id);

describe("profile drafts", () => {
  it("keeps what was typed when Settings is closed or another profile is opened", async () => {
    const { app, forms, state, values, type } = await setup();
    forms.edit("claude");
    type("claude", { name: "Typed" });
    app.openSettings();
    app.closeSettings();
    expect(state().editing).toBe("claude");
    forms.edit("shell");
    expect(forms.unsaved("claude")).toBe(true);
    forms.edit("claude");
    expect(values("claude").name).toBe("Typed");
    // An untouched one leaves nothing behind.
    expect(state().drafts.shell).toBeUndefined();
  });

  it("forgets on Cancel", async () => {
    const { forms, state, type } = await setup();
    forms.edit("claude");
    type("claude", { name: "Typed" });
    forms.cancel("claude");
    expect(state().editing).toBeNull();
    expect(forms.unsaved("claude")).toBe(false);
  });

  it("saves an edited profile in place", async () => {
    const { forms, state, type, settings } = await setup();
    forms.edit("claude");
    type("claude", { command: "claude --model y", color: "#6c9ef8" });
    expect(await forms.save("claude")).toBe(true);
    expect(ids(settings())).toEqual(["shell", "claude"]);
    expect(settings().profiles[1]).toMatchObject({ command: "claude --model y", color: "#6c9ef8" });
    expect(state()).toMatchObject({ editing: null, drafts: {} });
  });

  it("appends a new one with an id of its own", async () => {
    const { forms, type, settings } = await setup();
    forms.edit(NEW_PROFILE);
    type(NEW_PROFILE, { name: "Node", command: "node" });
    expect(await forms.save(NEW_PROFILE)).toBe(true);
    expect(settings().profiles).toHaveLength(3);
    expect(settings().profiles[2].id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("keeps the form and says why when it is refused", async () => {
    const { forms, backend, state, values, type } = await setup();
    forms.edit("claude");
    type("claude", { env: [{ name: "A", value: "1" }, { name: "a", value: "2" }] });
    expect(await forms.save("claude")).toBe(false);
    expect(state().errors.claude).toContain("twice");
    expect(saves(backend)).toBe(0);
    type("claude", { env: [], command: " " });
    expect(await forms.save("claude")).toBe(false);
    expect(state().errors.claude).toContain("command");
    expect(values("claude").command).toBe(" ");
  });

  it("after a change outside, keeps what was typed and takes the rest from the file", async () => {
    const { forms, backend, state, values, type, settings } = await setup();
    forms.edit("claude");
    type("claude", { name: "Typed" });
    const outside = makeSettings();
    outside.profiles[1].command = "claude --outside";
    backend.changedOnDisk = outside;
    expect(await forms.save("claude")).toBe(false);
    expect(state().errors.claude).toContain("changed outside");
    expect(values("claude")).toMatchObject({ name: "Typed", command: "claude --outside" });
    expect(await forms.save("claude")).toBe(true);
    expect(settings().profiles[1]).toMatchObject({ name: "Typed", command: "claude --outside" });
  });

  it("brings back a profile that was removed from the file only when it is saved", async () => {
    const { forms, backend, type, settings } = await setup();
    forms.edit("claude");
    type("claude", { name: "Typed" });
    backend.changedOnDisk = makeSettings({ profiles: [makeSettings().profiles[0]] });
    await forms.save("claude");
    expect(ids(settings())).toEqual(["shell"]);
    expect(await forms.save("claude")).toBe(true);
    expect(ids(settings())).toEqual(["shell", "claude"]);
  });

  it("moves a profile", async () => {
    const { forms, backend, settings } = await setup();
    await forms.move("claude", 0);
    expect(ids(settings())).toEqual(["claude", "shell"]);
    await forms.move("claude", -1);
    await forms.move("claude", 2);
    expect(saves(backend)).toBe(1);
  });
});

describe("deleting a profile", () => {
  const backend = () =>
    new FakeBackend(
      [makeProject("p", [makeTab("a", { profileId: "claude" })]), makeProject("q", [makeTab("b", { profileId: "claude" })])],
      makeSettings({ defaultProfileId: "claude" }),
    );

  it("asks first, with the number of open tabs that use it", async () => {
    const { app, settings } = await setup(backend());
    const answer = app.deleteProfile("claude");
    expect(get(app.state).dialog).toEqual({ type: "deleteProfile", name: "Claude", tabs: 2, isDefault: true });
    app.cancelDialog();
    expect(await answer).toBe(false);
    expect(ids(settings())).toContain("claude");
  });

  it("removes it and its draft once confirmed", async () => {
    const { app, forms, state, type, settings } = await setup(backend());
    forms.edit("claude");
    type("claude", { name: "x" });
    const answer = app.deleteProfile("claude");
    await app.confirmDialog();
    expect(await answer).toBe(true);
    expect(ids(settings())).toEqual(["shell"]);
    expect(state()).toMatchObject({ editing: null, drafts: {} });
  });

  it("never offers to delete Shell", async () => {
    const { app } = await setup();
    expect(await app.deleteProfile("shell")).toBe(false);
    expect(get(app.state).dialog).toBeNull();
  });
});

describe("general draft", () => {
  it("is kept until saved and applied at once", async () => {
    const { app, forms, state, settings } = await setup(new FakeBackend([makeProject("p", [makeTab("a")])]));
    forms.changeGeneral({ ...forms.general(), scrollback: "100" });
    app.closeSettings();
    expect(forms.general().scrollback).toBe("100");
    expect(await forms.saveGeneral()).toBe(true);
    expect(settings().scrollback).toBe(100);
    expect(state().general).toBeNull();
  });

  it("disappears when the values are put back", async () => {
    const { forms, state } = await setup();
    forms.changeGeneral({ ...forms.general(), saveTerminalHistory: false });
    forms.changeGeneral({ ...forms.general(), saveTerminalHistory: true });
    expect(state().general).toBeNull();
  });

  it("keeps what was typed when the file changed outside", async () => {
    const { forms, backend, state } = await setup();
    forms.changeGeneral({ ...forms.general(), scrollback: "100" });
    backend.changedOnDisk = makeSettings({ saveTerminalHistory: false });
    expect(await forms.saveGeneral()).toBe(false);
    expect(state().generalError).toContain("changed outside");
    expect(forms.general()).toMatchObject({ scrollback: "100", saveTerminalHistory: false });
  });
});

describe("the appearance form", () => {
  it("writes only what was changed", async () => {
    const { forms, settings, backend } = await setup(
      new FakeBackend([], makeSettings({ fontSize: 14.666666666666666 })),
    );
    expect(forms.appearance().fontSize).toBe("14.67");
    forms.changeAppearance({ ...forms.appearance(), colorScheme: "Campbell", cursorShape: "bar" });
    expect(await forms.saveAppearance()).toBe(true);
    // The size shown rounded is not written back rounded.
    expect(settings()).toMatchObject({ colorScheme: "Campbell", cursorShape: "bar", fontSize: 14.666666666666666 });
    expect(saves(backend)).toBe(1);
  });

  it("refuses a size that the terminal cannot have", async () => {
    const { forms, state, backend } = await setup();
    for (const fontSize of ["", "5", "73", "big"]) {
      forms.changeAppearance({ ...forms.appearance(), fontSize });
      expect(await forms.saveAppearance()).toBe(false);
      expect(state().appearanceError).toContain("6 to 72");
    }
    expect(saves(backend)).toBe(0);
  });

  it("follows the settings in the fields that were not touched", async () => {
    const { app, forms } = await setup();
    forms.changeAppearance({ ...forms.appearance(), fontFamily: "Hack" });
    await app.saveSettings(makeSettings({ fontSize: 20 }));
    expect(forms.appearance()).toMatchObject({ fontFamily: "Hack", fontSize: "20" });
    forms.changeAppearance(appearanceFrom(makeSettings({ fontSize: 20 })));
    expect(forms.appearance().fontFamily).toBe("Cascadia Mono, Consolas, monospace");
  });
});

describe("the copy and paste form", () => {
  it("writes only what was changed and follows the rest", async () => {
    const { app, forms, state, settings } = await setup();
    forms.changeCopy({ ...forms.copy(), copyOnSelect: true });
    await app.saveSettings(makeSettings({ confirmMultilinePaste: false }));
    expect(forms.copy()).toMatchObject({ copyOnSelect: true, confirmMultilinePaste: false });
    expect(await forms.saveCopy()).toBe(true);
    expect(settings()).toMatchObject({ copyOnSelect: true, confirmMultilinePaste: false });
    expect(state().copy).toBeNull();
  });
});

describe("an import from Windows Terminal", () => {
  const found = {
    fontFamily: '"Cascadia Mono", Consolas, monospace',
    fontSize: 16,
    fontWeight: "normal",
    colorScheme: "Mine",
    cursorShape: "bar" as const,
    copyOnSelect: true,
    scheme: makeScheme("Mine", "#000000"),
  };

  it("lists what would change, from and to", () => {
    expect(importChanges(makeSettings(), found)).toEqual([
      { label: "Size", from: "14 px", to: "16 px" },
      { label: "Color scheme", from: "DogEar", to: "Mine" },
      { label: "Cursor shape", from: "block", to: "bar" },
      { label: "Copy on select", from: "off", to: "on" },
    ]);
  });

  it("finds nothing once applied", () => {
    const settings = importedSettings(makeSettings(), found);
    expect(settings.customSchemes).toEqual([found.scheme]);
    expect(importChanges(settings, found)).toEqual([]);
  });

  it("says when only the colors of the scheme differ, and replaces that scheme alone", () => {
    const old = makeSettings({
      ...importedSettings(makeSettings(), found),
      customSchemes: [makeScheme("Other"), makeScheme("Mine", "#111111")],
    });
    expect(importChanges(old, found)).toEqual([{ label: "Color scheme", from: "Mine", to: "Mine (new colors)" }]);
    expect(importedSettings(old, found).customSchemes).toEqual([makeScheme("Other"), found.scheme]);
  });
});

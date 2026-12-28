// About, the version in the sidebar, the note after an update and the copy settings.
import { flushSync, mount, unmount, type Component } from "svelte";
import { get } from "svelte/store";
import { afterEach, describe, expect, it } from "vitest";
import pkg from "../../package.json";
import type { UpdateAnswer } from "../lib/contract";
import { AppController } from "../lib/state/controller";
import { FakeBackend, makeSettings } from "../lib/testing/fakeBackend";
import { FakeFiles } from "../lib/testing/fakeFiles";
import { FakeView } from "../lib/testing/fakeView";
import AboutSettings from "./AboutSettings.svelte";
import AppearanceSettings from "./AppearanceSettings.svelte";
import CopySettings from "./CopySettings.svelte";
import GeneralSettings from "./GeneralSettings.svelte";
import Notices from "./Notices.svelte";
import Sidebar from "./Sidebar.svelte";

const flush = async () => {
  await new Promise((r) => setTimeout(r, 0));
  flushSync();
};
const mounted: Record<string, unknown>[] = [];
afterEach(async () => {
  for (const component of mounted.splice(0)) await unmount(component);
  document.body.innerHTML = "";
});

const button = (label: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent!.trim() === label)!;
const text = () => document.body.textContent!.replace(/\s+/g, " ");

async function booted(backend = new FakeBackend()) {
  const app = new AppController(backend, (_, events, size) => new FakeView(events, size), new FakeFiles());
  await app.boot();
  return { app, backend };
}

async function show(component: Component<{ app: AppController }>, app: AppController) {
  mounted.push(mount(component, { target: document.body, props: { app } }));
  await flush();
}

const opened = (backend: FakeBackend) =>
  backend.calls.filter(([name]) => name === "openUrl").map(([, url]) => url);

describe("About", () => {
  it("names the version, the build and the data folder", async () => {
    const { app, backend } = await booted();
    await show(AboutSettings, app);
    expect(text()).toContain(`DogEar ${pkg.version}`);
    expect(text()).toContain("Local build");
    expect(text()).toContain(backend.about.dataDir);
    button("Open folder").click();
    await flush();
    expect(backend.calls.filter(([name]) => name === "openDataFolder")).toEqual([["openDataFolder"]]);
  });

  it("says when and from what a release was built", async () => {
    const backend = new FakeBackend();
    backend.about = { ...backend.about, buildDate: "2026-12-28", commit: "abc1234" };
    const { app } = await booted(backend);
    await show(AboutSettings, app);
    expect(text()).toContain("2026-12-28, commit abc1234");
    expect(text()).not.toContain("Local build");
  });

  it.each([
    [{ found: true, version: "2.1.358", outdated: false }, "2.1.358, new enough to resume sessions"],
    [{ found: true, version: "2.1.100", outdated: true }, "2.1.100. Resuming sessions needs 2.1.139 or newer."],
    [{ found: true, version: null, outdated: false }, "Found, but it did not give its version."],
    [{ found: false, version: null, outdated: false }, "Not found on the PATH."],
  ])("says which Claude Code there is: %o", async (claude, said) => {
    const backend = new FakeBackend();
    backend.claude = { ...claude, minimum: "2.1.139" };
    const { app } = await booted(backend);
    await show(AboutSettings, app);
    expect(text()).toContain(said);
  });

  it("says so when Claude Code could not be looked for", async () => {
    const backend = new FakeBackend();
    backend.aboutClaude = () => Promise.reject(new Error("no"));
    const { app } = await booted(backend);
    await show(AboutSettings, app);
    expect(text()).toContain("Could not check for it.");
    expect(text()).not.toContain("Looking for it");
  });

  it("opens the project, its documents and licences in the browser", async () => {
    const { app, backend } = await booted();
    await show(AboutSettings, app);
    for (const label of ["Project page", "Guide", "Changelog", "License", "Third-party notices"]) {
      button(label).click();
    }
    await flush();
    const repo = "https://github.com/macerier/DogEar";
    const file = (name: string) => `${repo}/blob/main/${name}`;
    expect(opened(backend)).toEqual([
      repo,
      ...["GUIDE.md", "CHANGELOG.md", "LICENSE", "THIRD-PARTY-NOTICES.md"].map(file),
    ]);
  });

  it("asks for updates only when the button is pressed, once at a time", async () => {
    const backend = new FakeBackend();
    let release = () => {};
    let asked = 0;
    backend.updateCheck = () => {
      asked += 1;
      return new Promise<UpdateAnswer>((r) => (release = () => r({ kind: "current" })));
    };
    const { app } = await booted(backend);
    await show(AboutSettings, app);
    expect(asked).toBe(0);
    expect(text()).toContain("DogEar asks GitHub only when you press this button.");
    const check = button("Check for updates");
    check.click();
    check.click();
    flushSync();
    check.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(asked).toBe(1);
    release();
    await flush();
    expect(text()).toContain("You have the latest version.");
    expect(check.disabled).toBe(false);
  });

  it("offers the page of a newer version", async () => {
    const backend = new FakeBackend();
    const url = "https://github.com/macerier/DogEar/releases/tag/v9.0.0";
    backend.update = { kind: "newer", version: "9.0.0", url };
    const { app } = await booted(backend);
    await show(AboutSettings, app);
    button("Check for updates").click();
    await flush();
    expect(text()).toContain(`DogEar 9.0.0 is available. You have ${pkg.version}.`);
    button("Open release page").click();
    await flush();
    expect(opened(backend)).toEqual([url]);
  });

  it.each([
    ["noRelease", "No release has been published yet."],
    ["offline", "Could not reach GitHub."],
    ["unreadable", "GitHub's answer could not be read."],
  ] as const)("says why there is no answer: %s", async (kind, said) => {
    const backend = new FakeBackend();
    backend.update = { kind };
    const { app } = await booted(backend);
    await show(AboutSettings, app);
    button("Check for updates").click();
    await flush();
    expect(text()).toContain(said);
    expect(button("Open release page")).toBeUndefined();
  });
});

describe("the version in the sidebar", () => {
  it("is a button that opens Settings at About", async () => {
    const { app } = await booted();
    await show(Sidebar, app);
    const version = button(`v${pkg.version}`);
    expect(version.getAttribute("aria-label")).toBe(`v${pkg.version}, about DogEar`);
    version.click();
    expect(get(app.state)).toMatchObject({ settingsOpen: true, settingsAt: "about" });
    app.closeSettings();
    app.openSettings();
    expect(get(app.state).settingsAt).toBeNull();
  });
});

describe("the note after an update", () => {
  it("names the version, links to the changelog and can be dismissed", async () => {
    const backend = new FakeBackend();
    backend.notices = [
      { code: "state_corrupt", detail: "" },
      { code: "whats_new", detail: "0.1.2" },
    ];
    const { app } = await booted(backend);
    await show(Notices, app);
    const codes = () => [...document.querySelectorAll(".notice")].map((n) => n.getAttribute("data-code"));
    expect(codes()).toEqual(["state_corrupt", "whats_new"]);
    expect(text()).toContain("DogEar was updated to 0.1.2.");
    button("Changelog").click();
    await flush();
    expect(opened(backend)).toEqual(["https://github.com/macerier/DogEar/blob/main/CHANGELOG.md"]);
    document.querySelector<HTMLButtonElement>('[data-code="whats_new"] [aria-label="Dismiss"]')!.click();
    flushSync();
    expect(codes()).toEqual(["state_corrupt"]);
  });
});

describe("Copy and paste", () => {
  // What a user who had changed every one of them has in settings.json.
  const theirs = { copyOnSelect: true, cleanCopiedText: false, trimClaudeIndent: false, confirmMultilinePaste: false };
  const boxes = () => [...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];

  it("shows the stored values and saves only what is changed", async () => {
    const settings = makeSettings(theirs);
    const { app, backend } = await booted(new FakeBackend([], settings));
    await show(CopySettings, app);
    expect(boxes().map((b) => b.checked)).toEqual([true, false, false, false]);
    boxes()[3].click();
    flushSync();
    button("Save copy and paste").click();
    await flush();
    expect(backend.settings).toEqual({ ...settings, confirmMultilinePaste: true });
  });

  it("is where those settings are, and nowhere else", async () => {
    const { app } = await booted();
    await show(AppearanceSettings, app);
    await show(GeneralSettings, app);
    expect(text()).not.toMatch(/Copy on select|Clean copied text|pasting several lines|Trim Claude/);
  });
});

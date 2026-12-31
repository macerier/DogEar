// The form of a Claude profile set up with fields, and profiles moved as a file.
import { flushSync, mount, unmount } from "svelte";
import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppController } from "../lib/state/controller";
import { FakeBackend } from "../lib/testing/fakeBackend";
import { FakeFiles } from "../lib/testing/fakeFiles";
import { FakeView } from "../lib/testing/fakeView";
import Dialogs from "./Dialogs.svelte";
import ProfileSettings from "./ProfileSettings.svelte";

const mounted: Record<string, unknown>[] = [];
// jsdom has neither.
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.open = true;
};
globalThis.CSS ??= { escape: (text: string) => text } as typeof CSS;
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(async () => {
  for (const component of mounted.splice(0)) await unmount(component);
  document.body.innerHTML = "";
  vi.useRealTimers();
});

const flush = async (ms = 0) => {
  await vi.advanceTimersByTimeAsync(ms);
  flushSync();
};
const buttons = () => [...document.querySelectorAll("button")];
const button = (label: string) =>
  buttons().find((b) => (b.getAttribute("aria-label") ?? b.textContent!.trim()) === label)!;
const press = async (label: string) => {
  button(label).click();
  await flush();
};
const field = <T extends HTMLElement = HTMLInputElement>(label: string) =>
  [...document.querySelectorAll("form label")]
    .find((l) => l.querySelector(":scope > span")?.textContent === label)
    ?.querySelector<T & HTMLElement>("input, select, textarea") as T;
async function write(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  element.value = value;
  element.dispatchEvent(new Event("input", { bubbles: true }));
  await flush();
}
async function radio(label: string) {
  [...document.querySelectorAll("form label")].find((l) => l.textContent!.trim() === label)!.querySelector("input")!.click();
  await flush();
}

async function screen(prepare: (backend: FakeBackend) => void = () => {}) {
  const backend = new FakeBackend();
  prepare(backend);
  const app = new AppController(backend, (_, events, size) => new FakeView(events, size), new FakeFiles());
  await app.boot();
  mounted.push(mount(ProfileSettings, { target: document.body, props: { app } }));
  mounted.push(mount(Dialogs, { target: document.body, props: { app } }));
  await flush();
  const saved = () => backend.settings.profiles;
  const calls = (name: string) => backend.calls.filter((c) => c[0] === name);
  return { backend, app, saved, calls };
}

async function newClaude() {
  await press("+ Add profile");
  await write(field("Name"), "Lead");
  [...document.querySelectorAll("label")].find((l) => l.textContent!.includes("This starts Claude Code"))!.querySelector("input")!.click();
  await flush();
}

describe("how a Claude profile is set up", () => {
  it("is the fields for a new one, and keeps what was typed in both", async () => {
    const { saved } = await screen();
    await newClaude();
    expect(field("Program").placeholder).toBe("claude");
    expect(field("Command")).toBeUndefined();
    await write(field("Model"), "opus");
    await radio("Use my own command");
    expect(field("Model")).toBeUndefined();
    await write(field("Command"), "launcher");
    await radio("Set it up here");
    expect(field("Model").value).toBe("opus");
    await radio("Use my own command");
    expect(field("Command").value).toBe("launcher");
    await radio("Set it up here");
    await press("Save profile");
    expect(saved().at(-1)).toMatchObject({ name: "Lead", command: "claude", kind: "claude", claudeOptions: { model: "opus" } });
  });

  it("leaves an existing one on its command", async () => {
    const { saved } = await screen();
    const before = structuredClone(saved()[1]);
    await press("Edit Claude");
    expect(field("Command").value).toBe("claude");
    await press("Save profile");
    expect(saved()[1]).toStrictEqual(before);
  });

  it("does not hide a command already typed", async () => {
    await screen();
    await press("+ Add profile");
    await write(field("Command"), "launcher");
    [...document.querySelectorAll("label")].find((l) => l.textContent!.includes("This starts Claude Code"))!.querySelector("input")!.click();
    await flush();
    expect(field("Command").value).toBe("launcher");
  });

  it("disables what the installed Claude Code lacks, and keeps the value", async () => {
    await screen((backend) => {
      backend.capabilities = { version: "2.0.0", options: ["--model", "--permission-mode"], permissionModes: ["plan"], noFlickerSince: "2.1.358", defaultShellSince: "2.1.358" };
      backend.settings.profiles[1].claudeOptions = {
        model: null, permissionMode: null, appendSystemPrompt: "Be brief", settings: null, mcp: null, chrome: null,
        allowedTools: [], disallowedTools: [], addDirs: [], extraArgs: null,
      };
    });
    await press("Edit Claude");
    await flush(400);
    const prompt = field<HTMLTextAreaElement>("Added to the system prompt");
    expect(prompt.disabled).toBe(true);
    expect(prompt.value).toBe("Be brief");
    const why = document.getElementById(prompt.getAttribute("aria-describedby")!.split(" ")[0])!;
    expect(why.textContent).toContain("Claude Code 2.0.0 does not have --append-system-prompt-file.");
    expect(field("Model").disabled).toBe(false);
    expect([...field<HTMLSelectElement>("Permission mode").options].map((o) => o.value)).toEqual(["", "plan"]);
    why.querySelector("button")!.click();
    await flush();
    expect(prompt.value).toBe("");
  });

  it("saves the interface and says when the variables win", async () => {
    const { saved } = await screen((backend) => {
      backend.preview = { ...backend.preview, variables: ["CLAUDE_CODE_NO_FLICKER=1"] };
    });
    await newClaude();
    const select = field<HTMLSelectElement>("Interface");
    const hint = () => document.getElementById(select.getAttribute("aria-describedby")!.split(" ").at(-1)!)!.textContent!;
    expect(hint()).toContain("Shift");
    expect(hint()).not.toContain("wins");
    select.value = "fullscreen";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await flush(400);
    expect(document.body.textContent).toContain("Set for the tab: CLAUDE_CODE_NO_FLICKER=1");
    await press("+ Add variable");
    await write(document.querySelector<HTMLInputElement>('form input[aria-label="Name of variable 1"]')!, "claude_code_no_flicker");
    expect(hint()).toContain("wins over this choice");
    await press("Save profile");
    expect(saved().at(-1)!.claudeOptions!.interface).toBe("fullscreen");
  });

  it("disables the interface for an older Claude Code and clears it", async () => {
    await screen((backend) => {
      backend.capabilities = { version: "2.1.200", options: ["--model"], permissionModes: [], noFlickerSince: "2.1.300", defaultShellSince: "2.1.358" };
      backend.settings.profiles[1].claudeOptions = {
        interface: "fullscreen", model: null, permissionMode: null, appendSystemPrompt: null, settings: null, mcp: null,
        chrome: null, allowedTools: [], disallowedTools: [], addDirs: [], extraArgs: null,
      };
    });
    await press("Edit Claude");
    await flush(400);
    const select = field<HTMLSelectElement>("Interface");
    expect(select.disabled).toBe(true);
    const why = document.getElementById(select.getAttribute("aria-describedby")!.split(" ")[0])!;
    expect(why.textContent).toContain("Claude Code 2.1.200 starts without it; DogEar sets it from 2.1.300 on.");
    why.querySelector("button")!.click();
    await flush();
    expect(select.value).toBe("");
  });

  it("saves the shell for commands and says what it wins over", async () => {
    const { saved } = await screen();
    await newClaude();
    const select = field<HTMLSelectElement>("Shell for commands");
    const hint = () => document.getElementById(select.getAttribute("aria-describedby")!.split(" ").at(-1)!)!.textContent!;
    const choose = async (value: string) => {
      select.value = value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
      await flush(400);
    };
    expect([...select.options].map((o) => o.text)).toEqual(["Claude's default", "Bash", "PowerShell"]);
    expect(hint()).toContain("Claude also gets the PowerShell tool");
    await press("+ Add variable");
    await write(document.querySelector<HTMLInputElement>('form input[aria-label="Name of variable 1"]')!, "claude_code_use_powershell_tool");
    await write(document.querySelector<HTMLInputElement>('form input[aria-label="Value of variable 1"]')!, "0");
    await choose("bash");
    expect(hint()).not.toContain("wins over");
    await choose("powershell");
    expect(hint()).toContain("This choice wins over CLAUDE_CODE_USE_POWERSHELL_TOOL in the variables.");
    await press("Save profile");
    expect(saved().at(-1)!.claudeOptions!.commandShell).toBe("powershell");
  });

  it("disables the shell for commands for an older Claude Code", async () => {
    await screen((backend) => {
      backend.capabilities = { version: "2.1.200", options: ["--model"], permissionModes: [], noFlickerSince: "2.1.358", defaultShellSince: "2.1.358" };
      backend.settings.profiles[1].claudeOptions = {
        commandShell: "powershell", model: null, permissionMode: null, appendSystemPrompt: null, settings: null, mcp: null,
        chrome: null, allowedTools: [], disallowedTools: [], addDirs: [], extraArgs: null,
      };
    });
    await press("Edit Claude");
    await flush(400);
    const select = field<HTMLSelectElement>("Shell for commands");
    expect(select.disabled).toBe(true);
    const why = document.getElementById(select.getAttribute("aria-describedby")!.split(" ")[0])!;
    expect(why.textContent).toContain("Claude Code 2.1.200 starts without it; DogEar sets it from 2.1.358 on.");
    why.querySelector("button")!.click();
    await flush();
    expect(select.value).toBe("");
  });

  it("enables everything while the capabilities are not known", async () => {
    await screen();
    await newClaude();
    await flush(400);
    expect([...document.querySelectorAll("form :is(input, select, textarea, button):disabled")]).toEqual([]);
    expect(field<HTMLSelectElement>("Permission mode").options.length).toBeGreaterThan(5);
  });
});

describe("the preview", () => {
  it("hides the values until asked, and hides them again in a new form", async () => {
    await screen((backend) => {
      backend.preview = {
        start: "claude --settings C:\\s.json",
        resume: "claude --resume <session id>",
        files: [{ field: "settings", path: "C:\\s.json", content: '{"env":{"B":"inside-secret"}}' }],
        problems: [{ field: "model", message: "Model: a problem.", warning: false }],
      };
    });
    await newClaude();
    await press("+ Add variable");
    await write(document.querySelector<HTMLInputElement>('[aria-label="Name of variable 1"]')!, "A");
    await write(document.querySelector<HTMLInputElement>('[aria-label="Value of variable 1"]')!, "outside-secret");
    await flush(400);
    const preview = () => document.querySelector('[aria-label="Preview"]')!.textContent!;
    expect(preview()).toContain("claude --settings C:\\s.json");
    expect(preview()).toContain("A=••••");
    expect(preview()).not.toContain("secret");
    const model = field("Model");
    expect(model.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(model.getAttribute("aria-describedby")!)!.textContent).toContain("Model: a problem.");
    await press("Show values");
    expect(preview()).toContain("outside-secret");
    expect(preview()).toContain("inside-secret");
    await press("Cancel");
    await newClaude();
    await flush(400);
    expect(preview()).not.toContain("secret");
  });

  it("asks once for what was typed in a row, and drops the answer for an older draft", async () => {
    const answers: ((start: string) => void)[] = [];
    const { calls } = await screen((backend) => {
      backend.profilePreview = (profile) => {
        backend.calls.push(["profilePreview", profile]);
        return new Promise((done) =>
          answers.push((start) => done({ start, resume: null, files: [], problems: [] })),
        );
      };
    });
    await newClaude();
    await flush(400);
    await write(field("Model"), "o");
    await write(field("Model"), "op");
    await flush(400);
    expect(calls("profilePreview")).toHaveLength(2);
    answers[1]("new line");
    answers[0]("old line");
    await flush();
    expect(document.querySelector('[aria-label="Start command"]')!.textContent).toBe("new line");
  });
});

describe("the shell of a tab", () => {
  it("can be the command of any profile but a Claude one, and is off until ticked", async () => {
    const { saved } = await screen();
    const box = () =>
      [...document.querySelectorAll("form label")]
        .find((l) => l.textContent!.trim() === "Run as the tab's shell")
        ?.querySelector("input");
    await press("+ Add profile");
    await write(field("Name"), "Bash");
    await write(field("Command"), "bash --login");
    expect(box()!.checked).toBe(false);
    box()!.click();
    await flush();
    await press("Save profile");
    expect(saved().at(-1)).toMatchObject({ name: "Bash", ownShell: true });
    await press("Edit Claude");
    expect(box()).toBeUndefined();
  });
});

describe("the shells of the machine", () => {
  it("are shown when asked for, and only the ticked ones are added", async () => {
    const { saved, calls } = await screen((backend) => {
      backend.settings.profiles.push({ ...backend.found[0], id: "own", name: "Mine" });
    });
    const before = structuredClone(saved());
    expect(calls("shellsFound")).toHaveLength(0);
    await press("Find shells…");
    const boxes = () => [...document.querySelectorAll<HTMLInputElement>('[aria-label="Shells on this machine"] input')];
    expect(boxes().map((b) => [b.disabled, b.checked])).toEqual([[true, false], [false, false]]);
    expect(document.body.textContent).toContain("Already a profile");
    expect(button("Add profiles").disabled).toBe(true);
    boxes()[1].click();
    await flush();
    await press("Add profiles");
    expect(saved().slice(0, -1)).toStrictEqual(before);
    expect(saved().at(-1)).toMatchObject({ name: "Git Bash", kind: "command" });
    expect(boxes()).toHaveLength(0);
  });
});

describe("export and import", () => {
  const profile = () => ({
    id: "new-id", name: "Review", command: "claude", kind: "claude" as const, launchTemplate: null,
    resumeTemplate: null, color: null, icon: null, env: { KEY: "value" },
  });

  it("writes at once when there is nothing secret", async () => {
    const { calls } = await screen();
    await press("Export Claude");
    expect(document.querySelector("dialog")).toBeNull();
    expect(calls("profilesExport")).toEqual([["profilesExport", ["claude"], true]]);
    expect(button("Export Shell").disabled).toBe(true);
  });

  it("asks before variables go into the file, and leaves them out by default", async () => {
    const { calls } = await screen((backend) => (backend.settings.profiles[1].env = { KEY: "value" }));
    await press("Export all…");
    expect(document.querySelector("dialog")!.textContent).toContain("can be secrets");
    expect(document.querySelector("dialog")!.textContent).toContain("exported as they are");
    expect(document.body.textContent).toContain("Without variables, the file is written with no question first.");
    expect(document.activeElement!.textContent!.trim()).toBe("Leave them out");
    await press("Leave them out");
    expect(calls("profilesExport")[0]).toEqual(["profilesExport", ["claude"], false]);
    expect(document.activeElement).toBe(button("Export all…"));
    await press("Export Claude");
    await press("Include them");
    expect(calls("profilesExport")[1][2]).toBe(true);
    await press("Export Claude");
    await press("Cancel");
    expect(calls("profilesExport")).toHaveLength(2);
    expect(document.activeElement).toBe(button("Export Claude"));
  });

  it("shows what an import adds before it is saved", async () => {
    const { saved, calls, app } = await screen((backend) => {
      backend.importFile = { profiles: [profile()], notes: ["A note."] };
    });
    await press("Import…");
    const text = document.querySelector("dialog")!.textContent!;
    for (const part of ["Review", "claude", "Variables: KEY", "someone you trust", "A note."]) expect(text).toContain(part);
    expect(text).not.toContain("value");
    await press("Cancel");
    expect(calls("settingsSave")).toHaveLength(0);
    await press("Import…");
    await press("Add 1 profile");
    expect(saved().map((p) => p.name)).toEqual(["Shell", "Claude", "Review"]);
    expect(get(app.state).dialog).toBeNull();
    expect(document.activeElement).toBe(button("Import…"));
  });

  it("says why a file cannot be read, and offers nothing to add from an empty one", async () => {
    const { backend } = await screen();
    backend.profilesImportRead = () => Promise.reject("This is not a DogEar profiles file.");
    await press("Import…");
    expect(document.querySelector('[role="alert"]')!.textContent).toBe("This is not a DogEar profiles file.");
    backend.profilesImportRead = async () => ({ profiles: [], notes: ["\"Bad\" was left out."] });
    await press("Import…");
    expect(document.querySelector("dialog h1")!.textContent).toBe("Nothing to import");
    expect(button("Close")).toBeDefined();
  });
});

describe("what the form asks again", () => {
  it("is asked for the PATH of the profile and after the shell changes, and old lines go on failure", async () => {
    const { backend, app, calls } = await screen();
    await newClaude();
    await press("+ Add variable");
    await write(document.querySelector<HTMLInputElement>('[aria-label="Name of variable 1"]')!, "Path");
    await write(document.querySelector<HTMLInputElement>('[aria-label="Value of variable 1"]')!, "C:\\tools");
    await flush(400);
    expect(calls("claudeCapabilities").at(-1)).toEqual(["claudeCapabilities", "claude", "C:\\tools"]);
    const line = () => document.querySelector('[aria-label="Start command"]')!.textContent;
    const asked = calls("profilePreview").length;
    const before = line();
    backend.profilePreview = () => Promise.reject(new Error("no preview"));
    await app.settingsForms.changeGeneral({ ...app.settingsForms.general(), shellChoice: "cmd" });
    await app.settingsForms.saveGeneral();
    await flush(400);
    expect(asked).toBeGreaterThan(0);
    expect(line()).toBe("Not available.");
    expect(line()).not.toBe(before);
    expect(document.querySelector(".preview")!.textContent).toContain("no preview");
  });
});

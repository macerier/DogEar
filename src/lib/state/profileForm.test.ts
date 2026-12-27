import { describe, expect, it } from "vitest";
import { makeSettings } from "../testing/fakeBackend";
import {
  customTemplates, DEFAULT_LAUNCH, DEFAULT_RESUME, draftFrom, emptyDraft, envError, generalFrom, generalToSettings, profileFromDraft, rebase,
} from "./profileForm";

const claude = () => makeSettings().profiles[1];

describe("profileFromDraft", () => {
  it("starts with the default commands, no variables and no colour", () => {
    expect(DEFAULT_LAUNCH).toBe("{command} {claude_args}");
    expect(DEFAULT_RESUME).toBe("{command} --resume {session_id} {claude_args}");
    expect(emptyDraft()).toMatchObject({ launchTemplate: DEFAULT_LAUNCH, resumeTemplate: DEFAULT_RESUME, env: [], color: null });
    expect(customTemplates(emptyDraft())).toBe(false);
  });

  it("saves the default commands, the old one too, as null", () => {
    const draft = { ...emptyDraft(), name: "C", command: "c", claude: true };
    const none = { launchTemplate: null, resumeTemplate: null };
    expect(profileFromDraft("i", draft)).toMatchObject(none);
    expect(profileFromDraft("i", { ...draft, resumeTemplate: " {command} --resume {session_id} " })).toMatchObject(none);
    const stored = { ...claude(), resumeTemplate: "{command} --resume {session_id}" };
    expect(draftFrom(stored).resumeTemplate).toBe(DEFAULT_RESUME);
  });

  it("takes the old resume default as written once the marker is out of the start command", () => {
    const old = "{command} --resume {session_id}";
    const stored = { ...claude(), launchTemplate: "{command}", resumeTemplate: old };
    expect(draftFrom(stored).resumeTemplate).toBe(old);
    expect(profileFromDraft(stored.id, draftFrom(stored), stored)).toEqual(stored);
    expect(customTemplates({ ...emptyDraft(), launchTemplate: "{command}", resumeTemplate: old })).toBe(true);
    expect(customTemplates({ ...emptyDraft(), resumeTemplate: old })).toBe(false);
  });

  it("keeps templates that were changed", () => {
    const stored = { ...claude(), launchTemplate: "{command}", resumeTemplate: "{command} -r {session_id}" };
    expect(customTemplates(draftFrom(stored))).toBe(true);
    expect(profileFromDraft(stored.id, draftFrom(stored), stored)).toEqual(stored);
  });

  it("builds a Claude profile with variables and a colour", () => {
    const draft = {
      ...emptyDraft(),
      name: " Work ",
      command: " claude --model x ",
      claude: true,
      color: "#6c9ef8",
      env: [{ name: " A ", value: " keeps spaces " }, { name: "", value: "" }, { name: "__proto__", value: "p" }],
    };
    const profile = profileFromDraft("id1", draft);
    expect(profile).toMatchObject({
      id: "id1", name: "Work", command: "claude --model x", kind: "claude",
      launchTemplate: null, resumeTemplate: null, color: "#6c9ef8", icon: null,
    });
    expect(Object.entries(profile.env)).toEqual([["A", " keeps spaces "], ["__proto__", "p"]]);
  });

  it("leaves no resume command on other profiles and null for blank fields", () => {
    const profile = profileFromDraft("id2", { ...emptyDraft(), name: "Node" });
    expect(profile).toMatchObject({ kind: "command", command: null, resumeTemplate: null });
    const blank = { ...emptyDraft(), claude: true, command: "c", launchTemplate: " ", resumeTemplate: "  " };
    expect(profileFromDraft("id3", blank)).toMatchObject({ launchTemplate: null, resumeTemplate: null });
  });

  it("never gives Shell a command", () => {
    const draft = { ...emptyDraft(), name: "Shell", command: "x", claude: true };
    expect(profileFromDraft("shell", draft)).toMatchObject({ command: null, kind: "command", resumeTemplate: null });
  });

  it("round-trips a stored profile, keeping a custom colour and the icon", () => {
    const stored = { ...claude(), color: "#123ABC", icon: "star", env: { B: "2", A: "1" } };
    expect(profileFromDraft(stored.id, draftFrom(stored), stored)).toEqual(stored);
  });
});

describe("envError", () => {
  const rows = (...names: string[]) => names.map((name) => ({ name, value: "v" }));

  it("refuses what an object of variables would silently merge or drop", () => {
    expect(envError(rows("A", "B"))).toBeNull();
    expect(envError(rows("Path", " PATH "))).toContain("twice");
    expect(envError(rows(""))).toContain("name");
    expect(envError([{ name: "", value: "" }])).toBeNull();
  });
});

describe("rebase", () => {
  it("keeps what was typed and follows the file elsewhere", () => {
    const base = draftFrom(claude());
    const values = { ...base, name: "Typed" };
    const next = { ...base, name: "Outside", command: "claude --outside" };
    expect(rebase(base, values, next)).toEqual({ ...next, name: "Typed" });
  });
});

describe("general settings", () => {
  it("reads the shell as automatic, a known name or a path", () => {
    expect(generalFrom(makeSettings()).shellChoice).toBe("");
    expect(generalFrom(makeSettings({ shell: "cmd" })).shellChoice).toBe("cmd");
    const path = generalFrom(makeSettings({ shell: "C:\\tools\\nu.exe" }));
    expect(path).toMatchObject({ shellChoice: "path", shellPath: "C:\\tools\\nu.exe" });
  });

  const apply = (change: object, settings = makeSettings()) => {
    const base = generalFrom(settings);
    return generalToSettings(base, { ...base, ...change }, settings);
  };

  it("writes the changed fields and nothing else", () => {
    const result = apply({ scrollback: "2000", shellChoice: "path", shellPath: ' "D:\\sh\\x.exe" ' });
    expect(result).toEqual({ settings: makeSettings({ scrollback: 2000, shell: "D:\\sh\\x.exe" }) });
  });

  it("refuses a scrollback the backend would change and a path that is not full", () => {
    for (const scrollback of ["", "-1", "1.5", "many", "100001"]) {
      expect(apply({ scrollback })).toHaveProperty("error");
    }
    expect(apply({ scrollback: "0" })).toHaveProperty("settings.scrollback", 0);
    expect(apply({ scrollback: "100000" })).toHaveProperty("settings.scrollback", 100000);
  });

  it("takes the minutes after which a session is idle, from 1 to a week", () => {
    for (const idleAfterMinutes of ["", "0", "-5", "1.5", "10081"]) {
      expect(apply({ idleAfterMinutes })).toHaveProperty("error");
    }
    expect(apply({ idleAfterMinutes: " 1 " })).toHaveProperty("settings.idleAfterMinutes", 1);
    expect(apply({ idleAfterMinutes: "10080" })).toHaveProperty("settings.idleAfterMinutes", 10080);
    for (const shellPath of ["", "pwsh", "bin\\sh.exe"]) {
      expect(apply({ shellChoice: "path", shellPath })).toHaveProperty("error");
    }
  });

  it("leaves a bare shell name from the file alone while something else is changed", () => {
    const result = apply({ scrollback: "10" }, makeSettings({ shell: "bash" }));
    expect(result).toHaveProperty("settings.shell", "bash");
  });
});

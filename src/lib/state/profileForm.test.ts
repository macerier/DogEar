import { describe, expect, it } from "vitest";
import { makeSettings } from "../testing/fakeBackend";
import {
  customTemplates, hasMoreOptions, hasSecrets, MASK, maskedSettings, shellOverrides, profileSummary, importRisks, DEFAULT_LAUNCH, DEFAULT_RESUME, draftFrom, emptyDraft, envError, generalFrom, generalToSettings, profileFromDraft, rebase,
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
    const draft = { ...emptyDraft(), name: "C", command: "c", claude: true, setup: "command" as const };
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
      setup: "command" as const,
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

const options = () => ({
  model: "opus",
  permissionMode: "plan",
  appendSystemPrompt: "  Two\nlines with \"quotes\" and $ \n",
  settings: '{\n  "env": { "A": "secret" }\n}',
  mcp: { mode: "file" as const, file: "C:\\mcp.json" },
  chrome: false,
  allowedTools: ["Read", "Bash(git log *)"],
  disallowedTools: ["Write"],
  addDirs: ["C:\\a b"],
  extraArgs: "--verbose",
});
const none = {
  model: null, permissionMode: null, appendSystemPrompt: null, settings: null, mcp: null, chrome: null,
  allowedTools: [], disallowedTools: [], addDirs: [], extraArgs: null,
};
const structured = () => ({ ...claude(), command: "claude", claudeOptions: options() });

describe("a profile set up with fields", () => {
  it("is saved as it was when nothing was touched", () => {
    for (const stored of [
      structured(),
      { ...structured(), claudeOptions: none },
      { ...structured(), command: "C:\\tools\\claude.cmd", claudeOptions: { ...none, mcp: { mode: "none" as const, file: null } } },
      { ...structured(), claudeOptions: { ...none, mcp: { mode: "default" as const, file: null }, chrome: true } },
      // A profile with its own command, as this and as earlier versions write it.
      claude(),
      { ...claude(), claudeOptions: null },
    ]) {
      expect(profileFromDraft(stored.id, draftFrom(stored), stored)).toStrictEqual(stored);
    }
  });

  it("saves the interface only when one is chosen", () => {
    const stored = { ...structured(), claudeOptions: { ...none, interface: "classic" as const } };
    const draft = draftFrom(stored);
    expect(draft.interface).toBe("classic");
    expect(profileFromDraft(stored.id, draft, stored)).toStrictEqual(stored);
    expect(profileFromDraft(stored.id, { ...draft, interface: "" }, stored).claudeOptions).not.toHaveProperty("interface");
  });

  it("saves the shell for commands only when one is chosen", () => {
    const stored = { ...structured(), claudeOptions: { ...none, commandShell: "bash" as const } };
    const draft = draftFrom(stored);
    expect(draft.commandShell).toBe("bash");
    expect(profileFromDraft(stored.id, draft, stored)).toStrictEqual(stored);
    expect(profileFromDraft(stored.id, { ...draft, commandShell: "" }, stored).claudeOptions).not.toHaveProperty("commandShell");
  });

  it("says where the settings or the variables differ from the shell for commands", () => {
    const tool = "CLAUDE_CODE_USE_POWERSHELL_TOOL";
    const draft = { ...emptyDraft(), settings: JSON.stringify({ defaultShell: "bash", env: { [tool]: "0" } }) };
    expect(shellOverrides(draft)).toEqual([]);
    expect(shellOverrides({ ...draft, commandShell: "bash" })).toEqual([]);
    expect(shellOverrides({ ...draft, commandShell: "powershell", env: [{ name: tool, value: "1" }] })).toEqual([
      "defaultShell in the extra settings",
      `${tool} in the extra settings`,
    ]);
    expect(shellOverrides({ ...draft, commandShell: "powershell", settings: "{", env: [] })).toEqual([]);
  });

  it("shows the variable that the shell for commands writes", () => {
    const written = '{\n  "env": {\n    "CLAUDE_CODE_USE_POWERSHELL_TOOL": "1"\n  }\n}';
    expect(maskedSettings(written)).toBe(written);
    const beside = maskedSettings('{"env":{"A":"secret","CLAUDE_CODE_USE_POWERSHELL_TOOL":"1"}}');
    expect(JSON.parse(beside).env).toEqual({ A: MASK, CLAUDE_CODE_USE_POWERSHELL_TOOL: "1" });
  });

  it("runs a command as the tab's shell only when ticked, and never a Claude profile", () => {
    const command = { ...claude(), kind: "command" as const, command: "bash", resumeTemplate: null, ownShell: true };
    const draft = draftFrom(command);
    expect(draft.ownShell).toBe(true);
    expect(profileFromDraft(command.id, draft, command).ownShell).toBe(true);
    for (const off of [{ ownShell: false }, { claude: true }, { command: " " }]) {
      expect(profileFromDraft("i", { ...draft, ...off })).not.toHaveProperty("ownShell");
    }
    expect(draftFrom(claude()).ownShell).toBe(false);
    expect(emptyDraft().ownShell).toBe(false);
  });

  it("starts from a new draft with the program claude", () => {
    const draft = { ...emptyDraft(), name: "New", claude: true };
    expect(profileFromDraft("i", draft)).toMatchObject({
      command: "claude", kind: "claude", launchTemplate: null, resumeTemplate: null, claudeOptions: none,
    });
  });

  it("takes one entry on a line and drops the quotes of a copied path", () => {
    const draft = {
      ...emptyDraft(), claude: true, allowedTools: " Read \n\nEdit\n", addDirs: '"C:\\a b"\n', mcp: "file" as const,
      mcpFile: ' "C:\\m.json" ', appendSystemPrompt: "  \n ",
    };
    expect(profileFromDraft("i", draft).claudeOptions).toMatchObject({
      allowedTools: ["Read", "Edit"], addDirs: ["C:\\a b"], mcp: { mode: "file", file: "C:\\m.json" },
      appendSystemPrompt: null,
    });
  });

  it("keeps both ways of setting it up while typing, and saves the chosen one", () => {
    const typed = { ...draftFrom(claude()), setup: "fields" as const, model: "opus" };
    expect(typed.command).toBe("claude");
    expect(profileFromDraft("i", typed)).toMatchObject({ command: "claude", claudeOptions: { model: "opus" } });
    const back = profileFromDraft("i", { ...typed, setup: "command" }, claude());
    expect(back).not.toHaveProperty("claudeOptions");
    expect(profileFromDraft("i", { ...typed, claude: false }).claudeOptions).toBeUndefined();
  });

  it("opens More options only when something in it is set", () => {
    expect(hasMoreOptions({ ...emptyDraft(), model: "opus", appendSystemPrompt: "x" })).toBe(false);
    expect(hasMoreOptions({ ...emptyDraft(), chrome: "off" })).toBe(true);
    expect(hasMoreOptions({ ...emptyDraft(), mcp: "none" })).toBe(true);
  });

  it("hides the values of the env block, or all of what cannot be read", () => {
    const content = '{"env":{"A":"secret","B":2},"model":"x"}';
    expect(maskedSettings(content)).not.toContain("secret");
    expect(JSON.parse(maskedSettings(content))).toEqual({ env: { A: MASK, B: MASK }, model: "x" });
    expect(maskedSettings('{"env":"secret"}')).not.toContain("secret");
    expect(maskedSettings('{"env": secret')).toBe(MASK);
    expect(maskedSettings('{ "model": "x" }')).toBe('{ "model": "x" }');
  });

  it("knows what can hold secrets", () => {
    expect(hasSecrets(claude())).toBe(false);
    expect(hasSecrets({ ...claude(), env: { A: "1" } })).toBe(true);
    expect(hasSecrets(structured())).toBe(true);
    expect(hasSecrets({ ...structured(), claudeOptions: { ...none, settings: '{"model":"x"}' } })).toBe(false);
  });

  it("names everything an imported one can run or allow, without values", () => {
    const settings = JSON.stringify({
      hooks: {}, env: { A: "hidden" }, apiKeyHelper: "run-me", enabledPlugins: { "x@y": false },
    });
    const lines = importRisks({
      ...structured(),
      env: { TOKEN: "hidden" },
      claudeOptions: {
        ...none, permissionMode: "bypassPermissions", settings, mcp: { mode: "file", file: "m.json" }, chrome: true,
        allowedTools: ["Bash"], addDirs: ["D:\\data"], extraArgs: "--dangerously-skip-permissions",
      },
    });
    expect(lines).toEqual([
      "Permission mode: bypassPermissions",
      "Allowed without asking: Bash",
      "Extra settings (JSON), with hooks, env, apiKeyHelper",
      "MCP file: m.json",
      "Claude in Chrome: on",
      "Additional folders: D:\\data",
      "Extra arguments: --dangerously-skip-permissions",
      "Variables: TOKEN",
    ]);
    expect(importRisks({ ...structured(), env: {}, claudeOptions: { ...none, permissionMode: "plan" } })).toEqual([]);
  });

  it("is summed up by its program and model", () => {
    expect(profileSummary(structured())).toBe("claude · opus");
    expect(profileSummary({ ...structured(), claudeOptions: none })).toBe("claude");
    expect(profileSummary({ ...claude(), command: null })).toBe("default shell");
  });
});

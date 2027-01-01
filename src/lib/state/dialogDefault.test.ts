import { describe, expect, it } from "vitest";
import type { Dialog } from "./controller";
import { defaultButton } from "./dialogDefault";

const items = [{ label: "p: Terminal", processes: ["node.exe"] }];
const behind = { items: [], stop: false };
const copy = { type: "copyInto", name: "p", merged: [], refused: [], dirty: [] } as const;

const cases: [string, object, "cancel" | "confirm"][] = [
  ["closing the app with programs", { type: "closeApp", items }, "cancel"],
  ["closing the app with background sessions", { type: "closeApp", items: [], behind }, "cancel"],
  ["closing the app with both", { type: "closeApp", items, files: ["a"] }, "cancel"],
  ["closing the app with unsaved files only", { type: "closeApp", items: [], files: ["a"] }, "confirm"],
  ["running a file", { type: "runFile", path: "C:\\a.exe" }, "cancel"],
  ["deleting sessions", { type: "deleteSessions", plans: [] }, "cancel"],
  ["deleting a path", { type: "deletePath", path: "C:\\a", kind: "file", unsaved: 0 }, "cancel"],
  ["replacing files", { ...copy, conflicts: ["a"] }, "cancel"],
  ["copying files", { ...copy, conflicts: [] }, "confirm"],
  ["closing a tab", { type: "closeTab", items }, "confirm"],
  ["removing a project", { type: "removeProject", items, behind }, "confirm"],
  ["closing a group", { type: "closeGroup", name: "g", tabs: 2, kinds: [] }, "confirm"],
  ["closing tabs", { type: "closeTabs", tabs: 2, kinds: [] }, "confirm"],
  ["closing sessions", { type: "closeSessions", hours: null, items: [] }, "confirm"],
  ["pasting", { type: "paste", lines: 2, shown: "a", hidden: 0 }, "confirm"],
  ["adding projects", { type: "addProjects", paths: ["C:\\a"] }, "confirm"],
  ["deleting a profile", { type: "deleteProfile", name: "p", tabs: 0, isDefault: false }, "cancel"],
  ["exporting profiles", { type: "exportProfiles", names: ["p"] }, "confirm"],
  ["importing profiles", { type: "importProfiles", profiles: [{}], notes: [] }, "confirm"],
  ["importing nothing", { type: "importProfiles", profiles: [], notes: [] }, "cancel"],
  ["waiting for sessions to stop", { type: "stopping", count: 1 }, "cancel"],
  ["closing a tab with a deleted file", { type: "closeTab", items, gone: ["a"] }, "cancel"],
  ["removing a project with a deleted file", { type: "removeProject", items: [], gone: ["a"] }, "cancel"],
  ["removing a project with unsaved and deleted files", { type: "removeProject", items: [], files: ["b"], gone: ["a"] }, "cancel"],
  ["closing a group with a deleted file", { type: "closeGroup", name: "g", tabs: 2, kinds: [{ kind: "gone" }] }, "cancel"],
  ["closing tabs with a deleted file", { type: "closeTabs", tabs: 2, files: ["b"], kinds: [{ kind: "unsaved" }, { kind: "gone" }] }, "cancel"],
  ["closing tabs with unsaved files", { type: "closeTabs", tabs: 2, files: ["b"], kinds: [{ kind: "unsaved" }] }, "confirm"],
  ["closing the app over a deleted file", { type: "closeApp", items: [], gone: ["a"], keep: "off" }, "cancel"],
];

describe("the button Enter presses", () => {
  it.each(cases)("%s", (_, dialog, button) => {
    expect(defaultButton(dialog as Dialog)).toBe(button);
  });
});

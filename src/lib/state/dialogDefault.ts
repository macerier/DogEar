import type { Dialog } from "./controller";

/**
 * The button that has the focus when a question appears. Enter does what the user has just asked
 * for, except where that would stop the programs as the app closes, run a file, delete files from
 * the disk or delete a profile, whose text exists only in the app. Enter never loses a text that
 * only the app has: not that of a deleted file, which no "Save" of a question writes back, and with
 * unsaved changes it is "Save", never what gives them up.
 */
export function defaultButton(dialog: Dialog): "cancel" | "confirm" {
  if (losesOnlyCopy(dialog)) return "cancel";
  switch (dialog.type) {
    case "closeApp":
      return dialog.items.length || dialog.behind ? "cancel" : "confirm";
    case "copyInto":
      // Replacing does not go through the Recycle Bin.
      return dialog.conflicts.length ? "cancel" : "confirm";
    case "importProfiles":
      // With nothing to import there is only the button that closes.
      return dialog.profiles.length ? "confirm" : "cancel";
    case "runFile":
    case "deleteSessions":
    case "deletePath":
    case "stopping":
    case "deleteProfile":
      return "cancel";
    case "closeTab":
    case "closeGroup":
    case "closeTabs":
    case "closeSessions":
    case "removeProject":
    case "addProjects":
    case "exportProfiles":
    case "paste":
      return "confirm";
  }
}

/** It lists a deleted file whose text is only in its tab, by name or among the kinds. */
function losesOnlyCopy(dialog: Dialog): boolean {
  if ("kinds" in dialog) return dialog.kinds.some((k) => k.kind === "gone");
  return "gone" in dialog && !!dialog.gone?.length;
}

// What a file tab says of its file, in the tab bar and in the tree alike.
import type { FileTab } from "../lib/contract";
import type { FileInfo } from "../lib/files/workspace";

export function fileState(info: FileInfo | undefined) {
  if (info?.conflict) return { kind: "conflict", text: "Changed on disk, with unsaved edits" } as const;
  if (info?.deleted) return { kind: "deleted", text: "Deleted on disk" } as const;
  if (info?.dirty) return { kind: "dirty", text: "Unsaved changes" } as const;
  return null;
}

export const fileTooltip = (file: FileTab, info: FileInfo | undefined) =>
  [info?.path ?? file.path, fileState(info)?.text].filter(Boolean).join("\n");

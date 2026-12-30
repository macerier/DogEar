// What the header of a pane says of its tab: the same things as the tab bar.
import type { BackgroundActivity } from "../contract";
import type { FileInfo } from "../files/workspace";
import type { Indicator } from "../state/status";

export interface PaneInfo {
  title: string;
  tooltip?: string;
  /** Of a terminal tab. */
  status?: { indicator: Indicator; text: string; command?: boolean };
  /** Its session runs as a background session. */
  behind?: BackgroundActivity;
  /** Of a file tab: its icon and its mark. */
  file?: { name: string; info: FileInfo | undefined };
  /** Another tab runs the same session. */
  twin?: string | null;
  /** `exit 1`, `failed`. */
  code?: string | null;
}

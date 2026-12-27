/** A tab without an entry has not been started. */
export interface TabRuntime {
  status: "starting" | "running" | "exited" | "failed";
  generation: number;
  code?: number;
}

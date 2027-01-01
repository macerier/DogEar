// A key held in a terminal when a question appears must not answer it.

/** A press that began before this is taken to be meant for what was there before. */
export const SETTLE_MS = 300;

/** For `{@attach}` on a dialog. Enter and Space only; Esc and the mouse are not delayed. */
export function freshKeysOnly(element: HTMLElement): () => void {
  const view = element.ownerDocument.defaultView!;
  const shown = view.performance.now();
  /** The keys whose press the question has seen begin, late enough. */
  const pressed = new Set<string>();
  const stop = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
  };
  const down = (event: KeyboardEvent) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    // When it was pressed: a busy page may come to it much later.
    if (event.repeat || event.timeStamp - shown < SETTLE_MS) stop(event);
    else pressed.add(event.key);
  };
  // Space presses a button when it is let go.
  const up = (event: KeyboardEvent) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    if (!pressed.delete(event.key)) stop(event);
  };
  element.addEventListener("keydown", down, true);
  element.addEventListener("keyup", up, true);
  return () => {
    element.removeEventListener("keydown", down, true);
    element.removeEventListener("keyup", up, true);
  };
}

// What the page does with the keys, the wheel, the mouse and the focus of a window: the same in
// every one, for the surface of that one.
import type { AppController } from "./controller";
import { focusOf, handleKey, handleKeyAfter, handleMouseUp } from "./keyboard";
import type { Stage } from "./stage";

/** Puts the listeners on the window of `stage`; returns what takes them away. */
export function listenOn(own: Window, app: AppController, stage: Stage): () => void {
  const onKey = (event: KeyboardEvent) => handleKey(event, app, (text) => app.copyText(text), stage);
  const onWheel = (event: WheelEvent) => event.ctrlKey && event.preventDefault(); // zoom
  // The webview's own menu offers reload and print; terminals and inputs keep it for paste.
  const onMenu = (event: MouseEvent) => {
    if (focusOf(event.target) === "other") event.preventDefault();
  };
  // Only the mouse: keyboard users keep the focus where Tab took them.
  const onMouseUp = (event: MouseEvent) => handleMouseUp(event.target, app, stage);
  // Of the window itself: what was seen depends on it.
  const onFocus = () => app.setFocused(true, stage);
  const onBlur = () => app.setFocused(false, stage);
  const onPress = () => app.keyboardTaken();
  const onFocusIn = (event: FocusEvent) => app.keepOff(event.target);
  own.addEventListener("pointerdown", onPress, true);
  own.addEventListener("focusin", onFocusIn);
  own.addEventListener("focus", onFocus);
  own.addEventListener("blur", onBlur);
  app.setFocused(own.document.hasFocus(), stage);
  own.addEventListener("mouseup", onMouseUp, true);
  own.addEventListener("keydown", onKey, true);
  own.addEventListener("keydown", handleKeyAfter);
  own.addEventListener("wheel", onWheel, { passive: false });
  own.addEventListener("contextmenu", onMenu);
  return () => {
    own.removeEventListener("focus", onFocus);
    own.removeEventListener("blur", onBlur);
    own.removeEventListener("pointerdown", onPress, true);
    own.removeEventListener("focusin", onFocusIn);
    own.removeEventListener("mouseup", onMouseUp, true);
    own.removeEventListener("keydown", onKey, true);
    own.removeEventListener("keydown", handleKeyAfter);
    own.removeEventListener("wheel", onWheel);
    own.removeEventListener("contextmenu", onMenu);
  };
}

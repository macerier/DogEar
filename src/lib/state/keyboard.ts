// Where a key press goes. Runs in the capture phase on the window, before xterm sees it.
import { isBrowserShortcut, matchShortcut } from "../terminal/keys";
import type { AppController } from "./controller";
import { get } from "svelte/store";
import { menu } from "../../components/menu";

export type Focus = "terminal" | "editor" | "input" | "other";

export function focusOf(target: EventTarget | null): Focus {
  if (!(target instanceof Element)) return "other";
  // xterm reads the keyboard through a textarea of its own.
  if (target.closest(".terminal")) return "terminal";
  // CodeMirror, its search and go-to-line fields included.
  if (target.closest(".cm-editor")) return "editor";
  return target.matches("input, textarea, select, [contenteditable]") ? "input" : "other";
}

/** A click that lands on nothing that takes the keyboard gives it back to the tab. */
export function handleMouseUp(target: EventTarget | null, app: AppController): void {
  if (focusOf(target) !== "other") return;
  if (target instanceof Element && target.closest("dialog, [role='menu']")) return;
  // Its keys (arrows, F2, Delete) work after a click in it.
  if (target instanceof Element && target.closest(".files [role='tree']")) return;
  app.focusTerminal();
}

/** F6: from the tab to the active project, from anywhere else to the tab. */
function toggleFocus(focus: Focus, app: AppController): void {
  menu.set(null);
  const project = document.querySelector<HTMLElement>(".sidebar .project[aria-current='true']");
  if (focus === "terminal" || focus === "editor") project?.focus();
  else app.focusContent();
}

/** Ctrl+Shift+A: xterm sends nothing for it, so no program in a terminal can want it. */
function isSessionsKey(e: KeyboardEvent): boolean {
  const others = e.altKey || e.metaKey || e.getModifierState("AltGraph");
  return e.code === "KeyA" && e.ctrlKey && e.shiftKey && !others;
}

/** Escape is the view's unless a menu, a drag or a field outside it is what it would end. */
function closesSessions(event: KeyboardEvent): boolean {
  if (event.key !== "Escape" || document.querySelector("[role='menu']")) return false;
  if (document.body.classList.contains("dragging-item")) return false;
  return focusOf(event.target) !== "input" || !!(event.target as Element).closest(".sessions");
}

export function handleKey(
  event: KeyboardEvent,
  app: AppController,
  copy: (text: string) => void,
): void {
  if (event.isComposing) return;
  // In the editor CodeMirror comes first, and it ignores what is prevented: see `handleKeyAfter`.
  if (isBrowserShortcut(event) && focusOf(event.target) !== "editor") event.preventDefault();
  const shortcut = matchShortcut(event);
  const { dialog, settingsOpen, sessionsOpen, quickOpen, settings } = get(app.state);
  if (dialog || settingsOpen) return;

  const swallow = () => {
    event.preventDefault();
    event.stopPropagation();
  };
  // The box has the keyboard; nothing behind it changes.
  if (quickOpen) {
    if (shortcut?.type === "quickOpen") swallow();
    return;
  }
  const focus = focusOf(event.target);
  const afterCtrlX = focus === "terminal" && app.chords.press(app.terminals?.visibleId ?? "", event);
  if (isSessionsKey(event)) {
    swallow();
    if (!event.repeat) app.toggleSessions();
    return;
  }
  if (sessionsOpen && closesSessions(event)) {
    swallow();
    app.hideSessions();
    return;
  }
  if (!shortcut) return;

  const session = app.terminals?.visible;
  // The terminals behind the Sessions view take nothing: the key stays with the view.
  const forTerminal = ["copy", "copyIfSelection", "paste", "shiftEnter"].includes(shortcut.type);
  if (sessionsOpen && forTerminal) return;

  switch (shortcut.type) {
    case "copy":
    case "copyIfSelection": {
      if (focus === "input" || focus === "editor") return;
      const selection = session?.view.getSelection();
      if (selection) {
        copy(selection);
        session!.view.clearSelection(); // the next Ctrl+C interrupts
        swallow();
      } else if (session?.view.blankSelection()) {
        // Nothing to put on the clipboard, and not meant as an interrupt either.
        session.view.clearSelection();
        swallow();
      } else if (shortcut.type === "copy") swallow();
      return;
    }
    case "paste":
      if (focus === "input" || focus === "editor") return;
      // No preventDefault: the webview then raises a paste event on the focused element.
      event.stopPropagation();
      if (focus === "other") app.focusContent();
      return;
    case "shiftEnter":
      if (focus !== "terminal") return;
      swallow(); // also keeps the keypress, which would send a plain CR
      session?.input("\x1b\r");
      return;
    case "quickOpen":
      if (focus === "terminal" && !shortcut.always) {
        if (settings?.ctrlPOpensFiles === false || afterCtrlX || event.repeat) return;
      }
      // Without a project there is nothing to list, and the key stays where it was going.
      if (!app.openQuickOpen()) return;
      menu.set(null);
      swallow();
      return;
    case "toggleFocus":
      swallow();
      if (event.repeat) return;
      if (sessionsOpen) app.hideSessions();
      else toggleFocus(focus, app);
      return;
    default:
      swallow();
      if (!event.repeat || shortcut.type === "stepTab" || shortcut.type === "zoom") void app.run(shortcut);
  }
}

/** In the bubble phase: what the editor left of the page's own keys is suppressed too. */
export function handleKeyAfter(event: KeyboardEvent): void {
  if (!event.isComposing && isBrowserShortcut(event)) event.preventDefault();
}

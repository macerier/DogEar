// Where a key press goes. Runs in the capture phase on the window, before xterm sees it.
import { isBrowserShortcut, matchShortcut, type PaneShortcut, type Shortcut } from "../terminal/keys";
import type { AppController } from "./controller";
import { tick } from "svelte";
import { get } from "svelte/store";
import { menu } from "../../components/menu";
import { tabsInPanes } from "./paneArea";
import { sectionOpen } from "./sections";
import type { Stage } from "./stage";

export type Focus = "terminal" | "editor" | "input" | "other";

/** Not `instanceof`: every window has an `Element` of its own. */
export const isElement = (target: EventTarget | null): target is Element =>
  (target as Node | null)?.nodeType === 1;

export function focusOf(target: EventTarget | null): Focus {
  if (!isElement(target)) return "other";
  // xterm reads the keyboard through a textarea of its own.
  if (target.closest(".terminal")) return "terminal";
  // CodeMirror, its search and go-to-line fields included, and a picture in its place.
  if (target.closest(".cm-editor, [data-image]")) return "editor";
  return target.matches("input, textarea, select, [contenteditable]") ? "input" : "other";
}

/** A click that lands on nothing that takes the keyboard gives it back to the tab. */
export function handleMouseUp(target: EventTarget | null, app: AppController, stage: Stage = app.main): void {
  if (app.goToDialog(stage) || focusOf(target) !== "other") return;
  if (isElement(target) && target.closest("dialog, [role='menu']")) return;
  // Its keys (arrows, F2, Delete) work after a click in it.
  if (isElement(target) && target.closest(".files [role='tree']")) return;
  app.focusTerminal(stage);
}

/** F6: from the tab to the active project, from anywhere else to the tab. */
function toggleFocus(focus: Focus, app: AppController, stage: Stage): void {
  menu.set(null);
  const toProject = () => {
    const row = () => app.main.page?.querySelector<HTMLElement>(".sidebar .project[aria-current='true']");
    const focus = () => {
      const active = row();
      if (active) return active.focus();
      // The filter hides it.
      app.clearProjectFilter?.();
      void tick().then(() => row()?.focus());
    };
    // At once when it is there; else the section is opened first.
    if (sectionOpen(get(app.state).sections, "projects")) focus();
    else void app.showSection("projects").then(focus);
  };
  if (stage !== app.main) {
    app.bringToFront();
    toProject();
  } else if (focus === "terminal" || focus === "editor") toProject();
  else app.focusContent(stage);
}

/** Ctrl+Shift+A: xterm sends nothing for it, so no program in a terminal can want it. */
function isSessionsKey(e: KeyboardEvent): boolean {
  const others = e.altKey || e.metaKey || e.getModifierState("AltGraph");
  return e.code === "KeyA" && e.ctrlKey && e.shiftKey && !others;
}

const PANE_KEYS: readonly Shortcut["type"][] = [
  "splitPane",
  "focusPane",
  "movePane",
  "maximisePane",
  "closePane",
  "evenPanes",
];
const isPaneKey = (shortcut: Shortcut): shortcut is PaneShortcut => PANE_KEYS.includes(shortcut.type);

/** Where the keys of the panes work: a terminal, an editor, the header of a pane. */
function inPanes(target: EventTarget | null): boolean {
  const focus = focusOf(target);
  if (focus === "terminal" || focus === "editor") return true;
  return isElement(target) && !!target.closest("[data-pane-header]");
}

/** Escape is the view's unless a menu, a drag or a field outside it is what it would end. */
function closesSessions(event: KeyboardEvent): boolean {
  const page = (event.target as Node).ownerDocument ?? document;
  if (event.key !== "Escape" || page.querySelector("[role='menu']")) return false;
  if (page.body.classList.contains("dragging-item")) return false;
  return focusOf(event.target) !== "input" || !!(event.target as Element).closest(".sessions");
}

export function handleKey(
  event: KeyboardEvent,
  app: AppController,
  copy: (text: string) => void,
  stage: Stage = app.main,
): void {
  if (event.isComposing) return;
  // In the editor CodeMirror comes first, and it ignores what is prevented: see `handleKeyAfter`.
  if (isBrowserShortcut(event) && focusOf(event.target) !== "editor") event.preventDefault();
  const shortcut = matchShortcut(event);
  const { snapshot, dialog, quickOpen, settings, ...open } = get(app.state);
  // They cover the main window only.
  const settingsOpen = open.settingsOpen && stage === app.main;
  const sessionsOpen = open.sessionsOpen && stage === app.main;
  if (dialog || settingsOpen || (open.legendOpen && stage === app.main)) return;

  const swallow = () => {
    event.preventDefault();
    event.stopPropagation();
  };
  // The box has the keyboard; nothing behind it changes.
  if (quickOpen?.window === stage.window) {
    if (shortcut?.type === "quickOpen") swallow();
    return;
  }
  const focus = focusOf(event.target);
  const session = app.terminals?.visibleIn(stage.window);
  const afterCtrlX = focus === "terminal" && app.chords.press(session?.tabId ?? "", event);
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
  const forTerminal = ["copy", "copyIfSelection", "paste", "shiftEnter"].includes(shortcut.type);
  // Any other shortcut says what the user is after now.
  if (!forTerminal) app.keyboardTaken();

  if (isPaneKey(shortcut)) {
    if (sessionsOpen || !inPanes(event.target)) return;
    // All but the splits mean nothing with one pane: the key goes where it went before.
    const split = tabsInPanes(stage.surface(snapshot)).length > 1;
    if (shortcut.type !== "splitPane" && !split) return;
    swallow();
    if (!event.repeat || shortcut.type === "focusPane") void app.run(shortcut, stage);
    return;
  }

  // The terminals behind the Sessions view take nothing: the key stays with the view.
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
      if (focus === "other") app.focusContent(stage);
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
      // With nothing to offer the box stays shut, and the key goes where it was going.
      if (!app.openQuickOpen(stage)) return;
      menu.set(null);
      swallow();
      return;
    case "filterProjects":
      swallow();
      if (event.repeat) return;
      menu.set(null);
      void app.focusProjectFilter();
      return;
    case "toggleFocus":
      swallow();
      if (event.repeat) return;
      if (sessionsOpen) app.hideSessions();
      else toggleFocus(focus, app, stage);
      return;
    default:
      swallow();
      if (!event.repeat || shortcut.type === "stepTab" || shortcut.type === "zoom") void app.run(shortcut, stage);
  }
}

/** In the bubble phase: what the editor left of the page's own keys is suppressed too. */
export function handleKeyAfter(event: KeyboardEvent): void {
  if (!event.isComposing && isBrowserShortcut(event)) event.preventDefault();
}

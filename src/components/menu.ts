// The one popup menu of the window: context menus and the profile list.
import { writable } from "svelte/store";

export interface MenuItem {
  label: string;
  /** Null keeps the place of a swatch, so that the labels line up. */
  color?: string | null;
  disabled?: boolean;
  /** A tooltip, such as why it is disabled. */
  title?: string;
  /** A line under the item, such as why it is disabled. */
  note?: string;
  /** Draws a line above the item. */
  separated?: boolean;
  /** A row of colours under the label instead of one action. */
  choices?: MenuChoice[];
  run?(): void;
}

export interface MenuChoice {
  label: string;
  /** Null is "no colour". */
  color: string | null;
  checked: boolean;
  run(): void;
}

export interface MenuState {
  items: MenuItem[];
  x: number;
  y: number;
  origin: HTMLElement | null;
  /** Of the window it was asked for in, the only one that shows it; without one, the main one. */
  page?: Document;
}

export const menu = writable<MenuState | null>(null);

/** Opens at the pointer, or under the element when it came from the keyboard. */
export function openMenu(event: Event, items: MenuItem[], page?: Document): void {
  event.preventDefault();
  event.stopPropagation();
  const target = event.currentTarget as HTMLElement | null;
  const rect = target?.getBoundingClientRect();
  const mouse = event as MouseEvent;
  const byPointer = mouse.clientX > 0 || mouse.clientY > 0;
  menu.set({
    items,
    page: page ?? target?.ownerDocument ?? document,
    // Escape returns the focus to the element only when the keyboard was on it.
    origin: byPointer ? null : target,
    x: byPointer ? mouse.clientX : (rect?.left ?? 0),
    y: byPointer ? mouse.clientY : (rect?.bottom ?? 0),
  });
}

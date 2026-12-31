// The ticks that show and hide the sections of the sidebar.
import { get } from "svelte/store";
import type { AppController } from "../lib/state/controller";
import { SECTION_NAMES } from "../lib/state/sections";
import type { MenuItem } from "./menu";

export const sectionTicks = (app: AppController): MenuItem[] =>
  get(app.state).sections.map(({ id, hidden }) => ({
    label: SECTION_NAMES[id],
    checked: !hidden,
    disabled: id === "projects",
    run: () => app.setSectionHidden(id, !hidden),
  }));

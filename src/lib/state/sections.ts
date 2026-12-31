// The sections of the sidebar: which there are, in what order and how tall. The backend keeps the
// same rules.
import type { Panels, SidebarSection } from "../contract";

export type SectionId = SidebarSection["id"];

export const SECTION_MIN = 80;
export const SECTION_MAX = 1200;
const SECTION_HEIGHT = 220;

export const SECTION_NAMES: Record<SectionId, string> = {
  projects: "Projects",
  past: "Past sessions",
  files: "Files",
};

export const clampHeight = (height: number) =>
  Math.round(Math.min(SECTION_MAX, Math.max(SECTION_MIN, height)));

/** In the default order. */
export const defaultSections = (filesHeight = SECTION_HEIGHT): SidebarSection[] => [
  { id: "projects", collapsed: false, hidden: false, height: 0 },
  { id: "past", collapsed: true, hidden: false, height: SECTION_HEIGHT },
  { id: "files", collapsed: false, hidden: false, height: clampHeight(filesHeight) },
];

const ORDER = defaultSections().map((s) => s.id);

function readable(entry: unknown): entry is SidebarSection {
  const section = entry as Partial<SidebarSection> | null;
  return (
    ORDER.includes(section?.id as SectionId) &&
    typeof section?.collapsed === "boolean" &&
    typeof section.hidden === "boolean" &&
    Number.isFinite(section.height)
  );
}

/**
 * Each section once. An entry that cannot be read counts as missing, and a missing one comes before
 * the first that follows it by default.
 */
export function normalizeSections(list: unknown, filesHeight?: number): SidebarSection[] {
  const sections: SidebarSection[] = [];
  for (const entry of Array.isArray(list) ? list : []) {
    if (!readable(entry) || sections.some((s) => s.id === entry.id)) continue;
    const { id, collapsed, hidden, height } = entry;
    sections.push(
      id === "projects"
        ? { id, collapsed, hidden: false, height: 0 }
        : { id, collapsed, hidden, height: clampHeight(height) },
    );
  }
  for (const missing of defaultSections(filesHeight)) {
    if (sections.some((s) => s.id === missing.id)) continue;
    const at = sections.findIndex((s) => ORDER.indexOf(s.id) > ORDER.indexOf(missing.id));
    sections.splice(at < 0 ? sections.length : at, 0, missing);
  }
  return sections;
}

/** `filesHeight` stays equal to the height of the files, for versions that have no sections. */
export function withSections(panels: Panels, list: unknown): Panels {
  const sections = normalizeSections(list, panels.filesHeight);
  return { ...panels, sections, filesHeight: sectionOf(sections, "files").height };
}

export const sectionOf = (sections: SidebarSection[], id: SectionId) =>
  sections.find((s) => s.id === id)!;

/** On screen with its contents. */
export function sectionOpen(sections: SidebarSection[], id: SectionId): boolean {
  const { collapsed, hidden } = sectionOf(sections, id);
  return !collapsed && !hidden;
}

export function patchSection(
  sections: SidebarSection[],
  id: SectionId,
  patch: Partial<Omit<SidebarSection, "id">>,
): SidebarSection[] {
  return sections.map((s) => (s.id === id ? { ...s, ...patch } : s));
}

/** Puts `id` just before or after `target`. */
export function moveSection(
  sections: SidebarSection[],
  id: SectionId,
  target: SectionId,
  side: "before" | "after",
): SidebarSection[] {
  if (id === target) return sections;
  const rest = sections.filter((s) => s.id !== id);
  const at = rest.findIndex((s) => s.id === target) + (side === "after" ? 1 : 0);
  rest.splice(at, 0, sectionOf(sections, id));
  return rest;
}

/** The order only: what is collapsed, hidden or resized stays. */
export const defaultOrder = (sections: SidebarSection[]): SidebarSection[] =>
  ORDER.map((id) => sectionOf(sections, id));

/**
 * Of the sections that are drawn, the one that takes the height left over: the projects when
 * expanded, else the last expanded one.
 */
export function fillerOf(drawn: SidebarSection[]): SectionId | null {
  const open = drawn.filter((s) => !s.collapsed);
  return (open.find((s) => s.id === "projects") ?? open.at(-1))?.id ?? null;
}

/**
 * The edge of a drawn section whose separator changes its height: the one towards the section that
 * takes the rest. None for that one, for a collapsed one, or when there is no such section.
 */
export function separatorEdge(drawn: SidebarSection[], id: SectionId): "top" | "bottom" | null {
  const filler = fillerOf(drawn);
  const at = drawn.findIndex((s) => s.id === id);
  if (!filler || id === filler || at < 0 || drawn[at].collapsed) return null;
  return at > drawn.findIndex((s) => s.id === filler) ? "top" : "bottom";
}

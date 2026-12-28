// What is typed in Settings and not saved yet. It lives as long as the page, so that closing
// Settings or opening another profile loses nothing.
import { get, writable } from "svelte/store";
import type { Appearance, CursorShape, Profile, Settings } from "../contract";
import { fontStack } from "../terminal/appearance";
import { FONT_SIZE_MAX, FONT_SIZE_MIN } from "../terminal/zoom";
import {
  draftFrom, emptyDraft, envError, generalFrom, generalToSettings, profileFromDraft, rebase, same,
  type GeneralDraft, type ProfileDraft,
} from "./profileForm";

/** The key of the profile that does not exist yet; no stored profile has an empty id. */
export const NEW_PROFILE = "";

export interface Draft<T> {
  /** The values when the typing started. */
  base: T;
  values: T;
}

export interface AppearanceDraft {
  fontFamily: string;
  fontSize: string;
  fontWeight: string;
  colorScheme: string;
  cursorShape: CursorShape;
}

export type CopyDraft = Pick<
  Settings,
  "copyOnSelect" | "cleanCopiedText" | "trimClaudeIndent" | "confirmMultilinePaste"
>;

export function copyFrom(settings: Settings): CopyDraft {
  const { copyOnSelect, cleanCopiedText, trimClaudeIndent, confirmMultilinePaste } = settings;
  return { copyOnSelect, cleanCopiedText, trimClaudeIndent, confirmMultilinePaste };
}

/** Sizes imported from points have many decimals. */
const shownSize = (size: number) => String(Math.round(size * 100) / 100);

export function appearanceFrom(settings: Settings): AppearanceDraft {
  const { fontFamily, fontWeight, colorScheme, cursorShape } = settings;
  const fontSize = shownSize(settings.fontSize);
  return { fontFamily, fontSize, fontWeight, colorScheme, cursorShape };
}

/** Only what differs from `base` is written, so that a size shown rounded is not saved rounded. */
function appearanceToSettings(
  base: AppearanceDraft,
  values: AppearanceDraft,
  settings: Settings,
): { settings: Settings } | { error: string } {
  const changed = Object.entries(values).filter(([key, value]) => value !== base[key as keyof AppearanceDraft]);
  const { fontSize, ...rest } = Object.fromEntries(changed) as Partial<AppearanceDraft>;
  const next: Settings = { ...settings, ...rest };
  if (fontSize !== undefined) {
    const size = Number(fontSize.trim());
    if (!fontSize.trim() || !(size >= FONT_SIZE_MIN && size <= FONT_SIZE_MAX)) {
      return { error: `The font size must be a number from ${FONT_SIZE_MIN} to ${FONT_SIZE_MAX}.` };
    }
    next.fontSize = size;
  }
  return { settings: next };
}

export interface Change {
  label: string;
  from: string;
  to: string;
}

/** What applying an import would change; nothing when the look is already the same. */
export function importChanges(settings: Settings, found: Appearance): Change[] {
  const onOff = (value: boolean) => (value ? "on" : "off");
  const rows: [label: string, from: string, to: string, same?: boolean][] = [
    ["Font", settings.fontFamily, found.fontFamily, fontStack(settings.fontFamily) === fontStack(found.fontFamily)],
    ["Size", `${shownSize(settings.fontSize)} px`, `${shownSize(found.fontSize)} px`],
    ["Weight", settings.fontWeight, found.fontWeight],
    ["Color scheme", settings.colorScheme, found.colorScheme],
    ["Cursor shape", settings.cursorShape, found.cursorShape],
    ["Copy on select", onOff(settings.copyOnSelect), onOff(found.copyOnSelect)],
  ];
  // A scheme of the file can keep its name and have other colours.
  const { scheme } = found;
  const stored = settings.customSchemes.find((s) => s.name === scheme?.name);
  const recolored = !!scheme && Object.entries(scheme).some(([k, v]) => stored?.[k as keyof typeof scheme] !== v);
  if (recolored && settings.colorScheme === found.colorScheme) {
    rows[3] = ["Color scheme", settings.colorScheme, `${found.colorScheme} (new colors)`];
  }
  return rows.filter(([, from, to, equal]) => !(equal ?? from === to)).map(([label, from, to]) => ({ label, from, to }));
}

/** The settings with the import applied; a scheme of the file replaces the one of its name. */
export function importedSettings(settings: Settings, { scheme, ...fields }: Appearance): Settings {
  const customSchemes = scheme
    ? [...settings.customSchemes.filter((s) => s.name !== scheme.name), scheme]
    : settings.customSchemes;
  return { ...settings, ...fields, customSchemes };
}

export interface FormsState {
  /** The profile whose form is open. */
  editing: string | null;
  drafts: Record<string, Draft<ProfileDraft>>;
  /** By profile id, why the last save was refused. */
  errors: Record<string, string>;
  /** Why the list could not be saved after a move or a removal. */
  listError: string;
  /** Null while nothing is changed. */
  general: Draft<GeneralDraft> | null;
  generalError: string;
  appearance: Draft<AppearanceDraft> | null;
  appearanceError: string;
  copy: Draft<CopyDraft> | null;
  copyError: string;
  busy: boolean;
}

const without = <T>(record: Record<string, T>, key: string) =>
  Object.fromEntries(Object.entries(record).filter(([k]) => k !== key));

export class SettingsForms {
  readonly state = writable<FormsState>({
    editing: null,
    drafts: {},
    errors: {},
    listError: "",
    general: null,
    generalError: "",
    appearance: null,
    appearanceError: "",
    copy: null,
    copyError: "",
    busy: false,
  });

  constructor(
    private settings: () => Settings,
    /** Null once saved, otherwise why not. */
    private write: (next: Settings) => Promise<string | null>,
  ) {}

  private patch(change: Partial<FormsState>): void {
    this.state.update((s) => ({ ...s, ...change }));
  }

  private profile(id: string): Profile | undefined {
    return this.settings().profiles.find((p) => p.id === id);
  }

  unsaved(id: string): boolean {
    const draft = get(this.state).drafts[id];
    return !!draft && !same(draft.base, draft.values);
  }

  edit(id: string): void {
    const { editing, drafts, errors } = get(this.state);
    let kept = drafts;
    if (editing !== null && editing !== id && !this.unsaved(editing)) kept = without(kept, editing);
    if (!kept[id]) {
      const profile = this.profile(id);
      const values = profile ? draftFrom(profile) : emptyDraft();
      kept = { ...kept, [id]: { base: values, values } };
    }
    this.patch({ editing: id, drafts: kept, errors: without(errors, editing ?? id), listError: "" });
  }

  change(id: string, values: ProfileDraft): void {
    const { drafts } = get(this.state);
    if (drafts[id]) this.patch({ drafts: { ...drafts, [id]: { ...drafts[id], values } } });
  }

  cancel(id: string): void {
    const { drafts, errors } = get(this.state);
    this.patch({ editing: null, drafts: without(drafts, id), errors: without(errors, id) });
  }

  /** One save at a time: each is built on the settings the one before left. */
  private async store(next: Settings): Promise<string | null> {
    this.patch({ busy: true });
    try {
      return await this.write(next);
    } finally {
      this.patch({ busy: false });
    }
  }

  private refused(id: string, error: string): false {
    this.patch({ errors: { ...get(this.state).errors, [id]: error } });
    return false;
  }

  async save(id: string): Promise<boolean> {
    const { drafts, errors, busy } = get(this.state);
    const draft = drafts[id];
    if (!draft || busy) return false;
    this.patch({ errors: without(errors, id), listError: "" });
    const invalid = envError(draft.values.env);
    if (invalid) return this.refused(id, invalid);
    const settings = this.settings();
    const old = this.profile(id);
    const profile = profileFromDraft(id === NEW_PROFILE ? crypto.randomUUID() : id, draft.values, old);
    // One that is gone from the file meanwhile is added again: saving it was asked for.
    const profiles = old
      ? settings.profiles.map((p) => (p.id === id ? profile : p))
      : [...settings.profiles, profile];
    const error = await this.store({ ...settings, profiles });
    if (error !== null) return this.refused(id, error);
    const now = get(this.state);
    this.patch({ editing: now.editing === id ? null : now.editing, drafts: without(now.drafts, id) });
    return true;
  }

  /** An export or an import; why it failed is shown under the list. */
  async attempt(action: () => Promise<unknown>): Promise<void> {
    this.patch({ listError: "" });
    try {
      await action();
    } catch (error) {
      this.patch({ listError: String(error) });
    }
  }

  /** At the end of the list. */
  add(profiles: Profile[]): Promise<boolean> {
    return this.list([...this.settings().profiles, ...profiles]);
  }

  private async list(profiles: Profile[]): Promise<boolean> {
    this.patch({ listError: "" });
    const error = await this.store({ ...this.settings(), profiles });
    if (error !== null) this.patch({ listError: error });
    return error === null;
  }

  async move(id: string, toIndex: number): Promise<void> {
    const profiles = [...this.settings().profiles];
    const from = profiles.findIndex((p) => p.id === id);
    if (get(this.state).busy || from < 0 || toIndex < 0 || toIndex >= profiles.length || from === toIndex) return;
    profiles.splice(toIndex, 0, ...profiles.splice(from, 1));
    await this.list(profiles);
  }

  async remove(id: string): Promise<boolean> {
    if (get(this.state).busy) return false;
    const removed = await this.list(this.settings().profiles.filter((p) => p.id !== id));
    if (removed) {
      const { editing, drafts, errors } = get(this.state);
      this.patch({
        editing: editing === id ? null : editing,
        drafts: without(drafts, id),
        errors: without(errors, id),
      });
    }
    return removed;
  }

  general(): GeneralDraft {
    return get(this.state).general?.values ?? generalFrom(this.settings());
  }

  changeGeneral(values: GeneralDraft): void {
    const base = get(this.state).general?.base ?? generalFrom(this.settings());
    this.patch({ general: same(base, values) ? null : { base, values }, generalError: "" });
  }

  async saveGeneral(): Promise<boolean> {
    const { general, busy } = get(this.state);
    if (!general || busy) return false;
    const result = generalToSettings(general.base, general.values, this.settings());
    const error = "error" in result ? result.error : await this.store(result.settings);
    this.patch(error === null ? { general: null, generalError: "" } : { generalError: error });
    return error === null;
  }

  appearance(): AppearanceDraft {
    return get(this.state).appearance?.values ?? appearanceFrom(this.settings());
  }

  changeAppearance(values: AppearanceDraft): void {
    const base = get(this.state).appearance?.base ?? appearanceFrom(this.settings());
    this.patch({ appearance: same(base, values) ? null : { base, values }, appearanceError: "" });
  }

  async saveAppearance(): Promise<boolean> {
    const { appearance, busy } = get(this.state);
    if (!appearance || busy) return false;
    const result = appearanceToSettings(appearance.base, appearance.values, this.settings());
    const error = "error" in result ? result.error : await this.store(result.settings);
    this.patch(error === null ? { appearance: null, appearanceError: "" } : { appearanceError: error });
    return error === null;
  }

  copy(): CopyDraft {
    return get(this.state).copy?.values ?? copyFrom(this.settings());
  }

  changeCopy(values: CopyDraft): void {
    const base = get(this.state).copy?.base ?? copyFrom(this.settings());
    this.patch({ copy: same(base, values) ? null : { base, values }, copyError: "" });
  }

  async saveCopy(): Promise<boolean> {
    const { copy, busy } = get(this.state);
    if (!copy || busy) return false;
    // Only what was changed is written over what the settings hold now.
    const changed = Object.entries(copy.values).filter(([k, v]) => v !== copy.base[k as keyof CopyDraft]);
    const error = await this.store({ ...this.settings(), ...Object.fromEntries(changed) });
    this.patch(error === null ? { copy: null, copyError: "" } : { copyError: error });
    return error === null;
  }

  /** The settings changed: what was not typed over follows them. */
  rebase(settings: Settings): void {
    const { drafts, general, appearance, copy } = get(this.state);
    const moved = Object.entries(drafts).map(([id, draft]) => {
      const profile = settings.profiles.find((p) => p.id === id);
      if (!profile) return [id, draft];
      const base = draftFrom(profile);
      return [id, { base, values: rebase(draft.base, draft.values, base) }];
    });
    const base = generalFrom(settings);
    const values = general && rebase(general.base, general.values, base);
    const look = appearanceFrom(settings);
    const chosen = appearance && rebase(appearance.base, appearance.values, look);
    const stored = copyFrom(settings);
    const ticked = copy && rebase(copy.base, copy.values, stored);
    this.patch({
      drafts: Object.fromEntries(moved),
      general: values && !same(base, values) ? { base, values } : null,
      appearance: chosen && !same(look, chosen) ? { base: look, values: chosen } : null,
      copy: ticked && !same(stored, ticked) ? { base: stored, values: ticked } : null,
    });
  }
}

import type { Profile, Project, Snapshot, Tab } from "../contract";

/** Responses can arrive out of order; an older snapshot must not replace a newer one. */
export function isNewer(shown: Pick<Snapshot, "revision"> | null, next: Pick<Snapshot, "revision">) {
  return !shown || next.revision >= shown.revision;
}

export function activeProject(snapshot: Snapshot | null): Project | undefined {
  return snapshot?.projects.find((p) => p.id === snapshot.activeProjectId);
}

export function activeTab(project: Project | undefined): Tab | undefined {
  return project?.tabs.find((t) => t.id === project.activeTabId) ?? project?.tabs[0];
}

/** An unknown profile behaves as Shell; the stored id is left alone. */
export function profileOf(profiles: Profile[], id: string): Profile | undefined {
  return profiles.find((p) => p.id === id) ?? profiles.find((p) => p.id === "shell");
}

/** Claude tabs whose session an earlier tab, in the order shown, holds too: tab id -> that tab. */
export function sharedSessions(snapshot: Snapshot | null, profiles: Profile[]): Record<string, string> {
  const first = new Map<string, string>();
  const shared: Record<string, string> = {};
  for (const tab of snapshot?.projects.flatMap((p) => p.tabs) ?? []) {
    if (!tab.claudeSessionId || profileOf(profiles, tab.profileId)?.kind !== "claude") continue;
    const id = tab.claudeSessionId.toLowerCase();
    const holder = first.get(id);
    if (holder) shared[tab.id] = holder;
    else first.set(id, tab.id);
  }
  return shared;
}

/** Says which tab has the session that another one holds too. */
export function twinText(snapshot: Snapshot, profiles: Profile[], holder: string | undefined): string | null {
  const owner = snapshot.projects.find((p) => p.tabs.some((t) => t.id === holder));
  return owner ? `Same Claude session as ${owner.name}, tab "${tabTitles(owner, profiles)[holder!]}"` : null;
}

export function tabTitles(project: Project, profiles: Profile[]): Record<string, string> {
  // The user's title, else the name of the Claude session.
  const given = project.tabs.map((t) => {
    const claude = profileOf(profiles, t.profileId)?.kind === "claude";
    return t.title || (claude ? t.sessionTitle : null) || null;
  });
  // Tabs with a name of their own take no number.
  const names = project.tabs.map((t, i) =>
    given[i] ? "" : (profileOf(profiles, t.profileId)?.name ?? "Shell"),
  );
  const count = (list: string[], name: string) => list.filter((n) => n === name).length;
  return Object.fromEntries(
    project.tabs.map((tab, i) => {
      const name = names[i];
      const numbered = count(names, name) > 1 ? `${name} ${count(names.slice(0, i + 1), name)}` : name;
      return [tab.id, given[i] ?? numbered];
    }),
  );
}

<script lang="ts">
  import { tick } from "svelte";
  import { APP_VERSION } from "../lib/about";
  import { clock } from "../lib/state/clock";
  import { SIDEBAR_MAX, SIDEBAR_MIN, type AppController } from "../lib/state/controller";
  import {
    fillerOf,
    SECTION_MAX,
    SECTION_MIN,
    sectionOf,
    separatorEdge,
    type SectionId,
  } from "../lib/state/sections";
  import { sessionRows } from "../lib/state/sessions";
  import { countsOf, isDue } from "../lib/state/status";
  import Chevron from "./Chevron.svelte";
  import FileTree from "./FileTree.svelte";
  import { LEGEND_TITLE } from "./legend";
  import Marks from "./Marks.svelte";
  import ProjectFilter from "./ProjectFilter.svelte";
  import { fromPointer, menu, type MenuItem } from "./menu";
  import { activeProject, activeTab } from "../lib/state/snapshot";
  import { filterProjects } from "../lib/state/projectGroups";
  import PastSessions from "./PastSessions.svelte";
  import { sectionDrag } from "./sectionDrag";
  import { sectionTicks } from "./sectionMenu";
  import Tree from "./Tree.svelte";

  let { app }: { app: AppController } = $props();
  const ui = $derived(app.state);
  const sessions = $derived(sessionRows($ui.snapshot, $ui.settings?.profiles ?? [], $ui, $clock));
  const counts = $derived(countsOf(sessions));
  /** What a click does: see `goToWaiting`. */
  const hint = $derived.by(() => {
    const due = sessions.filter(isDue);
    if ($ui.sessionsOpen || !due.length) return "All Claude sessions (Ctrl+Shift+A)";
    const one = due.length === 1 && due[0].id !== activeTab(activeProject($ui.snapshot))?.id;
    const first = one ? `Go to ${due[0].name} in ${due[0].project}` : "Show the sessions that wait for you";
    return `${first}\nAll Claude sessions: Ctrl+Shift+A`;
  });

  const project = $derived(activeProject($ui.snapshot));
  let projectTree = $state<ReturnType<typeof Tree>>();

  /** With fewer projects than this the whole list is in view, and the field waits for its key. */
  const FILTER_FROM = 8;
  let filter = $state("");
  let picked = $state<string | null>(null);
  /** The field was asked for by its key. */
  let summoned = $state(false);
  let filterField = $state<ReturnType<typeof ProjectFilter>>();
  const projects = $derived($ui.snapshot?.projects ?? []);
  const filtered = $derived(filterProjects(projects, $ui.snapshot?.projectGroups ?? [], filter));
  const chosen = $derived(
    (filtered?.projects.find((p) => p.id === picked) ?? filtered?.projects[0])?.id ?? null,
  );
  const fielded = $derived(summoned || !!filter || projects.length >= FILTER_FROM);

  $effect(() => {
    app.filterField = async () => {
      summoned = true;
      await tick();
      filterField?.focus();
    };
    app.clearProjectFilter = clearFilter;
    return () => {
      app.filterField = null;
      app.clearProjectFilter = null;
    };
  });

  /** A button of the pointer is down on the sidebar. */
  let held = false;

  function onpress() {
    held = true;
    const page = nav!.ownerDocument.defaultView!;
    const release = () => {
      held = false;
      page.removeEventListener("pointerup", release, true);
      page.removeEventListener("pointercancel", release, true);
    };
    page.addEventListener("pointerup", release, true);
    page.addEventListener("pointercancel", release, true);
  }

  /** An empty field that goes away moves the list: not under a click that has yet to land. */
  function leaveFilter() {
    if (!held) return void (summoned = false);
    const page = nav!.ownerDocument.defaultView!;
    const later = () => {
      page.removeEventListener("pointerup", later);
      page.removeEventListener("pointercancel", later);
      // After the click, which follows the release at once.
      setTimeout(() => {
        if (!nav?.ownerDocument.activeElement?.closest(".filter")) summoned = false;
      });
    };
    page.addEventListener("pointerup", later);
    page.addEventListener("pointercancel", later);
  }

  function clearFilter() {
    filter = "";
    picked = null;
  }

  function stepFilter(by: 1 | -1) {
    const found = filtered?.projects ?? [];
    const at = found.findIndex((p) => p.id === chosen);
    if (at >= 0) picked = found[(at + by + found.length) % found.length].id;
  }

  async function openFound(id: string) {
    // A field that has the keyboard would keep it from the tab.
    (nav?.ownerDocument.activeElement as HTMLElement | null)?.blur();
    clearFilter();
    summoned = false;
    await app.activateProject(id);
    await tick();
    projectTree?.showActive();
  }

  function escapeFilter() {
    if (filter) return clearFilter();
    (nav?.ownerDocument.activeElement as HTMLElement | null)?.blur();
    summoned = false;
    app.focusTerminal(app.main);
  }

  /** One with no projects, to be named right away. */
  async function newProjectGroup() {
    clearFilter();
    await app.showSection("projects");
    const id = await app.createProjectGroup([]);
    await tick();
    if (id) projectTree?.rename(id);
  }
  const legendItem: MenuItem = { label: LEGEND_TITLE, separated: true, run: () => app.openLegend() };
  const newGroupItem: MenuItem = { label: "New project group", run: () => void newProjectGroup() };
  /** A section that is not drawn keeps its place. */
  const drawn = $derived(
    $ui.sections.filter((s) => !s.hidden && (s.id !== "files" || (project && !project.missing))),
  );
  const filler = $derived(fillerOf(drawn));

  let nav = $state<HTMLElement>();

  // Moving a node resets how far what is in it was scrolled.
  const order = $derived(drawn.map((s) => s.id).join());
  $effect.pre(() => {
    void order;
    if (!nav) return;
    const scrolled = [...nav.querySelectorAll<HTMLElement>("*")]
      .filter((element) => element.scrollTop)
      .map((element) => [element, element.scrollTop] as const);
    if (scrolled.length) {
      void tick().then(() => scrolled.forEach(([element, top]) => (element.scrollTop = top)));
    }
  });

  const headOf = (id: SectionId) =>
    nav?.querySelector<HTMLElement>(`[data-section="${id}"] [data-section-head]`);

  /** The heading that had the keyboard keeps it where it lands. */
  async function move(id: SectionId, target: SectionId, side: "before" | "after") {
    const head = headOf(id);
    const focused = !!head && head === head.ownerDocument.activeElement;
    app.moveSection(id, target, side);
    await tick();
    if (focused) headOf(id)?.focus();
  }

  async function hide(id: SectionId) {
    app.setSectionHidden(id, true);
    await tick();
    if (nav?.ownerDocument.activeElement === nav?.ownerDocument.body) app.focusTerminal();
  }

  function headingItems(id: SectionId, show: (items: MenuItem[]) => void): MenuItem[] {
    const at = drawn.findIndex((s) => s.id === id);
    const up = drawn[at - 1];
    const down = drawn[at + 1];
    const items: MenuItem[] = [
      { label: "Move up", disabled: !up, run: () => void move(id, up.id, "before") },
      { label: "Move down", disabled: !down, run: () => void move(id, down.id, "after") },
    ];
    if (id !== "projects") items.push({ label: "Hide", run: () => void hide(id) });
    else {
      items[0].separated = true;
      items.unshift(newGroupItem);
    }
    items.push({ label: "Sidebar sections", separated: true, run: () => show(sectionTicks(app)) });
    items.push(legendItem);
    return items;
  }

  /** Of a heading, or else of what has no menu of its own: the ticks. */
  function onContextMenu(event: MouseEvent) {
    const target = event.target as HTMLElement;
    if (target.closest("input, select")) return;
    event.preventDefault();
    const head = target.closest<HTMLElement>("[data-section-head]");
    const id = head?.closest<HTMLElement>("[data-section]")?.dataset.section as SectionId | undefined;
    const byPointer = fromPointer(event);
    const rect = (head ?? target).getBoundingClientRect();
    const at = {
      x: byPointer ? event.clientX : rect.left,
      y: byPointer ? event.clientY : rect.bottom,
      origin: byPointer ? null : (head ?? target),
      page: target.ownerDocument,
    };
    const show = (items: MenuItem[]) => menu.set({ ...at, items });
    if (id) return show(headingItems(id, show));
    const [first, ...ticks] = sectionTicks(app);
    const own = target.closest("[data-section='projects']");
    show([...(own ? [newGroupItem, { ...first, separated: true }] : [first]), ...ticks, legendItem]);
  }

  function drag(event: PointerEvent, move: (e: PointerEvent) => void) {
    event.preventDefault();
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      app.focusTerminal();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
  }

  const resize = (event: PointerEvent) => drag(event, (e) => app.resizeSidebar(e.clientX));

  let panel = $state<HTMLElement>();
  /** From the height on screen, which a small window makes less than the one asked for. */
  function resizeSection(event: PointerEvent, id: SectionId, edge: "top" | "bottom") {
    const section = (event.currentTarget as HTMLElement).parentElement!;
    const sign = edge === "top" ? -1 : 1;
    const from = section.offsetHeight - sign * event.clientY;
    drag(event, (e) => app.resizeSection(id, from + sign * e.clientY));
  }

  /** The arrows move the edge. */
  function stepSection(event: KeyboardEvent, id: SectionId, edge: "top" | "bottom") {
    const down = event.key === "ArrowDown" ? 16 : event.key === "ArrowUp" ? -16 : 0;
    if (!down) return;
    event.preventDefault();
    app.resizeSection(id, sectionOf($ui.sections, id).height + (edge === "top" ? -down : down));
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<nav
  class="sidebar"
  style:width="{$ui.sidebarWidth}px"
  aria-label="Projects"
  bind:this={nav}
  oncontextmenu={onContextMenu}
  onpointerdowncapture={onpress}
  {@attach sectionDrag((id, target, side) => void move(id, target, side))}
>
  <div class="top">
    <button
      class="sessions"
      aria-pressed={$ui.sessionsOpen}
      aria-keyshortcuts="Control+Shift+A"
      title={hint}
      onclick={() => void app.goToWaiting()}
    >
      <span class="word">Sessions</span>
      <Marks {counts} numbered />
    </button>
    <button
      class="gear"
      aria-label="Settings"
      aria-haspopup="dialog"
      title="Settings"
      onclick={() => app.openSettings()}>⚙</button
    >
  </div>
  {#each drawn as section (section.id)}
    {const open = $derived(!section.collapsed)}
    {const edge = $derived(separatorEdge(drawn, section.id))}
    <div
      class={["section", section.id, { open, fill: section.id === filler, fielded: section.id === "projects" && fielded }]}
      data-section={section.id}
      style:flex-basis={open && section.id !== filler ? `${section.height}px` : undefined}
    >
      {#if edge}
        <div
          class={["grip", edge]}
          role="slider"
          tabindex="0"
          aria-label={section.id === "files" ? "Height of the file tree" : "Height of past sessions"}
          aria-orientation="vertical"
          aria-valuemin={SECTION_MIN}
          aria-valuemax={SECTION_MAX}
          aria-valuenow={section.height}
          onpointerdown={(e) => resizeSection(e, section.id, edge)}
          onkeydown={(e) => stepSection(e, section.id, edge)}
        ></div>
      {/if}
      {#if section.id === "projects"}
        <!-- With no list to drop on, its heading takes the folders. -->
        <h2 data-drop-zone={open ? undefined : "projects"}>
          <button data-section-head aria-expanded={open} onclick={() => app.toggleSection("projects")}>
            <Chevron {open} />
            <span>Projects</span>
          </button>
        </h2>
        {#if open}
          {#if fielded}
            <ProjectFilter
              bind:this={filterField}
              value={filter}
              chosen={!!chosen}
              oninput={(value) => {
                filter = value;
                picked = null;
              }}
              onstep={stepFilter}
              onaccept={() => chosen && void openFound(chosen)}
              onescape={escapeFilter}
              onleave={leaveFilter}
            />
          {/if}
          <Tree
            {app}
            filter={filtered}
            {chosen}
            onopen={(id) => void openFound(id)}
            bind:this={projectTree}
          />
          <button class="add" onclick={() => void app.addProject()}>+ Add project</button>
        {/if}
      {:else if section.id === "past"}
        <PastSessions {app} />
      {:else}
        <FileTree
          tree={app.tree}
          collapsed={!open}
          ontogglecollapsed={() => app.toggleSection("files")}
          onopen={(path) => void app.openFile(path)}
          confirmDelete={(path, kind) => app.confirmDelete(path, kind)}
          copy={(text) => app.copyText(text)}
          onterminal={(dir) => void app.openTerminalAt(dir)}
          onopendefault={(path) => void app.openInDefaultApp(path)}
          onrenamed={(from, to) => void app.renamed(from, to)}
          ondeleted={(path) => app.removed(path)}
          onfind={() => app.openQuickOpen()}
          ondragout={(path) => app.dragOut([path], "tree")}
          findKey={$ui.settings?.ctrlPOpensFiles === false ? "Ctrl+Shift+P" : "Ctrl+P"}
        />
      {/if}
    </div>
  {/each}
  <!-- Reserved for the git status and Pull / Push. -->
  <section class="git" aria-label="Git" hidden></section>
  <button
    class="version"
    aria-label="v{APP_VERSION}, about DogEar"
    aria-haspopup="dialog"
    title="About DogEar"
    onclick={() => app.openSettings("about")}>v{APP_VERSION}</button
  >
  <div
    class="resize"
    role="slider"
    tabindex="0"
    aria-label="Sidebar width"
    aria-orientation="horizontal"
    aria-valuemin={SIDEBAR_MIN}
    aria-valuemax={SIDEBAR_MAX}
    aria-valuenow={$ui.sidebarWidth}
    onpointerdown={resize}
    onkeydown={(e) => {
      const step = e.key === "ArrowLeft" ? -16 : e.key === "ArrowRight" ? 16 : 0;
      if (step) {
        e.preventDefault();
        app.resizeSidebar($ui.sidebarWidth + step);
      }
    }}
  ></div>
</nav>

<style>
  .sidebar {
    position: relative;
    display: flex;
    flex: none;
    flex-direction: column;
    /* However wide it was left, a terminal stays beside it. */
    max-width: calc(100vw - 260px);
    background: var(--panel);
    border-right: 1px solid var(--line);
  }
  .top {
    display: flex;
    flex: none;
    /* Level with the tab bar and its line. */
    height: 33px;
    padding-right: 4px;
    border-bottom: 1px solid var(--line);
  }
  .sessions {
    display: flex;
    flex: 1;
    align-items: center;
    gap: 8px;
    min-width: 0;
    padding: 0 8px 0 12px;
    font-weight: 600;
    text-align: left;
  }
  .sessions:hover {
    background: var(--hover);
  }
  .sessions[aria-pressed="true"] {
    background: var(--selected);
  }
  .word {
    flex: 1;
  }
  .gear {
    flex: none;
    width: 22px;
    color: var(--dim);
    font-size: 14px;
  }
  .gear:hover {
    color: var(--text);
  }
  .section {
    position: relative;
    display: flex;
    flex: none;
    flex-direction: column;
    min-height: 0;
  }
  .section + .section {
    border-top: 1px solid var(--line);
  }
  /* All of these fit beside the rest in the smallest window, headings first. */
  .section.open {
    flex: 0 1 auto;
    min-height: 90px;
  }
  .section.open.fill {
    flex: 1 1 0;
  }
  .section.projects.open {
    min-height: 146px;
  }
  .section:global(.dragging) {
    opacity: 0.45;
  }
  .section > :global(:is(.past, .files)) {
    flex: 1 1 auto;
    min-height: 0;
  }
  h2 {
    flex: none;
    margin: 0;
    font-size: 11px;
  }
  .section :global(h2 [data-section-head]) {
    display: flex;
    align-items: center;
    gap: 2px;
    width: 100%;
    height: 26px;
    padding: 0 4px;
    color: var(--dim);
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-align: left;
    text-transform: uppercase;
  }
  .add {
    flex: none;
    margin: 4px 8px 8px;
    padding: 4px 12px;
    color: var(--dim);
    text-align: left;
  }
  .add:hover {
    color: var(--text);
  }
  .version {
    flex: none;
    align-self: flex-start;
    margin: auto 8px 4px;
    padding: 0 4px;
    color: var(--dim);
    font-size: 11px;
  }
  .version:hover {
    color: var(--text);
  }
  /* A long list of tabs keeps a few rows however much is open below it. */
  .section > :global(.tree) {
    min-height: 80px;
  }
  /* The field takes its room from the list, not from the sections below. */
  .section.fielded > :global(.tree) {
    min-height: 54px;
  }
  .grip {
    position: absolute;
    left: 0;
    z-index: 4;
    width: 100%;
    height: 6px;
    cursor: row-resize;
  }
  .grip.top {
    top: -3px;
  }
  .grip.bottom {
    bottom: -3px;
  }
  .grip:hover,
  .grip:focus-visible {
    background: var(--accent);
    opacity: 0.6;
  }
  .resize {
    position: absolute;
    top: 0;
    right: -3px;
    z-index: 5;
    width: 6px;
    height: 100%;
    cursor: col-resize;
  }
  .resize:hover,
  .resize:focus-visible {
    background: var(--accent);
    opacity: 0.6;
  }
</style>

<script lang="ts">
  import { onDestroy, onMount, tick, untrack } from "svelte";
  import { LANGUAGE_NAMES, loadEditor, type Editor, type EditorLook, type EditorStatus } from "../lib/editor";
  import type { Workspace } from "../lib/files/workspace";
  import FileElsewhere from "./FileElsewhere.svelte";
  import type { ImageProblem } from "./ImageView.svelte";

  let {
    workspace,
    tabId,
    look,
    active = true,
    root = null,
    copy = (text) => void navigator.clipboard.writeText(text),
    shown = true,
    openDefault = () => {},
  }: {
    workspace: Workspace;
    tabId: string;
    look: EditorLook;
    /** Another pane has the keyboard when it is not, and what arrives late leaves it there. */
    active?: boolean;
    /** The project folder, for the paths completion offers. */
    root?: string | null;
    /** To the clipboard, for text that can no longer be saved. */
    copy?: (text: string) => void;
    /** False while nothing of the pane is on screen: a picture is let go then. */
    shown?: boolean;
    openDefault?: (path: string) => void;
  } = $props();

  type Module = Awaited<ReturnType<typeof loadEditor>>;

  const ws = $derived(workspace.state);
  const info = $derived($ws.files[tabId]);

  let host = $state<HTMLElement>();
  let module = $state.raw<Module>();
  let editor = $state.raw<Editor>();
  let failed = $state("");
  let status = $state.raw<EditorStatus>({ line: 1, column: 1, selections: 1, wrap: false });
  let language = $state("");
  let shownId = $state<string | null>(null);

  let comparing = $state(false);
  let compareHost = $state<HTMLElement>();

  const text = $derived(info?.status === "text");
  const svg = $derived(info?.status === "text" && info.path.toLowerCase().endsWith(".svg"));
  let preview = $derived(workspace.document(tabId)?.preview ?? false);
  const previewing = $derived(svg && preview && !comparing);
  const viewing = $derived(info?.status === "image" || previewing);
  const pictureLook = $derived(info && workspace.document(tabId)?.pictureLook);
  // A string of its own, so that the picture is read again only when this changes.
  const pictureVersion = $derived(
    previewing ? String(info!.revision) : `${info?.path}|${info?.image?.modified}:${info?.size}`,
  );

  // Loaded with the first picture.
  let Picture = $state.raw<typeof import("./ImageView.svelte").default>();
  let pictured = $state<{ focus(): void }>();
  let pane = $state<HTMLElement>();

  /** Asked for before the file was on screen. */
  let wanted = false;
  /** The keyboard was here when what the pane shows changed. */
  let had = false;
  $effect(() => {
    if (!active) wanted = had = false;
  });

  /** Taken once. What had the keyboard gets it back only if the user has not gone elsewhere. */
  function due(): boolean {
    const at = pane?.ownerDocument.activeElement;
    const back = had && (!at || at === pane!.ownerDocument.body || pane!.contains(at));
    const yes = wanted || back;
    wanted = had = false;
    return yes;
  }

  export function focus() {
    if (viewing) {
      wanted = !pictured;
      pictured?.focus();
    } else if (editor && shownId === tabId) editor.focus();
    else wanted = true;
  }

  $effect(() => {
    if (!viewing || Picture) return;
    import("./ImageView.svelte").then(
      (loaded) => (Picture = loaded.default),
      (error) => (failed = `The picture could not be shown: ${error}`),
    );
  });

  // What had the keyboard goes when a file turns from a text into a picture, or back.
  $effect.pre(() => {
    void tabId;
    void info?.status;
    untrack(() => {
      if (active && pane?.contains(pane.ownerDocument.activeElement)) had = true;
    });
  });

  $effect(() => {
    void tabId;
    void info?.status;
    if (!pictured) return;
    untrack(() => due() && pictured!.focus());
  });

  function setPreview(on: boolean) {
    preview = on;
    const doc = workspace.document(tabId);
    if (doc) doc.preview = on;
  }

  function togglePreview() {
    setPreview(!preview);
    void tick().then(focus);
  }

  onMount(() => {
    let gone = false;
    loadEditor().then(
      (loaded) => {
        if (gone) return;
        module = loaded;
        editor = loaded.createEditor(host!, {
          look,
          onStatus: (next) => (status = next),
          onSave: () => void workspace.save(tabId),
        });
      },
      (error) => (failed = `The editor could not be loaded: ${error}`),
    );
    return () => (gone = true);
  });

  onDestroy(() => editor?.destroy());

  function sessionOf(id: string) {
    const doc = workspace.document(id);
    if (!module || !doc?.buffer || doc.status !== "text") return null;
    if (doc.buffer instanceof module.EditorSession) return doc.buffer;
    const session = module.createSession({
      path: doc.path,
      text: doc.text(),
      oddBreaks: doc.buffer.oddBreaks(),
      readOnly: doc.readOnly,
      root: () => root,
      dirList: (from, dir) => workspace.backend.dirList(from, dir),
      view: workspace.viewState(id) ?? undefined,
    });
    doc.attach(session);
    session.onEdit = () => doc.edited();
    return session;
  }

  // The state of the tab goes into the view once its text is there.
  $effect(() => {
    const id = tabId;
    const ready = text;
    const view = editor;
    if (!view) return;
    untrack(() => {
      const session = ready ? sessionOf(id) : null;
      view.show(session);
      shownId = session ? id : null;
      language = session ? LANGUAGE_NAMES[session.language] : "";
      if (session && !previewing && due()) view.focus();
    });
  });

  // A tab of the last run reads its file when it is first shown.
  $effect(() => {
    const id = tabId;
    if (info?.status === "loading") untrack(() => workspace.load(id));
  });

  // A rename may have changed the language.
  $effect(() => {
    void info?.path;
    untrack(() => {
      const session = shownId === tabId ? sessionOf(tabId) : null;
      if (session) language = LANGUAGE_NAMES[session.language];
    });
  });

  $effect(() => {
    editor?.setLook(look);
  });

  // A line asked for by whoever opened the file.
  $effect(() => {
    void info?.reveal;
    if (shownId !== tabId) return;
    untrack(() => {
      const target = workspace.takeReveal(tabId);
      if (!target) return;
      sessionOf(tabId)?.reveal(target.line, target.column);
      // A line is in the text, not in the picture of it.
      if (previewing) {
        setPreview(false);
        void tick().then(() => active && editor?.focus());
      } else if (active) editor?.focus();
    });
  });

  $effect(() => {
    void tabId;
    comparing = false;
  });

  $effect(() => {
    if (!comparing || !compareHost || !module) return;
    const node = compareHost;
    const colors = look;
    let close: (() => void) | undefined;
    let gone = false;
    untrack(() => {
      const doc = workspace.document(tabId);
      const disk = doc?.conflict?.disk;
      const session = sessionOf(tabId);
      if (!doc || disk?.kind !== "text" || !session) return void (comparing = false);
      void module!.compare(node, disk.text, doc.text(), session.language, colors).then((destroy) => {
        if (gone) destroy();
        else close = destroy;
      });
    });
    return () => {
      gone = true;
      close?.();
    };
  });

  // Nothing left to compare once the conflict is over.
  $effect(() => {
    if (info && !info.comparable) comparing = false;
  });

  function back() {
    comparing = false;
    void tick().then(focus);
  }

  function answer(keep: boolean) {
    if (keep) workspace.keepMine(tabId);
    else void workspace.reload(tabId);
    back();
  }

  function save(encoding?: "utf-8") {
    void workspace.save(tabId, { encoding });
    focus();
  }

  function toggleWrap() {
    sessionOf(tabId)?.toggleWrap();
    editor?.focus();
  }

  const ENCODINGS = {
    "utf-8": "UTF-8",
    "utf-8-bom": "UTF-8 with BOM",
    "utf-16le": "UTF-16 LE",
    "utf-16be": "UTF-16 BE",
    "windows-1252": "Windows-1252",
  };

  const megabytes = (size: number) => `${(size / 1024 / 1024).toFixed(1)} MB`;
  const reveal = (path: string) => void workspace.backend.pathReveal(path);

  function previewKey(event: KeyboardEvent) {
    if (event.code !== "KeyS" || !event.ctrlKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    if (previewing) void workspace.save(tabId);
  }
</script>

{#snippet elsewhere()}
  <FileElsewhere path={info!.path} onopen={openDefault} onreveal={reveal} />
{/snippet}

{#snippet previewSwitch()}
  <button aria-pressed={previewing} onclick={togglePreview}>Preview</button>
{/snippet}

<!-- The buttons act on the file, not on the text of the editor. -->
{#snippet previewControls()}
  {@render previewSwitch()}
  {@render elsewhere()}
{/snippet}

{#snippet unshowable(problem: ImageProblem)}
  <div class="message" role="status">
    {#if problem.kind === "pixels"}
      <p>This image has too many pixels to show ({problem.width} × {problem.height}).</p>
    {:else if previewing}
      <p>This SVG cannot be drawn.</p>
    {:else if problem.kind === "read"}
      <p>{problem.message}</p>
    {:else}
      <p>This image cannot be shown: its data could not be read ({megabytes(info!.size)}).</p>
    {/if}
    <small>{info?.path}</small>
    {#if !previewing}{@render elsewhere()}{/if}
  </div>
{/snippet}

<div class="pane" style:--paper={look.scheme.background} bind:this={pane}>
  {#if info?.status === "text"}
    {#if info.conflict && info.deleted}
      <div class="bar" role="alert">
        <span>This file changed on disk and was then deleted. Your unsaved text is kept here.</span>
        <button onclick={() => answer(true)}>Keep mine</button>
      </div>
    {:else if info.conflict}
      <div class="bar" role="alert">
        <span>This file changed on disk and you have unsaved edits.</span>
        <button onclick={() => answer(true)}>Keep mine</button>
        <button onclick={() => answer(false)}>Reload from disk</button>
        {#if info.comparable && !comparing}
          <button onclick={() => (comparing = true)}>Compare</button>
        {/if}
      </div>
    {/if}
    {#if info.deleted && !info.conflict}
      <div class="bar" role="status">
        <span>This file was deleted on disk. Its text is kept here.</span>
        <button onclick={() => save()}>Save to create it again</button>
      </div>
    {/if}
    {#if info.readOnly && info.dirty}
      <div class="bar" role="alert">
        <span>
          This file can no longer be saved: {info.readOnly === "large" ? "it is over 5 MB" : "it is read-only"}. Your
          unsaved text is kept here.
        </span>
        <button onclick={() => copy(workspace.document(tabId)!.text())}>Copy text</button>
      </div>
    {:else if info.readOnly === "large"}
      <div class="bar quiet" role="status">
        <span>Large file: read-only.</span>
      </div>
    {/if}
    {#if info.problem?.kind === "unencodable"}
      <div class="bar" role="alert">
        <span>Not saved: {ENCODINGS[info.encoding!]} has no character “{info.problem.character}”.</span>
        <button onclick={() => save("utf-8")}>Save as UTF-8</button>
      </div>
    {:else if info.problem?.kind === "error" && !(info.readOnly && info.dirty)}
      <div class="bar error" role="alert">
        <span>{info.problem.message}</span>
      </div>
    {/if}
  {/if}

  <div class="body">
    <div class="editor" bind:this={host} hidden={!text || comparing || previewing}></div>
    {#if viewing && Picture && pictureLook}
      <Picture
        bind:this={pictured}
        look={pictureLook}
        version={pictureVersion}
        {shown}
        name={info?.name ?? ""}
        mime={info?.image?.mime ?? "image/svg+xml"}
        load={() =>
          previewing
            ? Promise.resolve(workspace.document(tabId)!.text())
            : workspace.backend.imageRead(info!.path)}
        size={previewing ? null : info?.size}
        bare={!previewing}
        controls={previewing ? previewControls : elsewhere}
        failure={unshowable}
        onkey={previewKey}
      />
    {/if}
    {#if comparing}
      <div class="compare">
        <header>
          <span>On disk</span>
          <span>In the editor</span>
          <button onclick={back}>Back to editor</button>
        </header>
        <div class="merge" bind:this={compareHost}></div>
      </div>
    {/if}
    {#if failed}
      <div class="message" role="alert"><p>{failed}</p></div>
    {:else if info && info.status !== "text" && info.status !== "loading" && info.status !== "image"}
      <div class="message" role="status">
        {#if info.status === "binary"}
          <p>This is a binary file ({megabytes(info.size)}). It cannot be edited here.</p>
        {:else if info.status === "tooLarge"}
          <p>This file is too large to open ({megabytes(info.size)}).</p>
        {:else if info.status === "missing"}
          <p>This file does not exist.</p>
        {:else if info.status === "draftUnread"}
          <p>{info.problem?.kind === "error" ? info.problem.message : "The unsaved text could not be read."}</p>
          <button onclick={() => workspace.activate(tabId)}>Try again</button>
        {:else}
          <p>{info.problem?.kind === "error" ? info.problem.message : "This file could not be read."}</p>
        {/if}
        <small>{info.path}</small>
        {#if info.status !== "missing"}
          {@render elsewhere()}
        {/if}
      </div>
    {/if}
  </div>

  {#if info?.status === "text" && !previewing}
    <footer>
      <span>Ln {status.line}, Col {status.column}{status.selections > 1 ? ` (${status.selections} cursors)` : ""}</span>
      <span class="space"></span>
      {#if info.saving}<span>Saving…</span>{/if}
      {#if info.readOnly}<span>Read only</span>{/if}
      <span>{language}</span>
      <span>{ENCODINGS[info.encoding!]}</span>
      <span>{info.eol?.toUpperCase()}{info.mixedEol ? ", mixed" : ""}</span>
      {#if svg}{@render previewSwitch()}{/if}
      <button aria-pressed={status.wrap} title="Alt+Z" onclick={toggleWrap}>Wrap: {status.wrap ? "on" : "off"}</button>
    </footer>
  {/if}
</div>

<style>
  .pane {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    height: 100%;
    background: var(--paper);
  }
  .bar {
    display: flex;
    flex: none;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    padding: 4px 8px 4px 12px;
    background: var(--raised);
    border-bottom: 1px solid var(--line);
    border-left: 3px solid var(--warn);
    overflow-wrap: anywhere;
  }
  .bar span {
    flex: 1;
    min-width: 200px;
  }
  .bar.quiet {
    border-left-color: var(--accent);
  }
  .bar.error {
    border-left-color: var(--error);
  }
  .bar button,
  .message button,
  header button {
    padding: 0 8px;
    border: 1px solid var(--line);
    border-radius: 4px;
  }
  button:hover {
    background: var(--hover);
  }
  .body {
    position: relative;
    display: flex;
    flex: 1;
    flex-direction: column;
    min-height: 0;
  }
  .editor,
  .compare {
    flex: 1;
    min-height: 0;
  }
  [hidden] {
    display: none;
  }
  /* Still laid out: its scroll is read as the next file takes its place. */
  .editor[hidden] {
    display: block;
    visibility: hidden;
    position: absolute;
    inset: 0;
  }
  .compare {
    display: flex;
    flex-direction: column;
  }
  header {
    display: grid;
    flex: none;
    grid-template-columns: 1fr 1fr auto;
    align-items: center;
    gap: 8px;
    padding: 2px 8px 2px 12px;
    color: var(--dim);
    background: var(--panel);
    border-bottom: 1px solid var(--line);
  }
  header button {
    color: var(--text);
  }
  .merge {
    flex: 1;
    min-height: 0;
    overflow: auto;
  }
  .merge :global(.cm-mergeView) {
    height: 100%;
  }
  .message {
    display: flex;
    flex: 1;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 16px;
    color: var(--dim);
    text-align: center;
    overflow-wrap: anywhere;
    background: var(--bg);
  }
  .message p {
    margin: 0;
    color: var(--text);
  }
  footer {
    display: flex;
    flex: none;
    gap: 14px;
    padding: 1px 10px;
    color: var(--dim);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    overflow: hidden;
    background: var(--panel);
    border-top: 1px solid var(--line);
  }
  .space {
    flex: 1;
  }
</style>

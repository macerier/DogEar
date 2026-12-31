<script lang="ts">
  import type { FileInfo } from "../lib/files/workspace";
  import type { AppController } from "../lib/state/controller";
  import { IDLE_AFTER_MINUTES, type Indicator } from "../lib/state/status";
  import BackgroundMark from "./BackgroundMark.svelte";
  import ExitMark from "./ExitMark.svelte";
  import FileMark from "./FileMark.svelte";
  import HomeMark from "./HomeMark.svelte";
  import {
    BACKGROUND_LINES,
    COLOUR_LINES,
    COMMAND,
    COUNT_LINES,
    FILE_LINES,
    LEGEND_TITLE,
    NAME_LINES,
    stateLines,
    type Line,
  } from "./legend";
  import Marks from "./Marks.svelte";
  import MissingMark from "./MissingMark.svelte";
  import OpenMark from "./OpenMark.svelte";
  import StatusDot from "./StatusDot.svelte";
  import TwinMark from "./TwinMark.svelte";
  import WindowMark from "./WindowMark.svelte";

  let { app }: { app: AppController } = $props();
  const ui = $derived(app.state);
  const states = $derived(stateLines($ui.settings?.idleAfterMinutes ?? IDLE_AFTER_MINUTES));
  /** Only what `FileMark` reads. */
  const info = (kind: keyof typeof FILE_LINES) =>
    ({ dirty: kind === "dirty", conflict: kind === "conflict", deleted: kind === "deleted" }) as FileInfo;
  const behind = Object.entries(BACKGROUND_LINES).filter(([activity]) => activity !== "asking");

  // Modal, so that the window behind takes no input; the keyboard goes back where it was.
  function show(element: HTMLDialogElement) {
    const page = element.ownerDocument;
    const origin = page.activeElement as HTMLElement | null;
    element.showModal();
    element.querySelector<HTMLElement>("[data-default]")?.focus();
    return () => {
      if (origin && origin !== page.body && origin.isConnected) origin.focus();
      else app.focusTerminal(app.main);
    };
  }
</script>

{#snippet words(line: Line)}
  <span class="words">
    {line.text}
    {#if line.more}<span class="more">{line.more}</span>{/if}
  </span>
{/snippet}

<dialog
  class="legend"
  {@attach show}
  aria-labelledby="legend-title"
  oncancel={(e) => {
    e.preventDefault();
    app.closeLegend();
  }}
  onclose={() => app.closeLegend()}
>
  <header>
    <h1 id="legend-title">{LEGEND_TITLE}</h1>
    <button data-default title="Close (Esc)" onclick={() => app.closeLegend()}>Close</button>
  </header>
  <!-- A stop of the Tab key, so that the arrows scroll it. -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div class="body" tabindex="0" role="region" aria-label="Marks">
    <div class="columns">
      <section>
        <h2>State of a tab</h2>
        <ul>
          {#each Object.entries(states) as [indicator, line] (indicator)}
            <li data-line="state-{indicator}">
              <span class="mark"><StatusDot indicator={indicator as Indicator} text={line.text} /></span>
              {@render words(line)}
            </li>
          {/each}
          <li data-line="command">
            <span class="mark"><StatusDot indicator={COMMAND.on} text={COMMAND.text} command /></span>
            {@render words(COMMAND)}
          </li>
        </ul>
      </section>
      <section>
        <h2>Next to a name</h2>
        <ul>
          {#each behind as [activity, line] (activity)}
            <li data-line="background-{activity}">
              <span class="mark"><BackgroundMark activity={activity as keyof typeof BACKGROUND_LINES} /></span>
              {@render words(line)}
            </li>
          {/each}
          <li data-line="elsewhere"><span class="mark"><WindowMark /></span>{@render words(NAME_LINES.elsewhere)}</li>
          <li data-line="twin">
            <span class="mark"><TwinMark text={NAME_LINES.twin.text} /></span>{@render words(NAME_LINES.twin)}
          </li>
          <li data-line="exit"><span class="mark"><ExitMark text="exit 1" /></span>{@render words(NAME_LINES.exit)}</li>
          <li data-line="missing"><span class="mark"><MissingMark /></span>{@render words(NAME_LINES.missing)}</li>
          <li data-line="home">
            <span class="mark"><HomeMark name="example" color="var(--ok)" /></span>{@render words(NAME_LINES.home)}
          </li>
          <li data-line="past">
            <span class="mark"><OpenMark /></span>{@render words(NAME_LINES.past)}
          </li>
        </ul>
        <h2>Files</h2>
        <ul>
          {#each Object.entries(FILE_LINES) as [kind, line] (kind)}
            <li data-line="file-{kind}">
              <span class="mark"><FileMark info={info(kind as keyof typeof FILE_LINES)} /></span>
              {@render words(line)}
            </li>
          {/each}
        </ul>
      </section>
      <section>
        <h2>Numbers</h2>
        <ul>
          <li data-line="count-working">
            <span class="mark"><Marks counts={{ working: 2, waiting: 0, asking: 0 }} /></span>
            {@render words(COUNT_LINES.working)}
          </li>
          <li data-line="count-one">
            <span class="mark"><Marks counts={{ working: 0, waiting: 1, asking: 0 }} /></span>
            {@render words(COUNT_LINES.one)}
          </li>
          <li data-line="count-waiting">
            <span class="mark"><Marks counts={{ working: 0, waiting: 2, asking: 0 }} /></span>
            {@render words(COUNT_LINES.waiting)}
          </li>
          <li data-line="count-asking">
            <span class="mark"><Marks counts={{ working: 0, waiting: 2, asking: 1 }} /></span>
            {@render words(COUNT_LINES.asking)}
          </li>
          <li data-line="count-tabs"><span class="mark dim">3</span>{@render words(COUNT_LINES.tabs)}</li>
          <li data-line="count-time"><span class="mark dim">5m</span>{@render words(COUNT_LINES.time)}</li>
          <li data-line="count-seen"><span class="mark dim">+2</span>{@render words(COUNT_LINES.seen)}</li>
          <li data-line="count-icon"><span class="mark"><span class="disc">2</span></span>{@render words(COUNT_LINES.icon)}</li>
        </ul>
        <h2>Colours</h2>
        <ul>
          <li data-line="colour-profile"><span class="mark"><span class="line"></span></span>{@render words(COLOUR_LINES.profile)}</li>
          <li data-line="colour-group"><span class="mark"><span class="block"></span></span>{@render words(COLOUR_LINES.group)}</li>
          <li data-line="colour-project-group">
            <span class="mark"><span class="band"></span></span>{@render words(COLOUR_LINES.projectGroup)}
          </li>
        </ul>
      </section>
    </div>
  </div>
</dialog>

<style>
  .legend {
    box-sizing: border-box;
    color-scheme: dark;
    width: min(940px, calc(100vw - 24px));
    max-width: none;
    max-height: calc(100vh - 24px);
    padding: 0;
    color: var(--text);
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: 8px;
  }
  .legend[open] {
    display: flex;
    flex-direction: column;
  }
  .legend::backdrop {
    background: #0008;
  }
  header {
    display: flex;
    flex: none;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 6px 12px;
    background: var(--panel);
    border-bottom: 1px solid var(--line);
  }
  h1 {
    margin: 0;
    font-size: 15px;
  }
  header button {
    padding: 2px 12px;
    border: 1px solid var(--line);
    border-radius: 5px;
  }
  header button:hover {
    background: var(--hover);
  }
  .body {
    min-height: 0;
    overflow-y: auto;
    padding: 8px 12px;
  }
  .columns {
    columns: 260px;
    column-gap: 20px;
  }
  h2 {
    margin: 0 0 4px;
    color: var(--dim);
    font-size: 11px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    break-after: avoid;
  }
  ul {
    margin: 0 0 10px;
    padding: 0;
    list-style: none;
  }
  li {
    display: flex;
    align-items: baseline;
    gap: 8px;
    padding: 2px 0;
    break-inside: avoid;
    font-size: 12px;
    line-height: 16px;
  }
  .mark {
    display: inline-flex;
    flex: none;
    align-self: flex-start;
    align-items: center;
    justify-content: center;
    width: 48px;
    height: 16px;
  }
  .words {
    min-width: 0;
  }
  .more {
    display: block;
    color: var(--dim);
    font-size: 11px;
    line-height: 14px;
  }
  .dim {
    color: var(--dim);
    font-size: 11px;
  }
  /* The taskbar icon is drawn outside the page; the same colour, here for the number without "!". */
  .disc {
    width: 14px;
    height: 14px;
    color: var(--bg);
    background: var(--waiting);
    border-radius: 50%;
    font-size: 10px;
    font-weight: 700;
    line-height: 14px;
    text-align: center;
  }
  .line,
  .block,
  .band {
    width: 28px;
  }
  .line {
    border-top: 2px solid var(--accent);
  }
  .block {
    height: 10px;
    background: color-mix(in srgb, var(--ok) 25%, transparent);
    border-bottom: 3px solid var(--ok);
    border-radius: 4px 4px 0 0;
  }
  .band {
    height: 12px;
    background: color-mix(in srgb, var(--warn) 25%, var(--panel));
    border-left: 4px solid var(--warn);
  }
</style>

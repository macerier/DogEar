<script lang="ts">
  import { tick } from "svelte";
  import type { AppController } from "../lib/state/controller";
  import { menu } from "./menu";

  let { app, page = document }: { app: AppController; /** Of the window it is for. */ page?: Document } =
    $props();
  const shown = $derived(($menu?.page ?? document) === page ? $menu : null);
  let element = $state<HTMLElement>();
  let position = $state({ x: 0, y: 0 });

  $effect(() => {
    const open = shown;
    if (!open) return;
    void tick().then(() => {
      if (!element) return;
      const { offsetWidth, offsetHeight } = element;
      const { innerWidth, innerHeight } = page.defaultView!;
      position = {
        x: Math.max(4, Math.min(open.x, innerWidth - offsetWidth - 4)),
        y: Math.max(4, Math.min(open.y, innerHeight - offsetHeight - 4)),
      };
      element.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    });
  });

  function close(restore = true) {
    if (restore) {
      if (shown?.origin?.isConnected) shown.origin.focus();
      else app.focusTerminal();
    }
    menu.set(null);
  }

  function choose(run: (() => void) | undefined) {
    close();
    run?.();
  }

  /** Up and down go item by item, a row of colours being one; left and right go along the row. */
  function onKeydown(event: KeyboardEvent) {
    const stops = [...element!.querySelectorAll<HTMLElement>(":scope > button:not(:disabled), .choices")];
    const focused = page.activeElement as HTMLElement;
    const row = focused.closest<HTMLElement>(".choices");
    const at = stops.indexOf(row ?? focused);
    const go = (stop: HTMLElement | undefined) =>
      (stop?.matches(".choices")
        ? (stop.querySelector<HTMLElement>("[aria-checked='true']") ?? stop.querySelector("button"))
        : stop
      )?.focus();
    if (event.key === "ArrowDown") go(stops[(at + 1) % stops.length]);
    else if (event.key === "ArrowUp") go(stops.at(at - 1));
    else if (row && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      const all = [...row.querySelectorAll<HTMLElement>("button")];
      const step = event.key === "ArrowRight" ? 1 : -1;
      all[(all.indexOf(focused) + step + all.length) % all.length].focus();
    } else if (event.key === "Escape" || event.key === "Tab") close();
    else return;
    event.preventDefault();
    event.stopPropagation();
  }

  $effect(() => {
    const own = page.defaultView!;
    const onPress = (event: Event) => {
      if (shown && !element?.contains(event.target as Node)) close(false);
    };
    const onBlur = () => shown && close(false);
    own.addEventListener("pointerdown", onPress);
    own.addEventListener("blur", onBlur);
    return () => {
      own.removeEventListener("pointerdown", onPress);
      own.removeEventListener("blur", onBlur);
    };
  });
</script>

{#if shown}
  <div
    class="menu"
    role="menu"
    aria-describedby={shown.items.some((i) => i.note) ? "menu-note" : undefined}
    tabindex="-1"
    bind:this={element}
    style:left="{position.x}px"
    style:top="{position.y}px"
    onkeydown={onKeydown}
  >
    {#each shown.items as item}
      {#if item.separated}<hr />{/if}
      {#if item.choices}
        <div class="choices" role="group" aria-label={item.label}>
          {#each item.choices as choice}
            <button
              class={["choice", { none: !choice.color }]}
              role="menuitemradio"
              aria-checked={choice.checked}
              aria-label={choice.label}
              title={choice.label}
              style:--choice={choice.color}
              onclick={() => choose(choice.run)}
            ></button>
          {/each}
        </div>
      {:else}
        <button
          class="item"
          role={item.checked === undefined ? "menuitem" : "menuitemcheckbox"}
          aria-checked={item.checked}
          disabled={item.disabled}
          title={item.title}
          onclick={() => choose(item.run)}
        >
          {#if item.checked !== undefined}
            <span class="tick" aria-hidden="true">{item.checked ? "✓" : ""}</span>
          {/if}
          {#if item.color !== undefined}
            <span class="swatch" style:background={item.color} aria-hidden="true"></span>
          {/if}
          <span class="label">{item.label}</span>
        </button>
        {#if item.note}<p class="note" id="menu-note">{item.note}</p>{/if}
      {/if}
    {/each}
  </div>
{/if}

<style>
  .menu {
    position: fixed;
    z-index: 30;
    min-width: 160px;
    max-width: 320px;
    max-height: calc(100vh - 8px);
    padding: 4px;
    overflow-y: auto;
    background: var(--raised);
    border: 1px solid var(--line);
    border-radius: 6px;
    box-shadow: 0 8px 24px #0008;
  }
  .item {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    padding: 5px 10px;
    text-align: left;
  }
  .item:hover:not(:disabled),
  .item:focus-visible {
    background: var(--hover);
  }
  .tick {
    flex: none;
    width: 10px;
  }
  .item:disabled .tick {
    color: var(--dim);
  }
  .label {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .note {
    margin: 0;
    padding: 0 10px 5px;
    color: var(--dim);
    font-size: 11px;
  }
  hr {
    margin: 4px 0;
    border: 0;
    border-top: 1px solid var(--line);
  }
  .swatch {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 2px;
  }
  .choices {
    display: flex;
    gap: 6px;
    padding: 6px 10px;
  }
  .choice {
    width: 16px;
    height: 16px;
    background: var(--choice);
    border-radius: 50%;
  }
  .choice.none {
    border: 1px solid var(--dim);
    background: linear-gradient(135deg, transparent 45%, var(--dim) 45% 55%, transparent 55%);
  }
  .choice[aria-checked="true"] {
    box-shadow: 0 0 0 2px var(--raised), 0 0 0 3px var(--text);
  }
  .choice:focus-visible {
    outline-offset: 3px;
  }
</style>

<script lang="ts">
  import { onDestroy } from "svelte";
  import { GRAB, type Box, type Travel } from "../lib/panes/geometry";
  import type { Direction } from "../lib/panes/tree";

  /** Pixels one press of an arrow moves the line. */
  const STEP = 16;

  // Deltas are in pixels from where the separator was when `onstart` was called.
  let {
    direction,
    line,
    travel,
    onstart,
    onmove,
    onend,
    oncancel,
    onequalise,
  }: {
    /** Of the split: a row has upright separators. */
    direction: Direction;
    line: Box;
    travel: Travel;
    onstart?: () => void;
    onmove?: (delta: number) => void;
    onend?: (delta: number) => void;
    oncancel?: () => void;
    onequalise?: () => void;
  } = $props();

  const row = $derived(direction === "row");
  const grab = $derived(
    row
      ? { x: line.x - (GRAB - line.width) / 2, y: line.y, width: GRAB, height: line.height }
      : { x: line.x, y: line.y - (GRAB - line.height) / 2, width: line.width, height: GRAB },
  );
  const percent = (length: number) => (travel.both ? Math.round((100 * length) / travel.both) : 0);

  let dragging = $state(false);
  let stop: ((delta: number | null) => void) | undefined;

  function down(event: PointerEvent) {
    if (event.button !== 0 || stop) return;
    // The terminal keeps the focus.
    event.preventDefault();
    const element = event.currentTarget as HTMLElement;
    const own = element.ownerDocument.defaultView!;
    const { pointerId } = event;
    element.setPointerCapture?.(pointerId);
    const at = (e: PointerEvent) => (row ? e.clientX : e.clientY);
    const origin = at(event);
    let delta = 0;
    let moved = false;
    let frame: number | undefined;

    function move(e: PointerEvent) {
      delta = at(e) - origin;
      if (!moved && !delta) return;
      if (!moved) onstart?.();
      moved = true;
      dragging = true;
      frame ??= own.requestAnimationFrame(() => {
        frame = undefined;
        onmove?.(delta);
      });
    }
    function key(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      // Not also to the terminal, where Escape interrupts.
      e.preventDefault();
      e.stopPropagation();
      stop?.(null);
    }
    const up = (e: PointerEvent) => stop?.(at(e) - origin);
    const cancel = () => stop?.(null);

    stop = (final) => {
      stop = undefined;
      element.removeEventListener("pointermove", move);
      element.removeEventListener("pointerup", up);
      element.removeEventListener("pointercancel", cancel);
      element.removeEventListener("lostpointercapture", cancel);
      own.removeEventListener("keydown", key, true);
      if (element.hasPointerCapture?.(pointerId)) element.releasePointerCapture(pointerId);
      if (frame !== undefined) own.cancelAnimationFrame(frame);
      dragging = false;
      if (final === null) {
        if (moved) oncancel?.();
        return;
      }
      if (!moved && !final) return;
      if (!moved) onstart?.();
      onend?.(final);
    };
    element.addEventListener("pointermove", move);
    element.addEventListener("pointerup", up);
    element.addEventListener("pointercancel", cancel);
    element.addEventListener("lostpointercapture", cancel);
    own.addEventListener("keydown", key, true);
  }

  onDestroy(() => stop?.(null));

  function keydown(event: KeyboardEvent) {
    if (event.ctrlKey || event.altKey || event.metaKey || stop) return;
    const delta = {
      [row ? "ArrowLeft" : "ArrowUp"]: -STEP,
      [row ? "ArrowRight" : "ArrowDown"]: STEP,
      Home: travel.min,
      End: travel.max,
    }[event.key];
    if (delta === undefined && event.key !== "Enter") return;
    event.preventDefault();
    if (delta === undefined) onequalise?.();
    else if (Math.max(travel.min, Math.min(travel.max, delta))) {
      onstart?.();
      onend?.(delta);
    }
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
<div
  class={["separator", direction, { dragging }]}
  role="separator"
  tabindex="0"
  aria-label="Resize panes"
  aria-orientation={row ? "vertical" : "horizontal"}
  aria-valuenow={percent(travel.before)}
  aria-valuemin={percent(travel.before + travel.min)}
  aria-valuemax={percent(travel.before + travel.max)}
  style:left="{grab.x}px"
  style:top="{grab.y}px"
  style:width="{grab.width}px"
  style:height="{grab.height}px"
  onpointerdown={down}
  ondblclick={() => onequalise?.()}
  onkeydown={keydown}
></div>

<style>
  .separator {
    position: absolute;
    pointer-events: auto;
    touch-action: none;
  }
  .row {
    cursor: col-resize;
  }
  .column {
    cursor: row-resize;
  }
  .separator::after {
    position: absolute;
    background: var(--line);
    content: "";
  }
  .row::after {
    top: 0;
    bottom: 0;
    left: 4px;
    width: 1px;
  }
  .column::after {
    top: 4px;
    right: 0;
    left: 0;
    height: 1px;
  }
  .separator:hover::after,
  .dragging::after {
    background: var(--accent);
  }
  .separator:focus-visible {
    outline: none;
  }
  .row:focus-visible::after {
    left: 3px;
    width: 3px;
    background: var(--accent);
  }
  .column:focus-visible::after {
    top: 3px;
    height: 3px;
    background: var(--accent);
  }
</style>

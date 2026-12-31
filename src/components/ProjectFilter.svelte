<script lang="ts">
  // The field above the list of projects. What it finds is shown by the tree.
  import { FILTER_KEY } from "../lib/terminal/keys";

  let {
    value,
    chosen,
    oninput,
    onstep,
    onaccept,
    onescape,
    onleave,
  }: {
    value: string;
    /** Whether a result is chosen. */
    chosen: boolean;
    oninput: (value: string) => void;
    onstep: (by: 1 | -1) => void;
    onaccept: () => void;
    onescape: () => void;
    /** The keyboard went elsewhere in the window. */
    onleave: () => void;
  } = $props();

  let input = $state<HTMLInputElement>();

  export function focus() {
    input?.focus();
    input?.select();
  }

  function onkeydown(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (event.key === "ArrowDown") onstep(1);
    else if (event.key === "ArrowUp") onstep(-1);
    else if (event.key === "Enter") onaccept();
    else if (event.key === "Escape") onescape();
    else return;
    event.preventDefault();
    event.stopPropagation();
  }
</script>

<div class="filter">
  <input
    type="text"
    role="combobox"
    aria-label="Filter projects"
    aria-keyshortcuts={FILTER_KEY.aria}
    aria-expanded={!!value}
    aria-controls="project-tree"
    aria-autocomplete="list"
    aria-activedescendant={chosen ? "project-filter-chosen" : undefined}
    title="Filter projects ({FILTER_KEY.label})"
    placeholder="Filter projects"
    spellcheck="false"
    autocomplete="off"
    bind:this={input}
    {value}
    oninput={(e) => oninput(e.currentTarget.value)}
    {onkeydown}
    onblur={(e) => {
      // Not when only the window lost the focus: the field keeps it then.
      if (e.currentTarget.ownerDocument.activeElement !== e.currentTarget) onleave();
    }}
  />
</div>

<style>
  .filter {
    flex: none;
    padding: 0 6px 4px;
  }
  input {
    width: 100%;
    box-sizing: border-box;
    height: 22px;
    padding: 0 7px;
    color: var(--text);
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: 4px;
    outline: none;
    font: inherit;
    font-size: 12px;
  }
  input:focus {
    border-color: var(--accent);
  }
</style>

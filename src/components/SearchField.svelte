<!-- The search field of "Past sessions". -->
<script lang="ts">
  let {
    value,
    oninput,
    onenter,
    ondown,
    onescape,
  }: {
    value: string;
    oninput: (value: string) => void;
    onenter: () => void;
    ondown: () => void;
    onescape: () => void;
  } = $props();

  let input = $state<HTMLInputElement>();

  export function focus() {
    input?.focus();
  }

  function onkeydown(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (event.key === "ArrowDown") ondown();
    else if (event.key === "Enter") onenter();
    else if (event.key === "Escape") onescape();
    else return;
    event.preventDefault();
    event.stopPropagation();
  }
</script>

<div class="search">
  <!-- Not filled in by the webview, which would keep what was typed. -->
  <input
    type="text"
    aria-label="Search past sessions"
    title="Search past sessions"
    placeholder="Search sessions"
    spellcheck="false"
    autocomplete="off"
    bind:this={input}
    {value}
    oninput={(e) => oninput(e.currentTarget.value)}
    {onkeydown}
  />
</div>

<style>
  .search {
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

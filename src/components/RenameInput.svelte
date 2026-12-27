<script lang="ts">
  let {
    value,
    label,
    done,
  }: { value: string; label: string; done: (next: string | null) => void } = $props();

  // Taken once: the automatic title may change while a name is being typed.
  // svelte-ignore state_referenced_locally
  const initial = value;
  let finished = false;
  function finish(next: string | null) {
    if (finished) return;
    finished = true;
    done(next);
  }

  function start(input: HTMLInputElement) {
    // After a menu has given the focus back to where it was.
    setTimeout(() => {
      input.focus();
      input.select();
    });
  }
</script>

<input
  value={initial}
  aria-label={label}
  spellcheck="false"
  {@attach start}
  onblur={(e) => finish(e.currentTarget.value)}
  onkeydown={(e) => {
    e.stopPropagation();
    if (e.key === "Enter") finish(e.currentTarget.value);
    else if (e.key === "Escape") finish(null);
  }}
/>

<style>
  input {
    width: 100%;
    min-width: 60px;
    padding: 1px 4px;
    color: var(--text);
    background: var(--bg);
    border: 1px solid var(--accent);
    border-radius: 3px;
    font: inherit;
  }
</style>

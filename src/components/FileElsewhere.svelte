<script lang="ts">
  let {
    path,
    onopen,
    onreveal,
  }: {
    path: string;
    onopen: (path: string) => void;
    onreveal: (path: string) => void;
  } = $props();
</script>

<div>
  <!-- Not on the second click of a double click that began before the button was there. -->
  <button onclick={(e) => e.detail <= 1 && onopen(path)}>Open in default app</button>
  <button onclick={() => onreveal(path)}>Reveal in Explorer</button>
</div>

<style>
  div {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 8px;
  }
  button {
    padding: 0 8px;
    color: var(--text);
    border: 1px solid var(--line);
    border-radius: 4px;
  }
  button:hover {
    background: var(--hover);
  }
</style>

<script lang="ts">
  // Of a tab whose program is gone: `exit 1`, `failed`.
  let { text }: { text: string } = $props();
</script>

<span class="code">{text}</span>

<style>
  .code {
    flex: none;
    color: var(--error);
    font-size: 11px;
  }
</style>

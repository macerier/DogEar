<script lang="ts">
  // Another tab runs the same Claude session.
  let { text }: { text: string } = $props();
</script>

<span class="twin" role="img" aria-label={text}>⧉</span>

<style>
  .twin {
    flex: none;
    color: var(--warn);
  }
</style>

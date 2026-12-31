<script lang="ts">
  let { open }: { open: boolean } = $props();
</script>

<svg class={{ open }} viewBox="0 0 16 16" aria-hidden="true">
  <path d="M6 4l4 4-4 4" />
</svg>

<style>
  svg {
    flex: none;
    width: 14px;
    height: 14px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.3;
    stroke-linecap: round;
    stroke-linejoin: round;
    transition: transform 80ms;
  }
  svg.open {
    transform: rotate(90deg);
  }
</style>

<script lang="ts">
  // In a window without the groups: the colour of the group a tab is in.
  let { name, color }: { name: string; color: string } = $props();
</script>

<span class="home" style:background={color} role="img" aria-label="Group {name}"></span>

<style>
  .home {
    flex: none;
    width: 7px;
    height: 7px;
    border-radius: 2px;
  }
</style>

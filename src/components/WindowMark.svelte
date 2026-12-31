<script module lang="ts">
  import { WORDS } from "../lib/state/markWords";

  export const ELSEWHERE = `${WORDS.elsewhere}; a click goes there`;
</script>

<!-- On a tab that is shown in a secondary window, in the lists of the main one. -->
<svg viewBox="0 0 12 12" role="img" aria-label={WORDS.elsewhere}>
  <path d="M5 2.5H2v7.5h7.5V7M7 1.5h3.5V5M10.5 1.5 6 6" />
</svg>

<style>
  svg {
    flex: none;
    width: 11px;
    height: 11px;
    fill: none;
    stroke: var(--dim);
    stroke-width: 1.2;
  }
</style>

<script lang="ts">
  import type { BackgroundActivity } from "../lib/contract";
  import { activityText } from "../lib/state/background";
  import { backgroundSession } from "../lib/state/markWords";

  // A session that runs as a background session: closing its tab does not stop it.
  let { activity }: { activity: BackgroundActivity } = $props();
  const text = $derived(backgroundSession(activityText(activity)));
</script>

<span class={["behind", activity]} role="img" aria-label={text} title={text}>bg</span>

<style>
  .behind {
    flex: none;
    padding: 0 3px;
    color: var(--dim);
    border: 1px solid currentColor;
    border-radius: 3px;
    font-size: 10px;
    font-weight: 600;
    line-height: 12px;
  }
  .working {
    color: var(--working);
  }
</style>

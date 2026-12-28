<script lang="ts">
  import { APP_VERSION, CHANGELOG_URL, GUIDE_URL, LICENSE_URL, NOTICES_URL, PROJECT_URL } from "../lib/about";
  import type { AboutInfo, DetectedClaude, UpdateAnswer } from "../lib/contract";
  import type { AppController } from "../lib/state/controller";

  let { app }: { app: AppController } = $props();

  let info = $state<AboutInfo | null>(null);
  let claude = $state<DetectedClaude | null>(null);
  let claudeFailed = $state(false);
  let update = $state<UpdateAnswer | null>(null);
  let checking = $state(false);
  // svelte-ignore state_referenced_locally
  void app.aboutInfo().then((found) => (info = found ?? null));
  // svelte-ignore state_referenced_locally
  void app.aboutClaude().then((found) => {
    claude = found ?? null;
    claudeFailed = !found;
  });

  const LINKS = [
    ["Project page", PROJECT_URL],
    ["Guide", GUIDE_URL],
    ["Changelog", CHANGELOG_URL],
    ["License", LICENSE_URL],
    ["Third-party notices", NOTICES_URL],
  ];

  const build = $derived.by(() => {
    if (!info) return "";
    if (!info.buildDate) return "Local build";
    return info.commit ? `${info.buildDate}, commit ${info.commit}` : info.buildDate;
  });

  const detected = $derived.by(() => {
    if (claudeFailed) return "Could not check for it.";
    if (!claude) return "Looking for it...";
    if (!claude.found) return "Not found on the PATH.";
    if (!claude.version) return "Found, but it did not give its version.";
    if (claude.outdated) return `${claude.version}. Resuming sessions needs ${claude.minimum} or newer.`;
    return `${claude.version}, new enough to resume sessions`;
  });

  const FAILED = {
    noRelease: "No release has been published yet.",
    offline: "Could not reach GitHub. Check the connection and try again.",
    unreadable: "GitHub's answer could not be read. Try again later.",
  };

  async function check() {
    if (checking) return;
    checking = true;
    update = null;
    update = (await app.checkForUpdate()) ?? null;
    checking = false;
  }
</script>

<section aria-labelledby="about-title">
  <h2 id="about-title" tabindex="-1">About</h2>
  <div class="rows">
    <p class="name">DogEar {APP_VERSION}</p>

    <div class="field">
      <span>Build</span>
      <div>{build}</div>
    </div>

    <div class="field">
      <span>Claude Code</span>
      <div class={claude?.outdated ? "warning" : undefined}>{detected}</div>
    </div>

    <div class="field">
      <span>Data folder</span>
      <div class="path"><code>{info?.dataDir}</code></div>
      <button type="button" onclick={() => void app.openDataFolder()}>Open folder</button>
    </div>

    <div class="field">
      <span>Updates</span>
      <button type="button" disabled={checking} onclick={() => void check()}>Check for updates</button>
      <div class="dim note">DogEar asks GitHub only when you press this button.</div>
    </div>
    <div class="hint result" role="status">
      {#if checking}
        <span class="dim">Asking GitHub...</span>
      {:else if update?.kind === "newer"}
        <span>DogEar {update.version} is available. You have {APP_VERSION}.</span>
        <button type="button" onclick={() => update?.kind === "newer" && void app.openUrl(update.url)}>Open release page</button>
      {:else if update?.kind === "current"}
        <span>You have the latest version.</span>
      {:else if update}
        <span class="warning">{FAILED[update.kind]}</span>
      {/if}
    </div>

    <div class="actions links" role="group" aria-label="On GitHub">
      {#each LINKS as [label, url] (label)}
        <button type="button" onclick={() => void app.openUrl(url)}>{label}</button>
      {/each}
    </div>
    <p class="dim hint">These open on GitHub in your browser.</p>
  </div>
</section>

<style>
  h2:focus {
    outline: none;
  }
  .name {
    font-weight: 600;
  }
  .rows .field {
    min-height: 28px;
  }
  .field button {
    flex: none;
  }
  .path {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .note {
    font-size: 12px;
  }
  .result {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .result:not(:empty) {
    margin-top: 4px;
  }
  .links {
    flex-wrap: wrap;
  }
</style>

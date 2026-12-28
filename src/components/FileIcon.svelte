<script lang="ts">
  let { name, dir = false, open = false }: { name: string; dir?: boolean; open?: boolean } = $props();

  // A letter or two in a quiet colour; anything else is a blank page.
  const kinds: [RegExp, string, string][] = [
    [/\.(ts|tsx|mts|cts)$/, "TS", "#6c95e0"],
    [/\.(js|jsx|mjs|cjs)$/, "JS", "#c9b45c"],
    [/\.(json|jsonc|jsonl)$/, "{}", "#c9b45c"],
    [/\.(md|markdown|txt|log)$/, "≡", "#8fa3b8"],
    [/\.rs$/, "RS", "#d08a63"],
    [/\.py$/, "PY", "#7fa8c9"],
    [/\.php$/, "PH", "#9a8ccc"],
    [/\.(svelte|vue)$/, "<>", "#d98a5c"],
    [/\.(html?|xml|svg)$/, "<>", "#c97f6a"],
    [/\.(css|scss|sass|less)$/, "#", "#5fa8b0"],
    [/\.(sql)$/, "DB", "#b08ab0"],
    [/\.(sh|bash|ps1|bat|cmd|nsh)$/, ">_", "#5fae7a"],
    [/(\.(toml|ya?ml|ini|conf|lock)|^\.[\w.-]*(ignore|rc|env|attributes|config))$|^\.env/, "⚙", "#8b8e99"],
    [/\.(png|jpe?g|gif|webp|ico|bmp|avif)$/, "▣", "#7fb08f"],
  ];
  const kind = $derived(dir ? undefined : kinds.find(([pattern]) => pattern.test(name.toLowerCase())));
</script>

<span class={["icon", { dir }]} style:color={kind?.[2]} aria-hidden="true">
  {#if dir}
    <svg viewBox="0 0 16 16">
      {#if open}
        <path d="M1.5 13V3.5h4.2l1.5 1.8h6v2.2" />
        <path d="M1.5 13l2.2-5.500h11L12.500 13z" class="fill" />
      {:else}
        <path d="M1.500 3.500h4.200l1.500 1.800h7.300V13h-13z" class="fill" />
      {/if}
    </svg>
  {:else if kind}
    {kind[1]}
  {:else}
    <svg viewBox="0 0 16 16"><path d="M3.500 1.500h6l3 3v10h-9z M9.500 1.500v3h3" /></svg>
  {/if}
</span>

<style>
  .icon {
    display: inline-flex;
    flex: none;
    align-items: center;
    justify-content: center;
    width: 16px;
    height: 16px;
    color: var(--dim);
    font: 600 9px/1 "Segoe UI", system-ui, sans-serif;
    letter-spacing: -0.2px;
  }
  .icon.dir {
    color: #9d8f6d;
  }
  svg {
    width: 14px;
    height: 14px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.1;
    stroke-linejoin: round;
  }
  .fill {
    fill: color-mix(in srgb, currentColor 22%, transparent);
  }
</style>

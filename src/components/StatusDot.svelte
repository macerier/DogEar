<script lang="ts">
  import type { Indicator } from "../lib/state/status";

  // Each state has a shape of its own besides its colour. Only the rings of work move.
  // `command`: one is left running in the background, a small square beside the dot.
  let { indicator, text, command = false }: { indicator: Indicator; text: string; command?: boolean } = $props();
</script>

<span class="status {indicator}" role="img" aria-label={text} title={text}>
  <svg viewBox="0 0 12 12" aria-hidden="true">
    {#if indicator === "attention"}
      <circle class="fill" cx="6" cy="6" r="6" />
      <path class="cut" d="M5 2.4h2l-.3 4.6H5.3zM6 8.1a1.15 1.15 0 1 1 0 2.3 1.15 1.15 0 0 1 0-2.3z" />
    {:else if indicator === "waiting"}
      <circle class="fill" cx="6" cy="6" r="4.5" />
    {:else if indicator === "seen"}
      <circle class="stroke" cx="6" cy="6" r="3.7" />
      <path class="fill" d="M6 2.3a3.7 3.7 0 0 0 0 7.4z" />
    {:else if indicator === "idle"}
      <circle class="fill" cx="6" cy="6" r="3" />
    {:else if indicator === "working"}
      <circle class="stroke" cx="6" cy="6" r="3.7" />
    {:else if indicator === "background"}
      <circle class="stroke" cx="6" cy="6" r="4.2" />
      <circle class="fill" cx="6" cy="6" r="1.7" />
    {:else if indicator === "unknown"}
      <circle class="stroke dashed" cx="6" cy="6" r="3.8" />
    {:else if indicator === "starting"}
      <circle class="stroke dashed" cx="6" cy="6" r="3.8" />
    {:else if indicator === "running"}
      <path class="fill" d="M3.5 2.2 10 6l-6.5 3.8z" />
    {:else if indicator === "prompt"}
      <path class="stroke" d="M4 3 7.6 6 4 9" />
    {:else if indicator === "away"}
      <path class="stroke" d="M6 1.8 10.2 6 6 10.2 1.8 6z" />
    {:else if indicator === "ended"}
      <rect class="stroke" x="3" y="3" width="6" height="6" rx="1" />
    {:else if indicator === "failed"}
      <path class="stroke" d="M3 3l6 6M9 3 3 9" />
    {:else}
      <path class="stroke" d="M3.5 6h5" />
    {/if}
    {#if command}
      <rect class="command" x="8.5" y="8.5" width="4.5" height="4.5" />
    {/if}
  </svg>
</span>

<style>
  .status {
    display: inline-flex;
    flex: none;
    width: 12px;
    height: 12px;
    color: var(--dim);
  }
  svg {
    width: 100%;
    height: 100%;
    overflow: visible;
  }
  /* The edge in the background's colour keeps it apart from the dot. */
  .command {
    fill: var(--dim);
    stroke: var(--bg);
    stroke-width: 1.4;
    paint-order: stroke;
  }
  .fill {
    fill: currentColor;
  }
  .stroke {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.6;
  }
  .dashed {
    stroke-width: 1.3;
    stroke-dasharray: 2.2 1.8;
  }
  .cut {
    fill: var(--bg);
  }
  .attention {
    color: var(--attention);
  }
  .waiting {
    color: var(--waiting);
  }
  .seen {
    color: color-mix(in srgb, var(--waiting) 70%, var(--panel));
  }
  .idle {
    color: color-mix(in srgb, var(--waiting) 55%, var(--panel));
  }
  .working,
  .background,
  .starting {
    color: var(--working);
  }
  .running {
    color: var(--ok);
  }
  .failed {
    color: var(--error);
  }

  /* A turning arc in place of the ring. Without motion, or minimised, the ring above stands. */
  @media (prefers-reduced-motion: no-preference) {
    :global(:root:not([data-minimised])) .working {
      background: url("../assets/ring-working.png") center / 100% 100%;
    }
    :global(:root:not([data-minimised])) .background {
      background: url("../assets/ring-background.png") center / 100% 100%;
    }
    :global(:root:not([data-minimised])) :is(.working, .background) .stroke {
      visibility: hidden;
    }
  }
</style>

<script lang="ts">
  import { previewLabels } from "./labels";
  import "./brand-accents.css";
  import type { PreviewPlatformKey } from "./model";
  const t = previewLabels();

  interface Props {
    platform: PreviewPlatformKey;
    class?: string;
  }

  let { platform, class: className = "" }: Props = $props();
</script>

<span
  class={["verified-badge", `platform-${platform}`, className]}
  role="img"
  aria-label={t().verified}
>
  <svg viewBox="0 0 24 24" aria-hidden="true">
    {#if platform === "instagram" || platform === "threads" || platform === "x" || platform === "bluesky"}
      <path
        d="m12 1 2.4 2.2 3.2-.4 1.3 3 3 1.3-.4 3.2L23 12l-2.2 2.4.4 3.2-3 1.3-1.3 3-3.2-.4L12 23l-2.4-2.2-3.2.4-1.3-3-3-1.3.4-3.2L1 12l2.2-2.4-.4-3.2 3-1.3 1.3-3 3.2.4z"
      />
    {:else if platform === "linkedin"}
      <path d="M12 2 21 6v6c0 5-5 8-9 10C8 20 3 17 3 12V6z" />
    {:else}
      <circle cx="12" cy="12" r="11" />
    {/if}
    <path class="check" d="m7.4 12.2 2.8 2.8 6.5-7" />
  </svg>
</span>

<style>
  .verified-badge {
    display: inline-grid;
    width: 1rem;
    height: 1rem;
    flex: 0 0 auto;
    place-items: center;
    color: var(--openpost-preview-accent-x);
  }

  .verified-badge.platform-facebook {
    color: var(--openpost-preview-accent-linkedin);
  }

  .verified-badge.platform-instagram,
  .verified-badge.platform-threads {
    color: var(--openpost-preview-accent-instagram);
  }

  svg {
    width: 100%;
    height: 100%;
    overflow: visible;
  }

  svg > :not(.check) {
    fill: currentColor;
  }

  .check {
    fill: none;
    stroke: white;
    stroke-linecap: round;
    stroke-linejoin: round;
    stroke-width: 2.5;
  }
  .verified-badge.platform-linkedin {
    color: var(--native-muted, #666);
  }
</style>

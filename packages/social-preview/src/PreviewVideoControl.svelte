<script lang="ts">
  import Pause from "@lucide/svelte/icons/pause";
  import Play from "@lucide/svelte/icons/play";
  import type { ResolvedPreviewVideoPlayback, VideoPlayback } from "./video-playback.svelte";

  interface Props {
    playback: VideoPlayback;
    labels: ResolvedPreviewVideoPlayback;
    /**
     * `overlay` is a pill near the bottom of the nearest positioned ancestor,
     * `center` a 44px icon in the middle of a small tile or a carousel, and
     * `flow` sits in the parent's layout. A centred control has no room for the
     * error message, so its owner shows it outside the tile.
     */
    placement?: "overlay" | "center" | "flow";
    /** The id of an alert elsewhere that describes this control's failure; also marks the button. */
    describedBy?: string;
  }

  let { playback, labels, placement = "overlay", describedBy }: Props = $props();
  const label = $derived(playback.playing ? labels.pauseLabel : labels.playLabel);
</script>

<div class={["preview-video-control", placement]}>
  <button
    type="button"
    class={["toggle", describedBy && "failed"]}
    aria-describedby={describedBy}
    onclick={playback.toggle}
  >
    {#if playback.playing}
      <Pause fill="currentColor" aria-hidden="true" />
    {:else}
      <Play fill="currentColor" aria-hidden="true" />
    {/if}
    <span class={placement === "center" ? "label-hidden" : undefined}>{label}</span>
  </button>
  {#if playback.failed && placement !== "center"}<p class="error" role="alert">{labels.errorLabel}</p>{/if}
</div>

<style>
  .preview-video-control {
    display: flex;
    min-width: 0;
    flex-direction: column;
    align-items: flex-start;
    gap: 0.4rem;
    pointer-events: none;
  }

  .preview-video-control > * {
    pointer-events: auto;
  }

  .overlay {
    position: absolute;
    z-index: 4;
    inset-inline: var(--preview-play-gutter, 0.7rem);
    bottom: var(--preview-play-inset, 0.7rem);
    flex-direction: column-reverse;
  }

  .center {
    position: absolute;
    z-index: 4;
    /* A short carousel keeps the control whole before it keeps clear of the dots. */
    inset: 0 0 min(var(--preview-center-inset, 0px), max(0px, calc(100% - 44px)));
    align-items: center;
    justify-content: center;
  }

  .toggle {
    display: inline-flex;
    min-width: 44px;
    max-width: 100%;
    min-height: 44px;
    align-items: center;
    justify-content: center;
    gap: 0.45rem;
    border: 0;
    border-radius: 999px;
    background: rgb(0 0 0 / 72%);
    color: white;
    padding-block: 0;
    padding-inline: 0.95rem 1.1rem;
    font: inherit;
    font-size: 0.8rem;
    font-weight: 650;
    line-height: 1.2;
    cursor: pointer;
  }

  .toggle:hover {
    background: rgb(0 0 0 / 86%);
  }

  .toggle :global(svg) {
    width: 1.1rem;
    height: 1.1rem;
    flex: none;
  }

  .center .toggle {
    width: 44px;
    padding: 0;
  }

  .label-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }

  /* A light inner ring marks the control whose failure the alert below describes. */
  .toggle.failed {
    box-shadow: inset 0 0 0 2px rgb(255 255 255 / 80%);
  }

  /* Outranks the shared preview focus ring, which is too faint on video. */
  .preview-video-control .toggle:focus-visible {
    outline: 2px solid white;
    outline-offset: 2px;
    box-shadow: 0 0 0 2px rgb(0 0 0 / 70%);
  }

  .preview-video-control .toggle.failed:focus-visible {
    box-shadow:
      inset 0 0 0 2px rgb(255 255 255 / 80%),
      0 0 0 2px rgb(0 0 0 / 70%);
  }

  .error {
    max-width: 100%;
    margin: 0;
    border-radius: 0.5rem;
    background: rgb(0 0 0 / 78%);
    color: white;
    padding: 0.35rem 0.6rem;
    font-size: 0.75rem;
    line-height: 1.35;
    overflow-wrap: anywhere;
  }

  @media (forced-colors: active) {
    .toggle {
      border: 1px solid ButtonText;
    }

    /* Forced colours remove the ring's shadow, so the failed button gets a heavier double border. */
    .toggle.failed {
      border: 3px double ButtonText;
    }
  }
</style>

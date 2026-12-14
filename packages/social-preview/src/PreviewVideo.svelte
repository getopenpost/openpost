<script lang="ts">
  import Play from "@lucide/svelte/icons/play";
  import { tick } from "svelte";
  import { previewVideoFrame } from "./video-frame";
  import { previewLabels } from "./labels";
  import { VideoPlayback } from "./video-playback.svelte";
  import type { PreviewMedia } from "./model";

  interface Props {
    item: PreviewMedia;
    /**
     * `player` hands over to the browser's own controls after the first press,
     * as feed players do. `tap` plays and pauses on a press anywhere on the
     * video, as Reels, Stories and Shorts do. `still` only shows the frame,
     * for a tile whose count stands for more media.
     */
    mode?: "player" | "tap" | "still";
    /** Pass one to read the playback state from the owner, for example to draw progress. */
    playback?: VideoPlayback;
    onloadedmetadata?: (video: HTMLVideoElement) => void;
  }

  let { item, mode = "player", playback = new VideoPlayback(), onloadedmetadata }: Props = $props();
  const labels = previewLabels();
  let video = $state<HTMLVideoElement>();

  async function start() {
    playback.toggle();
    // The play button goes with the press; the browser's controls take the focus.
    await tick();
    if (playback.started) video?.focus();
  }
</script>

<video
  bind:this={video}
  src={item.src}
  poster={item.poster}
  {@attach previewVideoFrame(item.previewFrameSeconds)}
  {@attach mode === "still" ? undefined : playback.attach}
  controls={mode === "player" && playback.started}
  aria-label={item.alt || labels().videoPreview}
  muted
  playsinline
  preload="metadata"
  onloadedmetadata={(event) => onloadedmetadata?.(event.currentTarget)}
></video>
{#if mode === "tap"}
  <button
    type="button"
    class="video-surface"
    aria-label={playback.playing ? labels().pause : labels().play}
    onclick={playback.toggle}
  ></button>
{/if}
{#if mode !== "still"}
  <!-- Centres the play control and any failure message together, however small the tile. -->
  <div class="video-layer">
    {#if mode === "tap"}
      {#if !playback.playing}<span class="play-icon tap"><Play fill="currentColor" aria-hidden="true" /></span>{/if}
    {:else if !playback.started}
      <button type="button" class="play-icon" aria-label={labels().play} onclick={start}>
        <Play fill="currentColor" aria-hidden="true" />
      </button>
    {/if}
    {#if playback.failed}<p class="video-error" role="alert">{labels().error}</p>{/if}
  </div>
{/if}

<style>
  .video-layer {
    position: absolute;
    z-index: 2;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 0.4rem;
    padding: 0.5rem;
    container-type: size;
    pointer-events: none;
  }

  .play-icon {
    display: grid;
    width: 3rem;
    height: 3rem;
    flex: none;
    place-items: center;
    border: 0;
    border-radius: 50%;
    background: rgb(0 0 0 / 62%);
    color: white;
    padding: 0;
    cursor: pointer;
    pointer-events: auto;
  }

  .play-icon.tap {
    width: 4rem;
    height: 4rem;
    background: rgb(0 0 0 / 35%);
    pointer-events: none;
  }

  .play-icon :global(svg) {
    width: 45%;
    height: 45%;
    /* The triangle's visual centre sits right of its box. */
    margin-inline-start: 6%;
  }

  button.play-icon:hover {
    background: rgb(0 0 0 / 80%);
  }

  .video-surface {
    position: absolute;
    z-index: 2;
    inset: 0;
    border: 0;
    background: transparent;
    padding: 0;
    cursor: pointer;
  }

  .play-icon:focus-visible {
    outline: 2px solid white;
    outline-offset: 2px;
    box-shadow: 0 0 0 4px rgb(0 0 0 / 55%);
  }

  .video-surface:focus-visible {
    outline: 2px solid white;
    outline-offset: -4px;
    box-shadow: inset 0 0 0 6px rgb(0 0 0 / 55%);
  }

  .video-error {
    max-width: 100%;
    margin: 0;
    border-radius: 0.4rem;
    background: rgb(0 0 0 / 78%);
    color: white;
    padding: 0.25rem 0.5rem;
    font-size: 0.75rem;
    line-height: 1.3;
    text-align: center;
    overflow-wrap: anywhere;
  }

  /* Small grid tiles keep the control and the message whole. */
  @container (max-height: 8rem) {
    .play-icon {
      width: 2.75rem;
      height: 2.75rem;
    }

    .video-error {
      padding-block: 0.15rem;
      font-size: 0.7rem;
    }
  }

  @media (forced-colors: active) {
    .play-icon {
      border: 1px solid ButtonText;
    }
  }
</style>

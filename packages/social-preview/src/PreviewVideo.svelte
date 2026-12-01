<script lang="ts">
  import { previewVideoFrame } from "./video-frame";
  import { previewVideoPlayback, VideoPlayback } from "./video-playback.svelte";
  import PreviewVideoControl from "./PreviewVideoControl.svelte";
  import type { PreviewMedia } from "./model";

  interface Props {
    item: PreviewMedia;
    /** Where the play control goes, or `none` to leave this video a still frame. */
    control?: "overlay" | "center" | "none";
    onloadedmetadata?: (video: HTMLVideoElement) => void;
    /** Reports whether playing failed, for tiles too small to hold the message. */
    onfailedchange?: (failed: boolean) => void;
  }

  let { item, control = "overlay", onloadedmetadata, onfailedchange }: Props = $props();
  const labels = previewVideoPlayback();
  const playback = new VideoPlayback();
  const playable = $derived(control !== "none" && labels() !== undefined);

  // Small tiles show their error outside the tile, so report it to the owner.
  $effect(() => {
    onfailedchange?.(playback.failed);
  });
  $effect(() => () => onfailedchange?.(false));
</script>

<video
  src={item.src}
  poster={item.poster}
  {@attach previewVideoFrame(item.previewFrameSeconds)}
  {@attach playable ? playback.attach : undefined}
  aria-label={item.alt || "Video preview"}
  muted
  playsinline
  preload="metadata"
  onloadedmetadata={(event) => onloadedmetadata?.(event.currentTarget)}
></video>
{#if playable}
  <PreviewVideoControl {playback} labels={labels()!} placement={control === "center" ? "center" : "overlay"} />
{/if}

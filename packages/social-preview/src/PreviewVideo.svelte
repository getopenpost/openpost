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
  }

  let { item, control = "overlay", onloadedmetadata }: Props = $props();
  const labels = previewVideoPlayback();
  const playback = new VideoPlayback();
  const playable = $derived(control !== "none" && labels() !== undefined);

  // The same instance can be handed another item; never keep playing the old one.
  // Derived, so a rebuilt model with the same media does not interrupt playback.
  const itemId = $derived(item.id);
  $effect(() => {
    void itemId;
    return () => playback.stop();
  });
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

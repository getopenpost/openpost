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
    onfailedchange?: (id: string, failed: boolean) => void;
    /** Runs whenever a press starts playback, for tiles that share an alert. */
    onattempt?: () => void;
    /** The shared alert that describes this video's failure, when it is the current one. */
    errorId?: string;
  }

  let { item, control = "overlay", onloadedmetadata, onfailedchange, onattempt, errorId }: Props =
    $props();
  const labels = previewVideoPlayback();
  const playback = new VideoPlayback(() => onattempt?.());
  const playable = $derived(control !== "none" && labels() !== undefined);
  // Derived, so a rebuilt model with the same media is not a new owner of a failure.
  const itemId = $derived(item.id);

  // Capture the callback and id so the cleanup reports to the owner this run reported to,
  // even after the layout stops asking for reports.
  $effect(() => {
    const report = onfailedchange;
    const id = itemId;
    report?.(id, playback.failed);
    return () => report?.(id, false);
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
  <PreviewVideoControl
    {playback}
    labels={labels()!}
    placement={control === "center" ? "center" : "overlay"}
    describedBy={errorId}
  />
{/if}

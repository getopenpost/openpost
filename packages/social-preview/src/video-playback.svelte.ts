import { getContext, setContext } from "svelte";
import type { Attachment } from "svelte/attachments";

/**
 * Opt-in playback for video previews. Passing this object to a preview adds a
 * real play/pause button to each video; omitting it keeps the preview a still
 * frame. Hosts pass their own localized labels.
 */
export interface PreviewVideoPlayback {
  /** Visible label and accessible name while paused. */
  playLabel?: string;
  /** Visible label and accessible name while playing. */
  pauseLabel?: string;
  /** Short message shown when the browser refuses or fails to play. */
  errorLabel?: string;
}

export type ResolvedPreviewVideoPlayback = Required<PreviewVideoPlayback>;

const defaultLabels: ResolvedPreviewVideoPlayback = {
  playLabel: "Play video",
  pauseLabel: "Pause",
  errorLabel: "This video could not be played.",
};

const playbackContext = Symbol("social-preview-video-playback");

export function providePreviewVideoPlayback(resolve: () => PreviewVideoPlayback | undefined) {
  setContext(playbackContext, resolve);
}

/** Reads the nearest preview's playback opt-in, with defaults for omitted labels. */
export function previewVideoPlayback(): () => ResolvedPreviewVideoPlayback | undefined {
  const resolve = getContext<(() => PreviewVideoPlayback | undefined) | undefined>(playbackContext);
  return () => {
    const labels = resolve?.();
    if (!labels) return undefined;
    return {
      playLabel: labels.playLabel || defaultLabels.playLabel,
      pauseLabel: labels.pauseLabel || defaultLabels.pauseLabel,
      errorLabel: labels.errorLabel || defaultLabels.errorLabel,
    };
  };
}

// Everything the user starts is registered here so that only one video sounds
// at a time, even across several previews on the same page.
const activeVideos = new Set<HTMLVideoElement>();

function pauseOthers(video: HTMLVideoElement) {
  for (const other of [...activeVideos]) if (other !== video) other.pause();
}

/**
 * Playback state for one video element. Attach it with `{@attach playback.attach}`;
 * the element's own events are the source of truth for `playing`.
 */
export class VideoPlayback {
  playing = $state(false);
  failed = $state(false);
  #video: HTMLVideoElement | undefined;
  #started = false;

  attach: Attachment<HTMLVideoElement> = (video) => {
    this.#video = video;
    const onPlay = () => {
      activeVideos.add(video);
      this.playing = true;
    };
    const onStop = () => {
      activeVideos.delete(video);
      this.playing = false;
    };
    video.addEventListener("play", onPlay);
    video.addEventListener("pause", onStop);
    video.addEventListener("ended", onStop);
    // A preview that stops being rendered (a collapsed disclosure, a hidden
    // tab panel) must not keep playing sound nobody can see. Scrolling away
    // keeps it playing: the reader may be typing feedback below.
    const observer =
      typeof IntersectionObserver === "undefined"
        ? undefined
        : new IntersectionObserver((entries) => {
            const latest = entries.at(-1);
            if (latest && !latest.isIntersecting && video.checkVisibility?.() === false) {
              video.pause();
            }
          });
    observer?.observe(video);
    return () => {
      observer?.disconnect();
      video.removeEventListener("play", onPlay);
      video.removeEventListener("pause", onStop);
      video.removeEventListener("ended", onStop);
      if (!video.paused) video.pause();
      activeVideos.delete(video);
      this.#video = undefined;
      this.#started = false;
      this.playing = false;
      this.failed = false;
    };
  };

  toggle = () => {
    const video = this.#video;
    if (!video) return;
    if (!video.paused) {
      video.pause();
      return;
    }
    this.failed = false;
    if (!this.#started) {
      // The preview may show a chosen cover frame; the first play starts at 0.
      this.#started = true;
      if (video.currentTime !== 0) video.currentTime = 0;
    }
    pauseOthers(video);
    // The reader judges sound as well as picture, and has just pressed play.
    video.muted = false;
    video.play().catch((error: DOMException) => {
      if (this.#video !== video) return;
      if (!video.paused) video.pause();
      this.playing = false;
      // A newer pause() or a source change interrupts play(); that is not a failure.
      this.failed = error.name !== "AbortError";
    });
  };

  /** Pauses without reporting anything; used when the video is replaced. */
  stop = () => {
    const video = this.#video;
    if (video && !video.paused) video.pause();
  };
}

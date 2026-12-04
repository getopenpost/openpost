import { getContext, setContext } from "svelte";
import type { Attachment } from "svelte/attachments";

/** Labels for the video play control. The package has no catalogue, so hosts pass translations. */
export interface PreviewVideoLabels {
  /** Accessible name of the play control. */
  play?: string;
  /** Accessible name of the pause control in tap-to-pause players. */
  pause?: string;
  /** Short message shown when the browser refuses or fails to play. */
  error?: string;
}

export type ResolvedPreviewVideoLabels = Required<PreviewVideoLabels>;

const defaultLabels: ResolvedPreviewVideoLabels = {
  play: "Play video",
  pause: "Pause video",
  error: "Could not play video.",
};

const labelsContext = Symbol("social-preview-video-labels");

type LabelsResolver = () => PreviewVideoLabels | undefined;

/** Each label a nested preview does not set comes from the nearest preview above it. */
export function providePreviewVideoLabels(resolve: LabelsResolver) {
  const inherited = getContext<LabelsResolver | undefined>(labelsContext);
  setContext<LabelsResolver>(labelsContext, () => {
    const outer = inherited?.();
    const own = resolve();
    return {
      play: own?.play || outer?.play,
      pause: own?.pause || outer?.pause,
      error: own?.error || outer?.error,
    };
  });
}

export function previewVideoLabels(): () => ResolvedPreviewVideoLabels {
  const resolve = getContext<LabelsResolver | undefined>(labelsContext);
  return () => {
    const labels = resolve?.();
    return {
      play: labels?.play || defaultLabels.play,
      pause: labels?.pause || defaultLabels.pause,
      error: labels?.error || defaultLabels.error,
    };
  };
}

// Only one preview video sounds at a time, across every preview on the page.
// Registered on the `play` event, so it also covers the browser's own controls.
const playingVideos = new Set<HTMLVideoElement>();

// A preview that stops being rendered (a collapsed disclosure, a hidden panel)
// must not keep playing sound nobody can see. Scrolling away is not hiding.
function isRendered(video: HTMLVideoElement): boolean {
  if (typeof video.checkVisibility === "function") {
    return video.checkVisibility({ visibilityProperty: true });
  }
  return video.getClientRects().length > 0;
}

/**
 * Playback state for one preview video. Attach it with `{@attach playback.attach}`;
 * the element's own events are the source of truth.
 */
export class VideoPlayback {
  /** The reader has pressed play; feed players hand over to the browser's controls. */
  started = $state(false);
  playing = $state(false);
  failed = $state(false);
  /** Played fraction, 0 to 1. */
  progress = $state(0);
  #video: HTMLVideoElement | undefined;
  // Only the newest press may report a failure.
  #attempt = 0;

  attach: Attachment<HTMLVideoElement> = (video) => {
    this.#video = video;
    const onPlay = () => {
      // A queued play event can arrive after a newer press paused this video.
      if (video.paused) return;
      for (const other of playingVideos) if (other !== video) other.pause();
      playingVideos.add(video);
      this.playing = true;
    };
    const onStop = () => {
      playingVideos.delete(video);
      this.playing = false;
    };
    const onError = () => {
      // A failed preload before any press stays silent; the press reloads it.
      if (this.started) this.#fail();
    };
    const onTimeUpdate = () => {
      // Checked on the media clock because nothing else reports a collapse around
      // a video that has already scrolled out of view.
      if (!video.paused && !isRendered(video)) video.pause();
      this.progress = video.duration > 0 ? video.currentTime / video.duration : 0;
    };
    video.addEventListener("play", onPlay);
    video.addEventListener("pause", onStop);
    video.addEventListener("ended", onStop);
    video.addEventListener("error", onError);
    video.addEventListener("timeupdate", onTimeUpdate);
    return () => {
      video.removeEventListener("play", onPlay);
      video.removeEventListener("pause", onStop);
      video.removeEventListener("ended", onStop);
      video.removeEventListener("error", onError);
      video.removeEventListener("timeupdate", onTimeUpdate);
      if (!video.paused) video.pause();
      playingVideos.delete(video);
      // A newer element may already be attached; only reset what is still ours.
      if (this.#video === video) {
        this.#video = undefined;
        this.started = false;
        this.playing = false;
        this.failed = false;
        this.progress = 0;
      }
    };
  };

  toggle = () => {
    const video = this.#video;
    if (!video) return;
    if (!video.paused) {
      video.pause();
      return;
    }
    const attempt = ++this.#attempt;
    this.failed = false;
    if (video.error) {
      // A failed source rejects every play() until it is reloaded.
      video.load();
    } else if (video.played.length === 0) {
      // The still frame may be a chosen cover frame; the first play starts at 0.
      video.currentTime = 0;
    }
    // Pressing play is a request to judge the sound as well as the picture.
    video.muted = false;
    this.started = true;
    video.play().catch((error: DOMException) => {
      // pause() and load() interrupt play(); their own events report the state.
      if (attempt !== this.#attempt || this.#video !== video || error.name === "AbortError") return;
      this.#fail();
    });
  };

  #fail() {
    this.#video?.pause();
    this.started = false;
    this.playing = false;
    this.failed = true;
  }
}

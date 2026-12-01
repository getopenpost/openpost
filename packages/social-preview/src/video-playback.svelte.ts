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

// A preview that stops being rendered (a collapsed disclosure, a hidden panel)
// must not keep playing sound nobody can see. Scrolling away is not hiding.
function isRendered(video: HTMLVideoElement): boolean {
  if (typeof video.checkVisibility === "function") {
    return video.checkVisibility({ visibilityProperty: true });
  }
  return video.getClientRects().length > 0;
}

/**
 * Playback state for one video element. Attach it with `{@attach playback.attach}`;
 * the element's own events are the source of truth for `playing`.
 */
export class VideoPlayback {
  playing = $state(false);
  failed = $state(false);
  #video: HTMLVideoElement | undefined;
  // Each press is one attempt; only the newest may report a failure.
  #attempt = 0;
  #pending = false;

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
    const onError = () => {
      // A failed preload before any press stays silent; the next press reloads it.
      if (video.paused && !this.#pending) return;
      this.#fail(video);
    };
    // Checked on the media clock because nothing else reports a collapse around
    // a video that has already scrolled out of view.
    const onTimeUpdate = () => {
      if (!isRendered(video)) video.pause();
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
      activeVideos.delete(video);
      // A newer element may already be attached; only reset what is still ours.
      if (this.#video === video) {
        this.#video = undefined;
        this.#pending = false;
        this.playing = false;
        this.failed = false;
      }
    };
  };

  #fail(video: HTMLVideoElement) {
    activeVideos.delete(video);
    if (!video.paused) video.pause();
    this.#pending = false;
    this.playing = false;
    this.failed = true;
  }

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
      // A failed source stays failed, and every play() rejects, until it is reloaded.
      video.load();
    } else if (video.played.length === 0 && video.currentTime !== 0) {
      // The preview may show a chosen cover frame; the first play starts at 0.
      video.currentTime = 0;
    }
    pauseOthers(video);
    activeVideos.add(video);
    // The reader judges sound as well as picture, and has just pressed play.
    video.muted = false;
    this.#pending = true;
    video.play().then(
      () => {
        if (attempt === this.#attempt) this.#pending = false;
      },
      (error: DOMException) => {
        if (attempt !== this.#attempt || this.#video !== video) return;
        this.#pending = false;
        // pause() and load() interrupt play(); their own events report the state.
        if (error.name === "AbortError") return;
        this.#fail(video);
      },
    );
  };
}

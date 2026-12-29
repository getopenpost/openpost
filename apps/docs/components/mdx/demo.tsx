"use client";

import { Pause, Play } from "lucide-react";
import { useEffect, useRef, useState } from "react";

type DemoProps = {
  /** MP4 under `/docs/assets/demos/`. */
  src: string;
  /** WebVTT captions for the same demo. */
  captions?: string;
  /** Still shown before playback and instead of motion when reduced motion is on. */
  poster: string;
  /** What happens in the demo, for screen readers. */
  alt: string;
  caption?: string;
};

/**
 * A short muted product demo. It loads nothing until it scrolls into view,
 * plays while visible, and stays on its still when the reader prefers reduced
 * motion. The reader can always pause or play it.
 */
export function Demo({ src, captions, poster, alt, caption }: DemoProps) {
  const video = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  // `null` until the reader pauses or plays; their choice beats autoplay.
  const choice = useRef<"play" | "pause" | null>(null);

  useEffect(() => {
    const element = video.current;
    if (!element) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let visible = false;
    const updatePlayback = () => {
      const shouldPlay = choice.current === "play" || (!choice.current && !reduced.matches);
      if (visible && shouldPlay) void element.play().catch(() => undefined);
      else element.pause();
    };
    const motionChanged = () => {
      if (reduced.matches && choice.current === "play") choice.current = null;
      updatePlayback();
    };
    const observer = new IntersectionObserver(
      ([entry]) => {
        visible = Boolean(entry?.isIntersecting);
        updatePlayback();
      },
      { threshold: 0.4 },
    );
    observer.observe(element);
    reduced.addEventListener("change", motionChanged);
    return () => {
      observer.disconnect();
      reduced.removeEventListener("change", motionChanged);
    };
  }, []);

  function toggle() {
    const element = video.current;
    if (!element) return;
    if (element.paused) {
      choice.current = "play";
      void element.play().catch(() => undefined);
    } else {
      choice.current = "pause";
      element.pause();
    }
  }

  return (
    <figure className="op-demo">
      <div className="op-demo-frame">
        <video
          ref={video}
          muted
          loop
          playsInline
          preload="none"
          poster={poster}
          aria-label={alt}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
        >
          <source src={src} type="video/mp4" />
          {captions && <track kind="captions" src={captions} srcLang="en" label="English" />}
        </video>
        <button
          type="button"
          className="op-demo-toggle"
          onClick={toggle}
          aria-label={playing ? "Pause demo" : "Play demo"}
        >
          {playing ? <Pause size={16} aria-hidden="true" /> : <Play size={16} aria-hidden="true" />}
        </button>
      </div>
      {caption && <figcaption>{caption}</figcaption>}
    </figure>
  );
}

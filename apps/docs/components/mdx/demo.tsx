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
  const [choice, setChoice] = useState<"play" | "pause" | null>(null);

  useEffect(() => {
    const element = video.current;
    if (!element || choice) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (reduced.matches) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) void element.play().catch(() => undefined);
        else element.pause();
      },
      { threshold: 0.4 },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [choice]);

  function toggle() {
    const element = video.current;
    if (!element) return;
    if (element.paused) {
      setChoice("play");
      void element.play().catch(() => undefined);
    } else {
      setChoice("pause");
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

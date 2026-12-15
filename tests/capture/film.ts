import type { CDPSession, Locator, Page } from "@playwright/test";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

// Announcement films: frame-stepped recordings of the real app with a drawn
// cursor, a camera and a narrated voice. The page clock, CSS transitions and
// Web Animations advance exactly one frame between screenshots, so the result
// is smooth at any machine speed. See docs/development/demo-films.md.

const run = promisify(execFile);
export const filmsDirectory = resolve("tmp/films");
const voiceCache = join(filmsDirectory, "voice-cache");
const modelDirectory = join(filmsDirectory, "models");
const kokoroModels = {
  "kokoro-v1.0.onnx":
    "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx",
  "voices-v1.0.bin":
    "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin",
};

export type FilmOptions = {
  name: string;
  /** Frames per second of the delivered video. */
  fps?: number;
  /** Delivered size. The page viewport is this size divided by `pixelRatio`. */
  width?: number;
  height?: number;
  pixelRatio?: number;
  /** `kokoro:<voice>` (local, default `kokoro:af_heart`) or `elevenlabs:<voice id>`. */
  voice?: string;
  /** Silence after each line before the next scene may start, in milliseconds. */
  breath?: number;
};

type Point = { x: number; y: number };
type Target = Locator | Point;
type Cue = { text: string; file: string; start: number; duration: number };
type Camera = { x: number; y: number; zoom: number };

const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const easeOut = (t: number) => 1 - (1 - t) ** 3;

/** The page size and device pixel ratio that render a film's delivered size. */
export function filmViewport(options: FilmOptions) {
  const pixelRatio = options.pixelRatio ?? 1.5;
  return {
    viewport: {
      width: Math.round((options.width ?? 1920) / pixelRatio),
      height: Math.round((options.height ?? 1080) / pixelRatio),
    },
    deviceScaleFactor: pixelRatio,
  };
}

export class Film {
  readonly fps: number;
  readonly frameMs: number;
  readonly width: number;
  readonly height: number;
  readonly viewport: { width: number; height: number };
  readonly directory: string;
  private readonly pixelRatio: number;
  private readonly voice: string;
  /** File name for the MP4 and SRT; a voice override gets its own, so takes can be compared. */
  private readonly output: string;
  private readonly breath: number;
  private cdp?: CDPSession;
  private frames = 0;
  private cursor: Point;
  private pointer: Point;
  private pressed = 0;
  private ripples: { x: number; y: number; frame: number }[] = [];
  private camera: Camera;
  private zoomTween?: { from: number; to: number; start: number; frames: number };
  /** What the camera keeps in view; the cursor unless a zoom named a target. */
  private focus?: Point;
  private cues: Cue[] = [];

  constructor(
    readonly page: Page,
    readonly options: FilmOptions,
  ) {
    this.fps = options.fps ?? 60;
    this.frameMs = 1000 / this.fps;
    this.width = options.width ?? 1920;
    this.height = options.height ?? 1080;
    ({ viewport: this.viewport, deviceScaleFactor: this.pixelRatio } = filmViewport(options));
    const voiceOverride = process.env.OPENPOST_FILM_VOICE;
    this.voice = voiceOverride ?? options.voice ?? "kokoro:af_heart";
    this.output = voiceOverride
      ? `${options.name}-${voiceOverride.replace(/^[a-z]+:/, "").replace(/[^\w-]/g, "_")}`
      : options.name;
    this.breath = options.breath ?? 350;
    this.directory = join(filmsDirectory, options.name);
    this.cursor = { x: this.viewport.width * 0.62, y: this.viewport.height * 0.58 };
    this.pointer = { ...this.cursor };
    this.camera = { x: this.viewport.width / 2, y: this.viewport.height / 2, zoom: 1 };
  }

  get seconds() {
    return this.frames / this.fps;
  }

  /** Freezes the page clock and its animations. Call once the first screen is ready. */
  async start() {
    await rm(join(this.directory, "frames"), { recursive: true, force: true });
    await mkdir(join(this.directory, "frames"), { recursive: true });
    await this.page.clock.install();
    await this.page.clock.pauseAt(Date.now() + 1000);
    await this.page.evaluate(installStage);
    this.cdp = await this.page.context().newCDPSession(this.page);
    await this.page.mouse.move(this.cursor.x, this.cursor.y);
  }

  /** Advances one frame and captures it. */
  async tick() {
    await this.page.clock.runFor(this.frameMs);
    this.followCamera();
    const rippleFrames = Math.round(0.45 * this.fps);
    this.ripples = this.ripples.filter((ripple) => this.frames - ripple.frame < rippleFrames);
    await this.page.evaluate(
      ([frameMs, cursor, pressed, ripples]) =>
        window.__film.step(frameMs, cursor, pressed, ripples),
      [
        this.frameMs,
        this.cursor,
        this.pressed,
        this.ripples.map((ripple) => ({
          x: ripple.x,
          y: ripple.y,
          progress: (this.frames - ripple.frame) / rippleFrames,
        })),
      ] as const,
    );
    if (this.pointer.x !== this.cursor.x || this.pointer.y !== this.cursor.y) {
      this.pointer = { ...this.cursor };
      await this.page.mouse.move(this.cursor.x, this.cursor.y);
    }
    const { x, y, zoom } = this.camera;
    // Chrome renders the clip at `scale` device pixels per CSS pixel, so zoomed text stays
    // sharp. It rounds fractional clips down by a pixel or two, so ask for two extra pixels;
    // the encoder crops every frame to the exact size from its top-left corner.
    const scale = zoom * this.pixelRatio;
    const { data } = await this.cdp!.send("Page.captureScreenshot", {
      format: "jpeg",
      quality: 94,
      optimizeForSpeed: true,
      clip: {
        x: x - this.width / scale / 2,
        y: y - this.height / scale / 2,
        width: (this.width + 2) / scale,
        height: (this.height + 2) / scale,
        scale,
      },
    });
    const file = join(this.directory, "frames", `${String(this.frames).padStart(5, "0")}.jpg`);
    await writeFile(file, Buffer.from(data, "base64"));
    this.frames += 1;
  }

  /** Eases the zoom level and pans smoothly to keep the focus inside the middle of the frame. */
  private followCamera() {
    let { x, y, zoom } = this.camera;
    if (this.zoomTween) {
      const { from, to, start, frames } = this.zoomTween;
      const t = Math.min(1, (this.frames - start) / frames);
      zoom = from + (to - from) * easeInOut(t);
      if (t >= 1) this.zoomTween = undefined;
    }
    const width = this.viewport.width / zoom;
    const height = this.viewport.height / zoom;
    // A named target is centred; the cursor only pans the camera when it nears an edge.
    const focus = this.focus ?? this.cursor;
    const margin = this.focus
      ? { x: width / 2, y: height / 2 }
      : { x: width * 0.28, y: height * 0.28 };
    const keep = (center: number, point: number, half: number, edge: number, size: number) => {
      const inner = Math.min(Math.max(center, point - (half - edge)), point + (half - edge));
      return Math.min(Math.max(inner, half), size - half);
    };
    const targetX = keep(x, focus.x, width / 2, margin.x, this.viewport.width);
    const targetY = keep(y, focus.y, height / 2, margin.y, this.viewport.height);
    const follow = 1 - Math.exp(-this.frameMs / 260);
    x += (targetX - x) * follow;
    y += (targetY - y) * follow;
    // Never show past the page edges, even while the zoom level changes.
    x = Math.min(Math.max(x, width / 2), this.viewport.width - width / 2);
    y = Math.min(Math.max(y, height / 2), this.viewport.height - height / 2);
    this.camera = { x, y, zoom };
  }

  async wait(ms: number) {
    for (let i = Math.round(ms / this.frameMs); i > 0; i -= 1) await this.tick();
  }

  /** Steps frames until the condition holds, so app timers and transitions keep running. */
  async until(condition: () => Promise<boolean>, timeout = 10_000) {
    const deadline = Date.now() + timeout;
    while (!(await condition())) {
      if (Date.now() > deadline) throw new Error(`Film "${this.options.name}" waited too long.`);
      await this.tick();
    }
  }

  async point(target: Target, anchor: Point = { x: 0.5, y: 0.5 }): Promise<Point> {
    if (!("boundingBox" in target)) return target;
    await target.scrollIntoViewIfNeeded();
    const box = await target.boundingBox();
    if (!box) throw new Error(`Film "${this.options.name}" cannot see ${target}.`);
    return { x: box.x + box.width * anchor.x, y: box.y + box.height * anchor.y };
  }

  /** Glides the cursor along a slight arc, slower over longer distances. */
  async move(target: Target, options: { ms?: number; anchor?: Point; straight?: boolean } = {}) {
    const to = await this.point(target, options.anchor);
    this.focus = undefined;
    const from = { ...this.cursor };
    const distance = Math.hypot(to.x - from.x, to.y - from.y);
    if (distance < 1) return;
    const ms = options.ms ?? Math.min(1000, Math.max(420, 280 + distance * 0.55));
    const bend = options.straight ? 0 : Math.min(60, distance * 0.12);
    const control = {
      x: (from.x + to.x) / 2 - ((to.y - from.y) / distance) * bend,
      y: (from.y + to.y) / 2 + ((to.x - from.x) / distance) * bend,
    };
    const frames = Math.max(1, Math.round(ms / this.frameMs));
    for (let i = 1; i <= frames; i += 1) {
      const t = easeInOut(i / frames);
      this.cursor = {
        x: (1 - t) ** 2 * from.x + 2 * (1 - t) * t * control.x + t * t * to.x,
        y: (1 - t) ** 2 * from.y + 2 * (1 - t) * t * control.y + t * t * to.y,
      };
      await this.tick();
    }
  }

  async click(target: Target, options: { ms?: number; anchor?: Point; settle?: number } = {}) {
    await this.move(target, options);
    await this.wait(90);
    const pressFrames = Math.max(1, Math.round(80 / this.frameMs));
    for (let i = 1; i <= pressFrames; i += 1) {
      this.pressed = easeOut(i / pressFrames);
      await this.tick();
    }
    await this.page.mouse.down();
    await this.page.mouse.up();
    this.ripples.push({ ...this.cursor, frame: this.frames });
    for (let i = pressFrames - 1; i >= 0; i -= 1) {
      this.pressed = easeOut(i / pressFrames);
      await this.tick();
    }
    await this.wait(options.settle ?? 120);
  }

  /** Presses on `from`, glides to `to` while holding, and releases, as dragging a slider does. */
  async drag(from: Target, to: Target, options: { ms?: number; settle?: number } = {}) {
    await this.move(from);
    await this.wait(90);
    const pressFrames = Math.max(1, Math.round(80 / this.frameMs));
    for (let i = 1; i <= pressFrames; i += 1) {
      this.pressed = easeOut(i / pressFrames);
      await this.tick();
    }
    await this.page.mouse.down();
    await this.move(to, { ms: options.ms ?? 1400, straight: true });
    await this.page.mouse.up();
    for (let i = pressFrames - 1; i >= 0; i -= 1) {
      this.pressed = easeOut(i / pressFrames);
      await this.tick();
    }
    await this.wait(options.settle ?? 120);
  }

  /** Types into the focused element at a steady, human pace. */
  async type(text: string, options: { cps?: number; replace?: boolean } = {}) {
    if (options.replace) {
      await this.page.keyboard.press("ControlOrMeta+A");
      await this.tick();
    }
    const framesPerKey = Math.max(1, Math.round(this.fps / (options.cps ?? 16)));
    for (const character of text) {
      await this.page.keyboard.type(character);
      for (let i = 0; i < framesPerKey; i += 1) await this.tick();
    }
  }

  /**
   * Eases to a zoom level; 1 shows the whole page. The camera then follows the
   * cursor, or keeps `target` in view until the cursor next moves.
   */
  async zoom(zoom: number, options: { target?: Target; ms?: number; wait?: boolean } = {}) {
    if (options.target) this.focus = await this.point(options.target);
    const ms = options.ms ?? 900;
    this.zoomTween = {
      from: this.camera.zoom,
      to: zoom,
      start: this.frames,
      frames: Math.max(1, Math.round(ms / this.frameMs)),
    };
    if (options.wait) await this.wait(ms);
  }

  /** Eases the target's scroll container until the target sits `offset` pixels below its top. */
  async scroll(target: Locator, options: { ms?: number; offset?: number } = {}) {
    const { from, to } = await target.evaluate((element, offset) => {
      let node = element.parentElement;
      while (
        node &&
        !(
          node.scrollHeight > node.clientHeight &&
          /(auto|scroll)/.test(getComputedStyle(node).overflowY)
        )
      )
        node = node.parentElement;
      const scroller = node ?? document.scrollingElement!;
      const top = node ? scroller.getBoundingClientRect().top : 0;
      const from = scroller.scrollTop;
      const limit = scroller.scrollHeight - scroller.clientHeight;
      window.__filmScroller = scroller;
      return {
        from,
        to: Math.max(0, Math.min(limit, from + element.getBoundingClientRect().top - top - offset)),
      };
    }, options.offset ?? 24);
    const frames = Math.max(1, Math.round((options.ms ?? 1400) / this.frameMs));
    for (let frame = 1; frame <= frames; frame += 1) {
      const y = from + (to - from) * easeInOut(frame / frames);
      await this.page.evaluate((top) => {
        window.__filmScroller!.scrollTop = top;
      }, y);
      await this.tick();
    }
  }

  /** Types into the focused element at once, as a paste does. */
  async paste(text: string) {
    await this.page.keyboard.press("ControlOrMeta+A");
    await this.page.keyboard.insertText(text);
    await this.tick();
  }

  /** Starts a narrated line now. It plays while the next actions run. */
  async say(text: string) {
    const { file, duration } = await synthesize(text, this.voice);
    this.cues.push({ text, file, start: this.seconds + 0.08, duration });
  }

  /** Holds the picture until the current line and a short breath finish. */
  async finishLine() {
    const cue = this.cues.at(-1);
    if (!cue) return;
    const end = cue.start + cue.duration + this.breath / 1000;
    while (this.seconds < end) await this.tick();
  }

  /** Encodes the frames with the narration into an MP4, plus SRT captions. */
  async render(options: { hold?: number } = {}) {
    await this.finishLine();
    await this.wait(options.hold ?? 600);
    const output = join(this.directory, `${this.output}.mp4`);
    const delays = this.cues.map((cue, index) => {
      const ms = Math.round(cue.start * 1000);
      return `[${index + 1}:a]aresample=48000,adelay=${ms}|${ms}[a${index}]`;
    });
    const mix = `${this.cues.map((_, index) => `[a${index}]`).join("")}amix=inputs=${this.cues.length}:normalize=0,apad,loudnorm=I=-16:TP=-1.5:LRA=11[voice]`;
    await run(
      "ffmpeg",
      [
        "-y",
        "-loglevel",
        "error",
        "-framerate",
        String(this.fps),
        "-i",
        join(this.directory, "frames", "%05d.jpg"),
        ...this.cues.flatMap((cue) => ["-i", cue.file]),
        "-vf",
        `crop=${this.width}:${this.height}:0:0`,
        "-noautoscale",
        ...(this.cues.length
          ? ["-filter_complex", [...delays, mix].join(";"), "-map", "0:v", "-map", "[voice]"]
          : []),
        "-t",
        this.seconds.toFixed(3),
        "-c:v",
        "libx264",
        "-preset",
        "slow",
        "-crf",
        "16",
        "-pix_fmt",
        "yuv420p",
        "-profile:v",
        "high",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-ar",
        "48000",
        "-movflags",
        "+faststart",
        output,
      ],
      { maxBuffer: 16 * 1024 * 1024 },
    );
    await writeFile(join(this.directory, `${this.output}.srt`), subtitles(this.cues));
    const stills = await readdir(join(this.directory, "frames"));
    console.log(
      `${this.options.name}: ${this.seconds.toFixed(1)}s, ${stills.length} frames, ${this.cues.length} lines -> ${output}`,
    );
    return output;
  }
}

function subtitles(cues: Cue[]) {
  const stamp = (seconds: number) => {
    const ms = Math.round(seconds * 1000);
    const pad = (value: number, size = 2) => String(value).padStart(size, "0");
    return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
  };
  return cues
    .map(
      (cue, index) =>
        `${index + 1}\n${stamp(cue.start)} --> ${stamp(cue.start + cue.duration)}\n${cue.text}\n`,
    )
    .join("\n");
}

async function synthesize(text: string, voice: string) {
  await mkdir(voiceCache, { recursive: true });
  const key = createHash("sha256").update(`${voice}\n${text}`).digest("hex").slice(0, 16);
  const file = join(voiceCache, `${key}.wav`);
  if (!existsSync(file)) {
    const [engine, name] = voice.split(":");
    if (engine === "kokoro") await kokoro(text, name, file);
    else if (engine === "elevenlabs") await elevenlabs(text, name, file);
    else throw new Error(`Unknown film voice ${voice}. Use kokoro:<voice> or elevenlabs:<id>.`);
  }
  const { stdout } = await run("ffprobe", [
    "-v",
    "error",
    "-show_entries",
    "format=duration",
    "-of",
    "csv=p=0",
    file,
  ]);
  return { file, duration: Number(stdout.trim()) };
}

async function kokoro(text: string, voice: string, file: string) {
  await mkdir(modelDirectory, { recursive: true });
  for (const [model, url] of Object.entries(kokoroModels)) {
    const path = join(modelDirectory, model);
    if (!existsSync(path)) await run("curl", ["-fsSL", "-o", path, url], { timeout: 600_000 });
  }
  // Trims leading and trailing silence so lines start on their frame.
  const script = `
import sys, soundfile as sf
from kokoro_onnx import Kokoro
samples, rate = Kokoro(sys.argv[1], sys.argv[2]).create(sys.argv[4], voice=sys.argv[3], speed=1.0, lang="en-us")
sf.write(sys.argv[5], samples, rate)`;
  await run(
    "uv",
    [
      "run",
      "--quiet",
      "--python",
      "3.12",
      "--with",
      "kokoro-onnx==0.4.9",
      "--with",
      "soundfile",
      "python",
      "-c",
      script,
      join(modelDirectory, "kokoro-v1.0.onnx"),
      join(modelDirectory, "voices-v1.0.bin"),
      voice,
      text,
      `${file}.raw.wav`,
    ],
    { timeout: 600_000 },
  );
  await trimSilence(`${file}.raw.wav`, file);
}

async function elevenlabs(text: string, voice: string, file: string) {
  const key = process.env.ELEVENLABS_API_KEY;
  if (!key) throw new Error("Set ELEVENLABS_API_KEY to use an ElevenLabs film voice.");
  const response = await fetch(
    `https://api.elevenlabs.io/v1/text-to-speech/${voice}?output_format=mp3_44100_128`,
    {
      method: "POST",
      headers: { "xi-api-key": key, "content-type": "application/json" },
      body: JSON.stringify({ text, model_id: process.env.ELEVENLABS_MODEL ?? "eleven_v3" }),
    },
  );
  if (!response.ok)
    throw new Error(`ElevenLabs returned ${response.status}: ${await response.text()}`);
  await writeFile(`${file}.raw.mp3`, Buffer.from(await response.arrayBuffer()));
  await trimSilence(`${file}.raw.mp3`, file);
}

async function trimSilence(input: string, output: string) {
  const trim = "silenceremove=start_periods=1:start_threshold=-50dB:start_silence=0.02";
  await run("ffmpeg", [
    "-y",
    "-loglevel",
    "error",
    "-i",
    input,
    "-af",
    `${trim},areverse,${trim},areverse`,
    "-ar",
    "48000",
    output,
  ]);
  await rm(input, { force: true });
}

declare global {
  interface Window {
    __filmScroller?: Element;
    __film: {
      step: (
        frameMs: number,
        cursor: Point,
        pressed: number,
        ripples: (Point & { progress: number })[],
      ) => void;
    };
  }
}

/** Runs in the page: draws the cursor and steps every animation by hand. */
function installStage() {
  const style = document.createElement("style");
  style.textContent = `
    #film-cursor, .film-ripple { position: fixed; left: 0; top: 0; pointer-events: none; z-index: 2147483647; }
    #film-cursor { width: 26px; height: 26px; transform-origin: 3px 2px; filter: drop-shadow(0 2px 3px rgb(0 0 0 / 0.35)); }
    .film-ripple { width: 44px; height: 44px; margin: -22px 0 0 -22px; border-radius: 50%; border: 2px solid rgb(255 255 255 / 0.9); box-shadow: 0 0 0 1px rgb(0 0 0 / 0.25); }
`;
  const layer = document.createElement("div");
  layer.innerHTML = `<svg id="film-cursor" viewBox="0 0 26 26" aria-hidden="true"><path d="M3.5 2.5v18.2l4.6-4.4 3 7 3.3-1.4-3-6.8h6.4z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>`;
  document.documentElement.append(style, layer);
  const cursor = layer.querySelector<SVGElement>("#film-cursor")!;
  const rippleNodes: HTMLElement[] = [];
  const clocks = new WeakMap<Animation, number>();
  const documents = (root: Document): Document[] => [
    root,
    ...[...root.querySelectorAll("iframe")].flatMap((frame) => {
      try {
        return frame.contentDocument ? documents(frame.contentDocument) : [];
      } catch {
        return [];
      }
    }),
  ];
  window.__film = {
    step(frameMs, point, pressed, ripples) {
      for (const view of documents(document))
        for (const animation of view.getAnimations()) {
          if (!clocks.has(animation)) {
            if (animation.playState === "finished") continue;
            animation.pause();
            clocks.set(animation, 0);
          }
          const time = clocks.get(animation)! + frameMs;
          clocks.set(animation, time);
          const end = animation.effect?.getComputedTiming().endTime;
          if (typeof end === "number" && Number.isFinite(end) && time >= end) animation.finish();
          else animation.currentTime = time;
        }
      cursor.style.transform = `translate(${point.x - 3}px, ${point.y - 2}px) scale(${1 - pressed * 0.14})`;
      while (rippleNodes.length < ripples.length) {
        const node = document.createElement("div");
        node.className = "film-ripple";
        layer.prepend(node);
        rippleNodes.push(node);
      }
      rippleNodes.forEach((node, index) => {
        const ripple = ripples[index];
        node.style.display = ripple ? "block" : "none";
        if (!ripple) return;
        const eased = 1 - (1 - ripple.progress) ** 3;
        node.style.transform = `translate(${ripple.x}px, ${ripple.y}px) scale(${0.35 + eased * 0.9})`;
        node.style.opacity = String(0.9 * (1 - ripple.progress));
      });
    },
  };
}

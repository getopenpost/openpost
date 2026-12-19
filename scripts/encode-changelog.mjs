import { execFileSync } from "node:child_process";
import { copyFile, mkdir, stat } from "node:fs/promises";
import { resolve } from "node:path";

const [name, source, start = "0", length = "10"] = process.argv.slice(2);
if (
  !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name ?? "") ||
  !Number.isFinite(+start) ||
  +start < 0 ||
  !(+length >= 5 && +length <= 10)
) {
  throw new Error(
    "Usage: bun run encode:changelog <slug> [input-video] [start-seconds] [duration-5-to-10]",
  );
}
const raw = resolve("tmp/changelog", name);
const destination = resolve("apps/marketing/static/changelog-clips", name);
const ffmpeg = (...args) =>
  execFileSync("ffmpeg", ["-nostdin", "-loglevel", "error", "-y", ...args], {
    stdio: "inherit",
  });
await mkdir("tmp/changelog", { recursive: true });
await mkdir("apps/marketing/static/changelog-clips", { recursive: true });
const input = source || raw + ".webm";
// Strip metadata, audio and surplus tracks. Encode for sharing and progressive playback.
ffmpeg(
  "-ss",
  start,
  "-i",
  input,
  "-t",
  length,
  "-map",
  "0:v:0",
  "-map_metadata",
  "-1",
  "-an",
  "-vf",
  "fps=15,scale=w='min(iw,960)':h=-2:force_divisible_by=2:force_original_aspect_ratio=decrease:flags=lanczos,setsar=1",
  "-c:v",
  "libx264",
  "-preset",
  "slow",
  "-crf",
  "23",
  "-pix_fmt",
  "yuv420p",
  "-movflags",
  "+faststart",
  raw + ".mp4",
);
const seconds = Number(
  execFileSync(
    "ffprobe",
    ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", raw + ".mp4"],
    { encoding: "utf8" },
  ),
);
if (!(seconds >= 5 && seconds <= 10.05))
  throw new Error("Keep the action and final reading pause between 5 and 10 seconds.");
ffmpeg(
  "-ss",
  String(seconds - 0.6),
  "-i",
  raw + ".mp4",
  "-frames:v",
  "1",
  "-c:v",
  "libwebp",
  "-quality",
  "82",
  raw + ".webp",
);
const bytes = (await stat(raw + ".mp4")).size + (await stat(raw + ".webp")).size;
if (bytes > 500000)
  throw new Error(
    "Clip and poster exceed 500 kB. Shorten the capture or crop to the relevant control.",
  );
for (const ext of [".mp4", ".webp"]) await copyFile(raw + ext, destination + ext);
console.log(
  `${seconds.toFixed(1)} s, ${Math.ceil(bytes / 1000)} kB with poster. Review ${destination}.mp4\n[Watch the demo](https://openpo.st/changelog-clips/${name}.mp4)`,
);

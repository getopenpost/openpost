import type { MediaListItem } from "@openpost/query-catalog";

import { formatBytes } from "@/lib/format";

export type MediaKind = "" | "image" | "video" | "audio";

const FORMAT_NAMES: Readonly<Record<string, string>> = {
  jpeg: "JPEG",
  quicktime: "MOV",
  mpeg: "MPEG",
  "svg+xml": "SVG",
  webp: "WebP",
  webm: "WebM",
  "x-wav": "WAV",
  "x-m4a": "M4A",
};

export function mediaKind(mime: string): MediaKind {
  const kind = mime.split("/")[0];
  return kind === "image" || kind === "video" || kind === "audio" ? kind : "";
}

/** "image/png" reads "PNG image". Vendor and parameter noise is left out. */
export function mediaTypeLabel(mime: string): string {
  const format = mime.split(";")[0].split("/")[1] ?? "";
  const name = FORMAT_NAMES[format] ?? (/^[a-z\d]{2,5}$/.test(format) ? format.toUpperCase() : "");
  const label = mediaKind(mime) || "file";
  return name ? `${name} ${label}` : label[0].toUpperCase() + label.slice(1);
}

/** "0:07", "12:30" or "1:02:03". Nothing while the server has not measured it. */
export function playLength(milliseconds: number | undefined): string {
  if (!milliseconds || !Number.isFinite(milliseconds) || milliseconds < 0) return "";
  const total = Math.max(1, Math.round(milliseconds / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, "0");
  return hours
    ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`
    : `${minutes}:${seconds}`;
}

export function mediaDetail(item: MediaListItem): string {
  return [
    mediaTypeLabel(item.mime_type),
    item.width && item.height ? `${item.width} × ${item.height}` : "",
    playLength(item.duration_ms),
    formatBytes(item.size),
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Equal square tiles from edge to edge: three on a phone, more on anything wider. */
export function gridLayout(width: number, gap: number) {
  const columns = Math.max(3, Math.floor(width / 150));
  return { columns, tile: (width - gap * (columns - 1)) / columns };
}

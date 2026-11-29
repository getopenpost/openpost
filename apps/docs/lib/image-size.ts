import { readFileSync } from "node:fs";
import path from "node:path";
import { docsBasePath } from "@openpost/social-images";

export type ImageSize = { width: number; height: number };

/** Reads intrinsic dimensions from a WebP or PNG header so figures reserve their space. */
export function parseImageSize(bytes: Uint8Array): ImageSize | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ascii = (start: number, length: number) =>
    String.fromCharCode(...bytes.subarray(start, start + length));
  if (bytes.length >= 24 && ascii(1, 3) === "PNG") {
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (bytes.length < 30 || ascii(0, 4) !== "RIFF" || ascii(8, 4) !== "WEBP") return undefined;
  const chunk = ascii(12, 4);
  if (chunk === "VP8X") {
    const width = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16));
    const height = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16));
    return { width, height };
  }
  if (chunk === "VP8 ") {
    return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
  }
  if (chunk === "VP8L") {
    const bits = view.getUint32(21, true);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  return undefined;
}

/** Size of a file served from `public/`, addressed by its mounted `/docs/...` URL. */
export function publicImageSize(src: string): ImageSize | undefined {
  const local = src.startsWith(`${docsBasePath}/`) ? src.slice(docsBasePath.length) : src;
  if (!local.startsWith("/") || local.includes("..")) return undefined;
  try {
    return parseImageSize(readFileSync(path.join(process.cwd(), "public", local)));
  } catch {
    return undefined;
  }
}

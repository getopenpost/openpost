import { BUNDLED_THEME_FONTS, BUNDLED_THEME_FONT_IDS } from "./bundled-fonts.js";
import {
  THEME_ASSET_MIME_TYPES,
  THEME_ASSET_SLOTS,
  THEME_ICON_PACK_IDS,
  THEME_SCHEMES,
  THEME_TYPOGRAPHY_ROLE_KEYS,
  type ThemeAsset,
  type ThemeFontFace,
  type ThemeManifest,
  type ThemeSchemeManifest,
} from "./contracts.js";
import { isCompleteThemeSchemeManifest } from "./validation.js";

/**
 * A theme that travels between ui.openpo.st and an OpenPost workspace, as a file or inside a link.
 * Both sides treat what they read as untrusted: it is bounded, checked against the theme
 * contract and copied field by field.
 */

const FORMAT = "openpost-theme";
const VERSION = 1;
const MAX_FILE_BYTES = 12 * 1024 * 1024;
const MAX_THEME_BYTES = 256 * 1024;
const MAX_CODE_LENGTH = 64 * 1024;
export const THEME_FONT_MAX_BYTES = 2 * 1024 * 1024;
const MAX_FONTS = 16;

export interface ThemeFileFont {
  /** The `id` of the font in the theme's own list. */
  id: string;
  /** The WOFF2 file as base64. */
  data: string;
}

export interface ThemeFile {
  theme: ThemeManifest;
  /** Files for the theme's own fonts. A font without one is only known to the workspace it came from. */
  fonts: ThemeFileFont[];
}

export type ThemeFileProblem = "not-a-theme" | "newer-version" | "too-large" | "incomplete";

export class ThemeFileError extends Error {
  constructor(
    readonly problem: ThemeFileProblem,
    message: string,
  ) {
    super(message);
    this.name = "ThemeFileError";
  }
}

const identifier = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const revisionName = /^[a-zA-Z0-9][a-zA-Z0-9 _.-]{0,127}$/;
const familyName = /^[a-zA-Z0-9 _.,:'-]{1,120}$/;
const base64 = /^[A-Za-z0-9+/]+={0,2}$/;
// "wOF2", the first four bytes of every WOFF2 file. The sixth character also holds part of the fifth byte.
const woff2 = /^d09GM[g-v]/;
const bundledWeights = new Map(
  BUNDLED_THEME_FONT_IDS.map((id) => {
    const font = BUNDLED_THEME_FONTS[id];
    return [font.family as string, font.weights as readonly number[]];
  }),
);

function incomplete(what: string): ThemeFileError {
  return new ThemeFileError("incomplete", `This theme has an invalid ${what}.`);
}

function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new ThemeFileError("not-a-theme", "This is not an OpenPost theme.");
  return value as Record<string, unknown>;
}

function oneOf<Option extends string>(value: unknown, options: readonly Option[], what: string) {
  const found = options.find((option) => option === value);
  if (found === undefined) throw incomplete(what);
  return found;
}

function matching(value: unknown, pattern: RegExp, what: string): string {
  if (typeof value !== "string" || !pattern.test(value)) throw incomplete(what);
  return value;
}

function readFont(value: unknown): ThemeFontFace {
  const font = record(value);
  const id = matching(font.id, identifier, "font");
  const weight = font.weight;
  if (typeof weight !== "number" || weight % 100 !== 0 || weight < 100 || weight > 900)
    throw incomplete("font");
  return {
    id,
    family: matching(font.family, familyName, "font"),
    sourceUrl: `asset:${id}`,
    format: "woff2",
    weight,
    style: oneOf(font.style, ["normal", "italic"], "font"),
    display: oneOf(font.display, ["swap", "fallback", "optional"], "font"),
  };
}

function readAsset(value: unknown): ThemeAsset {
  const asset = record(value);
  const id = matching(asset.id, identifier, "picture");
  const alt = asset.alt;
  if (alt !== undefined && (typeof alt !== "string" || [...alt].length > 240))
    throw incomplete("picture");
  return {
    id,
    slot: oneOf(asset.slot, THEME_ASSET_SLOTS, "picture"),
    sourceUrl: `asset:${id}`,
    mimeType: oneOf(asset.mimeType, THEME_ASSET_MIME_TYPES, "picture"),
    ...(alt === undefined ? {} : { alt }),
  };
}

function hasFace(fonts: readonly ThemeFontFace[], scheme: ThemeSchemeManifest): boolean {
  return THEME_TYPOGRAPHY_ROLE_KEYS.every((role) => {
    const { family, weight } = scheme.typography[role];
    const bundled = bundledWeights.get(family);
    if (bundled) return bundled.includes(weight);
    return fonts.some(
      (font) => font.family === family && font.weight === weight && font.style === "normal",
    );
  });
}

/** Checks an unknown value against the theme contract and returns a clean copy of it. */
export function readThemeManifest(value: unknown): ThemeManifest {
  const input = record(value);
  if (input.schemaVersion !== 1) {
    throw typeof input.schemaVersion === "number"
      ? new ThemeFileError("newer-version", "This theme was made for a newer OpenPost.")
      : new ThemeFileError("not-a-theme", "This is not an OpenPost theme.");
  }
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name || [...name].length > 80) throw incomplete("name");
  const description = typeof input.description === "string" ? input.description : "";
  if ([...description].length > 240) throw incomplete("description");
  if (!Array.isArray(input.fonts) || input.fonts.length > MAX_FONTS) throw incomplete("font list");
  if (!Array.isArray(input.assets) || input.assets.length > THEME_ASSET_SLOTS.length)
    throw incomplete("picture list");
  const fonts = input.fonts.map(readFont);
  const assets = input.assets.map(readAsset);
  if (new Set([...fonts, ...assets].map(({ id }) => id)).size !== fonts.length + assets.length)
    throw incomplete("font or picture list");
  if (new Set(assets.map(({ slot }) => slot)).size !== assets.length)
    throw incomplete("picture list");

  const given = record(input.schemes);
  const schemes: ThemeManifest["schemes"] = {};
  for (const appearance of THEME_SCHEMES) {
    const scheme = given[appearance];
    if (scheme === undefined) continue;
    if (!isCompleteThemeSchemeManifest(scheme, appearance) || !hasFace(fonts, scheme))
      throw incomplete(`${appearance} mode`);
    schemes[appearance] = structuredClone(scheme);
  }
  const supportedSchemes = THEME_SCHEMES.filter((appearance) => schemes[appearance]);
  if (supportedSchemes.length === 0) throw incomplete("set of modes");

  return {
    schemaVersion: 1,
    id: matching(input.id, identifier, "id"),
    revision: matching(input.revision, revisionName, "revision"),
    name,
    description,
    iconPack: oneOf(input.iconPack, THEME_ICON_PACK_IDS, "icon set"),
    supportedSchemes,
    schemes,
    fonts,
    assets,
  };
}

/**
 * The theme with only the fonts `has` accepts. Text that used another one is set in the default
 * font, because a theme that names a font it does not have is refused as a whole.
 */
export function withThemeFonts(
  theme: ThemeManifest,
  has: (font: ThemeFontFace) => boolean,
): ThemeManifest {
  const fonts = theme.fonts.filter(has);
  if (fonts.length === theme.fonts.length) return theme;
  const schemes = structuredClone(theme.schemes);
  for (const scheme of Object.values(schemes))
    for (const role of THEME_TYPOGRAPHY_ROLE_KEYS) {
      const text = scheme.typography[role];
      if (bundledWeights.has(text.family)) continue;
      const kept = fonts.some(
        (font) =>
          font.family === text.family && font.weight === text.weight && font.style === "normal",
      );
      if (kept) continue;
      const { family, fallbacks } = BUNDLED_THEME_FONTS.geist;
      scheme.typography[role] = { ...text, family, fallbacks: [...fallbacks] };
    }
  return { ...theme, fonts, schemes };
}

function readFontFiles(value: unknown, theme: ThemeManifest): ThemeFileFont[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_FONTS) throw incomplete("font file");
  return value.map((entry) => {
    const { id, data } = record(entry);
    if (typeof data !== "string" || !base64.test(data)) throw incomplete("font file");
    if (data.length > (THEME_FONT_MAX_BYTES * 4) / 3 + 4)
      throw new ThemeFileError("too-large", "A font in this theme is larger than 2 MB.");
    const font = theme.fonts.find((candidate) => candidate.id === id);
    if (!font || !woff2.test(data)) throw incomplete("font file");
    return { id: font.id, data };
  });
}

function readParsed(value: unknown): ThemeFile {
  const input = record(value);
  // A bare manifest is what OpenPost itself exported before theme files existed.
  if (input.format === undefined && input.schemaVersion !== undefined)
    return { theme: readThemeManifest(input), fonts: [] };
  if (input.format !== FORMAT)
    throw new ThemeFileError("not-a-theme", "This is not an OpenPost theme.");
  if (input.version !== VERSION)
    throw new ThemeFileError("newer-version", "This theme was made for a newer OpenPost.");
  const theme = readThemeManifest(input.theme);
  return { theme, fonts: readFontFiles(input.fonts, theme) };
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new ThemeFileError("not-a-theme", "This is not an OpenPost theme.");
  }
}

export function writeThemeFile({ theme, fonts }: ThemeFile): string {
  const used = fonts.filter(({ id }) => theme.fonts.some((font) => font.id === id));
  return `${JSON.stringify(
    { format: FORMAT, version: VERSION, theme, ...(used.length ? { fonts: used } : {}) },
    null,
    2,
  )}\n`;
}

export function readThemeFile(text: string): ThemeFile {
  if (text.length > MAX_FILE_BYTES)
    throw new ThemeFileError("too-large", "This theme file is larger than 12 MB.");
  return readParsed(parse(text));
}

/** The theme as text for the part of a link after `#`, which browsers never send to a server. */
export async function writeThemeCode(theme: ThemeManifest): Promise<string> {
  const packed = new Blob([JSON.stringify({ format: FORMAT, version: VERSION, theme })])
    .stream()
    .pipeThrough(new CompressionStream("deflate-raw"));
  const bytes = new Uint8Array(await new Response(packed).arrayBuffer());
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export async function readThemeCode(code: string): Promise<ThemeFile> {
  if (code.length > MAX_CODE_LENGTH || !/^[A-Za-z0-9_-]+$/.test(code))
    throw new ThemeFileError("not-a-theme", "This link has no OpenPost theme in it.");
  let text: string;
  try {
    const binary = atob(code.replaceAll("-", "+").replaceAll("_", "/"));
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    text = await unpack(new Blob([bytes]));
  } catch (error) {
    if (error instanceof ThemeFileError) throw error;
    throw new ThemeFileError("not-a-theme", "This link has no OpenPost theme in it.");
  }
  return readParsed(parse(text));
}

// Stops at the limit instead of after it, so a small link cannot unpack into a huge document.
async function unpack(packed: Blob): Promise<string> {
  const reader = packed.stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > MAX_THEME_BYTES) {
      void reader.cancel();
      throw new ThemeFileError("too-large", "This theme is too large for a link.");
    }
    text += decoder.decode(value, { stream: true });
  }
}

/** A theme however someone has it: a link, the code out of one, or the text of a file. */
export async function readThemeText(text: string): Promise<ThemeFile> {
  const trimmed = text.trim();
  if (trimmed.startsWith("{")) return readThemeFile(trimmed);
  const code = /[#&?]theme=([A-Za-z0-9_-]+)/.exec(trimmed)?.[1] ?? trimmed;
  return readThemeCode(code);
}

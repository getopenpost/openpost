export interface RGBColor {
  r: number;
  g: number;
  b: number;
}

export interface HSLColor {
  h: number;
  s: number;
  l: number;
}

export interface HSVColor {
  h: number;
  s: number;
  v: number;
}

/**
 * Reads a typed or pasted color: `#rrggbb`, `#rgb`, opaque `#rrggbbff`, the same
 * without `#`, or `rgb(r, g, b)`. Returns lowercase `#rrggbb`, or null when the
 * value is not a color.
 */
export function parseHexColor(value: string): string | null {
  const candidate = value.trim().toLowerCase();
  const rgb =
    /^rgba?\(\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*(?:[,/]\s*(?:1|1\.0+|100%)\s*)?\)$/.exec(
      candidate,
    );
  if (rgb) {
    const channels = rgb.slice(1, 4).map(Number);
    return channels.every((channel) => channel <= 255)
      ? rgbToHex({ r: channels[0], g: channels[1], b: channels[2] })
      : null;
  }
  const hex = candidate.startsWith("#") ? candidate.slice(1) : candidate;
  if (/^[0-9a-f]{6}$/.test(hex)) return `#${hex}`;
  if (/^[0-9a-f]{8}$/.test(hex) && hex.endsWith("ff")) return `#${hex.slice(0, 6)}`;
  if (/^[0-9a-f]{3}$/.test(hex)) {
    return `#${hex
      .split("")
      .map((part) => `${part}${part}`)
      .join("")}`;
  }
  return null;
}

export function normalizeHex(value: string, fallback = "#000000"): string {
  return parseHexColor(value) ?? fallback;
}

export function hexToRGB(value: string): RGBColor {
  const hex = normalizeHex(value).slice(1);
  return {
    r: Number.parseInt(hex.slice(0, 2), 16),
    g: Number.parseInt(hex.slice(2, 4), 16),
    b: Number.parseInt(hex.slice(4, 6), 16),
  };
}

export function rgbToHex({ r, g, b }: RGBColor): string {
  return `#${[r, g, b]
    .map((value) =>
      Math.round(clamp(value, 0, 255))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

export function rgbToHSL({ r, g, b }: RGBColor): HSLColor {
  const red = clamp(r, 0, 255) / 255;
  const green = clamp(g, 0, 255) / 255;
  const blue = clamp(b, 0, 255) / 255;
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const delta = max - min;
  let hue = 0;
  if (delta > 0) {
    if (max === red) hue = ((green - blue) / delta) % 6;
    else if (max === green) hue = (blue - red) / delta + 2;
    else hue = (red - green) / delta + 4;
    hue *= 60;
    if (hue < 0) hue += 360;
  }
  const lightness = (max + min) / 2;
  const saturation = delta === 0 ? 0 : delta / (1 - Math.abs(2 * lightness - 1));
  return {
    h: hue,
    s: saturation * 100,
    l: lightness * 100,
  };
}

export function rgbToHSV(color: RGBColor): HSVColor {
  const max = Math.max(color.r, color.g, color.b);
  const min = Math.min(color.r, color.g, color.b);
  return {
    h: rgbToHSL(color).h,
    s: max === 0 ? 0 : ((max - min) / max) * 100,
    v: (max / 255) * 100,
  };
}

export function hsvToHex({ h, s, v }: HSVColor): string {
  const lightness = (v / 100) * (1 - s / 200);
  const reach = Math.min(lightness, 1 - lightness);
  return hslToHex({
    h,
    s: reach === 0 ? 0 : ((v / 100 - lightness) / reach) * 100,
    l: lightness * 100,
  });
}

function hslToRGB({ h, s, l }: HSLColor): RGBColor {
  const hue = ((h % 360) + 360) % 360;
  const saturation = clamp(s, 0, 100) / 100;
  const lightness = clamp(l, 0, 100) / 100;
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const segment = hue / 60;
  const second = chroma * (1 - Math.abs((segment % 2) - 1));
  let red = 0;
  let green = 0;
  let blue = 0;
  if (segment < 1) [red, green] = [chroma, second];
  else if (segment < 2) [red, green] = [second, chroma];
  else if (segment < 3) [green, blue] = [chroma, second];
  else if (segment < 4) [green, blue] = [second, chroma];
  else if (segment < 5) [red, blue] = [second, chroma];
  else [red, blue] = [chroma, second];
  const match = lightness - chroma / 2;
  return {
    r: Math.round((red + match) * 255),
    g: Math.round((green + match) * 255),
    b: Math.round((blue + match) * 255),
  };
}

export function hslToHex(value: HSLColor): string {
  return rgbToHex(hslToRGB(value));
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

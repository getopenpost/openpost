import { convert } from "@asamuzakjp/css-color";

export interface Oklch {
  l: number;
  c: number;
  h: number;
}

function round(value: number) {
  return Number(value.toFixed(3));
}

export function toOklch(color: string): Oklch | undefined {
  try {
    const [l, c, h] = convert.colorToOklch(color);
    if (![l, c].every(Number.isFinite)) return undefined;
    return { l, c, h: Number.isFinite(h) ? h : 0 };
  } catch {
    return undefined;
  }
}

export function colorAlpha(color: string): number {
  const alpha = convert.colorToRgb(color)[3];
  return Number.isFinite(alpha) ? alpha : 1;
}

export function oklch(lightness: number, chroma: number, hue: number, alpha = 1): string {
  const l = round(Math.min(1, Math.max(0, lightness)));
  const c = round(Math.max(0, chroma));
  const h = round(((hue % 360) + 360) % 360);
  return alpha < 1 ? `oklch(${l} ${c} ${h} / ${round(alpha)})` : `oklch(${l} ${c} ${h})`;
}

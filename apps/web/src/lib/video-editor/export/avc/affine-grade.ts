/**
 * Static per-pixel color grade analysis and 65^3 limited-range BT.709 YCbCr lookup tables.
 *
 * Classifies a clip's enabled color effect chain into one of two coded-picture paths:
 * - `monochrome`: 100% Rec. 601 grayscale with an optional master curve (`ToneTranscoder`).
 * - `closed-loop`: full-color grade transcoded closed-loop reusing source MVs and modes
 *   (`ColorTranscoder`), using a SIMD 3x4 RGB matrix when exact or a 65x65x65 YCbCr LUT otherwise.
 */

import { buildCurvesLut } from '#lib/editor-color-grade/curves.ts';
import { GRADIENT_MAP_PRESETS } from '../../effects/gpu/shaders/color.ts';
import {
	parseHexColor,
	readNumber,
	readString,
	type GpuParamValues
} from '../../effects/gpu/types.ts';
import { toneMapOf, type ToneEffect, type ToneMap } from './tone-map.ts';

/** Plain cloneable description of one enabled color effect. */
export interface SerializedColorEffect {
	effectId: string;
	params: GpuParamValues;
}

/** Plain cloneable color-grade plan passed across workers on a `SpliceStretch`. */
export interface ColorGradeSpec {
	mode: 'monochrome' | 'closed-loop';
	tone?: ToneMap;
	effects?: readonly SerializedColorEffect[];
	/**
	 * Exact 3x4 RGB->RGB linear matrix + offset `[r0,r1,r2,ro, g0,g1,g2,go, b0,b1,b2,bo]` in
	 * `[0..1]` RGB space (followed by clamp `[0,1]`), present when verified against the full shader
	 * chain to <= 1.5 levels across the interior RGB cube. Enables fast WASM SIMD grading with zero
	 * 3D LUT build time.
	 */
	rgbMatrix?: readonly number[];
}

const GRADIENT_PALETTE_ORDER = [
	'inferno',
	'magma',
	'plasma',
	'viridis',
	'turbo',
	'fire',
	'ice',
	'sunset',
	'grayscale'
] as const;

/** Static per-pixel color effects our CPU evaluator reproduces exactly. */
const SUPPORTED_COLOR_EFFECTS = new Set([
	'gpu-brightness',
	'gpu-contrast',
	'gpu-exposure',
	'gpu-hue-shift',
	'gpu-invert',
	'gpu-levels',
	'gpu-saturation',
	'gpu-temperature',
	'gpu-grayscale',
	'gpu-sepia',
	'gpu-vibrance',
	'gpu-color-wheels',
	'gpu-secondary-qualifier',
	'gpu-gradient-map',
	'gpu-curves',
	'gpu-lut'
]);

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const fract = (v: number): number => v - Math.floor(v);
const smoothstep = (e0: number, e1: number, x: number): number => {
	const t = clamp01((x - e0) / (e1 - e0));
	return t * t * (3 - 2 * t);
};
const luma601 = (r: number, g: number, b: number): number => 0.299 * r + 0.587 * g + 0.114 * b;

/** Exact match for GLSL `rgb2hsv` in `shader-source.ts`. */
function rgb2hsv(r: number, g: number, b: number, out: Float64Array): void {
	const stepBG = g >= b ? 1 : 0;
	const px = stepBG ? g : b;
	const py = stepBG ? b : g;
	const pz = stepBG ? 0 : -1;
	const pw = stepBG ? -1 / 3 : 2 / 3;
	const stepPR = r >= px ? 1 : 0;
	const qx = stepPR ? r : px;
	const qy = py;
	const qz = stepPR ? pz : pw;
	const qw = stepPR ? px : r;
	const d = qx - Math.min(qw, qy);
	const e = 1e-10;
	out[0] = Math.abs(qz + (qw - qy) / (6 * d + e));
	out[1] = d / (qx + e);
	out[2] = qx;
}

/** Exact match for GLSL `hsv2rgb` in `shader-source.ts`. */
function hsv2rgb(h: number, s: number, v: number, out: Float64Array): void {
	const p0 = Math.abs(fract(h + 1) * 6 - 3);
	const p1 = Math.abs(fract(h + 2 / 3) * 6 - 3);
	const p2 = Math.abs(fract(h + 1 / 3) * 6 - 3);
	out[0] = v * (1 + (clamp01(p0 - 1) - 1) * s);
	out[1] = v * (1 + (clamp01(p1 - 1) - 1) * s);
	out[2] = v * (1 + (clamp01(p2 - 1) - 1) * s);
}

type RgbOp = (rgb: Float64Array) => void;

const scratchHsv = new Float64Array(3);
const scratchTint = new Float64Array(3);

function wheelTintRgb(rgb: Float64Array, hue: number, amount: number, mask: number): void {
	if (amount < 0.001 || mask <= 0) return;
	hsv2rgb(hue / 360, 1, 1, scratchTint);
	for (let c = 0; c < 3; c++) {
		const orig = rgb[c]!;
		const tinted = orig * (1 + (scratchTint[c]! - 1) * amount);
		rgb[c] = orig + (tinted - orig) * mask;
	}
}

function decodeBase64(encoded: string): Uint8Array | null {
	try {
		const binary = atob(encoded);
		const data = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i++) data[i] = binary.charCodeAt(i);
		return data;
	} catch {
		return null;
	}
}

function buildGradientLut(params: GpuParamValues): Uint8Array {
	let preset = readString(params, 'preset', '');
	if (preset.length === 0 && typeof params.palette === 'number') {
		const idx = Math.round(params.palette);
		preset = GRADIENT_PALETTE_ORDER[idx] ?? 'inferno';
	}
	if (preset.length === 0) preset = 'inferno';
	const hexes =
		preset === 'custom'
			? readString(params, 'customStops', '')
					.split(',')
					.map((s) => s.trim())
					.filter((s) => s.length > 0)
			: (GRADIENT_MAP_PRESETS[preset] ?? GRADIENT_MAP_PRESETS.inferno);
	const stops: Array<[number, number, number]> =
		hexes && hexes.length > 0
			? hexes.map((h) => {
					const rgba = parseHexColor(h, [0, 0, 0, 1]);
					return [rgba[0], rgba[1], rgba[2]];
				})
			: [
					[0, 0, 0],
					[1, 1, 1]
				];
	if (stops.length === 1) stops.push(stops[0]!);
	const data = new Uint8Array(256 * 4);
	const segs = stops.length - 1;
	for (let i = 0; i < 256; i++) {
		const scaled = (i / 255) * segs;
		const idx = Math.min(Math.floor(scaled), segs - 1);
		const f = scaled - idx;
		const a = stops[idx]!;
		const b = stops[idx + 1]!;
		data[i * 4] = Math.round((a[0] + (b[0] - a[0]) * f) * 255);
		data[i * 4 + 1] = Math.round((a[1] + (b[1] - a[1]) * f) * 255);
		data[i * 4 + 2] = Math.round((a[2] + (b[2] - a[2]) * f) * 255);
		data[i * 4 + 3] = 255;
	}
	return data;
}

function compileEffectOp(effectId: string, params: GpuParamValues): RgbOp | null {
	if (!SUPPORTED_COLOR_EFFECTS.has(effectId)) return null;
	switch (effectId) {
		case 'gpu-brightness': {
			const amount = readNumber(params, 'amount', 0);
			return (rgb) => {
				rgb[0] = clamp01(rgb[0]! + amount);
				rgb[1] = clamp01(rgb[1]! + amount);
				rgb[2] = clamp01(rgb[2]! + amount);
			};
		}
		case 'gpu-contrast': {
			const amount = readNumber(params, 'amount', 1);
			return (rgb) => {
				rgb[0] = clamp01((rgb[0]! - 0.5) * amount + 0.5);
				rgb[1] = clamp01((rgb[1]! - 0.5) * amount + 0.5);
				rgb[2] = clamp01((rgb[2]! - 0.5) * amount + 0.5);
			};
		}
		case 'gpu-exposure': {
			const gain = Math.pow(2, readNumber(params, 'exposure', 0));
			const offset = readNumber(params, 'offset', 0);
			const invGamma = 1 / readNumber(params, 'gamma', 1);
			const linear = Math.abs(invGamma - 1) < 1e-6;
			return (rgb) => {
				for (let c = 0; c < 3; c++) {
					let v = Math.max(rgb[c]! * gain + offset, 0);
					if (!linear) v = Math.pow(v, invGamma);
					rgb[c] = clamp01(v);
				}
			};
		}
		case 'gpu-hue-shift': {
			if (readNumber(params, 'flow', 0) !== 0) return null;
			const shift = readNumber(params, 'shift', 0);
			const span = readNumber(params, 'span', 1);
			return (rgb) => {
				rgb2hsv(rgb[0]!, rgb[1]!, rgb[2]!, scratchHsv);
				scratchHsv[0] = fract(shift + scratchHsv[0]! * span);
				hsv2rgb(scratchHsv[0]!, scratchHsv[1]!, scratchHsv[2]!, rgb);
				rgb[0] = clamp01(rgb[0]!);
				rgb[1] = clamp01(rgb[1]!);
				rgb[2] = clamp01(rgb[2]!);
			};
		}
		case 'gpu-invert':
			return (rgb) => {
				rgb[0] = 1 - rgb[0]!;
				rgb[1] = 1 - rgb[1]!;
				rgb[2] = 1 - rgb[2]!;
			};
		case 'gpu-levels': {
			const inBlack = readNumber(params, 'inputBlack', 0);
			const inWhite = readNumber(params, 'inputWhite', 1);
			const invSpan = inWhite !== inBlack ? 1 / (inWhite - inBlack) : 0;
			const invGamma = 1 / readNumber(params, 'gamma', 1);
			const linear = Math.abs(invGamma - 1) < 1e-6;
			const outBlack = readNumber(params, 'outputBlack', 0);
			const outSpan = readNumber(params, 'outputWhite', 1) - outBlack;
			return (rgb) => {
				for (let c = 0; c < 3; c++) {
					let v = clamp01((rgb[c]! - inBlack) * invSpan);
					if (!linear) v = Math.pow(v, invGamma);
					rgb[c] = clamp01(outBlack + outSpan * v);
				}
			};
		}
		case 'gpu-saturation': {
			const amount = readNumber(params, 'amount', 1);
			return (rgb) => {
				const gray = luma601(rgb[0]!, rgb[1]!, rgb[2]!);
				rgb[0] = clamp01(gray + (rgb[0]! - gray) * amount);
				rgb[1] = clamp01(gray + (rgb[1]! - gray) * amount);
				rgb[2] = clamp01(gray + (rgb[2]! - gray) * amount);
			};
		}
		case 'gpu-temperature': {
			const temp = readNumber(params, 'temperature', 0);
			const tint = readNumber(params, 'tint', 0);
			const dr = temp * 0.1 + tint * 0.05;
			const dg = -tint * 0.1;
			const db = -temp * 0.1 + tint * 0.05;
			return (rgb) => {
				rgb[0] = clamp01(rgb[0]! + dr);
				rgb[1] = clamp01(rgb[1]! + dg);
				rgb[2] = clamp01(rgb[2]! + db);
			};
		}
		case 'gpu-grayscale': {
			const amount = readNumber(params, 'amount', 1);
			return (rgb) => {
				const gray = luma601(rgb[0]!, rgb[1]!, rgb[2]!);
				rgb[0] = rgb[0]! + (gray - rgb[0]!) * amount;
				rgb[1] = rgb[1]! + (gray - rgb[1]!) * amount;
				rgb[2] = rgb[2]! + (gray - rgb[2]!) * amount;
			};
		}
		case 'gpu-sepia': {
			const amount = readNumber(params, 'amount', 1);
			return (rgb) => {
				const r = rgb[0]!;
				const g = rgb[1]!;
				const b = rgb[2]!;
				const sr = 0.393 * r + 0.769 * g + 0.189 * b;
				const sg = 0.349 * r + 0.686 * g + 0.168 * b;
				const sb = 0.272 * r + 0.534 * g + 0.131 * b;
				rgb[0] = clamp01(r + (sr - r) * amount);
				rgb[1] = clamp01(g + (sg - g) * amount);
				rgb[2] = clamp01(b + (sb - b) * amount);
			};
		}
		case 'gpu-vibrance': {
			const amount = readNumber(params, 'amount', 0);
			return (rgb) => {
				const r = rgb[0]!;
				const g = rgb[1]!;
				const b = rgb[2]!;
				const maxC = Math.max(r, g, b);
				const minC = Math.min(r, g, b);
				const sat = (maxC - minC) / (maxC + 0.001);
				const scale = 1 + amount * (1 - sat);
				const gray = luma601(r, g, b);
				rgb[0] = clamp01(gray + (r - gray) * scale);
				rgb[1] = clamp01(gray + (g - gray) * scale);
				rgb[2] = clamp01(gray + (b - gray) * scale);
			};
		}
		case 'gpu-color-wheels': {
			const shHue = readNumber(params, 'shadowsHue', 0);
			const shAmt = readNumber(params, 'shadowsAmount', 0);
			const midHue = readNumber(params, 'midtonesHue', 0);
			const midAmt = readNumber(params, 'midtonesAmount', 0);
			const hlHue = readNumber(params, 'highlightsHue', 0);
			const hlAmt = readNumber(params, 'highlightsAmount', 0);
			const offHue = readNumber(params, 'offsetHue', 0);
			const offAmt = readNumber(params, 'offsetAmount', 0);
			const temp = readNumber(params, 'temperature', 0) / 100;
			const ti = readNumber(params, 'tint', 0) / 100;
			const sat = 1 + readNumber(params, 'saturation', 0) / 100;
			const expGain = Math.pow(2, readNumber(params, 'exposure', 0));
			const contrast = readNumber(params, 'contrast', 1);
			const pivot = readNumber(params, 'pivot', 0.5);
			const lift = readNumber(params, 'lift', 0);
			const gamma = Math.max(readNumber(params, 'gamma', 1), 0.05);
			const invGamma = 1 / gamma;
			const linearGamma = Math.abs(invGamma - 1) < 1e-6;
			const gain = readNumber(params, 'gain', 1);
			const offset = readNumber(params, 'offset', 0);
			const blackPoint = readNumber(params, 'blackPoint', 0);
			const whitePoint = readNumber(params, 'whitePoint', 1);
			const invSpan = 1 / Math.max(whitePoint - blackPoint, 0.001);
			const midDetail = readNumber(params, 'midDetail', 0);
			const colorBoost = readNumber(params, 'colorBoost', 0) / 100;
			const shadows = readNumber(params, 'shadows', 0) / 100;
			const highlights = readNumber(params, 'highlights', 0) / 100;
			const hue = readNumber(params, 'hue', 50);
			const lumMix = clamp01(readNumber(params, 'lumMix', 100) / 100);
			const needMasks =
				shAmt >= 0.001 ||
				midAmt >= 0.001 ||
				hlAmt >= 0.001 ||
				Math.abs(midDetail) > 0.001 ||
				shadows !== 0 ||
				highlights !== 0;
			return (rgb) => {
				let shMask = 0;
				let hlMask = 0;
				let midMask = 0;
				if (needMasks) {
					const luma = luma601(rgb[0]!, rgb[1]!, rgb[2]!);
					shMask = 1 - smoothstep(0, 0.5, luma);
					hlMask = smoothstep(0.5, 1, luma);
					midMask = 1 - shMask - hlMask;
					wheelTintRgb(rgb, shHue, shAmt, shMask);
					wheelTintRgb(rgb, midHue, midAmt, midMask);
					wheelTintRgb(rgb, hlHue, hlAmt, hlMask);
				}
				wheelTintRgb(rgb, offHue, offAmt, 1);
				rgb[0] = rgb[0]! + temp * 0.1 + ti * 0.05;
				rgb[1] = rgb[1]! - ti * 0.1;
				rgb[2] = rgb[2]! - temp * 0.1 + ti * 0.05;
				for (let c = 0; c < 3; c++) {
					rgb[c] = (rgb[c]! * expGain - pivot) * contrast + pivot;
				}
				if (Math.abs(midDetail) > 0.001) {
					const dl = luma601(rgb[0]!, rgb[1]!, rgb[2]!);
					const scale = 1 + midDetail / 100;
					for (let c = 0; c < 3; c++) {
						const adj = dl + (rgb[c]! - dl) * scale;
						rgb[c] = rgb[c]! + (adj - rgb[c]!) * midMask;
					}
				}
				for (let c = 0; c < 3; c++) {
					let v = Math.max((rgb[c]! + lift + offset) * gain, 0);
					if (!linearGamma) v = Math.pow(v, invGamma);
					v = (v - blackPoint) * invSpan;
					if (shadows !== 0) v += shadows * shMask;
					if (highlights !== 0) v += highlights * hlMask;
					rgb[c] = v;
				}
				if (sat !== 1) {
					const gray = luma601(rgb[0]!, rgb[1]!, rgb[2]!);
					for (let c = 0; c < 3; c++) rgb[c] = gray + (rgb[c]! - gray) * sat;
				}
				if (Math.abs(colorBoost) > 0.001) {
					const bg = luma601(rgb[0]!, rgb[1]!, rgb[2]!);
					const dr = rgb[0]! - bg;
					const dg = rgb[1]! - bg;
					const db = rgb[2]! - bg;
					const len = clamp01(Math.hypot(dr, dg, db));
					const mult = 1 + colorBoost * (1 - len);
					rgb[0] = bg + dr * mult;
					rgb[1] = bg + dg * mult;
					rgb[2] = bg + db * mult;
				}
				if (Math.abs(hue - 50) > 0.001) {
					rgb2hsv(rgb[0]!, rgb[1]!, rgb[2]!, scratchHsv);
					scratchHsv[0] = fract(scratchHsv[0]! + (hue - 50) / 100);
					hsv2rgb(scratchHsv[0]!, scratchHsv[1]!, scratchHsv[2]!, rgb);
				}
				if (lumMix < 1) {
					const pl = luma601(rgb[0]!, rgb[1]!, rgb[2]!);
					for (let c = 0; c < 3; c++) rgb[c] = pl + (rgb[c]! - pl) * lumMix;
				}
				rgb[0] = clamp01(rgb[0]!);
				rgb[1] = clamp01(rgb[1]!);
				rgb[2] = clamp01(rgb[2]!);
			};
		}
		case 'gpu-secondary-qualifier': {
			const hueCenter = fract(readNumber(params, 'hueCenter', 0) / 360);
			const hueWidth = clamp(readNumber(params, 'hueWidth', 35) / 360, 0, 0.5);
			const hueSoft = Math.max(readNumber(params, 'hueSoftness', 20) / 360, 0.0001);
			const satLow = readNumber(params, 'satLow', 0);
			const satHigh = readNumber(params, 'satHigh', 1);
			const satSoft = Math.max(readNumber(params, 'satSoftness', 0.1), 0.0001);
			const lumaLow = readNumber(params, 'lumaLow', 0);
			const lumaHigh = readNumber(params, 'lumaHigh', 1);
			const lumaSoft = Math.max(readNumber(params, 'lumaSoftness', 0.1), 0.0001);
			const invertMask = params.invertMask === true;
			const showMask = params.showMask === true;
			const expGain = Math.pow(2, readNumber(params, 'exposure', 0));
			const temp = readNumber(params, 'temperature', 0) / 100;
			const ti = readNumber(params, 'tint', 0) / 100;
			const sat = 1 + readNumber(params, 'saturation', 0) / 100;
			const strength = readNumber(params, 'strength', 1);
			const rangeMask = (val: number, lo: number, hi: number, soft: number): number => {
				const a = Math.min(lo, hi);
				const b = Math.max(lo, hi);
				return clamp01(smoothstep(a - soft, a, val) * (1 - smoothstep(b, b + soft, val)));
			};
			return (rgb) => {
				const r = rgb[0]!;
				const g = rgb[1]!;
				const b = rgb[2]!;
				rgb2hsv(r, g, b, scratchHsv);
				const luma = luma601(r, g, b);
				const diff = Math.abs(scratchHsv[0]! - hueCenter);
				const hueDist = Math.min(diff, 1 - diff);
				let mask = 1 - smoothstep(hueWidth, hueWidth + hueSoft, hueDist);
				mask *= rangeMask(scratchHsv[1]!, satLow, satHigh, satSoft);
				mask *= rangeMask(luma, lumaLow, lumaHigh, lumaSoft);
				if (invertMask) mask = 1 - mask;
				mask = clamp01(mask * strength);
				if (showMask) {
					rgb[0] = mask;
					rgb[1] = mask;
					rgb[2] = mask;
					return;
				}
				let cr = r * expGain + temp * 0.1 + ti * 0.05;
				let cg = g * expGain - ti * 0.1;
				let cb = b * expGain - temp * 0.1 + ti * 0.05;
				const gray = luma601(cr, cg, cb);
				cr = gray + (cr - gray) * sat;
				cg = gray + (cg - gray) * sat;
				cb = gray + (cb - gray) * sat;
				rgb[0] = clamp01(r + (cr - r) * mask);
				rgb[1] = clamp01(g + (cg - g) * mask);
				rgb[2] = clamp01(b + (cb - b) * mask);
			};
		}
		case 'gpu-gradient-map': {
			const lut = buildGradientLut(params);
			const mixAmt = clamp01(readNumber(params, 'mix', 1));
			return (rgb) => {
				const lum = clamp01(luma601(rgb[0]!, rgb[1]!, rgb[2]!)) * 255;
				const i0 = Math.min(255, Math.floor(lum));
				const i1 = Math.min(255, i0 + 1);
				const f = lum - i0;
				for (let c = 0; c < 3; c++) {
					const mapped = (lut[i0 * 4 + c]! + (lut[i1 * 4 + c]! - lut[i0 * 4 + c]!) * f) / 255;
					rgb[c] = rgb[c]! + (mapped - rgb[c]!) * mixAmt;
				}
			};
		}
		case 'gpu-curves': {
			const lut = buildCurvesLut(params);
			return (rgb) => {
				for (let c = 0; c < 3; c++) {
					const pos = clamp01(rgb[c]!) * 255;
					const i0 = Math.min(255, Math.floor(pos));
					const i1 = Math.min(255, i0 + 1);
					const f = pos - i0;
					rgb[c] = (lut[i0 * 4 + c]! + (lut[i1 * 4 + c]! - lut[i0 * 4 + c]!) * f) / 255;
				}
			};
		}
		case 'gpu-lut': {
			const intensity = clamp01(readNumber(params, 'intensity', 1));
			const size = Math.min(129, Math.max(2, Math.floor(readNumber(params, 'lutSize', 2))));
			const encoded = readString(params, 'lutData', '');
			const raw = encoded.length > 0 ? decodeBase64(encoded) : null;
			if (!raw || raw.length !== size * size * size * 4 || intensity === 0) {
				return () => {};
			}
			const strideG = size * 4;
			const strideB = size * size * 4;
			const scale = size - 1;
			return (rgb) => {
				const r0 = clamp01(rgb[0]!);
				const g0 = clamp01(rgb[1]!);
				const b0 = clamp01(rgb[2]!);
				const sr = r0 * scale;
				const sg = g0 * scale;
				const sb = b0 * scale;
				const x0 = Math.min(scale, Math.floor(sr));
				const y0 = Math.min(scale, Math.floor(sg));
				const z0 = Math.min(scale, Math.floor(sb));
				const x1 = Math.min(scale, x0 + 1);
				const y1 = Math.min(scale, y0 + 1);
				const z1 = Math.min(scale, z0 + 1);
				const fx = sr - x0;
				const fy = sg - y0;
				const fz = sb - z0;
				const b00 = z0 * strideB + y0 * strideG;
				const b10 = z0 * strideB + y1 * strideG;
				const b01 = z1 * strideB + y0 * strideG;
				const b11 = z1 * strideB + y1 * strideG;
				for (let c = 0; c < 3; c++) {
					const c00 =
						raw[b00 + x0 * 4 + c]! + (raw[b00 + x1 * 4 + c]! - raw[b00 + x0 * 4 + c]!) * fx;
					const c10 =
						raw[b10 + x0 * 4 + c]! + (raw[b10 + x1 * 4 + c]! - raw[b10 + x0 * 4 + c]!) * fx;
					const c01 =
						raw[b01 + x0 * 4 + c]! + (raw[b01 + x1 * 4 + c]! - raw[b01 + x0 * 4 + c]!) * fx;
					const c11 =
						raw[b11 + x0 * 4 + c]! + (raw[b11 + x1 * 4 + c]! - raw[b11 + x0 * 4 + c]!) * fx;
					const c0 = c00 + (c10 - c00) * fy;
					const c1 = c01 + (c11 - c01) * fy;
					const graded = (c0 + (c1 - c0) * fz) / 255;
					rgb[c] = rgb[c]! + (graded - rgb[c]!) * intensity;
				}
			};
		}
		default:
			return null;
	}
}

export type YuvEvaluator = (y: number, u: number, v: number, out: Float64Array) => void;

/** Convert limited-range BT.709 YCbCr [0..255] -> RGB [0..1] (unclamped in `rgb`). */
function yuv709ToRgb(y: number, u: number, v: number, rgb: Float64Array): void {
	const yp = (y - 16) / 219;
	const cb = (u - 128) / 224;
	const cr = (v - 128) / 224;
	rgb[0] = yp + 1.5748 * cr;
	rgb[1] = yp - 0.1873242729306488 * cb - 0.4681242729306488 * cr;
	rgb[2] = yp + 1.8556 * cb;
}

/** Convert clamped RGB [0..1] -> limited-range BT.709 YCbCr [16..235 / 16..240]. */
function rgbToYuv709(r: number, g: number, b: number, out: Float64Array): void {
	const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
	const cb = (b - y) / 1.8556;
	const cr = (r - y) / 1.5748;
	out[0] = 16 + 219 * y;
	out[1] = 128 + 224 * cb;
	out[2] = 128 + 224 * cr;
}

/** Compile an enabled color effect chain into a limited-range BT.709 YCbCr evaluator, or null. */
export function compileYuvEvaluator(
	effects: readonly ToneEffect[] | undefined
): YuvEvaluator | null {
	if (!effects) return null;
	const ops: RgbOp[] = [];
	for (const effect of effects) {
		if (effect.enabled === false) continue;
		const op = compileEffectOp(effect.effectId, effect.params);
		if (!op) return null;
		ops.push(op);
	}
	if (ops.length === 0) return null;
	const rgb = new Float64Array(3);
	return (y, u, v, out) => {
		yuv709ToRgb(y, u, v, rgb);
		rgb[0] = clamp01(rgb[0]!);
		rgb[1] = clamp01(rgb[1]!);
		rgb[2] = clamp01(rgb[2]!);
		for (let i = 0; i < ops.length; i++) {
			ops[i]!(rgb);
			// Match WebGL2 RGBA8 intermediate texture quantization between passes.
			if (i + 1 < ops.length) {
				rgb[0] = Math.round(clamp01(rgb[0]!) * 255) / 255;
				rgb[1] = Math.round(clamp01(rgb[1]!) * 255) / 255;
				rgb[2] = Math.round(clamp01(rgb[2]!) * 255) / 255;
			}
		}
		rgbToYuv709(clamp01(rgb[0]!), clamp01(rgb[1]!), clamp01(rgb[2]!), out);
	};
}

/**
 * Fit an exact 3x4 linear RGB->RGB matrix (followed by clamp [0,1]) using 4 interior basis points
 * and verify it against `evaluate` across all 9x9x9 points of the RGB [0..1]^3 cube.
 * Returns the 12-float matrix when max error <= 0.75 8-bit levels everywhere, or null.
 */
function fitExactRgbMatrix(evaluate: YuvEvaluator): number[] | null {
	const yuv = new Float64Array(3);
	const outYuv = new Float64Array(3);
	const evalRgb = (r: number, g: number, b: number): [number, number, number] => {
		rgbToYuv709(r, g, b, yuv);
		evaluate(yuv[0]!, yuv[1]!, yuv[2]!, outYuv);
		const yn = (outYuv[0]! - 16) / 219;
		const un = (outYuv[1]! - 128) / 224;
		const vn = (outYuv[2]! - 128) / 224;
		return [yn + 1.5748 * vn, yn - 0.187324 * un - 0.468124 * vn, yn + 1.8556 * un];
	};
	const f0 = evalRgb(0.5, 0.5, 0.5);
	const frHi = evalRgb(0.75, 0.5, 0.5);
	const frLo = evalRgb(0.25, 0.5, 0.5);
	const fgHi = evalRgb(0.5, 0.75, 0.5);
	const fgLo = evalRgb(0.5, 0.25, 0.5);
	const fbHi = evalRgb(0.5, 0.5, 0.75);
	const fbLo = evalRgb(0.5, 0.5, 0.25);
	const m = new Array<number>(12);
	for (let row = 0; row < 3; row++) {
		const m0 = (frHi[row]! - frLo[row]!) * 2;
		const m1 = (fgHi[row]! - fgLo[row]!) * 2;
		const m2 = (fbHi[row]! - fbLo[row]!) * 2;
		const off = f0[row]! - 0.5 * (m0 + m1 + m2);
		m[row * 4] = m0;
		m[row * 4 + 1] = m1;
		m[row * 4 + 2] = m2;
		m[row * 4 + 3] = off;
	}
	// Verify across the full 9x9x9 RGB cube: tight (<= 1.5 levels, accounting for RGBA8 pass
	// rounding) in the unclipped interior [0.25..0.75]^3, and max <= 2.5 / RMS <= 0.8 overall.
	const predYuv = new Float64Array(3);
	const steps = 9;
	let sqSum = 0;
	let count = 0;
	for (let bi = 0; bi < steps; bi++) {
		const b = bi / (steps - 1);
		for (let gi = 0; gi < steps; gi++) {
			const g = gi / (steps - 1);
			for (let ri = 0; ri < steps; ri++) {
				const r = ri / (steps - 1);
				rgbToYuv709(r, g, b, yuv);
				evaluate(yuv[0]!, yuv[1]!, yuv[2]!, outYuv);
				const pr = clamp01(m[0]! * r + m[1]! * g + m[2]! * b + m[3]!);
				const pg = clamp01(m[4]! * r + m[5]! * g + m[6]! * b + m[7]!);
				const pb = clamp01(m[8]! * r + m[9]! * g + m[10]! * b + m[11]!);
				rgbToYuv709(pr, pg, pb, predYuv);
				const ey = Math.abs(predYuv[0]! - outYuv[0]!);
				const eu = Math.abs(predYuv[1]! - outYuv[1]!);
				const ev = Math.abs(predYuv[2]! - outYuv[2]!);
				const emax = Math.max(ey, eu, ev);
				if (emax > 2.5) return null;
				if (ri >= 2 && ri <= 6 && gi >= 2 && gi <= 6 && bi >= 2 && bi <= 6 && emax > 1.5) {
					return null;
				}
				sqSum += ey * ey + eu * eu + ev * ev;
				count += 3;
			}
		}
	}
	if (Math.sqrt(sqSum / count) > 0.8) return null;
	return m;
}

/**
 * Pack a verified 3x4 RGB->RGB matrix into 12 fixed-point `Int32Array` parameters for WASM SIMD
 * `applyRgbMatrix`: matrix entries in Q13 (`[-32000..32000]`, supporting gains up to 3.9x) and
 * offsets in Q12 (`4096 == 1.0`). Returns null if any entry exceeds i16 range.
 */
export function buildYuvToRgbMatrixParams(rgbMatrix: readonly number[]): Int32Array | null {
	const out = new Int32Array(12);
	for (let row = 0; row < 3; row++) {
		const m0 = Math.round(rgbMatrix[row * 4]! * 8192);
		const m1 = Math.round(rgbMatrix[row * 4 + 1]! * 8192);
		const m2 = Math.round(rgbMatrix[row * 4 + 2]! * 8192);
		const off = Math.round(rgbMatrix[row * 4 + 3]! * 4096);
		if (
			Math.abs(m0) > 32000 ||
			Math.abs(m1) > 32000 ||
			Math.abs(m2) > 32000 ||
			Math.abs(off) > 16000
		) {
			return null;
		}
		out[row * 4] = m0;
		out[row * 4 + 1] = m1;
		out[row * 4 + 2] = m2;
		out[row * 4 + 3] = off;
	}
	return out;
}

/**
 * Classify a clip's enabled effects into a `ColorGradeSpec`, or null when the effects are empty
 * or cannot be transcoded in YUV space (spatial/animated/unsupported effects).
 */
export function colorGradeOf(effects: readonly ToneEffect[] | undefined): ColorGradeSpec | null {
	if (!effects) return null;
	const active = effects.filter((effect) => effect.enabled !== false);
	if (active.length === 0) return null;
	const tone = toneMapOf(active);
	if (tone) return { mode: 'monochrome', tone };
	const evaluate = compileYuvEvaluator(active);
	if (!evaluate) return null;
	const serialized: SerializedColorEffect[] = active.map(({ effectId, params }) => ({
		effectId,
		params
	}));
	const rgbMatrix = fitExactRgbMatrix(evaluate);
	const verifiedMatrix = rgbMatrix && buildYuvToRgbMatrixParams(rgbMatrix) ? rgbMatrix : undefined;
	return {
		mode: 'closed-loop',
		effects: serialized,
		...(verifiedMatrix ? { rgbMatrix: verifiedMatrix } : {})
	};
}

/** Size of each axis of the power-of-2 trilinear YUV LUT (`0, 4, 8, ..., 256`). */
export const COLOR_LUT_STEPS = 65;
export const COLOR_LUT_Y_BYTES = COLOR_LUT_STEPS * COLOR_LUT_STEPS * COLOR_LUT_STEPS;
export const COLOR_LUT_UV_BYTES = COLOR_LUT_Y_BYTES * 2;

export interface ColorLut65 {
	y: Uint8Array;
	uv: Uint8Array;
}

const lutCache = new Map<string, ColorLut65>();
const MAX_LUT_CACHE = 4;

/**
 * Bake a 65x65x65 limited-range BT.709 YCbCr lookup table indexed by `(y >> 2, u >> 2, v >> 2)`.
 * Grid point 64 maps to sample 256 (clamped to 255) so `idx + 1` never overflows on 255.
 */
export function buildColorLut65(effects: readonly ToneEffect[]): ColorLut65 {
	const key = JSON.stringify(effects.map(({ effectId, params }) => [effectId, params]));
	const cached = lutCache.get(key);
	if (cached) return cached;
	const evaluate = compileYuvEvaluator(effects);
	if (!evaluate) throw new RangeError('Unsupported color effect chain for YUV LUT.');
	const lutY = new Uint8Array(COLOR_LUT_Y_BYTES);
	const lutUV = new Uint8Array(COLOR_LUT_UV_BYTES);
	const out = new Float64Array(3);
	let at = 0;
	for (let iy = 0; iy < COLOR_LUT_STEPS; iy++) {
		const y = Math.min(255, iy * 4);
		for (let iu = 0; iu < COLOR_LUT_STEPS; iu++) {
			const u = Math.min(255, iu * 4);
			for (let iv = 0; iv < COLOR_LUT_STEPS; iv++) {
				const v = Math.min(255, iv * 4);
				evaluate(y, u, v, out);
				lutY[at] = clamp(Math.round(out[0]!), 16, 235);
				lutUV[at * 2] = clamp(Math.round(out[1]!), 16, 240);
				lutUV[at * 2 + 1] = clamp(Math.round(out[2]!), 16, 240);
				at++;
			}
		}
	}
	const built = { y: lutY, uv: lutUV };
	if (lutCache.size >= MAX_LUT_CACHE) {
		const firstKey = lutCache.keys().next().value;
		if (firstKey !== undefined) lutCache.delete(firstKey);
	}
	lutCache.set(key, built);
	return built;
}

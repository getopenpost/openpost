/**
 * Exact YUV tone map for black and white clips (100 percent Rec. 601 grayscale with an optional
 * master curve), operating directly on limited-range BT.709 4:2:0 planes.
 *
 * Derivation from limited-range BT.709 YUV to RGB:
 *   Y' = (Y - 16) / 219, Cb' = (Cb - 128) / 224, Cr' = (Cr - 128) / 224
 *   R = Y' + 1.5748 * Cr'
 *   B = Y' + 1.8556 * Cb'
 *   G = Y' - 0.18732427 * Cb' - 0.46812427 * Cr'
 *
 * Rec. 601 luminance (gpu-grayscale, amount 1):
 *   gray = 0.299 * R + 0.587 * G + 0.114 * B
 *        = Y' + 0.10157905 * Cb' + 0.19607625 * Cr'
 *
 * Scaled back to limited-range luma (16 + 219 * gray):
 *   Y_gray = Y + (219 / 224) * (0.10157905 * (Cb - 128) + 0.19607625 * (Cr - 128))
 *          = Y + 0.09931166 * (Cb - 128) + 0.19169955 * (Cr - 128)
 *
 * In 9-bit fixed point (scale 512, fits signed 16-bit SIMD lanes without overflow):
 *   cb = round(0.09931166 * 512) = 51
 *   cr = round(0.19169955 * 512) = 98
 */

import {
	evaluateMonotoneCurve,
	isIdentityCurve,
	readCurveChannelPoints,
	type CurveChannel
} from '#lib/editor-color-grade/curves.ts';
import { readNumber, type GpuParamValues } from '../../effects/gpu/types';

/** Fractional bits of `ToneMap.cb` and `ToneMap.cr` (denominator 512). */
export const TONE_CHROMA_SHIFT = 9;
const TONE_CHROMA_HALF = 1 << (TONE_CHROMA_SHIFT - 1);

/** Limited-range BT.709 to Rec. 601 grayscale chroma weights, scaled by `1 << TONE_CHROMA_SHIFT`. */
const CB_WEIGHT = 51;
const CR_WEIGHT = 98;

const COLOUR_CHANNELS: readonly CurveChannel[] = ['red', 'green', 'blue'];

/** Minimal shape of an effect entry accepted by `toneMapOf` (matches `ItemEffect` and render effects). */
export interface ToneEffect {
	enabled?: boolean;
	effectId: string;
	params: GpuParamValues;
}

/**
 * Monochrome YUV tone map:
 *   gray = clamp(Y + ((cb * (Cb - 128) + cr * (Cr - 128) + half) >> TONE_CHROMA_SHIFT), 0, 255)
 *   Y_out = luma[gray], Cb_out = 128, Cr_out = 128
 */
export interface ToneMap {
	/** Fixed-point weight of (Cb - 128), scaled by `1 << TONE_CHROMA_SHIFT`. */
	cb: number;
	/** Fixed-point weight of (Cr - 128), scaled by `1 << TONE_CHROMA_SHIFT`. */
	cr: number;
	/** 256-entry limited-range luma lookup table indexed by `gray`. */
	luma: Uint8Array;
}

/** Precomputed lookup tables for fast tone mapping without per-pixel multiplies or clamping. */
export interface ToneTables {
	paddedLuma: Uint8Array;
	cbTable: Int32Array;
	crTable: Int32Array;
}

/**
 * Returns a YUV tone map when the enabled effects are exactly 100 percent `gpu-grayscale`
 * followed by an optional `gpu-curves` with only the master channel changed. Returns null
 * otherwise.
 */
export function toneMapOf(effects: readonly ToneEffect[] | undefined): ToneMap | null {
	if (!effects) return null;
	const active = effects.filter((effect) => effect.enabled !== false);
	if (active.length === 0 || active.length > 2) return null;

	const first = active[0]!;
	if (first.effectId !== 'gpu-grayscale') return null;
	if (readNumber(first.params, 'amount', 1) !== 1) return null;

	const luma = new Uint8Array(256);
	if (active.length === 1) {
		for (let g = 0; g < 256; g++) luma[g] = g < 16 ? 16 : g > 235 ? 235 : g;
		return { cb: CB_WEIGHT, cr: CR_WEIGHT, luma };
	}

	const second = active[1]!;
	if (second.effectId !== 'gpu-curves') return null;
	for (const channel of COLOUR_CHANNELS) {
		if (!isIdentityCurve(readCurveChannelPoints(second.params, channel))) return null;
	}
	const master = readCurveChannelPoints(second.params, 'master');
	for (let g = 0; g < 256; g++) {
		const input = g <= 16 ? 0 : g >= 235 ? 1 : (g - 16) / 219;
		luma[g] = Math.round(16 + 219 * evaluateMonotoneCurve(master, input));
	}
	return { cb: CB_WEIGHT, cr: CR_WEIGHT, luma };
}

/** Precompute padded luma and chroma contribution tables for `mapToneLuma`. */
export function buildToneTables(tone: ToneMap): ToneTables {
	const paddedLuma = new Uint8Array(512);
	paddedLuma.fill(tone.luma[0]!, 0, 128);
	paddedLuma.set(tone.luma, 128);
	paddedLuma.fill(tone.luma[255]!, 384, 512);
	const cbTable = new Int32Array(256);
	const crTable = new Int32Array(256);
	for (let i = 0; i < 256; i++) {
		cbTable[i] = Math.imul(tone.cb, i - 128) + TONE_CHROMA_HALF;
		crTable[i] = Math.imul(tone.cr, i - 128);
	}
	return { paddedLuma, cbTable, crTable };
}

/**
 * Map one limited-range 4:2:0 luma plane using precomputed `tables`. Chroma becomes 128.
 * Handles 4-byte aligned widths (all coded H.264 planes) via 32-bit word loads and stores.
 */
export function mapToneLuma(
	srcY: Uint8Array,
	srcU: Uint8Array,
	srcV: Uint8Array,
	width: number,
	height: number,
	dstY: Uint8Array,
	tables: ToneTables
): void {
	const { paddedLuma: lut, cbTable, crTable } = tables;
	const cw = width >> 1;
	const ch = height >> 1;
	if ((width & 3) === 0 && (srcY.byteOffset & 3) === 0 && (dstY.byteOffset & 3) === 0) {
		const src32 = new Int32Array(srcY.buffer, srcY.byteOffset, (width * height) >> 2);
		const dst32 = new Int32Array(dstY.buffer, dstY.byteOffset, (width * height) >> 2);
		const w32 = width >> 2;
		for (let cy = 0; cy < ch; cy++) {
			let c = cy * cw;
			let p0 = (cy * 2 * w32) | 0;
			let p1 = (p0 + w32) | 0;
			const end = (p0 + w32) | 0;
			for (; p0 < end; p0++, p1++, c += 2) {
				const b0 = 128 + ((cbTable[srcU[c]!]! + crTable[srcV[c]!]!) >> TONE_CHROMA_SHIFT);
				const b1 = 128 + ((cbTable[srcU[c + 1]!]! + crTable[srcV[c + 1]!]!) >> TONE_CHROMA_SHIFT);
				const w0 = src32[p0]!;
				dst32[p0] =
					lut[(w0 & 255) + b0]! |
					(lut[((w0 >>> 8) & 255) + b0]! << 8) |
					(lut[((w0 >>> 16) & 255) + b1]! << 16) |
					(lut[(w0 >>> 24) + b1]! << 24);
				const w1 = src32[p1]!;
				dst32[p1] =
					lut[(w1 & 255) + b0]! |
					(lut[((w1 >>> 8) & 255) + b0]! << 8) |
					(lut[((w1 >>> 16) & 255) + b1]! << 16) |
					(lut[(w1 >>> 24) + b1]! << 24);
			}
		}
		return;
	}
	for (let cy = 0; cy < ch; cy++) {
		const cRow = cy * cw;
		let p0 = cy * 2 * width;
		let p1 = p0 + width;
		for (let cx = 0; cx < cw; cx++, p0 += 2, p1 += 2) {
			const c = cRow + cx;
			const base = 128 + ((cbTable[srcU[c]!]! + crTable[srcV[c]!]!) >> TONE_CHROMA_SHIFT);
			dstY[p0] = lut[srcY[p0]! + base]!;
			dstY[p0 + 1] = lut[srcY[p0 + 1]! + base]!;
			dstY[p1] = lut[srcY[p1]! + base]!;
			dstY[p1 + 1] = lut[srcY[p1 + 1]! + base]!;
		}
	}
}

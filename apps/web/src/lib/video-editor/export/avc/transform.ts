/**
 * H.264 residuals: scans, dequantisation with flat scaling lists, the inverse transforms a decoder
 * runs (8.5), and the forward transforms and quantisation an encoder needs.
 *
 * Levels come in scan order as `PictureSyntax.coefs` stores them. Pixels are changed in place, so
 * the prediction must already be in the destination.
 */

import { kernel } from './kernel/kernel.ts';
import { addressOf, heap, isShared, scratchBlock, wordsAt } from './kernel/memory.ts';

/** Raster position (x + 4 * y) of each scan position of a 4x4 block. */
export const ZIGZAG_4X4 = new Uint8Array([0, 1, 4, 8, 5, 2, 3, 6, 9, 12, 13, 10, 7, 11, 14, 15]);

/** QPC for each qPI (table 8-15). */
const CHROMA_QP = new Uint8Array([
	0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26,
	27, 28, 29, 29, 30, 31, 32, 32, 33, 34, 34, 35, 35, 36, 36, 37, 37, 37, 38, 38, 38, 39, 39, 39, 39
]);

export function chromaQp(lumaQp: number, offset: number): number {
	const index = lumaQp + offset;
	return CHROMA_QP[index < 0 ? 0 : index > 51 ? 51 : index];
}

// By QP % 6 and position class: (even, even), (odd, odd), the rest.
const QUANT_4X4 = [
	13107, 5243, 8066, 11916, 4660, 7490, 10082, 4194, 6554, 9362, 3647, 5825, 8192, 3355, 5243, 7282,
	2893, 4559
];

function class4x4(raster: number): number {
	const x = raster & 1;
	const y = (raster >> 2) & 1;
	return x === 0 && y === 0 ? 0 : x === 1 && y === 1 ? 1 : 2;
}

/** By (QP % 6) * 16 + raster position. */
const QUANT = new Int32Array(6 * 16);
for (let rem = 0; rem < 6; rem++)
	for (let i = 0; i < 16; i++) QUANT[rem * 16 + i] = QUANT_4X4[rem * 3 + class4x4(i)];

// The inverse transforms run in the kernel. Arrays outside its memory are copied to a scratch block.
const LEVELS_AT = 0;
const SAMPLES_AT = 128;
const DC_AT = 192;

function sharedLevels(levels: Int16Array, start: number, count: number): number {
	if (isShared(levels)) return levels.byteOffset + start * 2;
	const at = scratchBlock('transform', 256) + LEVELS_AT;
	for (let i = 0; i < count; i++) {
		const level = levels[start + i];
		heap[at + i * 2] = level;
		heap[at + i * 2 + 1] = level >> 8;
	}
	return at;
}

/** Add a DC-only residual to `size` x `size` samples of planes. `dc` is dequantised. */
export function addDc4x4(
	dc: number,
	dst: Uint8Array,
	pos: number,
	stride: number,
	size: number
): void {
	for (let y = 0; y < size; y += 4) {
		for (let x = 0; x < size; x += 4) {
			kernel().addDc4x4(dc, addressOf(dst, pos + y * stride + x), stride);
		}
	}
}

/**
 * Dequantise a 4x4 block and add its inverse transform. `count` is the number of nonzero levels from
 * scan position `first` on. With `first` 1 the DC comes dequantised in `dc`, otherwise pass 0.
 */
export function addResidual4x4(
	levels: Int16Array,
	start: number,
	count: number,
	first: number,
	dc: number,
	qp: number,
	dst: Uint8Array,
	pos: number,
	stride: number
): void {
	const from = sharedLevels(levels, start, 16);
	if (isShared(dst)) {
		kernel().addResidual4x4(from, count, first, dc, qp, dst.byteOffset + pos, stride);
		return;
	}
	const at = scratchBlock('transform', 256) + SAMPLES_AT;
	for (let i = 0; i < 16; i++) heap[at + i] = dst[pos + (i >> 2) * stride + (i & 3)];
	kernel().addResidual4x4(from, count, first, dc, qp, at, 4);
	for (let i = 0; i < 16; i++) dst[pos + (i >> 2) * stride + (i & 3)] = heap[at + i];
}

/** Intra16x16 DC levels to dequantised DCs by `ras`. */
export function inverseLumaDc(
	levels: Int16Array,
	start: number,
	qp: number,
	out: Int32Array
): void {
	const at = scratchBlock('transform', 256) + DC_AT;
	kernel().inverseLumaDc(sharedLevels(levels, start, 16), qp, at);
	out.set(wordsAt(at, 16));
}

/** Chroma DC levels to the four dequantised DCs of one plane. `qp` is the chroma QP. */
export function inverseChromaDc(
	levels: Int16Array,
	start: number,
	qp: number,
	out: Int32Array
): void {
	const at = scratchBlock('transform', 256) + DC_AT;
	kernel().inverseChromaDc(sharedLevels(levels, start, 4), qp, at);
	out.set(wordsAt(at, 4));
}

const matrix = new Int32Array(16);

/** In place 4x4 Hadamard over a raster matrix. */
function hadamard4x4(m: Int32Array): void {
	for (let i = 0; i < 16; i += 4) {
		const a = m[i] + m[i + 1];
		const b = m[i] - m[i + 1];
		const c = m[i + 2] + m[i + 3];
		const d = m[i + 2] - m[i + 3];
		m[i] = a + c;
		m[i + 1] = a - c;
		m[i + 2] = b - d;
		m[i + 3] = b + d;
	}
	for (let i = 0; i < 4; i++) {
		const a = m[i] + m[i + 4];
		const b = m[i] - m[i + 4];
		const c = m[i + 8] + m[i + 12];
		const d = m[i + 8] - m[i + 12];
		m[i] = a + c;
		m[i + 4] = a - c;
		m[i + 8] = b - d;
		m[i + 12] = b + d;
	}
}

/** Forward transform of source minus prediction; 16 raster coefficients go to `out` at `outPos`. */
export function forward4x4(
	src: Uint8Array,
	srcPos: number,
	srcStride: number,
	pred: Uint8Array,
	predPos: number,
	predStride: number,
	out: Int32Array,
	outPos: number
): void {
	for (let y = 0; y < 4; y++) {
		const s = srcPos + y * srcStride;
		const p = predPos + y * predStride;
		const x0 = src[s] - pred[p];
		const x1 = src[s + 1] - pred[p + 1];
		const x2 = src[s + 2] - pred[p + 2];
		const x3 = src[s + 3] - pred[p + 3];
		const o = outPos + y * 4;
		out[o] = x0 + x1 + x2 + x3;
		out[o + 1] = 2 * (x0 - x3) + (x1 - x2);
		out[o + 2] = x0 - x1 - x2 + x3;
		out[o + 3] = x0 - x3 - 2 * (x1 - x2);
	}
	for (let o = outPos; o < outPos + 4; o++) {
		const x0 = out[o];
		const x1 = out[o + 4];
		const x2 = out[o + 8];
		const x3 = out[o + 12];
		out[o] = x0 + x1 + x2 + x3;
		out[o + 4] = 2 * (x0 - x3) + (x1 - x2);
		out[o + 8] = x0 - x1 - x2 + x3;
		out[o + 12] = x0 - x3 - 2 * (x1 - x2);
	}
}

/**
 * Quantise raster coefficients into scan order levels from scan position `first` on, and return how
 * many are nonzero. `rounding` is the rounding offset in 1/64 of a step: about 21 for intra, 11 for
 * inter macroblocks.
 */
export function quantise4x4(
	coefs: Int32Array,
	pos: number,
	qp: number,
	rounding: number,
	levels: Int16Array,
	start: number,
	first: number
): number {
	const scale = (qp % 6) << 4;
	const shift = 15 + ((qp / 6) | 0);
	const offset = rounding << (shift - 6);
	let count = 0;
	for (let i = first; i < 16; i++) {
		const raster = ZIGZAG_4X4[i];
		const w = coefs[pos + raster];
		const level = (Math.imul(w < 0 ? -w : w, QUANT[scale + raster]) + offset) >> shift;
		levels[start + i] = w < 0 ? -level : level;
		if (level !== 0) count++;
	}
	return count;
}

function quantiseDc(w: number, qp: number, rounding: number): number {
	const shift = 16 + ((qp / 6) | 0);
	const level =
		(Math.imul(w < 0 ? -w : w, QUANT[(qp % 6) << 4]) + (rounding << (shift - 6))) >> shift;
	return w < 0 ? -level : level;
}

/** Transform and quantise the 16 DCs (by `ras`) of an Intra16x16 macroblock. */
export function forwardLumaDc(
	dc: Int32Array,
	qp: number,
	rounding: number,
	levels: Int16Array,
	start: number
): number {
	matrix.set(dc);
	hadamard4x4(matrix);
	let count = 0;
	for (let i = 0; i < 16; i++) {
		const level = quantiseDc((matrix[ZIGZAG_4X4[i]] + 1) >> 1, qp, rounding);
		levels[start + i] = level;
		if (level !== 0) count++;
	}
	return count;
}

/** Transform and quantise the four DCs of one chroma plane. `qp` is the chroma QP. */
export function forwardChromaDc(
	dc: Int32Array,
	qp: number,
	rounding: number,
	levels: Int16Array,
	start: number
): number {
	const a = dc[0];
	const b = dc[1];
	const c = dc[2];
	const d = dc[3];
	levels[start] = quantiseDc(a + b + c + d, qp, rounding);
	levels[start + 1] = quantiseDc(a - b + c - d, qp, rounding);
	levels[start + 2] = quantiseDc(a + b - c - d, qp, rounding);
	levels[start + 3] = quantiseDc(a - b - c + d, qp, rounding);
	let count = 0;
	for (let i = 0; i < 4; i++) if (levels[start + i] !== 0) count++;
	return count;
}

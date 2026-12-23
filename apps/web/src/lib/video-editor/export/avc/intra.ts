/**
 * H.264 intra prediction (8.3). Every function reads the neighbouring samples from `src`, a plane
 * from `createPlanes`, around `srcPos` and writes the prediction to `dst`, which may be the same
 * plane or any other array.
 *
 * `avail` says which neighbours may be used: see AVAILABLE_*.
 */
import { kernel } from './kernel/kernel.ts';
import { addressOf, heap, isShared, scratchBlock } from './kernel/memory.ts';

export const AVAILABLE_LEFT = 1;
export const AVAILABLE_TOP = 2;
export const AVAILABLE_TOP_RIGHT = 4;
export const AVAILABLE_TOP_LEFT = 8;

function copyOut(from: number, dst: Uint8Array, pos: number, stride: number, size: number): void {
	for (let y = 0; y < size; y++)
		for (let x = 0; x < size; x++) dst[pos + y * stride + x] = heap[from + y * size + x];
}

/** Intra4x4PredMode 0..8. */
export function predictIntra4x4(
	src: Uint8Array,
	srcPos: number,
	srcStride: number,
	dst: Uint8Array,
	dstPos: number,
	dstStride: number,
	mode: number,
	avail: number
): void {
	const from = addressOf(src, srcPos);
	if (isShared(dst)) {
		kernel().predictIntra4x4(from, srcStride, dst.byteOffset + dstPos, dstStride, mode, avail);
		return;
	}
	const block = scratchBlock('intra', 256);
	kernel().predictIntra4x4(from, srcStride, block, 4, mode, avail);
	copyOut(block, dst, dstPos, dstStride, 4);
}

/** Intra16x16PredMode: 0 vertical, 1 horizontal, 2 DC, 3 plane. */
export function predictIntra16x16(
	src: Uint8Array,
	srcPos: number,
	srcStride: number,
	dst: Uint8Array,
	dstPos: number,
	dstStride: number,
	mode: number,
	avail: number
): void {
	const from = addressOf(src, srcPos);
	if (isShared(dst)) {
		kernel().predictIntra16x16(from, srcStride, dst.byteOffset + dstPos, dstStride, mode, avail);
		return;
	}
	const block = scratchBlock('intra', 256);
	kernel().predictIntra16x16(from, srcStride, block, 16, mode, avail);
	copyOut(block, dst, dstPos, dstStride, 16);
}

/** intra_chroma_pred_mode of one plane: 0 DC, 1 horizontal, 2 vertical, 3 plane. */
export function predictIntraChroma(
	src: Uint8Array,
	srcPos: number,
	srcStride: number,
	dst: Uint8Array,
	dstPos: number,
	dstStride: number,
	mode: number,
	avail: number
): void {
	const from = addressOf(src, srcPos);
	if (isShared(dst)) {
		kernel().predictIntraChroma(from, srcStride, dst.byteOffset + dstPos, dstStride, mode, avail);
		return;
	}
	const block = scratchBlock('intra', 256);
	kernel().predictIntraChroma(from, srcStride, block, 8, mode, avail);
	copyOut(block, dst, dstPos, dstStride, 8);
}

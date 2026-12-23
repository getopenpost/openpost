/**
 * Ported from FreeCut (MIT) — maps a decoded peak array onto the pixel
 * width of a timeline clip for the item's source window.
 */

import type { WaveformData } from './waveform-client';

const PEAK_BLOCK_SIZE = 64;
const PEAK_SUPERBLOCK_BLOCKS = 64;
const PEAK_SUPERBLOCK_SIZE = PEAK_BLOCK_SIZE * PEAK_SUPERBLOCK_BLOCKS; // 4096 samples

interface PeakBlockIndex {
	blocks: Float32Array;
	superBlocks: Float32Array;
	indexedSamples: number;
}

const peakBlockIndexes = new WeakMap<Float32Array, PeakBlockIndex>();

function blockIndex(waveform: WaveformData): PeakBlockIndex {
	const peaks = waveform.peaks;
	let index = peakBlockIndexes.get(peaks);
	if (!index) {
		const blockCount = Math.ceil(peaks.length / PEAK_BLOCK_SIZE);
		index = {
			blocks: new Float32Array(blockCount),
			superBlocks: new Float32Array(Math.ceil(blockCount / PEAK_SUPERBLOCK_BLOCKS)),
			indexedSamples: 0
		};
		peakBlockIndexes.set(peaks, index);
	}
	const loadedSamples = Math.min(peaks.length, waveform.loadedSamples);
	if (index.indexedSamples < loadedSamples) {
		const blocks = index.blocks;
		const superBlocks = index.superBlocks;
		let sample = index.indexedSamples;
		// Finish any partial block left by incremental streaming chunks.
		const partialOffset = sample & (PEAK_BLOCK_SIZE - 1);
		if (partialOffset !== 0) {
			const block = sample >>> 6;
			const end = Math.min(loadedSamples, (block + 1) << 6);
			let max = blocks[block]!;
			for (; sample < end; sample++) {
				const v = peaks[sample]!;
				if (v > max) max = v;
			}
			blocks[block] = max;
			const sb = block >>> 6;
			if (max > superBlocks[sb]!) superBlocks[sb] = max;
		}
		// Fast path over aligned 64-sample blocks.
		const fullEnd = loadedSamples & ~(PEAK_BLOCK_SIZE - 1);
		while (sample < fullEnd) {
			const block = sample >>> 6;
			let max = 0;
			const end = sample + PEAK_BLOCK_SIZE;
			for (; sample < end; sample++) {
				const v = peaks[sample]!;
				if (v > max) max = v;
			}
			blocks[block] = max;
			const sb = block >>> 6;
			if (max > superBlocks[sb]!) superBlocks[sb] = max;
		}
		// Remaining tail samples.
		if (sample < loadedSamples) {
			const block = sample >>> 6;
			let max = blocks[block]!;
			for (; sample < loadedSamples; sample++) {
				const v = peaks[sample]!;
				if (v > max) max = v;
			}
			blocks[block] = max;
			const sb = block >>> 6;
			if (max > superBlocks[sb]!) superBlocks[sb] = max;
		}
		index.indexedSamples = loadedSamples;
	}
	return index;
}

function maxPeakInRange(
	peaks: Float32Array,
	index: PeakBlockIndex,
	firstBucket: number,
	lastBucket: number
): number {
	let from = firstBucket < 0 ? 0 : firstBucket;
	const to = lastBucket >= peaks.length ? peaks.length - 1 : lastBucket;
	if (from > to) return 0;
	const blocks = index.blocks;
	const superBlocks = index.superBlocks;
	let max = 0;
	while (from <= to && (from & (PEAK_BLOCK_SIZE - 1)) !== 0) {
		const v = peaks[from]!;
		if (v > max) max = v;
		from += 1;
	}
	while (from + PEAK_BLOCK_SIZE - 1 <= to && (from & (PEAK_SUPERBLOCK_SIZE - 1)) !== 0) {
		const v = blocks[from >>> 6]!;
		if (v > max) max = v;
		from += PEAK_BLOCK_SIZE;
	}
	while (from + PEAK_SUPERBLOCK_SIZE - 1 <= to) {
		const v = superBlocks[from >>> 12]!;
		if (v > max) max = v;
		from += PEAK_SUPERBLOCK_SIZE;
	}
	while (from + PEAK_BLOCK_SIZE - 1 <= to) {
		const v = blocks[from >>> 6]!;
		if (v > max) max = v;
		from += PEAK_BLOCK_SIZE;
	}
	while (from <= to) {
		const v = peaks[from]!;
		if (v > max) max = v;
		from += 1;
	}
	return max;
}

export function peaksForWindow(
	waveform: WaveformData,
	startSourceFrame: number,
	endSourceFrame: number,
	fps: number,
	widthPx: number
): Float32Array {
	const columns = Math.max(1, Math.floor(widthPx));
	const output = new Float32Array(columns * 2);
	const sourceDurationFrames = Math.max(1, endSourceFrame - startSourceFrame);
	const index = blockIndex(waveform);
	const peaks = waveform.peaks;
	const peaksLast = peaks.length - 1;
	const scale = waveform.samplesPerSecond / fps;
	const stepFrames = sourceDurationFrames / columns;
	for (let column = 0; column < columns; column++) {
		const firstBucket = Math.floor((startSourceFrame + column * stepFrames) * scale);
		const lastBucket = Math.ceil((startSourceFrame + (column + 1) * stepFrames) * scale) - 1;
		let max = 0;
		if (lastBucket >= 0 && firstBucket <= peaksLast) {
			max = maxPeakInRange(peaks, index, firstBucket, lastBucket);
		}
		output[column * 2] = -max;
		output[column * 2 + 1] = max;
	}
	return output;
}

/** Map non-linear timeline columns onto exact source-frame boundary pairs. */
export function peaksForMappedWindow(
	waveform: WaveformData,
	sourceFrameBoundaries: Float64Array,
	fps: number
): Float32Array {
	const columns = Math.max(0, sourceFrameBoundaries.length - 1);
	const output = new Float32Array(columns * 2);
	if (columns === 0 || !(fps > 0)) return output;

	const index = blockIndex(waveform);
	const peaks = waveform.peaks;
	const peaksLast = peaks.length - 1;
	const scale = waveform.samplesPerSecond / fps;
	for (let column = 0; column < columns; column += 1) {
		const firstFrame = sourceFrameBoundaries[column] ?? 0;
		const secondFrame = sourceFrameBoundaries[column + 1] ?? firstFrame;
		const lowFrame = firstFrame < secondFrame ? firstFrame : secondFrame;
		const highFrame = firstFrame < secondFrame ? secondFrame : firstFrame;
		const firstBucket = Math.floor(lowFrame * scale);
		const lastBucket = Math.max(firstBucket, Math.ceil(highFrame * scale) - 1);
		let max = 0;
		if (lastBucket >= 0 && firstBucket <= peaksLast) {
			max = maxPeakInRange(peaks, index, firstBucket, lastBucket);
		}
		output[column * 2] = -max;
		output[column * 2 + 1] = max;
	}
	return output;
}

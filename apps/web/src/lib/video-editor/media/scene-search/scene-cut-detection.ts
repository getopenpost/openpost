/**
 * Scene cut detection via metadata packet indexing, batched WebCodecs keyframe
 * scanning, and full-frame adaptive confirmation over merged flagged GOPs.
 *
 * Unchanged static GOPs with no delta-packet anomalies decode only their
 * keyframe. Flagged GOPs (keyframe change, early keyframe, packet-size spike,
 * or trailing tail) decode every frame with context on both sides and run the
 * exact same `classifyAdaptiveSceneCuts` detector as full-file decoding.
 */

import {
	CanvasSink,
	EncodedPacketSink,
	type EncodedPacket,
	type InputVideoTrack
} from 'mediabunny';
import {
	classifyAdaptiveSceneCuts,
	compareFrameFeatures,
	extractFrameFeatures,
	type AdaptiveFrameScore,
	type FrameFeatures
} from './adaptive-scene-detector';
import type { SceneCut } from './scene-types';

export const SCENE_FEATURE_WIDTH = 96;
const KEYFRAME_BATCH = 16;
const DECODE_QUEUE_HIGH_WATER = 16;
/** Visual delta between adjacent keyframes that flags the GOP for full-frame confirmation. */
const KEYFRAME_CHANGE_THRESHOLD = 12;
/** Slightly lower threshold when the encoder inserted an early keyframe before the usual GOP cadence. */
const EARLY_KEYFRAME_CHANGE_THRESHOLD = 8;
/**
 * Delta-packet size spike ratio relative to the local 80th-percentile neighbor
 * packet size (P-frame baseline). Derived from x264 scenecut=0 and CBR fixed-GOP
 * output so intra-coded cut frames inside A-B-A GOPs are flagged while regular
 * B/P cadence is ignored.
 */
const PACKET_SPIKE_RATIO = 2.2;
const PACKET_BASELINE_FLOOR_BYTES = 16;
const PACKET_WINDOW_RADIUS = 15;
/** Context frames/packets decoded past a flagged range boundary for adaptive window + flash checks. */
const CONTEXT_FRAMES = 6;
const CONTEXT_PACKETS = 12;

export interface GopMetadata {
	startTime: number;
	endTime: number;
	decodeIndex: number;
	packetCount: number;
	keyPacket: EncodedPacket;
}

export interface DeltaPacketMetadata {
	timestamp: number;
	byteLength: number;
	gopIndex: number;
	offsetInGop: number;
}

export interface GopRange {
	startGop: number;
	endGop: number;
}

export interface SceneCutDetectionStats {
	totalGops: number;
	flaggedGops: number;
	decodedFrames: number;
	totalPackets: number;
}

export function drawRotatedFrame(
	context: OffscreenCanvasRenderingContext2D,
	source: CanvasImageSource,
	width: number,
	height: number,
	rotation: number
): void {
	const turns = ((Math.round(rotation / 90) % 4) + 4) % 4;
	if (turns === 0) {
		context.drawImage(source, 0, 0, width, height);
		return;
	}
	context.save();
	if (turns === 1) {
		context.translate(width, 0);
		context.rotate(Math.PI / 2);
		context.drawImage(source, 0, 0, height, width);
	} else if (turns === 2) {
		context.translate(width, height);
		context.rotate(Math.PI);
		context.drawImage(source, 0, 0, width, height);
	} else {
		context.translate(0, height);
		context.rotate(-Math.PI / 2);
		context.drawImage(source, 0, 0, height, width);
	}
	context.restore();
}

function medianValue(values: readonly number[]): number {
	if (values.length === 0) return 0;
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.floor(sorted.length / 2)]!;
}

/**
 * Flag candidate GOPs using keyframe visual deltas, early-keyframe spacing,
 * metadata-only delta packet size anomalies, and the trailing tail GOP, then
 * merge neighboring flagged GOPs into contiguous decode ranges.
 */
export function flagCandidateGops(
	gops: readonly GopMetadata[],
	keyFeatures: readonly (FrameFeatures | null)[],
	deltaPackets: readonly DeltaPacketMetadata[],
	durationSec: number
): GopRange[] {
	if (gops.length === 0) return [];
	if (gops.length === 1) return [{ startGop: 0, endGop: 0 }];

	const flagged = new Array<boolean>(gops.length).fill(false);

	const gaps: number[] = [];
	for (let i = 1; i < gops.length; i++) {
		gaps.push(gops[i]!.startTime - gops[i - 1]!.startTime);
	}
	const medianGop = medianValue(gaps);

	// 1. Keyframe visual change and early-keyframe confirmation (never emits a cut without full-frame verification).
	for (let g = 0; g < gops.length - 1; g++) {
		const prev = keyFeatures[g];
		const next = keyFeatures[g + 1];
		if (!prev || !next) {
			flagged[g] = true;
			continue;
		}
		const score = compareFrameFeatures(prev, next).contentScore;
		const gap = gops[g + 1]!.startTime - gops[g]!.startTime;
		const isEarlyKeyframe = medianGop > 0 && gap < medianGop * 0.9;
		const threshold = isEarlyKeyframe ? EARLY_KEYFRAME_CHANGE_THRESHOLD : KEYFRAME_CHANGE_THRESHOLD;
		if (score >= threshold) {
			flagged[g] = true;
		}
	}

	// 2. Metadata-only delta packet size spikes catch A-B-A cutaways and multi-cut bursts inside a fixed GOP.
	const sortedDeltas = [...deltaPackets].sort((a, b) => a.timestamp - b.timestamp);
	const neighbors: number[] = [];
	for (let i = 0; i < sortedDeltas.length; i++) {
		const packet = sortedDeltas[i]!;
		neighbors.length = 0;
		const lo = Math.max(0, i - PACKET_WINDOW_RADIUS);
		const hi = Math.min(sortedDeltas.length - 1, i + PACKET_WINDOW_RADIUS);
		for (let j = lo; j <= hi; j++) {
			if (Math.abs(j - i) < 2) continue;
			neighbors.push(sortedDeltas[j]!.byteLength);
		}
		if (neighbors.length === 0) continue;
		neighbors.sort((a, b) => a - b);
		const p80 = Math.max(
			PACKET_BASELINE_FLOOR_BYTES,
			neighbors[Math.floor(0.8 * (neighbors.length - 1))]!
		);
		if (packet.byteLength >= p80 * PACKET_SPIKE_RATIO) {
			flagged[packet.gopIndex] = true;
			// A spike in the opening frames of a GOP needs context frames from the prior GOP.
			if (packet.offsetInGop < CONTEXT_FRAMES && packet.gopIndex > 0) {
				flagged[packet.gopIndex - 1] = true;
			}
		}
	}

	// 3. The final GOP has no following keyframe to compare against; decode it when non-trivial.
	const lastGop = gops[gops.length - 1]!;
	if (durationSec - lastGop.startTime > 0.25) {
		flagged[gops.length - 1] = true;
	}

	// 4. Bridge tiny unflagged gaps that would be decoded as context tail anyway, then merge into ranges.
	for (let g = 1; g < gops.length - 1; g++) {
		if (
			!flagged[g] &&
			flagged[g - 1] &&
			flagged[g + 1] &&
			gops[g]!.packetCount <= CONTEXT_PACKETS
		) {
			flagged[g] = true;
		}
	}

	const ranges: GopRange[] = [];
	let rangeStart = -1;
	for (let g = 0; g < gops.length; g++) {
		if (flagged[g]) {
			if (rangeStart === -1) rangeStart = g;
		} else if (rangeStart !== -1) {
			ranges.push({ startGop: rangeStart, endGop: g - 1 });
			rangeStart = -1;
		}
	}
	if (rangeStart !== -1) {
		ranges.push({ startGop: rangeStart, endGop: gops.length - 1 });
	}
	return ranges;
}

export async function decodeKeyframesBatched(
	track: InputVideoTrack,
	config: VideoDecoderConfig,
	timestamps: readonly number[],
	state: { aborted: boolean },
	onFrame: (timestamp: number, frame: VideoFrame, index: number) => Promise<void> | void
): Promise<void> {
	const packetSink = new EncodedPacketSink(track);
	const keyOptions = { verifyKeyPackets: true };
	const decodedQueue: Array<{ timestamp: number; index: number; frame: VideoFrame }> = [];
	const pendingMeta: Array<{ timestamp: number; index: number }> = [];
	let failure: DOMException | null = null;
	const decoder = new VideoDecoder({
		output: (frame) => {
			const meta = pendingMeta.shift();
			if (!meta || state.aborted) {
				frame.close();
				return;
			}
			decodedQueue.push({ ...meta, frame });
		},
		error: (error) => {
			failure = error;
		}
	});
	try {
		decoder.configure(config);
		for (let offset = 0; offset < timestamps.length && !state.aborted; offset += KEYFRAME_BATCH) {
			const batchEnd = Math.min(timestamps.length, offset + KEYFRAME_BATCH);
			for (let index = offset; index < batchEnd && !state.aborted; index++) {
				const ts = timestamps[index]!;
				const packet = await packetSink.getKeyPacket(ts, keyOptions);
				if (!packet) continue;
				pendingMeta.push({ timestamp: packet.timestamp, index });
				decoder.decode(packet.toEncodedVideoChunk());
			}
			if (state.aborted) break;
			await decoder.flush();
			if (failure) throw failure;
			while (decodedQueue.length > 0 && !state.aborted) {
				const item = decodedQueue.shift()!;
				try {
					await onFrame(item.timestamp, item.frame, item.index);
				} finally {
					item.frame.close();
				}
			}
		}
	} finally {
		for (const item of decodedQueue.splice(0)) item.frame.close();
		if (decoder.state !== 'closed') decoder.close();
	}
}

async function waitForDequeue(decoder: VideoDecoder): Promise<void> {
	if (decoder.state !== 'configured' || decoder.decodeQueueSize < DECODE_QUEUE_HIGH_WATER) return;
	await new Promise<void>((resolve) => {
		const timer = setTimeout(() => {
			decoder.removeEventListener('dequeue', onDequeue);
			resolve();
		}, 250);
		const onDequeue = () => {
			clearTimeout(timer);
			decoder.removeEventListener('dequeue', onDequeue);
			resolve();
		};
		decoder.addEventListener('dequeue', onDequeue, { once: true });
	});
}

async function decodeRangeAndClassify(
	track: InputVideoTrack,
	config: VideoDecoderConfig,
	gops: readonly GopMetadata[],
	allPacketSequences: readonly number[],
	range: GopRange,
	durationSec: number,
	featureContext: OffscreenCanvasRenderingContext2D,
	featureWidth: number,
	featureHeight: number,
	rotation: number,
	state: { aborted: boolean }
): Promise<{ cuts: SceneCut[]; decodedFrames: number }> {
	const packetSink = new EncodedPacketSink(track);
	const startGop = gops[range.startGop]!;
	const startPacket = await packetSink.getKeyPacket(startGop.startTime, { verifyKeyPackets: true });
	if (!startPacket) return { cuts: [], decodedFrames: 0 };

	const nextGop = range.endGop + 1 < gops.length ? gops[range.endGop + 1]! : null;
	const stopDecodeIndex = nextGop
		? Math.min(allPacketSequences.length, nextGop.decodeIndex + CONTEXT_PACKETS)
		: allPacketSequences.length;
	const stopSequence =
		stopDecodeIndex < allPacketSequences.length
			? allPacketSequences[stopDecodeIndex]!
			: Number.POSITIVE_INFINITY;

	const scores: AdaptiveFrameScore[] = [];
	let previous: FrameFeatures | null = null;
	let twoFramesBack: FrameFeatures | null = null;
	let decodedFrames = 0;
	let contextAfterBoundary = 0;
	let failure: DOMException | null = null;

	const decoder = new VideoDecoder({
		output: (frame) => {
			try {
				if (state.aborted) return;
				const timeSec = frame.timestamp / 1_000_000;
				if (timeSec < startGop.startTime - 0.002) return;
				if (nextGop && timeSec > nextGop.startTime + 0.002) {
					contextAfterBoundary += 1;
					if (contextAfterBoundary > CONTEXT_FRAMES) return;
				}
				drawRotatedFrame(featureContext, frame, featureWidth, featureHeight, rotation);
				const pixels = featureContext.getImageData(0, 0, featureWidth, featureHeight).data;
				const current = extractFrameFeatures(pixels, featureWidth, featureHeight);
				if (previous) {
					if (twoFramesBack && scores.length > 0) {
						scores[scores.length - 1]!.returnScore = compareFrameFeatures(
							twoFramesBack,
							current
						).contentScore;
					}
					scores.push({
						frameIndex: decodedFrames,
						time: timeSec,
						...compareFrameFeatures(previous, current)
					});
				}
				twoFramesBack = previous;
				previous = current;
				decodedFrames += 1;
			} finally {
				frame.close();
			}
		},
		error: (error) => {
			failure = error;
		}
	});

	try {
		decoder.configure(config);
		for await (const packet of packetSink.packets(startPacket)) {
			if (state.aborted || failure) break;
			if (packet.sequenceNumber >= stopSequence) break;
			if (decoder.decodeQueueSize >= DECODE_QUEUE_HIGH_WATER) {
				await waitForDequeue(decoder);
				if (state.aborted || failure) break;
			}
			decoder.decode(packet.toEncodedVideoChunk());
		}
		if (!state.aborted && !failure) {
			await decoder.flush();
		}
		if (failure) throw failure;
	} finally {
		if (decoder.state !== 'closed') decoder.close();
	}

	if (state.aborted || scores.length < 3) {
		return { cuts: [], decodedFrames };
	}

	const rangeMinTime = range.startGop === 0 ? 0 : startGop.startTime - 0.002;
	const rangeMaxTime = nextGop ? nextGop.startTime + 0.002 : durationSec;
	const detected = classifyAdaptiveSceneCuts(scores).filter(
		(cut) => cut.time >= rangeMinTime && cut.time <= rangeMaxTime
	);
	return { cuts: detected, decodedFrames };
}

export async function detectSceneCutsFast(
	track: InputVideoTrack,
	config: VideoDecoderConfig,
	durationSec: number,
	featureWidth: number,
	featureHeight: number,
	rotation: number,
	state: { aborted: boolean },
	onProgress?: (percent: number) => void
): Promise<{
	cuts: SceneCut[];
	keyframes: EncodedPacket[];
	stats: SceneCutDetectionStats;
} | null> {
	const packetSink = new EncodedPacketSink(track);
	const gops: GopMetadata[] = [];
	const deltaPackets: DeltaPacketMetadata[] = [];
	const allPacketSequences: number[] = [];

	let decodeIndex = 0;
	for await (const packet of packetSink.packets(undefined, undefined, { metadataOnly: true })) {
		if (state.aborted) return null;
		allPacketSequences.push(packet.sequenceNumber);
		if (packet.type === 'key') {
			if (gops.length > 0) {
				const prevGop = gops[gops.length - 1]!;
				prevGop.endTime = packet.timestamp;
				prevGop.packetCount = decodeIndex - prevGop.decodeIndex;
			}
			gops.push({
				startTime: packet.timestamp,
				endTime: durationSec,
				decodeIndex,
				packetCount: 0,
				keyPacket: packet
			});
		} else if (gops.length > 0) {
			const gopIndex = gops.length - 1;
			deltaPackets.push({
				timestamp: packet.timestamp,
				byteLength: packet.byteLength,
				gopIndex,
				offsetInGop: decodeIndex - gops[gopIndex]!.decodeIndex
			});
		}
		decodeIndex += 1;
	}
	if (gops.length === 0) return null;
	gops[gops.length - 1]!.packetCount = decodeIndex - gops[gops.length - 1]!.decodeIndex;

	const featureCanvas = new OffscreenCanvas(featureWidth, featureHeight);
	const featureContext = featureCanvas.getContext('2d', { alpha: false, willReadFrequently: true });
	if (!featureContext) return null;

	const keyFeatures: Array<FrameFeatures | null> = new Array(gops.length).fill(null);
	let decodedFrames = 0;
	if (gops.length >= 2) {
		const keyTimestamps = gops.map((gop) => gop.startTime);
		await decodeKeyframesBatched(
			track,
			config,
			keyTimestamps,
			state,
			(_timestamp, frame, index) => {
				drawRotatedFrame(featureContext, frame, featureWidth, featureHeight, rotation);
				const pixels = featureContext.getImageData(0, 0, featureWidth, featureHeight).data;
				keyFeatures[index] = extractFrameFeatures(pixels, featureWidth, featureHeight);
				decodedFrames += 1;
				if (onProgress && (index <= 3 || index % 8 === 0)) {
					onProgress(Math.min(40, Math.floor(((index + 1) / keyTimestamps.length) * 40)));
				}
			}
		);
		if (state.aborted) return null;
	}

	const ranges = flagCandidateGops(gops, keyFeatures, deltaPackets, durationSec);
	const flaggedGops = ranges.reduce((sum, r) => sum + (r.endGop - r.startGop + 1), 0);
	const cuts: SceneCut[] = [];

	for (let i = 0; i < ranges.length && !state.aborted; i++) {
		const rangeResult = await decodeRangeAndClassify(
			track,
			config,
			gops,
			allPacketSequences,
			ranges[i]!,
			durationSec,
			featureContext,
			featureWidth,
			featureHeight,
			rotation,
			state
		);
		decodedFrames += rangeResult.decodedFrames;
		for (const cut of rangeResult.cuts) cuts.push(cut);
		onProgress?.(40 + Math.round(((i + 1) / ranges.length) * 59));
	}

	cuts.sort((a, b) => a.time - b.time);
	// Deduplicate any cut detected at the shared boundary of two separate ranges.
	const deduped: SceneCut[] = [];
	for (const cut of cuts) {
		const prev = deduped[deduped.length - 1];
		if (prev && cut.time - prev.time < 0.05) {
			if (cut.score > prev.score) deduped[deduped.length - 1] = cut;
		} else {
			deduped.push(cut);
		}
	}

	onProgress?.(100);
	return {
		cuts: deduped,
		keyframes: gops.map((gop) => gop.keyPacket),
		stats: {
			totalGops: gops.length,
			flaggedGops,
			decodedFrames,
			totalPackets: decodeIndex
		}
	};
}

/** Reference full-decode scene detector (decodes every frame via CanvasSink). */
export async function detectSceneCutsReference(
	track: InputVideoTrack,
	durationSec: number,
	state: { aborted: boolean },
	onProgress?: (percent: number) => void
): Promise<SceneCut[]> {
	const adaptiveSink = new CanvasSink(track, { width: SCENE_FEATURE_WIDTH, poolSize: 1 });
	const scores: AdaptiveFrameScore[] = [];
	let previous: FrameFeatures | null = null;
	let twoFramesBack: FrameFeatures | null = null;
	let decoded = 0;
	for await (const wrapped of adaptiveSink.canvases()) {
		if (state.aborted) return [];
		const context = wrapped.canvas.getContext('2d', { willReadFrequently: true });
		if (!context) throw new Error('Unable to read scene-analysis frames');
		const pixels = context.getImageData(0, 0, wrapped.canvas.width, wrapped.canvas.height).data;
		const current = extractFrameFeatures(pixels, wrapped.canvas.width, wrapped.canvas.height);
		if (previous) {
			if (twoFramesBack && scores.length > 0) {
				scores[scores.length - 1]!.returnScore = compareFrameFeatures(
					twoFramesBack,
					current
				).contentScore;
			}
			scores.push({
				frameIndex: decoded,
				time: wrapped.timestamp,
				...compareFrameFeatures(previous, current)
			});
		}
		twoFramesBack = previous;
		previous = current;
		decoded += 1;
		if (onProgress && (decoded <= 3 || decoded % 12 === 0)) {
			onProgress(Math.min(99, Math.floor((wrapped.timestamp / durationSec) * 100)));
		}
	}
	onProgress?.(100);
	return classifyAdaptiveSceneCuts(scores);
}

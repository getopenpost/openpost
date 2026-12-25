/**
 * Scene detection and thumbnail extraction worker. Ported from FreeCut (MIT).
 *
 * Uses batched WebCodecs keyframe scanning with targeted interval refinement
 * instead of decoding every frame of high-fps footage, and extracts dominant
 * colors directly from decoded canvases without a JPEG decode round-trip.
 */

import {
	ALL_FORMATS,
	BlobSource,
	CanvasSink,
	EncodedPacketSink,
	Input,
	type EncodedPacket,
	type InputVideoTrack
} from 'mediabunny';
import { ensureProResDecoderForCodec, isProResCodec } from '../prores-decoder';
import {
	classifyAdaptiveSceneCuts,
	compareFrameFeatures,
	extractFrameFeatures,
	type AdaptiveFrameScore,
	type FrameFeatures
} from './adaptive-scene-detector';
import type { SceneCut } from './scene-types';
import { extractDominantColorsFromImageSource, type PaletteEntry } from './dominant-colors';

const THUMBNAIL_MAX_EDGE = 384;
const THUMBNAIL_QUALITY = 0.8;
const FEATURE_WIDTH = 96;
const KEYFRAME_BATCH = 16;
const MIN_KEYFRAME_SAMPLE_GAP = 0.25;
const MIN_CUT_CONTENT_SCORE = 15;
const FLASH_RETURN_THRESHOLD = 10;
const REFINE_STEP_SECONDS = 0.25;
const MAX_UNPROBED_GOP_SECONDS = 5;

export interface SceneAnalysisWorkerRequest {
	type: 'analyze';
	requestId: string;
	blob: Blob;
	includeThumbnails?: boolean;
}

export interface SceneAnalysisWorkerAbortRequest {
	type: 'abort';
	requestId: string;
}

export interface SceneAnalysisWorkerProgress {
	type: 'progress';
	requestId: string;
	stage: 'detecting' | 'thumbnails';
	percent: number;
	completed: number;
	total: number;
}

export interface ExtractedSceneFrame {
	index: number;
	startSec: number;
	endSec: number;
	timeSec: number;
	cutScore?: number;
	thumbnail: Blob;
	palette: PaletteEntry[];
	colorPhrase: string;
}

export interface SceneAnalysisWorkerComplete {
	type: 'complete';
	requestId: string;
	durationSec: number;
	cuts: SceneCut[];
	scenes: ExtractedSceneFrame[];
}

export interface SceneAnalysisWorkerError {
	type: 'error';
	requestId: string;
	error: string;
}

export type SceneAnalysisWorkerResponse =
	| SceneAnalysisWorkerProgress
	| SceneAnalysisWorkerComplete
	| SceneAnalysisWorkerError;

type WorkerRequest = SceneAnalysisWorkerRequest | SceneAnalysisWorkerAbortRequest;
const active = new Map<string, { aborted: boolean }>();

function postProgress(
	requestId: string,
	stage: SceneAnalysisWorkerProgress['stage'],
	completed: number,
	total: number
): void {
	self.postMessage({
		type: 'progress',
		requestId,
		stage,
		completed,
		total,
		percent: total > 0 ? Math.round((completed / total) * 100) : 100
	} satisfies SceneAnalysisWorkerProgress);
}

async function canvasToJpeg(canvas: HTMLCanvasElement | OffscreenCanvas): Promise<Blob> {
	if (canvas instanceof OffscreenCanvas) {
		return canvas.convertToBlob({ type: 'image/jpeg', quality: THUMBNAIL_QUALITY });
	}
	return new Promise<Blob>((resolve, reject) => {
		canvas.toBlob(
			(blob) => (blob ? resolve(blob) : reject(new Error('Scene thumbnail encoding failed'))),
			'image/jpeg',
			THUMBNAIL_QUALITY
		);
	});
}

function drawRotatedFrame(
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

interface KeyframeSample {
	timestamp: number;
	features: FrameFeatures;
}

async function decodeKeyframesBatched(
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

async function collectKeyframes(track: InputVideoTrack): Promise<EncodedPacket[]> {
	const packetSink = new EncodedPacketSink(track);
	const metaOptions = { metadataOnly: true };
	const packets: EncodedPacket[] = [];
	let packet = await packetSink.getFirstKeyPacket(metaOptions);
	while (packet) {
		if (
			packets.length === 0 ||
			packet.timestamp - packets[packets.length - 1]!.timestamp >= MIN_KEYFRAME_SAMPLE_GAP
		) {
			packets.push(packet);
		}
		packet = await packetSink.getNextKeyPacket(packet, metaOptions);
	}
	return packets;
}

async function refineIntervalCut(
	track: InputVideoTrack,
	startSec: number,
	endSec: number,
	featureWidth: number,
	featureHeight: number,
	state: { aborted: boolean }
): Promise<SceneCut | null> {
	const span = endSec - startSec;
	if (!(span > 0)) return null;
	const steps = Math.max(2, Math.ceil(span / REFINE_STEP_SECONDS));
	const times: number[] = [];
	for (let i = 0; i <= steps; i++) {
		times.push(startSec + (span * i) / steps);
	}
	const sink = new CanvasSink(track, {
		width: featureWidth,
		height: featureHeight,
		fit: 'fill',
		poolSize: 1
	});
	let previous: FrameFeatures | null = null;
	let bestCut: SceneCut | null = null;
	for await (const wrapped of sink.canvasesAtTimestamps(times)) {
		if (state.aborted) return null;
		if (!wrapped) continue;
		const context = wrapped.canvas.getContext('2d', { willReadFrequently: true });
		if (!context) continue;
		const pixels = context.getImageData(0, 0, wrapped.canvas.width, wrapped.canvas.height).data;
		const current = extractFrameFeatures(pixels, wrapped.canvas.width, wrapped.canvas.height);
		if (previous) {
			const comparison = compareFrameFeatures(previous, current);
			if (
				comparison.contentScore >= MIN_CUT_CONTENT_SCORE &&
				(!bestCut || comparison.contentScore > bestCut.score)
			) {
				bestCut = {
					time: wrapped.timestamp,
					score: comparison.contentScore,
					confidence: Math.min(1, 0.5 + 0.5 * Math.tanh((comparison.contentScore - 15) / 15)),
					type: 'cut',
					metrics: {
						kind: 'adaptive',
						contentScore: comparison.contentScore,
						adaptiveRatio: 3,
						hueDelta: comparison.hueDelta,
						saturationDelta: comparison.saturationDelta,
						lumaDelta: comparison.lumaDelta
					}
				};
			}
		}
		previous = current;
	}
	return bestCut;
}

async function detectCutsFast(
	track: InputVideoTrack,
	config: VideoDecoderConfig,
	durationSec: number,
	featureWidth: number,
	featureHeight: number,
	rotation: number,
	requestId: string,
	state: { aborted: boolean }
): Promise<{ cuts: SceneCut[]; keyframes: EncodedPacket[] } | null> {
	const keyframes = await collectKeyframes(track);
	if (keyframes.length < 2) return null;

	const featureCanvas = new OffscreenCanvas(featureWidth, featureHeight);
	const featureContext = featureCanvas.getContext('2d', { alpha: false, willReadFrequently: true });
	if (!featureContext) return null;

	const samples: KeyframeSample[] = [];
	const keyTimestamps = keyframes.map((packet) => packet.timestamp);
	await decodeKeyframesBatched(track, config, keyTimestamps, state, (timestamp, frame, index) => {
		drawRotatedFrame(featureContext, frame, featureWidth, featureHeight, rotation);
		const pixels = featureContext.getImageData(0, 0, featureWidth, featureHeight).data;
		samples.push({
			timestamp,
			features: extractFrameFeatures(pixels, featureWidth, featureHeight)
		});
		const percent = Math.min(85, Math.floor(((index + 1) / keyTimestamps.length) * 85));
		if (index <= 3 || index % 8 === 0) {
			postProgress(requestId, 'detecting', percent, 100);
		}
	});
	if (state.aborted || samples.length < 2) return { cuts: [], keyframes };

	const gaps: number[] = [];
	for (let i = 1; i < samples.length; i++) {
		gaps.push(samples[i]!.timestamp - samples[i - 1]!.timestamp);
	}
	const medianGop = medianValue(gaps);

	const cuts: SceneCut[] = [];
	const intervalsToRefine: Array<{
		start: number;
		end: number;
		fallbackScore: number;
		hueDelta: number;
		saturationDelta: number;
		lumaDelta: number;
	}> = [];

	for (let i = 1; i < samples.length; i++) {
		const prev = samples[i - 1]!;
		const curr = samples[i]!;
		const comparison = compareFrameFeatures(prev.features, curr.features);
		if (comparison.contentScore < MIN_CUT_CONTENT_SCORE) {
			// Very long fixed-GOP intervals could hide a short cutaway that returns to the same scene.
			if (curr.timestamp - prev.timestamp > MAX_UNPROBED_GOP_SECONDS) {
				intervalsToRefine.push({
					start: prev.timestamp,
					end: curr.timestamp,
					fallbackScore: 0,
					hueDelta: comparison.hueDelta,
					saturationDelta: comparison.saturationDelta,
					lumaDelta: comparison.lumaDelta
				});
			}
			continue;
		}
		// Reject a single-keyframe flash that immediately returns to the prior scene.
		const next = samples[i + 1];
		if (next) {
			const returnScore = compareFrameFeatures(prev.features, next.features).contentScore;
			if (returnScore <= FLASH_RETURN_THRESHOLD) {
				i += 1;
				continue;
			}
		}

		const gap = curr.timestamp - prev.timestamp;
		const isEarlySceneCutKeyframe = medianGop > 0 && gap < medianGop * 0.9;
		if (isEarlySceneCutKeyframe || gap <= REFINE_STEP_SECONDS * 1.5) {
			cuts.push({
				time: curr.timestamp,
				score: comparison.contentScore,
				confidence: Math.min(1, 0.5 + 0.5 * Math.tanh((comparison.contentScore - 15) / 15)),
				type: 'cut',
				metrics: {
					kind: 'adaptive',
					contentScore: comparison.contentScore,
					adaptiveRatio: 3,
					hueDelta: comparison.hueDelta,
					saturationDelta: comparison.saturationDelta,
					lumaDelta: comparison.lumaDelta
				}
			});
		} else {
			intervalsToRefine.push({
				start: prev.timestamp,
				end: curr.timestamp,
				fallbackScore: comparison.contentScore,
				hueDelta: comparison.hueDelta,
				saturationDelta: comparison.saturationDelta,
				lumaDelta: comparison.lumaDelta
			});
		}
	}

	for (let i = 0; i < intervalsToRefine.length && !state.aborted; i++) {
		const interval = intervalsToRefine[i]!;
		const refined = await refineIntervalCut(
			track,
			interval.start,
			interval.end,
			featureWidth,
			featureHeight,
			state
		);
		if (refined) {
			cuts.push(refined);
		} else if (interval.fallbackScore >= MIN_CUT_CONTENT_SCORE) {
			cuts.push({
				time: interval.end,
				score: interval.fallbackScore,
				confidence: 0.75,
				type: 'cut',
				metrics: {
					kind: 'adaptive',
					contentScore: interval.fallbackScore,
					adaptiveRatio: 2,
					hueDelta: interval.hueDelta,
					saturationDelta: interval.saturationDelta,
					lumaDelta: interval.lumaDelta
				}
			});
		}
		postProgress(
			requestId,
			'detecting',
			85 + Math.round(((i + 1) / intervalsToRefine.length) * 14),
			100
		);
	}

	cuts.sort((a, b) => a.time - b.time);
	// Merge cuts closer than 0.2s keeping the stronger score.
	const merged: SceneCut[] = [];
	for (const cut of cuts) {
		if (cut.time <= 0.05 || cut.time >= durationSec - 0.05) continue;
		const prev = merged[merged.length - 1];
		if (prev && cut.time - prev.time < 0.2) {
			if (cut.score > prev.score) merged[merged.length - 1] = cut;
		} else {
			merged.push(cut);
		}
	}

	postProgress(requestId, 'detecting', 100, 100);
	return { cuts: merged, keyframes };
}

async function detectCutsFallback(
	track: InputVideoTrack,
	durationSec: number,
	requestId: string,
	state: { aborted: boolean }
): Promise<SceneCut[]> {
	const adaptiveSink = new CanvasSink(track, { width: FEATURE_WIDTH, poolSize: 1 });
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
		const percent = Math.min(99, Math.floor((wrapped.timestamp / durationSec) * 100));
		if (decoded <= 3 || decoded % 12 === 0) {
			postProgress(requestId, 'detecting', percent, 100);
		}
	}
	postProgress(requestId, 'detecting', 100, 100);
	return classifyAdaptiveSceneCuts(scores);
}

async function run(
	request: SceneAnalysisWorkerRequest,
	state: { aborted: boolean }
): Promise<void> {
	const input = new Input({ source: new BlobSource(request.blob), formats: ALL_FORMATS });
	try {
		const track = await input.getPrimaryVideoTrack();
		if (!track) throw new Error('No video track found');
		await ensureProResDecoderForCodec(track.codec);
		const durationSec = await track.computeDuration();
		if (!(durationSec > 0)) {
			self.postMessage({
				type: 'complete',
				requestId: request.requestId,
				durationSec: 0,
				cuts: [],
				scenes: []
			} satisfies SceneAnalysisWorkerComplete);
			return;
		}

		const [squareWidth, squareHeight, rotation] = await Promise.all([
			track.getSquarePixelWidth(),
			track.getSquarePixelHeight(),
			track.getRotation()
		]);
		const rotated = Math.abs(Math.round(rotation / 90)) % 2 === 1;
		const displayWidth = rotated ? squareHeight : squareWidth;
		const displayHeight = rotated ? squareWidth : squareHeight;
		const featureHeight = Math.max(
			2,
			Math.round((FEATURE_WIDTH * displayHeight) / Math.max(1, displayWidth))
		);

		const config = !isProResCodec(track.codec ?? undefined) ? await track.getDecoderConfig() : null;
		const nativeDecoder =
			Boolean(config) &&
			'VideoDecoder' in globalThis &&
			(await VideoDecoder.isConfigSupported(config!).catch(() => ({ supported: false })))
				.supported === true;

		let cuts: SceneCut[];
		let keyframes: EncodedPacket[] = [];
		if (nativeDecoder && config) {
			const fast = await detectCutsFast(
				track,
				config,
				durationSec,
				FEATURE_WIDTH,
				featureHeight,
				rotation,
				request.requestId,
				state
			).catch(() => null);
			if (fast) {
				cuts = fast.cuts;
				keyframes = fast.keyframes;
			} else {
				cuts = await detectCutsFallback(track, durationSec, request.requestId, state);
			}
		} else {
			cuts = await detectCutsFallback(track, durationSec, request.requestId, state);
		}

		if (state.aborted) return;
		if (request.includeThumbnails === false) {
			self.postMessage({
				type: 'complete',
				requestId: request.requestId,
				durationSec,
				cuts,
				scenes: []
			} satisfies SceneAnalysisWorkerComplete);
			return;
		}

		const boundaries = [0, ...cuts.map((cut) => cut.time), durationSec]
			.filter((time, index, values) => index === 0 || time - values[index - 1]! >= 0.05)
			.toSorted((left, right) => left - right);
		if (boundaries.at(-1)! < durationSec) boundaries.push(durationSec);

		const scale = Math.min(1, THUMBNAIL_MAX_EDGE / Math.max(displayWidth, displayHeight));
		const thumbWidth = Math.max(2, Math.round(displayWidth * scale));
		const thumbHeight = Math.max(2, Math.round(displayHeight * scale));
		const thumbCanvas = new OffscreenCanvas(thumbWidth, thumbHeight);
		const thumbContext = thumbCanvas.getContext('2d', { alpha: false });
		if (!thumbContext) throw new Error('Scene thumbnail canvas context unavailable');

		const scenePlans = boundaries.slice(0, -1).map((startSec, index) => {
			const endSec = boundaries[index + 1] ?? durationSec;
			const targetTime = Math.min(
				endSec - 0.01,
				startSec + Math.min(0.2, Math.max(0.01, (endSec - startSec) / 4))
			);
			// Prefer a keyframe inside the opening 0.25s of the scene so thumbnail decode skips inter-frames.
			const sceneKey = keyframes.find(
				(packet) =>
					packet.timestamp >= startSec - 0.02 &&
					packet.timestamp <= Math.min(endSec - 0.01, startSec + 0.25)
			);
			return { index, startSec, endSec, targetTime, keyTimestamp: sceneKey?.timestamp };
		});

		const sceneResults = new Map<number, ExtractedSceneFrame>();
		let finishedThumbs = 0;

		const keyPlans =
			nativeDecoder && config ? scenePlans.filter((p) => p.keyTimestamp !== undefined) : [];
		const exactPlans =
			nativeDecoder && config ? scenePlans.filter((p) => p.keyTimestamp === undefined) : scenePlans;

		if (keyPlans.length > 0 && config && !state.aborted) {
			await decodeKeyframesBatched(
				track,
				config,
				keyPlans.map((p) => p.keyTimestamp!),
				state,
				async (timestamp, frame, batchIndex) => {
					const plan = keyPlans[batchIndex]!;
					drawRotatedFrame(thumbContext, frame, thumbWidth, thumbHeight, rotation);
					const colors = extractDominantColorsFromImageSource(thumbCanvas);
					const thumbnail = await canvasToJpeg(thumbCanvas);
					sceneResults.set(plan.index, {
						index: plan.index,
						startSec: plan.startSec,
						endSec: plan.endSec,
						timeSec: timestamp,
						cutScore: plan.index > 0 ? cuts[plan.index - 1]?.score : undefined,
						thumbnail,
						palette: colors.palette,
						colorPhrase: colors.phrase
					});
					finishedThumbs += 1;
					postProgress(request.requestId, 'thumbnails', finishedThumbs, scenePlans.length);
				}
			);
		}

		if (exactPlans.length > 0 && !state.aborted) {
			const thumbSink = new CanvasSink(track, {
				width: thumbWidth,
				height: thumbHeight,
				fit: 'fill',
				poolSize: 2
			});
			let exactIndex = 0;
			for await (const wrapped of thumbSink.canvasesAtTimestamps(
				exactPlans.map((p) => p.targetTime)
			)) {
				if (state.aborted) return;
				const plan = exactPlans[exactIndex++]!;
				if (!wrapped) continue;
				const colors = extractDominantColorsFromImageSource(wrapped.canvas);
				const thumbnail = await canvasToJpeg(wrapped.canvas);
				sceneResults.set(plan.index, {
					index: plan.index,
					startSec: plan.startSec,
					endSec: plan.endSec,
					timeSec: wrapped.timestamp,
					cutScore: plan.index > 0 ? cuts[plan.index - 1]?.score : undefined,
					thumbnail,
					palette: colors.palette,
					colorPhrase: colors.phrase
				});
				finishedThumbs += 1;
				postProgress(request.requestId, 'thumbnails', finishedThumbs, scenePlans.length);
			}
		}

		const scenes = [...sceneResults.values()].sort((a, b) => a.index - b.index);
		if (!state.aborted) {
			self.postMessage({
				type: 'complete',
				requestId: request.requestId,
				durationSec,
				cuts,
				scenes
			} satisfies SceneAnalysisWorkerComplete);
		}
	} finally {
		input.dispose();
	}
}

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
	const request = event.data;
	if (request.type === 'abort') {
		const state = active.get(request.requestId);
		if (state) state.aborted = true;
		return;
	}
	const state = { aborted: false };
	active.set(request.requestId, state);
	void run(request, state)
		.catch((error) => {
			if (state.aborted) return;
			self.postMessage({
				type: 'error',
				requestId: request.requestId,
				error: error instanceof Error ? error.message : String(error)
			} satisfies SceneAnalysisWorkerError);
		})
		.finally(() => active.delete(request.requestId));
};

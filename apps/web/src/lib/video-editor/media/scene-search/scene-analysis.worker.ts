/**
 * Scene detection and thumbnail extraction worker. Ported from FreeCut (MIT).
 *
 * Uses metadata packet indexing, batched WebCodecs keyframe scanning, and
 * full-frame adaptive confirmation on flagged GOPs, and extracts dominant
 * colors directly from decoded canvases without a JPEG decode round-trip.
 */

import { ALL_FORMATS, BlobSource, CanvasSink, Input, type EncodedPacket } from 'mediabunny';
import { ensureProResDecoderForCodec, isProResCodec } from '../prores-decoder';
import { drawRotatedFrame } from '../rotated-frame';
import type { SceneCut } from './scene-types';
import { extractDominantColorsFromImageSource, type PaletteEntry } from './dominant-colors';
import {
	decodeKeyframesBatched,
	detectSceneCutsFast,
	detectSceneCutsReference,
	SCENE_FEATURE_WIDTH
} from './scene-cut-detection';

const THUMBNAIL_MAX_EDGE = 384;
const THUMBNAIL_QUALITY = 0.8;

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
			Math.round((SCENE_FEATURE_WIDTH * displayHeight) / Math.max(1, displayWidth))
		);

		const config = !isProResCodec(track.codec ?? undefined) ? await track.getDecoderConfig() : null;
		const nativeDecoder =
			Boolean(config) &&
			'VideoDecoder' in globalThis &&
			(await VideoDecoder.isConfigSupported(config!).catch(() => ({ supported: false })))
				.supported === true;

		const reportDetectProgress = (percent: number) =>
			postProgress(request.requestId, 'detecting', percent, 100);

		let cuts: SceneCut[];
		let keyframes: EncodedPacket[] = [];
		if (nativeDecoder && config) {
			const fast = await detectSceneCutsFast(
				track,
				config,
				durationSec,
				SCENE_FEATURE_WIDTH,
				featureHeight,
				rotation,
				state,
				reportDetectProgress
			).catch(() => null);
			if (fast) {
				cuts = fast.cuts;
				keyframes = fast.keyframes;
			} else {
				cuts = await detectSceneCutsReference(track, durationSec, state, reportDetectProgress);
			}
		} else {
			cuts = await detectSceneCutsReference(track, durationSec, state, reportDetectProgress);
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

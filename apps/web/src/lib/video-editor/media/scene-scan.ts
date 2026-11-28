/**
 * Scene scanning: find scene-cut candidates with the adaptive worker
 * detector, confirm them with local frame-pair verification when it is
 * available, and report the cuts as source-frame positions.
 */

import { ALL_FORMATS, BlobSource, CanvasSink, Input } from 'mediabunny';
import { ensureProResDecoderForCodec } from './prores-decoder';
import { resolveMediaBlob } from './import.svelte';
import { detectAdaptiveSceneCuts } from './scene-search/scene-analysis-client';
import type { SceneAnalysisProgress } from './scene-search/types';
import {
	sceneCaptionProvider,
	type CaptionModelProgress,
	type SceneCutFramePair
} from './scene-search/ai/caption-provider';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { createLogger } from '@openpost/editor-shared/workspace';

const FALLBACK_FPS = 30;
const VERIFICATION_MAX_EDGE = 480;
const logger = createLogger('SceneScan');

export interface SceneScanProgress {
	stage: SceneAnalysisProgress['stage'] | CaptionModelProgress['stage'];
	percent: number;
	completed: number;
	total: number;
}

export interface SceneScanOptions {
	/** Source fps of the timeline item using this media; falls back to media.fps. */
	sourceFps?: number;
	signal?: AbortSignal;
	onProgress?: (progress: SceneScanProgress) => void;
}

function abortError(signal: AbortSignal): Error {
	return signal.reason instanceof Error
		? signal.reason
		: new DOMException('Scene scan cancelled', 'AbortError');
}

async function canvasToVerificationJpeg(
	canvas: HTMLCanvasElement | OffscreenCanvas
): Promise<Blob> {
	const width = canvas.width;
	const height = canvas.height;
	const scale = Math.min(1, VERIFICATION_MAX_EDGE / Math.max(width, height));
	const output = new OffscreenCanvas(
		Math.max(1, Math.round(width * scale)),
		Math.max(1, Math.round(height * scale))
	);
	const context = output.getContext('2d');
	if (!context) throw new Error('Unable to capture a scene verification frame');
	context.drawImage(canvas, 0, 0, output.width, output.height);
	return output.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
}

async function captureVerificationPairs(
	media: MediaMetadata,
	cutTimes: readonly number[],
	sourceFps: number,
	signal?: AbortSignal
): Promise<SceneCutFramePair[]> {
	const blob = await resolveMediaBlob(media);
	const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
	try {
		const track = await input.getPrimaryVideoTrack();
		if (!track) throw new Error(`No video track in ${media.fileName}`);
		await ensureProResDecoderForCodec(track.codec);
		const sink = new CanvasSink(track, { poolSize: 2 });
		const adjacentFrameSeconds = Math.max(1 / Math.max(sourceFps, 1), 1 / 120);
		const pairs: SceneCutFramePair[] = [];
		for (const cutTime of cutTimes) {
			if (signal?.aborted) throw abortError(signal);
			const before = await sink.getCanvas(Math.max(0, cutTime - adjacentFrameSeconds));
			const after = await sink.getCanvas(cutTime);
			if (!before || !after) throw new Error('Unable to decode scene verification frames');
			pairs.push({
				before: await canvasToVerificationJpeg(before.canvas),
				after: await canvasToVerificationJpeg(after.canvas)
			});
		}
		return pairs;
	} finally {
		input.dispose?.();
	}
}

/** Verification refines cuts only when its model is already on this device. */
async function verificationModelCached(): Promise<boolean> {
	const { LOCAL_MODEL_CACHE_DEFINITIONS, inspectLocalModelCache } =
		await import('../local-ai/model-cache');
	const definition = LOCAL_MODEL_CACHE_DEFINITIONS.find((entry) => entry.id === 'scene-captions');
	return definition ? (await inspectLocalModelCache(definition)).downloaded : false;
}

async function scanAdaptiveSceneCuts(
	media: MediaMetadata,
	sourceFps: number,
	options: SceneScanOptions
): Promise<number[]> {
	const candidates = await detectAdaptiveSceneCuts(media, {
		signal: options.signal,
		onProgress: (progress) => options.onProgress?.(progress)
	});
	if (candidates.length === 0) return [];
	const cutTimes = candidates.map((cut) => cut.time);
	try {
		if (!(await verificationModelCached())) {
			return cutTimes.map((time) => Math.round(time * sourceFps));
		}
		const pairs = await captureVerificationPairs(media, cutTimes, sourceFps, options.signal);
		const decisions = await sceneCaptionProvider.verifySceneCuts(pairs, {
			signal: options.signal,
			onProgress: (progress) => options.onProgress?.(progress)
		});
		return cutTimes
			.filter((_, index) => decisions[index] === true)
			.map((time) => Math.round(time * sourceFps));
	} catch (error) {
		if (options.signal?.aborted) throw abortError(options.signal);
		logger.warn('Local scene verification failed; using adaptive detector candidates', error);
		return cutTimes.map((time) => Math.round(time * sourceFps));
	}
}

/**
 * Return scene-cut positions in the media's own source frames. Callers map
 * these onto a specific item with `cutFramesForItem` before splitting.
 */
export async function scanSceneCuts(
	media: MediaMetadata,
	options: SceneScanOptions = {}
): Promise<number[]> {
	const effectiveFps =
		options.sourceFps && options.sourceFps > 0
			? options.sourceFps
			: media.fps > 0
				? media.fps
				: FALLBACK_FPS;
	return scanAdaptiveSceneCuts(media, effectiveFps, options);
}

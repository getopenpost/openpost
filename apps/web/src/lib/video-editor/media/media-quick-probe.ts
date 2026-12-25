/**
 * Cheap, bounded per-file audio and visual probe shared by `media_overview`,
 * `media.goodMoments`, and `timeline.check`. Reuses cached `audio_analyze` and
 * `sound-features` before decoding anything, and persists results in OPFS
 * `agent-analysis` keyed by the file's bytes so reloads never re-decode.
 */
import { ALL_FORMATS, BlobSource, CanvasSink, Input } from 'mediabunny';
import { ensureAc3DecoderForCodec, type MediaMetadata } from '@openpost/editor-shared/media';
import {
	analysisJobKey,
	loadPersistedAnalysis,
	round,
	savePersistedAnalysis
} from '#lib/editor-agent/analysis-jobs.ts';
import { readCachedAudioAnalysis } from '#lib/editor-agent/audio-analysis-jobs.ts';
import { snapToKeyframes } from '#lib/editor-agent/storyboard.ts';
import { LoudnessMeter } from '../audio/loudness';
import { mixChannelsSync } from '../audio/channel-mix';
import { audioBlocks } from '../audio/source-analysis/audio-blocks';
import { quietRanges } from '../audio/source-analysis/source-audio';
import { readFeatures } from '../audio/sync/feature-cache';
import { resolveMediaBlob } from './resolve-media-blob';
import { ensureProResDecoderForCodec } from './prores-decoder';
import { greyLevels } from './source-motion/source-motion';

export const PROBE_CACHE_TOOL = 'media_overview_probe';
const PROBE_VERSION = 1;
const PROBE_EDGE = 96;
const QUICK_AUDIO_FULL_MAX_SECONDS = 30;
const QUICK_AUDIO_WINDOW_SECONDS = 5;
const QUIET_BELOW_LOUDNESS_LU = 20;
const QUIET_FLOOR_LUFS = -60;

export interface MediaFrameMetric {
	timeSeconds: number;
	meanLuma: number;
	p95Luma: number;
	sharpness: number;
	isBlack: boolean;
}

export interface MediaQuickProbe {
	version: number;
	loudnessLufs: number | null;
	loudnessMeasured: boolean;
	speechLikely: boolean | null;
	silences: Array<{ start: number; end: number }>;
	silencesFullCoverage: boolean;
	audioEvents?: {
		music: Array<{ start: number; end: number }>;
		applause: Array<{ start: number; end: number }>;
		laughter: Array<{ start: number; end: number }>;
	};
	darkness: number | null;
	dark: boolean | null;
	sharpness: number | null;
	cameraShake: 'low' | 'medium' | 'high' | null;
	cameraShakeScore: number | null;
	motionScore: number | null;
	blackStart: boolean | null;
	blackEnd: boolean | null;
	frameMetrics: MediaFrameMetric[];
	facesDetected: number | null;
	measured: string[];
	unmeasured: string[];
}

/** Measure brightness, black-frame status and edge sharpness on a small greyscale frame. */
export function measureGreyFrameMetrics(
	grey: Uint8Array,
	width: number,
	height: number,
	timeSeconds: number
): MediaFrameMetric {
	const count = grey.length;
	if (count === 0) {
		return { timeSeconds, meanLuma: 0, p95Luma: 0, sharpness: 0, isBlack: true };
	}
	const hist = new Uint32Array(256);
	let sum = 0;
	for (let i = 0; i < count; i++) {
		const v = grey[i]!;
		sum += v;
		hist[v]!++;
	}
	const meanLuma = sum / count;
	const p95Target = Math.floor(count * 0.95);
	let seen = 0;
	let p95Luma = 0;
	for (let v = 0; v < 256; v++) {
		seen += hist[v]!;
		if (seen >= p95Target) {
			p95Luma = v;
			break;
		}
	}

	// Mean Laplacian magnitude (fast focus/sharpness proxy).
	let lapSum = 0;
	let interior = 0;
	for (let y = 1; y < height - 1; y++) {
		const row = y * width;
		for (let x = 1; x < width - 1; x++) {
			const idx = row + x;
			const lap =
				4 * grey[idx]! - grey[idx - 1]! - grey[idx + 1]! - grey[idx - width]! - grey[idx + width]!;
			lapSum += Math.abs(lap);
			interior++;
		}
	}
	const meanLap = interior > 0 ? lapSum / interior : 0;
	// Typical sharp 96px footage has meanLap around 15..55; very blurry/flat stays under 6.
	const sharpness = round(Math.min(1, meanLap / 40), 3);
	const isBlack = meanLuma < 12 && p95Luma < 20;

	return {
		timeSeconds: round(timeSeconds, 2),
		meanLuma: round(meanLuma, 1),
		p95Luma,
		sharpness,
		isBlack
	};
}

export interface FramePairMotion {
	motion: number;
	backgroundShake: number;
}

/** Compare two small greyscale frames for background camera shake and subject movement. */
export function measureFramePairMotion(
	previous: Uint8Array,
	current: Uint8Array,
	width: number,
	height: number
): FramePairMotion {
	const tilesX = 4;
	const tilesY = 3;
	const tileCount = tilesX * tilesY;
	const tileDiff = new Float64Array(tileCount);
	const tilePixels = new Uint32Array(tileCount);
	let totalDiff = 0;

	for (let y = 0; y < height; y++) {
		const ty = Math.min(tilesY - 1, Math.floor((y * tilesY) / height));
		for (let x = 0; x < width; x++) {
			const tx = Math.min(tilesX - 1, Math.floor((x * tilesX) / width));
			const idx = y * width + x;
			const diff = Math.abs(current[idx]! - previous[idx]!);
			const tile = ty * tilesX + tx;
			tileDiff[tile]! += diff;
			tilePixels[tile]!++;
			totalDiff += diff;
		}
	}

	const tileMeans = Array.from(
		tileDiff,
		(sum, tile) => sum / Math.max(1, tilePixels[tile]!) / 255
	).sort((a, b) => a - b);
	// Calmer half of tiles changes only when the camera itself shakes or pans rapidly.
	const calmHalf = tileMeans.slice(0, Math.floor(tileCount / 2));
	const backgroundShake = Math.min(
		1,
		(calmHalf.reduce((sum, value) => sum + value, 0) / Math.max(1, calmHalf.length)) * 5
	);
	const motion = Math.min(1, (totalDiff / Math.max(1, previous.length) / 255) * 4);
	return { motion: round(motion, 3), backgroundShake: round(backgroundShake, 3) };
}

/** Read a previously persisted quick probe without decoding anything. */
export async function readCachedMediaQuickProbe(
	media: MediaMetadata
): Promise<MediaQuickProbe | null> {
	const key = analysisJobKey(media);
	const cached = await loadPersistedAnalysis<MediaQuickProbe>(PROBE_CACHE_TOOL, media.id, key);
	return cached?.version === PROBE_VERSION ? cached : null;
}

/** Simple envelope modulation check on mono PCM to guess speech presence when no transcript exists. */
function estimateSpeechLikelyFromMeter(
	levels100ms: readonly number[],
	integrated: number
): boolean {
	if (!Number.isFinite(integrated) || integrated < -55 || levels100ms.length < 5) return false;
	const active = levels100ms.filter((level) => level > integrated - 20 && level > -55);
	const activeShare = active.length / levels100ms.length;
	if (activeShare < 0.08) return false;
	// Speech alternates bursts and pauses; compute short-term variation across 100 ms steps.
	let jumps = 0;
	for (let i = 1; i < levels100ms.length; i++) {
		if (Math.abs(levels100ms[i]! - levels100ms[i - 1]!) >= 3) jumps++;
	}
	const modulationRate = jumps / Math.max(1, levels100ms.length - 1);
	return modulationRate >= 0.12;
}

async function detectFacesIfBrowserSupports(
	source: OffscreenCanvas | ImageBitmap
): Promise<number | null> {
	// Only use the browser's built-in Shape Detection API when present; never load a new model.
	// SAFETY: FaceDetector is an optional experimental browser API; its runtime type is checked immediately below.
	const ctor = (
		globalThis as typeof globalThis & {
			FaceDetector?: new (opts?: { fastMode?: boolean; maxDetectedFaces?: number }) => {
				detect: (input: ImageBitmapSource) => Promise<unknown[]>;
			};
		}
	).FaceDetector;
	if (typeof ctor !== 'function') return null;
	try {
		const detector = new ctor({ fastMode: true, maxDetectedFaces: 5 });
		const faces = await detector.detect(source);
		return faces.length;
	} catch {
		return null;
	}
}

/**
 * Run a cheap, bounded quick probe of one media asset (or return its cached probe).
 * Reuses `audio_analyze` and `sound-features` caches when present.
 */
export async function probeMediaQuick(
	media: MediaMetadata,
	options: { signal?: AbortSignal; force?: boolean } = {}
): Promise<MediaQuickProbe> {
	const key = analysisJobKey(media);
	if (!options.force) {
		const cached = await readCachedMediaQuickProbe(media);
		if (cached) return cached;
	}
	options.signal?.throwIfAborted();

	const measured: string[] = [];
	const unmeasured: string[] = [];

	let loudnessLufs: number | null = null;
	let loudnessMeasured = false;
	let speechLikely: boolean | null = null;
	let silences: Array<{ start: number; end: number }> = [];
	let silencesFullCoverage = false;
	let audioEvents: MediaQuickProbe['audioEvents'];

	// 1. Audio: reuse cached `audio_analyze` first, then `sound-features` presence check.
	const cachedAudio = await readCachedAudioAnalysis(media).catch(() => null);
	if (cachedAudio) {
		loudnessLufs =
			cachedAudio.integratedLufs === null ? null : round(cachedAudio.integratedLufs, 1);
		loudnessMeasured = true;
		silences = cachedAudio.silences;
		silencesFullCoverage = true;
		audioEvents = cachedAudio.events;
		speechLikely = cachedAudio.sounds.length > 0 && (cachedAudio.events?.music.length ?? 0) === 0;
		measured.push('loudness_lufs', 'silences');
		if (audioEvents) measured.push('audio_events');
	}

	const isAudioCapable =
		!media.mimeType.startsWith('image/') &&
		media.hasAudio !== false &&
		media.audioCodecSupported !== false;

	let hasAudioFromFeatures: boolean | null = null;
	if (!loudnessMeasured && isAudioCapable) {
		const features = await readFeatures(media).catch(() => undefined);
		if (features === null) {
			hasAudioFromFeatures = false;
			unmeasured.push('loudness_lufs (no audio track)');
		}
	}

	const isVisual = media.mimeType.startsWith('video/') || media.mimeType.startsWith('image/');
	let blob: Blob | null = null;
	const needAudioDecode = !loudnessMeasured && isAudioCapable && hasAudioFromFeatures !== false;
	if (needAudioDecode || isVisual) {
		blob = await resolveMediaBlob(media, { signal: options.signal });
	}
	options.signal?.throwIfAborted();

	let darkness: number | null = null;
	let dark: boolean | null = null;
	let sharpness: number | null = null;
	let cameraShake: MediaQuickProbe['cameraShake'] = null;
	let cameraShakeScore: number | null = null;
	let motionScore: number | null = null;
	let blackStart: boolean | null = null;
	let blackEnd: boolean | null = null;
	let frameMetrics: MediaFrameMetric[] = [];
	let facesDetected: number | null = null;

	if (blob && media.mimeType.startsWith('image/')) {
		const bitmap = await createImageBitmap(blob);
		try {
			const scale = Math.min(1, PROBE_EDGE / Math.max(1, bitmap.width, bitmap.height));
			const width = Math.max(4, Math.round(bitmap.width * scale));
			const height = Math.max(4, Math.round(bitmap.height * scale));
			const canvas = new OffscreenCanvas(width, height);
			const context = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
			if (context) {
				context.drawImage(bitmap, 0, 0, width, height);
				const { data } = context.getImageData(0, 0, width, height);
				const grey = greyLevels(data, new Uint8Array(width * height));
				const metric = measureGreyFrameMetrics(grey, width, height, 0);
				frameMetrics = [metric];
				darkness = round(1 - metric.meanLuma / 255, 2);
				dark = metric.meanLuma < 45;
				sharpness = metric.sharpness;
				blackStart = metric.isBlack;
				blackEnd = metric.isBlack;
				measured.push('darkness', 'sharpness');
				facesDetected = await detectFacesIfBrowserSupports(bitmap);
				if (facesDetected !== null) measured.push('faces');
				else unmeasured.push('faces (no local face model)');
			}
		} finally {
			bitmap.close();
		}
		unmeasured.push('loudness_lufs (image)', 'camera_shake (still image)');
	} else if (blob) {
		const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) });
		try {
			// Audio quick decode (bounded windows for long recordings; full pass for <= 30 s).
			if (needAudioDecode) {
				const audioTrack = await input.getPrimaryAudioTrack();
				if (audioTrack) {
					await ensureAc3DecoderForCodec(audioTrack.codec);
					const duration = media.duration > 0 ? media.duration : await audioTrack.computeDuration();
					if (duration > 0) {
						const fullPass = duration <= QUICK_AUDIO_FULL_MAX_SECONDS;
						const ranges = fullPass
							? [{ start: 0, end: duration }]
							: [
									{
										start: Math.max(0, duration * 0.1),
										end: Math.min(duration, duration * 0.1 + QUICK_AUDIO_WINDOW_SECONDS)
									},
									{
										start: Math.max(0, duration * 0.5 - QUICK_AUDIO_WINDOW_SECONDS / 2),
										end: Math.min(duration, duration * 0.5 + QUICK_AUDIO_WINDOW_SECONDS / 2)
									},
									{
										start: Math.max(0, duration * 0.85 - QUICK_AUDIO_WINDOW_SECONDS),
										end: Math.min(duration, duration * 0.85)
									}
								];
						let meter: LoudnessMeter | null = null;
						for (const range of ranges) {
							options.signal?.throwIfAborted();
							if (range.end <= range.start) continue;
							for await (const { channels, sampleRate } of audioBlocks(
								audioTrack,
								range,
								(rate) => rate
							)) {
								options.signal?.throwIfAborted();
								meter ??= new LoudnessMeter(sampleRate, channels.length, { truePeak: false });
								meter.push(channels);
								// Keep mono ref unused cleanly; meter handles multi-channel.
								void mixChannelsSync;
							}
						}
						if (meter) {
							const integrated = meter.integratedLoudness();
							const loud = Number.isFinite(integrated);
							loudnessLufs = loud ? round(integrated, 1) : null;
							loudnessMeasured = true;
							measured.push('loudness_lufs');
							const steps = meter.levels(1);
							speechLikely = estimateSpeechLikelyFromMeter(steps, integrated);
							measured.push('speech_activity_estimate');
							if (fullPass) {
								const quietBelow = Math.max(
									QUIET_FLOOR_LUFS,
									loud ? integrated - QUIET_BELOW_LOUDNESS_LU : QUIET_FLOOR_LUFS
								);
								silences = quietRanges(steps, quietBelow, { start: 0, end: duration }).silences;
								silencesFullCoverage = true;
								measured.push('silences');
							} else {
								unmeasured.push('silences (long file; run audio_analyze for full silences)');
							}
						}
					}
				} else {
					unmeasured.push('loudness_lufs (no audio track)');
				}
			}

			// Video quick probe: up to 5 keyframe-snapped small frames.
			if (media.mimeType.startsWith('video/')) {
				const videoTrack = await input.getPrimaryVideoTrack();
				if (videoTrack) {
					await ensureProResDecoderForCodec(videoTrack.codec);
					const duration = media.duration > 0 ? media.duration : await videoTrack.computeDuration();
					const safeEnd = Math.max(0, duration - 0.12);
					const requested =
						duration <= 0.5
							? [0]
							: [Math.min(0.1, safeEnd), duration * 0.25, duration * 0.5, duration * 0.75, safeEnd];
					const uniqueReq = [...new Set(requested.map((t) => round(Math.max(0, t), 2)))].sort(
						(a, b) => a - b
					);
					const spacing = uniqueReq.length > 1 ? duration / uniqueReq.length : 0;
					// Keep first & last frames exact (for black-start/black-end), snap middle frames to keyframes.
					let times = uniqueReq;
					if (uniqueReq.length > 2 && spacing > 2) {
						const middle = uniqueReq.slice(1, -1);
						const snapped = await snapToKeyframes(videoTrack, middle, spacing);
						times = [uniqueReq[0]!, ...snapped.times, uniqueReq.at(-1)!];
					}
					const scale = Math.min(
						1,
						PROBE_EDGE / Math.max(1, videoTrack.displayWidth, videoTrack.displayHeight)
					);
					const width = Math.max(4, Math.round(videoTrack.displayWidth * scale));
					const height = Math.max(4, Math.round(videoTrack.displayHeight * scale));
					const sink = new CanvasSink(videoTrack, { width, height, fit: 'fill', poolSize: 1 });
					const scratch = new OffscreenCanvas(width, height);
					const context = scratch.getContext('2d', { alpha: false, willReadFrequently: true });
					const greys: Uint8Array[] = [];
					try {
						let checkedFaces = false;
						for (const time of times) {
							options.signal?.throwIfAborted();
							const decoded = await sink.getCanvas(time);
							if (!decoded || !context) continue;
							context.drawImage(decoded.canvas, 0, 0, width, height);
							const { data } = context.getImageData(0, 0, width, height);
							const grey = greyLevels(data, new Uint8Array(width * height));
							greys.push(grey);
							frameMetrics.push(measureGreyFrameMetrics(grey, width, height, decoded.timestamp));
							if (!checkedFaces && greys.length === Math.ceil(times.length / 2)) {
								checkedFaces = true;
								facesDetected = await detectFacesIfBrowserSupports(scratch);
							}
						}
					} finally {
						// SAFETY: mediabunny CanvasSink exposes an optional dispose() in newer builds.
						(sink as CanvasSink & { dispose?: () => void }).dispose?.();
					}

					if (frameMetrics.length > 0) {
						const meanLuma =
							frameMetrics.reduce((sum, m) => sum + m.meanLuma, 0) / frameMetrics.length;
						darkness = round(1 - meanLuma / 255, 2);
						dark = meanLuma < 45;
						sharpness = round(
							frameMetrics.reduce((sum, m) => sum + m.sharpness, 0) / frameMetrics.length,
							3
						);
						blackStart = frameMetrics[0]!.isBlack;
						blackEnd = frameMetrics.at(-1)!.isBlack;
						measured.push('darkness', 'sharpness', 'black_edges');

						if (greys.length >= 2) {
							let shakeSum = 0;
							let motionSum = 0;
							for (let i = 1; i < greys.length; i++) {
								const pair = measureFramePairMotion(greys[i - 1]!, greys[i]!, width, height);
								shakeSum += pair.backgroundShake;
								motionSum += pair.motion;
							}
							const avgShake = shakeSum / (greys.length - 1);
							const avgMotion = motionSum / (greys.length - 1);
							cameraShakeScore = round(avgShake, 3);
							cameraShake = avgShake >= 0.45 ? 'high' : avgShake >= 0.2 ? 'medium' : 'low';
							motionScore = round(avgMotion, 3);
							measured.push('camera_shake', 'movement');
						} else {
							unmeasured.push('camera_shake (too few frames)');
						}
						if (facesDetected !== null) measured.push('faces');
						else unmeasured.push('faces (no local face model)');
					}
				}
			}
		} finally {
			input.dispose?.();
		}
	}

	const probe: MediaQuickProbe = {
		version: PROBE_VERSION,
		loudnessLufs,
		loudnessMeasured,
		speechLikely,
		silences,
		silencesFullCoverage,
		...(audioEvents && { audioEvents }),
		darkness,
		dark,
		sharpness,
		cameraShake,
		cameraShakeScore,
		motionScore,
		blackStart,
		blackEnd,
		frameMetrics,
		facesDetected,
		measured: [...new Set(measured)],
		unmeasured: [...new Set(unmeasured)]
	};

	void savePersistedAnalysis(PROBE_CACHE_TOOL, media.id, key, probe);
	return probe;
}

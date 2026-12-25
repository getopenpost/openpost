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
import { mixChannelsSync } from '../audio/channel-mix';
import { LoudnessMeter } from '../audio/loudness';
import { audioBlocks } from '../audio/source-analysis/audio-blocks';
import { quietRanges } from '../audio/source-analysis/source-audio';
import { VoiceActivityDetector } from '../audio/source-analysis/voice-activity';
import { readFeatures } from '../audio/sync/feature-cache';
import { resolveMediaBlob } from './resolve-media-blob';
import { ensureProResDecoderForCodec } from './prores-decoder';
import { greyLevels } from './source-motion/source-motion';

export const PROBE_CACHE_TOOL = 'media_overview_probe';
const PROBE_VERSION = 2;
const PROBE_EDGE = 96;
const BURST_EDGE = 64;
const BURST_FRAMES = 7;
const BURST_MAX_SHIFT = 6;
const SCENE_CUT_RESIDUAL = 0.16;
const QUICK_AUDIO_FULL_MAX_SECONDS = 30;
const QUICK_AUDIO_WINDOW_SECONDS = 5;
const VOICE_TARGET_RATE = 16_000;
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
		possibleMusic: Array<{ start: number; end: number }>;
		possibleApplause: Array<{ start: number; end: number }>;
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

export interface FrameShiftEstimate {
	dx: number;
	dy: number;
	residual: number;
	isCut: boolean;
}

/**
 * Estimate global 2D integer pixel shift between two consecutive small greyscale
 * frames using SAD search within `[-maxShift, +maxShift]`. A high residual even
 * at the best shift marks a hard scene cut rather than camera motion.
 */
export function estimateFrameShift(
	previous: Uint8Array,
	current: Uint8Array,
	width: number,
	height: number,
	maxShift = BURST_MAX_SHIFT
): FrameShiftEstimate {
	const margin = Math.min(maxShift, Math.floor(Math.min(width, height) / 4));
	const innerW = width - margin * 2;
	const innerH = height - margin * 2;
	if (innerW < 4 || innerH < 4) {
		return { dx: 0, dy: 0, residual: 1, isCut: true };
	}

	let bestDx = 0;
	let bestDy = 0;
	let bestSad = Number.POSITIVE_INFINITY;
	const pixels = innerW * innerH;

	// Search dx=0, dy=0 first so zero-motion ties stay at (0, 0).
	const evaluate = (dx: number, dy: number): number => {
		let sad = 0;
		for (let y = margin; y < height - margin; y++) {
			const rowA = y * width;
			const rowB = (y + dy) * width;
			for (let x = margin; x < width - margin; x++) {
				sad += Math.abs(previous[rowA + x]! - current[rowB + x + dx]!);
			}
		}
		return sad / (pixels * 255);
	};

	bestSad = evaluate(0, 0);
	for (let dy = -margin; dy <= margin; dy++) {
		for (let dx = -margin; dx <= margin; dx++) {
			if (dx === 0 && dy === 0) continue;
			const sad = evaluate(dx, dy);
			if (sad < bestSad - 1e-4) {
				bestSad = sad;
				bestDx = dx;
				bestDy = dy;
			}
		}
	}

	return {
		dx: bestDx,
		dy: bestDy,
		residual: round(bestSad, 4),
		isCut: bestSad > SCENE_CUT_RESIDUAL
	};
}

export interface BurstMotionMeasurement {
	measured: boolean;
	cameraShake: 'low' | 'medium' | 'high' | null;
	cameraShakeScore: number | null;
	motionScore: number | null;
}

/**
 * Measure camera shake and local movement from short bursts of consecutive frames.
 * Uses second-order shift acceleration (`d(shift)/dt`) so steady shots with a
 * hard cut and smooth constant-velocity pans both score as low shake, while
 * jittering/handheld reversals score high.
 */
export function measureBurstCameraShake(
	bursts: ReadonlyArray<ReadonlyArray<Uint8Array>>,
	width: number,
	height: number
): BurstMotionMeasurement {
	const burstJitterScores: number[] = [];
	const motionSamples: number[] = [];
	const norm = Math.max(16, Math.min(width, height));

	for (const frames of bursts) {
		if (frames.length < 4) continue;
		const shifts: FrameShiftEstimate[] = [];
		for (let i = 1; i < frames.length; i++) {
			shifts.push(estimateFrameShift(frames[i - 1]!, frames[i]!, width, height));
		}

		// Compute frame-to-frame acceleration only across consecutive non-cut pairs.
		const accels: number[] = [];
		for (let i = 0; i < shifts.length; i++) {
			const cur = shifts[i]!;
			if (!cur.isCut) {
				motionSamples.push(Math.min(1, cur.residual * 6));
			}
			if (i === 0) continue;
			const prev = shifts[i - 1]!;
			if (prev.isCut || cur.isCut) continue;
			const ddx = cur.dx - prev.dx;
			const ddy = cur.dy - prev.dy;
			accels.push(Math.hypot(ddx, ddy) / norm);
		}
		if (accels.length === 0) continue;
		const rmsAccel = Math.sqrt(accels.reduce((sum, a) => sum + a * a, 0) / accels.length);
		burstJitterScores.push(rmsAccel);
	}

	if (burstJitterScores.length === 0) {
		return {
			measured: false,
			cameraShake: null,
			cameraShakeScore: null,
			motionScore: null
		};
	}

	burstJitterScores.sort((a, b) => a - b);
	const medianJitter = burstJitterScores[Math.floor(burstJitterScores.length / 2)]!;
	// Scale jitter to 0..1: ~1 px/frame reversal on 36..64px frame (~0.025..0.05) = medium/high.
	const score = round(Math.min(1, medianJitter / 0.08), 3);
	const cameraShake: 'low' | 'medium' | 'high' =
		score >= 0.45 ? 'high' : score >= 0.18 ? 'medium' : 'low';
	const motionScore =
		motionSamples.length > 0
			? round(motionSamples.reduce((sum, v) => sum + v, 0) / motionSamples.length, 3)
			: 0;

	return {
		measured: true,
		cameraShake,
		cameraShakeScore: score,
		motionScore
	};
}

/** Downsample mono audio by simple integer averaging to ~16 kHz for voice feature detection. */
function decimateMono(samples: Float32Array, factor: number): Float32Array {
	if (factor <= 1) return samples;
	const length = Math.floor(samples.length / factor);
	const out = new Float32Array(length);
	for (let i = 0; i < length; i++) {
		let sum = 0;
		for (let k = 0; k < factor; k++) sum += samples[i * factor + k]!;
		out[i] = sum / factor;
	}
	return out;
}

/** Read a previously persisted quick probe without decoding anything. */
export async function readCachedMediaQuickProbe(
	media: MediaMetadata
): Promise<MediaQuickProbe | null> {
	const key = analysisJobKey(media);
	const cached = await loadPersistedAnalysis<MediaQuickProbe>(PROBE_CACHE_TOOL, media.id, key);
	return cached?.version === PROBE_VERSION ? cached : null;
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
		if (cachedAudio.events) {
			audioEvents = {
				possibleMusic: cachedAudio.events.possibleMusic ?? [],
				possibleApplause: cachedAudio.events.possibleApplause ?? []
			};
			measured.push('possible_music', 'possible_applause');
		}
		if (cachedAudio.speechLikely !== undefined && cachedAudio.speechLikely !== null) {
			speechLikely = cachedAudio.speechLikely;
			measured.push('voiced_speech');
		} else {
			speechLikely = null;
			unmeasured.push('speech (cached audio predates voice feature check)');
		}
		measured.push('loudness_lufs', 'silences');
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
			unmeasured.push('loudness_lufs (no audio track)', 'speech (no audio track)');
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

	if (blob && media.mimeType.startsWith('image/')) {
		const bitmap = await createImageBitmap(blob, { resizeWidth: PROBE_EDGE }).catch(() =>
			createImageBitmap(blob)
		);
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
			}
		} finally {
			bitmap.close();
		}
		unmeasured.push('loudness_lufs (image)', 'camera_shake (still image)');
	} else if (blob) {
		const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) });
		try {
			// Audio quick decode: full pass for <= 30 s, bounded 3x5s windows for longer recordings.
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
						let voiceDetector: VoiceActivityDetector | null = null;
						let decimateFactor = 1;
						for (const range of ranges) {
							options.signal?.throwIfAborted();
							if (range.end <= range.start) continue;
							for await (const { channels, sampleRate } of audioBlocks(
								audioTrack,
								range,
								(rate) => rate
							)) {
								options.signal?.throwIfAborted();
								if (!meter) {
									meter = new LoudnessMeter(sampleRate, channels.length, { truePeak: false });
									decimateFactor = Math.max(1, Math.round(sampleRate / VOICE_TARGET_RATE));
									voiceDetector = new VoiceActivityDetector(sampleRate / decimateFactor);
								}
								meter.push(channels);
								const mono = mixChannelsSync(channels);
								voiceDetector?.push(decimateMono(mono, decimateFactor));
							}
						}
						if (meter) {
							const integrated = meter.integratedLoudness();
							const loud = Number.isFinite(integrated);
							loudnessLufs = loud ? round(integrated, 1) : null;
							loudnessMeasured = true;
							measured.push('loudness_lufs');
							if (voiceDetector) {
								speechLikely = voiceDetector.finish().speechLikely;
								measured.push('voiced_speech');
							} else {
								unmeasured.push('speech (no decoded voice samples)');
							}
							const steps = meter.levels(1);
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
					unmeasured.push('loudness_lufs (no audio track)', 'speech (no audio track)');
				}
			}

			// Video quick probe: brightness/sharpness/black edges + short consecutive bursts for shake.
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
					try {
						for (const time of times) {
							options.signal?.throwIfAborted();
							const decoded = await sink.getCanvas(time);
							if (!decoded || !context) continue;
							context.drawImage(decoded.canvas, 0, 0, width, height);
							const { data } = context.getImageData(0, 0, width, height);
							const grey = greyLevels(data, new Uint8Array(width * height));
							frameMetrics.push(measureGreyFrameMetrics(grey, width, height, decoded.timestamp));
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
					}

					// Measure camera shake from 3 to 4 short bursts of 6 to 8 consecutive small frames.
					const burstScale = Math.min(
						1,
						BURST_EDGE / Math.max(1, videoTrack.displayWidth, videoTrack.displayHeight)
					);
					const bWidth = Math.max(8, Math.round(videoTrack.displayWidth * burstScale));
					const bHeight = Math.max(8, Math.round(videoTrack.displayHeight * burstScale));
					const fps = media.fps > 0 ? media.fps : 24;
					const burstSpan = Math.min(0.6, Math.max(0.25, BURST_FRAMES / Math.min(fps, 30)));
					const burstStarts =
						duration < burstSpan * 1.5
							? [0]
							: duration < 4
								? [0, Math.max(0, duration * 0.5 - burstSpan / 2)]
								: [
										Math.max(0, duration * 0.15),
										Math.max(0, duration * 0.45),
										Math.max(0, duration * 0.75)
									];

					const bursts: Uint8Array[][] = [];
					const burstSink = new CanvasSink(videoTrack, {
						width: bWidth,
						height: bHeight,
						fit: 'fill',
						poolSize: 1
					});
					const burstCanvas = new OffscreenCanvas(bWidth, bHeight);
					const burstCtx = burstCanvas.getContext('2d', {
						alpha: false,
						willReadFrequently: true
					});
					try {
						if (burstCtx) {
							for (const startSec of burstStarts) {
								options.signal?.throwIfAborted();
								const endSec = Math.min(duration, startSec + burstSpan);
								if (endSec <= startSec + 0.05) continue;
								const frames: Uint8Array[] = [];
								for await (const wrapped of burstSink.canvases(startSec, endSec)) {
									options.signal?.throwIfAborted();
									burstCtx.drawImage(wrapped.canvas, 0, 0, bWidth, bHeight);
									const { data } = burstCtx.getImageData(0, 0, bWidth, bHeight);
									frames.push(greyLevels(data, new Uint8Array(bWidth * bHeight)));
									if (frames.length >= BURST_FRAMES) break;
								}
								if (frames.length >= 4) bursts.push(frames);
							}
						}
					} catch (error) {
						if (options.signal?.aborted) throw error;
						// If bursts fail to decode, leave shake explicitly unmeasured.
					} finally {
						// SAFETY: mediabunny CanvasSink exposes an optional dispose() in newer builds.
						(burstSink as CanvasSink & { dispose?: () => void }).dispose?.();
					}

					const burstResult = measureBurstCameraShake(bursts, bWidth, bHeight);
					if (burstResult.measured) {
						cameraShake = burstResult.cameraShake;
						cameraShakeScore = burstResult.cameraShakeScore;
						motionScore = burstResult.motionScore;
						measured.push('camera_shake', 'movement');
					} else {
						unmeasured.push('camera_shake (could not read consecutive frame bursts)');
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
		measured: [...new Set(measured)],
		unmeasured: [...new Set(unmeasured)]
	};

	await savePersistedAnalysis(PROBE_CACHE_TOOL, media.id, key, probe);
	return probe;
}

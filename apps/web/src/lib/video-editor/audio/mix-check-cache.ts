/**
 * Per-stretch mix measurement engine and bounded content-keyed LRU cache for
 * `audio.checkMix`. Splits a timeline into 15-second stretches (exact multiples
 * of the 100 ms BS.1770 step and 0.5 s jump window), caches only compact metrics
 * (~1.5 KB per stretch, ~1.5 MB ceiling), and supports exact linear scaling when
 * only `masterVolumeDb` changes without clipping.
 */
import { throwIfAborted } from '@openpost/editor-shared/abort';
import type { MixEntry } from '../media/render-plan';
import { collectMixEntryDuckWindows, type MixEntryDuckWindow } from './audio-ducking';
import { getAudioEffectTailSeconds } from './audio-effects';
import {
	mediaFingerprint,
	MIX_CHANNELS,
	MIX_SAMPLE_RATE,
	mixAudioSampleRange,
	scanStereoPeaks,
	seedSerializedVoiceProfiles,
	type SerializedVoiceProfile
} from './bounded-audio-mixer';
import { LoudnessMeter } from './loudness';
import { MixSources, samplePosition, type SharedInputCache } from './mix-sources';
import { RoomMeter } from './room-meter';
import { getCachedVoiceProfile } from './voice-profile';
import type { VoiceProfile } from './voice-stage';

/** 15 s = 720,000 samples = 150 BS.1770 100 ms steps = 30 jump windows (0.5 s). */
export const MIX_CHECK_STRETCH_SECONDS = 15;
export const MIX_CHECK_STRETCH_SAMPLES = MIX_CHECK_STRETCH_SECONDS * MIX_SAMPLE_RATE;
/** 0.5 s preroll settles K-weighting IIR filters and the 12-tap TruePeak window at stretch borders. */
export const MIX_CHECK_PREROLL_SAMPLES = Math.round(0.5 * MIX_SAMPLE_RATE);

const MAX_STRETCH_CLIP_EVENTS = 25;
const CLIP_EVENT_DEBOUNCE_SECONDS = 0.25;
/** 1024 stretches = 4.26 hours of audio at ~1.5 KB each (~1.5 MB max RAM). */
const MAX_CACHED_STRETCHES = 1024;

export interface RelativeClipEvent {
	/** Offset in seconds from the stretch's `startSample`. */
	offsetSeconds: number;
	/** Linear raw peak (> 1.0) prior to soft-clipping. */
	peakValue: number;
}

export interface MixStretchMetrics {
	stepEnergy: Float64Array;
	roomBlocks: Float64Array;
	stepSamples: number;
	durationSamples: number;
	truePeak: number;
	leftPeak: number;
	rightPeak: number;
	maxRawPeak: number;
	clippingCount: number;
	maxOverPeak: number;
	clippingEvents: RelativeClipEvent[];
}

export interface StretchBounds {
	index: number;
	startSample: number;
	endSample: number;
}

export interface StretchCachePlan extends StretchBounds {
	preMasterKey: string | null;
	postMasterKey: string;
}

const stretchCache = new Map<string, MixStretchMetrics>();

export function getCachedStretchMetrics(key: string): MixStretchMetrics | undefined {
	const value = stretchCache.get(key);
	if (!value) return undefined;
	stretchCache.delete(key);
	stretchCache.set(key, value);
	return value;
}

export function setCachedStretchMetrics(key: string, metrics: MixStretchMetrics): void {
	if (stretchCache.has(key)) stretchCache.delete(key);
	else if (stretchCache.size >= MAX_CACHED_STRETCHES) {
		const oldest = stretchCache.keys().next().value;
		if (oldest !== undefined) stretchCache.delete(oldest);
	}
	stretchCache.set(key, metrics);
}

export function clearMixCheckCache(): void {
	stretchCache.clear();
}

/** Exact linear scaling of an unclipped stretch (`maxRawPeak * gain <= 1`). */
export function scaleStretchMetrics(metrics: MixStretchMetrics, gain: number): MixStretchMetrics {
	if (gain === 1) return metrics;
	const g2 = gain * gain;
	const scaledEnergy = new Float64Array(metrics.stepEnergy.length);
	for (let i = 0; i < metrics.stepEnergy.length; i++) {
		scaledEnergy[i] = metrics.stepEnergy[i]! * g2;
	}
	const scaledRoomBlocks = new Float64Array(metrics.roomBlocks.length);
	for (let i = 0; i < metrics.roomBlocks.length; i++) {
		scaledRoomBlocks[i] = metrics.roomBlocks[i]! * g2;
	}
	return {
		stepEnergy: scaledEnergy,
		roomBlocks: scaledRoomBlocks,
		stepSamples: metrics.stepSamples,
		durationSamples: metrics.durationSamples,
		truePeak: metrics.truePeak * gain,
		leftPeak: metrics.leftPeak * gain,
		rightPeak: metrics.rightPeak * gain,
		maxRawPeak: metrics.maxRawPeak * gain,
		clippingCount: 0,
		maxOverPeak: 0,
		clippingEvents: []
	};
}

/** Recover linear pre-master (`masterGain = 1`) metrics from an unclipped post-master measurement. */
export function unscaleStretchMetrics(
	metrics: MixStretchMetrics,
	masterGain: number
): MixStretchMetrics | null {
	if (metrics.clippingCount > 0 || metrics.maxRawPeak > 1 || masterGain <= 0) return null;
	return scaleStretchMetrics(metrics, 1 / masterGain);
}

function roundKeyTime(value: number): number {
	return Math.round(value * 1e6) / 1e6;
}

interface IndexedEntry {
	entry: MixEntry;
	startSample: number;
	endSample: number;
	mediaKey: string | null;
	voiceProfile: VoiceProfile | null;
}

function buildStretchKeyPayload(
	overlapping: readonly IndexedEntry[],
	duckWindows: readonly MixEntryDuckWindow[],
	stretchStartSample: number,
	stretchEndSample: number,
	hasPreroll: boolean,
	masterGainTag: number | null
): string {
	const stretchStartSeconds = stretchStartSample / MIX_SAMPLE_RATE;
	const stretchEndSeconds = stretchEndSample / MIX_SAMPLE_RATE;
	const prerollStartSeconds = hasPreroll
		? Math.max(0, stretchStartSample - MIX_CHECK_PREROLL_SAMPLES) / MIX_SAMPLE_RATE
		: stretchStartSeconds;

	const relevantDucks = duckWindows
		.filter(
			(w) =>
				w.endSeconds + w.releaseSeconds > prerollStartSeconds && w.startSeconds < stretchEndSeconds
		)
		.map((w) => ({
			i: w.itemId,
			s: roundKeyTime(w.startSeconds - stretchStartSeconds),
			e: roundKeyTime(w.endSeconds - stretchStartSeconds),
			db: w.duckDb,
			a: w.attackSeconds,
			r: w.releaseSeconds,
			t: w.targetTrackIds ?? null
		}));
	const hasDucks = relevantDucks.length > 0;

	const serializedEntries = overlapping.map(({ entry, mediaKey, voiceProfile }) => {
		const sound = {
			m: mediaKey,
			st: entry.audioStreamIndex ?? null,
			tn: entry.tone ?? null,
			w: roundKeyTime(entry.whenSeconds - stretchStartSeconds),
			d: entry.durationSeconds,
			o: entry.sourceOffsetSeconds,
			r: entry.playbackRate,
			rc: entry.playbackRateCurve ?? null,
			ws: entry.sourceWindowStartSeconds ?? null,
			we: entry.sourceWindowEndSeconds ?? null,
			p: entry.pitchShiftSemitones,
			rev: entry.reversed,
			eq: entry.audioEqStages,
			fx: entry.audioEffects,
			nr: entry.noiseReduction ?? null,
			vc: entry.voice ?? null,
			vp: entry.voice ? voiceProfile : null,
			l: entry.loudness
				? {
						t: entry.loudness.targetLufs,
						c: entry.loudness.ceilingDb,
						r: entry.loudness.recordingLufs ?? null
					}
				: null,
			g: entry.gainPoints.map((pt) => [
				roundKeyTime(pt.whenSeconds - stretchStartSeconds),
				pt.value
			]),
			tr: entry.transitionGainSpans.map((sp) => ({
				s: roundKeyTime(sp.startSeconds - stretchStartSeconds),
				d: sp.durationSeconds,
				i: sp.isIncoming,
				dip: sp.dipToSilence,
				pp: sp.progressPoints?.map((pt) => [
					roundKeyTime(pt.whenSeconds - stretchStartSeconds),
					pt.progress
				])
			}))
		};
		if (!hasDucks) return sound;
		return {
			...sound,
			id: entry.itemId,
			tid: entry.trackId ?? null,
			ta: entry.duckTrackAliases ?? null
		};
	});

	return JSON.stringify({
		v: 2,
		n: stretchEndSample - stretchStartSample,
		pr: hasPreroll ? 1 : 0,
		mg: masterGainTag,
		e: serializedEntries,
		dk: relevantDucks
	});
}

/**
 * Partition `[0, totalSamples)` into 15-second stretches and compute pre-master and post-master
 * cache keys covering every audio property that affects each stretch (including its 0.5 s preroll,
 * enhanced-voice settings, voice profiles, and room fill / cut crossfades).
 */
export function buildStretchCachePlans(
	preMasterEntries: readonly MixEntry[],
	totalSamples: number,
	masterGain: number,
	voiceProfiles: readonly SerializedVoiceProfile[] = []
): StretchCachePlan[] {
	if (totalSamples <= 0) return [];
	const duckWindows = collectMixEntryDuckWindows([...preMasterEntries]);
	const mediaCache = new Map<string, string>();
	const profileMap = new Map<string, VoiceProfile | null>();
	for (const item of voiceProfiles) {
		profileMap.set(`${item.mediaId}\0${item.audioStreamIndex ?? ''}`, item.profile);
	}
	const indexed: IndexedEntry[] = preMasterEntries.map((entry) => {
		const startSample = Math.floor(samplePosition(entry.whenSeconds, MIX_SAMPLE_RATE));
		const targetFrames = Math.ceil(samplePosition(entry.durationSeconds, MIX_SAMPLE_RATE));
		const tailSamples = Math.ceil(
			samplePosition(getAudioEffectTailSeconds(entry.audioEffects), MIX_SAMPLE_RATE)
		);
		let mediaKey: string | null = null;
		if (!entry.tone) {
			mediaKey = mediaCache.get(entry.mediaId) ?? null;
			if (mediaKey === null) {
				mediaKey = mediaFingerprint(entry.mediaId);
				mediaCache.set(entry.mediaId, mediaKey);
			}
		}
		let voiceProfile: VoiceProfile | null = null;
		if (entry.voice) {
			const pKey = `${entry.mediaId}\0${entry.audioStreamIndex ?? ''}`;
			if (profileMap.has(pKey)) {
				voiceProfile = profileMap.get(pKey) ?? null;
			} else {
				const cached = getCachedVoiceProfile(entry.mediaId, entry.audioStreamIndex);
				voiceProfile = cached === undefined ? null : cached;
			}
		}
		return {
			entry,
			startSample,
			endSample: Math.min(totalSamples, startSample + targetFrames + tailSamples),
			mediaKey,
			voiceProfile
		};
	});

	const plans: StretchCachePlan[] = [];
	const stretchCount = Math.ceil(totalSamples / MIX_CHECK_STRETCH_SAMPLES);
	for (let index = 0; index < stretchCount; index++) {
		const startSample = index * MIX_CHECK_STRETCH_SAMPLES;
		const endSample = Math.min(totalSamples, startSample + MIX_CHECK_STRETCH_SAMPLES);
		const prerollStart = Math.max(0, startSample - MIX_CHECK_PREROLL_SAMPLES);
		const overlapping: IndexedEntry[] = [];
		let canScaleLinear = masterGain > 0;
		for (const item of indexed) {
			if (item.endSample <= prerollStart || item.startSample >= endSample) continue;
			overlapping.push(item);
			// `applyMixEntryGain` scales `gainPoints`; entries with empty `gainPoints` do not scale with masterGain.
			if (item.entry.gainPoints.length === 0) canScaleLinear = false;
		}
		const hasPreroll = startSample > 0;
		const preMasterKey = canScaleLinear
			? buildStretchKeyPayload(overlapping, duckWindows, startSample, endSample, hasPreroll, null)
			: null;
		const postMasterKey = buildStretchKeyPayload(
			overlapping,
			duckWindows,
			startSample,
			endSample,
			hasPreroll,
			masterGain
		);
		plans.push({ index, startSample, endSample, preMasterKey, postMasterKey });
	}
	return plans;
}

/**
 * Filter entries to only those overlapping `[batchStartSample - preroll, batchEndSample)`
 * (plus any ducking source whose duck envelope reaches that range), preserving order.
 */
export function selectEntriesForStretchBatch(
	entries: readonly MixEntry[],
	totalSamples: number,
	batchStartSample: number,
	batchEndSample: number
): MixEntry[] {
	const prerollStart = Math.max(0, batchStartSample - MIX_CHECK_PREROLL_SAMPLES);
	const prerollStartSec = prerollStart / MIX_SAMPLE_RATE;
	const batchEndSec = batchEndSample / MIX_SAMPLE_RATE;
	const selected: MixEntry[] = [];
	for (const entry of entries) {
		const startSample = Math.floor(samplePosition(entry.whenSeconds, MIX_SAMPLE_RATE));
		const targetFrames = Math.ceil(samplePosition(entry.durationSeconds, MIX_SAMPLE_RATE));
		const tailSamples = Math.ceil(
			samplePosition(getAudioEffectTailSeconds(entry.audioEffects), MIX_SAMPLE_RATE)
		);
		const endSample = Math.min(totalSamples, startSample + targetFrames + tailSamples);
		if (endSample > prerollStart && startSample < batchEndSample) {
			selected.push(entry);
			continue;
		}
		if (entry.ducking && entry.ducking.duckOthersDb < 0) {
			const duckStart = entry.duckStartSeconds ?? entry.whenSeconds;
			const duckEnd =
				(entry.duckEndSeconds ?? entry.whenSeconds + entry.durationSeconds) +
				(entry.ducking.releaseSec ?? 0.25);
			if (duckEnd > prerollStartSec && duckStart < batchEndSec) {
				selected.push(entry);
			}
		}
	}
	return selected;
}

/**
 * Measure a contiguous run of stretches in one streaming pass (sharing one `MixSources` pool
 * and one continuous `LoudnessMeter` so there is zero preroll waste between adjacent stretches).
 */
export async function measureContiguousStretches(
	entries: MixEntry[],
	totalSamples: number,
	stretches: readonly StretchBounds[],
	signal?: AbortSignal,
	sharedInputs?: SharedInputCache,
	voiceProfiles?: readonly SerializedVoiceProfile[],
	cutsAlreadyJoined = true
): Promise<Array<{ index: number; metrics: MixStretchMetrics }>> {
	throwIfAborted(signal, 'Mix check cancelled.');
	if (stretches.length === 0) return [];
	seedSerializedVoiceProfiles(voiceProfiles);

	const batchStart = stretches[0]!.startSample;
	const batchEnd = stretches[stretches.length - 1]!.endSample;
	const prerollStart = Math.max(0, batchStart - MIX_CHECK_PREROLL_SAMPLES);

	const meter = new LoudnessMeter(MIX_SAMPLE_RATE, MIX_CHANNELS, { truePeak: true });
	const room = new RoomMeter(MIX_SAMPLE_RATE);
	const sources = new MixSources(
		sharedInputs ? { sharedInputs, fingerprintOf: mediaFingerprint } : undefined
	);
	const results: Array<{ index: number; metrics: MixStretchMetrics }> = [];

	let stretchPos = 0;
	let cursor = prerollStart;
	let inPreroll = prerollStart < batchStart;

	let leftPeak = 0;
	let rightPeak = 0;
	let maxRawPeak = 0;
	let clippingCount = 0;
	let maxOverPeak = 0;
	let clippingEvents: RelativeClipEvent[] = [];
	let lastClipOffset = -1;

	const resetStretchAccumulators = (): void => {
		leftPeak = 0;
		rightPeak = 0;
		maxRawPeak = 0;
		clippingCount = 0;
		maxOverPeak = 0;
		clippingEvents = [];
		lastClipOffset = -1;
	};

	const windowClips: Array<{ sampleOffset: number; peakValue: number }> = [];
	const diagnostics = {
		onClip: (sampleOffset: number, _channel: number, peakValue: number): void => {
			windowClips.push({ sampleOffset, peakValue });
		}
	};

	try {
		for await (const win of mixAudioSampleRange(
			entries,
			prerollStart,
			batchEnd,
			signal,
			diagnostics,
			{ sources, totalSamples, cutsAlreadyJoined }
		)) {
			const winStart = cursor;
			const winLength = win.samples[0]!.length;
			const winEnd = winStart + winLength;
			let localOffset = 0;

			while (localOffset < winLength && stretchPos < stretches.length) {
				const absCursor = winStart + localOffset;
				if (inPreroll) {
					const take = Math.min(winLength - localOffset, batchStart - absCursor);
					const sub =
						localOffset === 0 && take === winLength
							? win.samples
							: [
									win.samples[0]!.subarray(localOffset, localOffset + take),
									win.samples[1]!.subarray(localOffset, localOffset + take)
								];
					meter.push(sub);
					localOffset += take;
					if (absCursor + take === batchStart) {
						meter.resetMeasurements();
						inPreroll = false;
					}
					continue;
				}

				const currentStretch = stretches[stretchPos]!;
				const take = Math.min(winLength - localOffset, currentStretch.endSample - absCursor);
				const isFullWindow = localOffset === 0 && take === winLength;
				const sub = isFullWindow
					? win.samples
					: [
							win.samples[0]!.subarray(localOffset, localOffset + take),
							win.samples[1]!.subarray(localOffset, localOffset + take)
						];

				meter.push(sub);
				room.push(sub);

				if (isFullWindow) {
					if (win.leftPeak > leftPeak) leftPeak = win.leftPeak;
					if (win.rightPeak > rightPeak) rightPeak = win.rightPeak;
					if (win.maxRawPeak > maxRawPeak) maxRawPeak = win.maxRawPeak;
				} else {
					const subPeaks = scanStereoPeaks(sub[0]!, sub[1]!);
					if (subPeaks.leftPeak > leftPeak) leftPeak = subPeaks.leftPeak;
					if (subPeaks.rightPeak > rightPeak) rightPeak = subPeaks.rightPeak;
					const subMax = Math.max(subPeaks.leftPeak, subPeaks.rightPeak);
					if (subMax > maxRawPeak) maxRawPeak = subMax;
				}

				if (windowClips.length > 0) {
					const segEnd = absCursor + take;
					for (let c = 0; c < windowClips.length; c++) {
						const clip = windowClips[c]!;
						if (clip.sampleOffset < absCursor || clip.sampleOffset >= segEnd) continue;
						clippingCount++;
						if (clip.peakValue > maxOverPeak) maxOverPeak = clip.peakValue;
						if (clip.peakValue > maxRawPeak) maxRawPeak = clip.peakValue;
						const offsetSeconds =
							(clip.sampleOffset - currentStretch.startSample) / MIX_SAMPLE_RATE;
						if (
							offsetSeconds - lastClipOffset >= CLIP_EVENT_DEBOUNCE_SECONDS &&
							clippingEvents.length < MAX_STRETCH_CLIP_EVENTS
						) {
							clippingEvents.push({ offsetSeconds, peakValue: clip.peakValue });
							lastClipOffset = offsetSeconds;
						}
					}
				}

				localOffset += take;
				if (absCursor + take === currentStretch.endSample) {
					results.push({
						index: currentStretch.index,
						metrics: {
							stepEnergy: new Float64Array(meter.stepEnergies()),
							roomBlocks: new Float64Array(room.blockEnergies()),
							stepSamples: meter.stepSamples,
							durationSamples: currentStretch.endSample - currentStretch.startSample,
							truePeak: meter.truePeakLinear(),
							leftPeak,
							rightPeak,
							maxRawPeak,
							clippingCount,
							maxOverPeak,
							clippingEvents
						}
					});
					meter.resetMeasurements();
					room.reset();
					resetStretchAccumulators();
					stretchPos++;
				}
			}

			windowClips.length = 0;
			cursor = winEnd;
		}
	} finally {
		await sources.dispose();
	}

	return results;
}

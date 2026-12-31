import { isAbortError, throwIfAborted } from '@openpost/editor-shared/abort';
import { timerToneSample } from '../timers/audio';
/* oxlint-disable anti-slop/no-conditional-empty-object-spread, anti-slop/require-safety-comment-for-type-assertion */
import { mixEntryPlaybackRateAtTime, type MixEntry } from '../media/render-plan';
import { mediaPool } from '../media/pool.svelte';
import { collectMixEntryDuckWindows, type MixEntryDuckWindow } from './audio-ducking';
import {
	AUDIO_KERNEL_BLOCK_FRAMES,
	AUDIO_KERNEL_LAYOUT,
	getAudioKernel
} from './audio-kernel/kernel';
import {
	MixSources,
	samplePosition,
	type DecodedAudioChunk,
	type MixSourceReader,
	type SharedInputCache
} from './mix-sources';
import { isAudioEqStageActive, StreamingAudioEq } from './audio-eq';
import { getAudioEffectTailSeconds, StreamingAudioEffectChain } from './audio-effects';
import { isNoiseReductionActive, StreamingNoiseReduction } from './audio-noise-reduction';
import { isMicroSpeed, MicroSpeed, needsTimeStretch } from './micro-speed';
import { StreamingTimeStretch } from './process-audio';
import {
	LOUDNESS_TARGET_LUFS,
	LoudnessMeter,
	LoudnessNormalizer,
	loudnessNormalizationGainDb
} from './loudness';
import { combinedLoudness, type LoudnessPiece } from './recording-loudness';
import { RoomMeter } from './room-meter';
import { AbsolutePhaseResampler, downmixToOutputChannels } from './sample-rate-converter';
import { transitionGainAtProgress } from './transition-crossfade';
import { joinVoiceCuts } from './voice-cuts';
import { listeningMoments, seedVoiceProfile, voiceProfileOf } from './voice-profile';
import {
	VOICE_LOOKAHEAD_SECONDS,
	VOICE_WARMUP_SECONDS,
	VoiceStage,
	voiceStageStart,
	type VoiceProfile
} from './voice-stage';

export const MIX_SAMPLE_RATE = 48_000;
export const MIX_CHANNELS = 2;
const MIX_WINDOW_SECONDS = 5;
const MIX_WINDOW_SAMPLES = MIX_WINDOW_SECONDS * MIX_SAMPLE_RATE;

const SOURCE_WINDOW_SECONDS = 5;
const SOURCE_GUARD_SECONDS = 0;
const ACTIVE_EPSILON = 0.0001;

/** Exact integer sample alignment (40 ms) across all standard rates (8 kHz .. 96 kHz). */
const RESAMPLE_ALIGN_SAMPLES = 1920;
/** Stateful clips starting within this many seconds of a range border run from their true start. */
const MAX_EXACT_PREROLL_SAMPLES = 20 * MIX_SAMPLE_RATE;
/** Bounded warmup for uncut stateful clips longer than 20 s crossing a range border. */
const STATEFUL_WARMUP_SAMPLES = 4 * MIX_SAMPLE_RATE;
const VOICE_STAGE_WARMUP_SAMPLES = 2 * MIX_SAMPLE_RATE;
const NR_WARMUP_SAMPLES = 10 * MIX_SAMPLE_RATE;

const MAX_CLIP_LOUDNESS_CACHE = 10_000;
const clipLoudnessCache = new Map<string, number>();
const enhancedVoiceCache = new Map<string, EnhancedVoiceMeasure>();
const handleIdentity = new WeakMap<object, number>();
let nextHandleId = 1;

function fileHandleToken(handle?: FileSystemFileHandle): string {
	if (!handle) return '';
	let id = handleIdentity.get(handle);
	if (id === undefined) {
		id = nextHandleId++;
		handleIdentity.set(handle, id);
	}
	return String(id);
}

/** Stable fingerprint of a media item's audio source content for cache invalidation. */
export function mediaFingerprint(mediaId: string): string {
	const media = mediaPool.get(mediaId);
	if (!media) return `missing:${mediaId}`;
	return `${media.id}|${media.storageType}|${media.fileName}|${media.fileSize}|${media.duration}|${media.mimeType}|${media.audioCodec ?? ''}|${media.contentHash ?? ''}|${media.fileLastModified ?? ''}|${media.fileRefreshedAt ?? ''}|${media.remoteUrl ?? ''}|${media.offlineUrl ?? ''}|${fileHandleToken(media.fileHandle)}`;
}

/** Content key for a clip's pre-normalization loudness measurement. */
export function clipLoudnessCacheKey(entry: MixEntry): string {
	if (entry.voice) {
		// Enhanced voice v2 measures the recording once on fixed listening moments for all its clips.
		return JSON.stringify({
			k: 'voice-v2',
			m: entry.tone ? null : mediaFingerprint(entry.mediaId),
			s: entry.audioStreamIndex ?? null,
			v: entry.voice,
			eq: entry.audioEqStages,
			fx: entry.audioEffects,
			nr: entry.noiseReduction ?? null,
			lt: entry.loudness?.targetLufs ?? LOUDNESS_TARGET_LUFS,
			lc: entry.loudness?.ceilingDb ?? null
		});
	}
	return JSON.stringify({
		m: entry.tone ? null : mediaFingerprint(entry.mediaId),
		s: entry.audioStreamIndex ?? null,
		t: entry.tone ?? null,
		o: entry.sourceOffsetSeconds,
		d: entry.durationSeconds,
		r: entry.playbackRate,
		rc: entry.playbackRateCurve ?? null,
		ws: entry.sourceWindowStartSeconds ?? null,
		we: entry.sourceWindowEndSeconds ?? null,
		p: entry.pitchShiftSemitones,
		rev: entry.reversed,
		eq: entry.audioEqStages,
		fx: entry.audioEffects,
		nr: entry.noiseReduction ?? null
	});
}

export function getCachedClipLoudness(key: string): number | undefined {
	const value = clipLoudnessCache.get(key);
	if (value === undefined) return undefined;
	clipLoudnessCache.delete(key);
	clipLoudnessCache.set(key, value);
	return value;
}

export function setCachedClipLoudness(key: string, lufs: number): void {
	if (clipLoudnessCache.has(key)) clipLoudnessCache.delete(key);
	else if (clipLoudnessCache.size >= MAX_CLIP_LOUDNESS_CACHE) {
		const oldest = clipLoudnessCache.keys().next().value;
		if (oldest !== undefined) clipLoudnessCache.delete(oldest);
	}
	clipLoudnessCache.set(key, lufs);
}

export function clearClipLoudnessCache(): void {
	clipLoudnessCache.clear();
	enhancedVoiceCache.clear();
}

interface StereoPeaks {
	leftPeak: number;
	rightPeak: number;
}

/** Scan stereo peak magnitudes with WASM SIMD when available. */
export function scanStereoPeaks(left: Float32Array, right: Float32Array): StereoPeaks {
	const frames = Math.min(left.length, right.length);
	if (frames === 0) return { leftPeak: 0, rightPeak: 0 };
	const rt = getAudioKernel();
	if (rt) {
		const inLIdx = AUDIO_KERNEL_LAYOUT.SCRATCH_IN_L >> 2;
		const inRIdx = AUDIO_KERNEL_LAYOUT.SCRATCH_IN_R >> 2;
		const outPtr = AUDIO_KERNEL_LAYOUT.SCRATCH_STATE;
		const outIdx = outPtr >> 3;
		let leftPeak = 0;
		let rightPeak = 0;
		for (let offset = 0; offset < frames; offset += AUDIO_KERNEL_BLOCK_FRAMES) {
			const count = Math.min(AUDIO_KERNEL_BLOCK_FRAMES, frames - offset);
			rt.f32.set(left.subarray(offset, offset + count), inLIdx);
			rt.f32.set(right.subarray(offset, offset + count), inRIdx);
			rt.exports.scanMixStereo(
				AUDIO_KERNEL_LAYOUT.SCRATCH_IN_L,
				AUDIO_KERNEL_LAYOUT.SCRATCH_IN_R,
				count,
				outPtr
			);
			const lp = rt.f64[outIdx]!;
			const rp = rt.f64[outIdx + 1]!;
			if (lp > leftPeak) leftPeak = lp;
			if (rp > rightPeak) rightPeak = rp;
		}
		return { leftPeak, rightPeak };
	}
	let leftPeak = 0;
	let rightPeak = 0;
	for (let i = 0; i < frames; i++) {
		const lv = Math.abs(left[i]!);
		const rv = Math.abs(right[i]!);
		if (lv > leftPeak) leftPeak = lv;
		if (rv > rightPeak) rightPeak = rv;
	}
	return { leftPeak, rightPeak };
}

class CompiledTargetDuck {
	private readonly sorted: MixEntryDuckWindow[];
	private active: MixEntryDuckWindow[] = [];
	private nextIndex = 0;
	private evaluations = 0;

	constructor(
		windows: MixEntryDuckWindow[],
		target: { itemId: string; trackId?: string; trackAliases?: string[] }
	) {
		const targetAliases = target.trackAliases ?? (target.trackId ? [target.trackId] : []);
		this.sorted = windows
			.filter((w) => {
				if (w.itemId === target.itemId) return false;
				if (!w.targetTrackIds) return true;
				const direct = w.targetTrackIds.includes(target.trackId ?? '');
				const aliasMatch = targetAliases.some((alias) => w.targetTrackIds!.includes(alias));
				return direct || aliasMatch;
			})
			.toSorted((a, b) => a.startSeconds - b.startSeconds);
	}

	gainAt(timeSeconds: number): number {
		while (
			this.nextIndex < this.sorted.length &&
			this.sorted[this.nextIndex]!.startSeconds <= timeSeconds
		) {
			this.active.push(this.sorted[this.nextIndex]!);
			this.nextIndex++;
		}
		let write = 0;
		for (let read = 0; read < this.active.length; read++) {
			const w = this.active[read]!;
			if (timeSeconds <= w.endSeconds + w.releaseSeconds) {
				this.active[write++] = w;
			}
		}
		this.active.length = write;
		let deepest = 0;
		for (const w of this.active) {
			this.evaluations++;
			let db = 0;
			if (timeSeconds < w.startSeconds) db = 0;
			else if (w.attackSeconds > 0 && timeSeconds < w.startSeconds + w.attackSeconds) {
				db = w.duckDb * ((timeSeconds - w.startSeconds) / w.attackSeconds);
			} else if (timeSeconds <= w.endSeconds) db = w.duckDb;
			else if (w.releaseSeconds > 0 && timeSeconds <= w.endSeconds + w.releaseSeconds)
				db = w.duckDb * (1 - (timeSeconds - w.endSeconds) / w.releaseSeconds);
			if (db < deepest) deepest = db;
		}
		return deepest === 0 ? 1 : Math.pow(10, deepest / 20);
	}

	/** The end of the unducked stretch that starts at a time, or that time when ducking is active. */
	unduckedUntil(timeSeconds: number): number {
		if (this.active.some((w) => timeSeconds <= w.endSeconds + w.releaseSeconds)) return timeSeconds;
		const next = this.sorted[this.nextIndex];
		return next ? Math.max(timeSeconds, next.startSeconds) : Number.POSITIVE_INFINITY;
	}

	get evaluationCount(): number {
		return this.evaluations;
	}
}

export interface AudioMixDiagnostics {
	onOutputWindow?: (frames: number) => void;
	onSourceWindow?: (frames: number) => void;
	onAutomationPrepared?: (gainPoints: number, transitionSpans: number) => void;
	onClip?: (sampleOffset: number, channel: number, peakValue: number) => void;
}

interface AudioChunk {
	channels: Float32Array[];
	frameOffset: number;
}

function silence(frames: number): Float32Array[] {
	return Array.from({ length: MIX_CHANNELS }, () => new Float32Array(frames));
}

function reverseChannels(channels: Float32Array[]): Float32Array[] {
	return channels.map((channel) => {
		const reversed = new Float32Array(channel.length);
		for (let index = 0; index < channel.length; index++) {
			reversed[index] = channel[channel.length - index - 1] ?? 0;
		}
		return reversed;
	});
}

class EntryAutomation {
	private readonly gainPoints: { sample: number; value: number }[];
	private readonly spans: {
		startSample: number;
		endSample: number;
		isIncoming: boolean;
		dipToSilence: boolean;
		progressPoints?: Array<{ sample: number; progress: number }>;
		progressIndex: number;
	}[];
	private gainIndex = 0;
	private spanIndex = 0;

	constructor(entry: MixEntry, diagnostics?: AudioMixDiagnostics) {
		this.gainPoints = entry.gainPoints
			.map((point) => ({
				sample: Math.round(point.whenSeconds * MIX_SAMPLE_RATE),
				value: Math.max(0, point.value)
			}))
			.sort((left, right) => left.sample - right.sample);
		this.spans = entry.transitionGainSpans
			.filter((span) => span.durationSeconds > 0)
			.map((span) => ({
				startSample: Math.round(span.startSeconds * MIX_SAMPLE_RATE),
				endSample: Math.round((span.startSeconds + span.durationSeconds) * MIX_SAMPLE_RATE),
				isIncoming: span.isIncoming,
				dipToSilence: span.dipToSilence,
				progressPoints: span.progressPoints?.map((point) => ({
					sample: Math.round(point.whenSeconds * MIX_SAMPLE_RATE),
					progress: point.progress
				})),
				progressIndex: 0
			}))
			.sort((left, right) => left.startSample - right.startSample);
		diagnostics?.onAutomationPrepared?.(this.gainPoints.length, this.spans.length);
	}

	gainAt(sample: number): number {
		let gain = 1;
		if (this.gainPoints.length > 0) {
			while (
				this.gainIndex + 1 < this.gainPoints.length &&
				this.gainPoints[this.gainIndex + 1]!.sample <= sample
			) {
				this.gainIndex++;
			}
			const left = this.gainPoints[this.gainIndex]!;
			const right = this.gainPoints[this.gainIndex + 1];
			if (sample <= this.gainPoints[0]!.sample) gain = this.gainPoints[0]!.value;
			else if (!right) gain = left.value;
			else {
				const duration = right.sample - left.sample;
				gain =
					duration <= 0
						? right.value
						: left.value + ((right.value - left.value) * (sample - left.sample)) / duration;
			}
		}
		while (this.spanIndex < this.spans.length && this.spans[this.spanIndex]!.endSample <= sample) {
			this.spanIndex++;
		}
		for (let index = this.spanIndex; index < this.spans.length; index++) {
			const span = this.spans[index]!;
			if (span.startSample > sample) break;
			if (sample >= span.endSample) continue;
			const duration = span.endSample - span.startSample;
			let progress = duration <= 1 ? 1 : (sample - span.startSample) / (duration - 1);
			const points = span.progressPoints;
			if (points?.length) {
				while (
					span.progressIndex + 1 < points.length &&
					points[span.progressIndex + 1]!.sample <= sample
				)
					span.progressIndex++;
				const left = points[span.progressIndex]!;
				const right = points[span.progressIndex + 1];
				progress =
					!right || right.sample <= left.sample
						? left.progress
						: left.progress +
							((sample - left.sample) / (right.sample - left.sample)) *
								(right.progress - left.progress);
			}
			gain *= transitionGainAtProgress(progress, span.isIncoming, span.dipToSilence);
			if (gain === 0) return 0;
		}
		return Math.max(0, gain);
	}

	/**
	 * The sample where the gain can next change, or `sample` itself while it is moving. Asked after
	 * `gainAt` for the same sample, which moves to the point and span in effect.
	 */
	steadyUntil(sample: number): number {
		let end = Number.POSITIVE_INFINITY;
		for (let index = this.spanIndex; index < this.spans.length; index++) {
			const span = this.spans[index]!;
			if (span.endSample <= sample) continue;
			if (span.startSample <= sample) return sample;
			end = span.startSample;
			break;
		}
		const first = this.gainPoints[0];
		if (!first) return end;
		if (sample < first.sample) return Math.min(end, first.sample);
		const left = this.gainPoints[this.gainIndex]!;
		const right = this.gainPoints[this.gainIndex + 1];
		if (!right) return end;
		return left.value === right.value ? Math.min(end, right.sample) : sample;
	}
}

/** How many samples from `sample` on share one gain; 0 while the gain is moving. */
function steadySamples(
	automation: EntryAutomation,
	duck: CompiledTargetDuck,
	sample: number,
	limit: number
): number {
	const automationEnd = automation.steadyUntil(sample);
	if (automationEnd <= sample) return 0;
	const duckEnd = duck.unduckedUntil(sample / MIX_SAMPLE_RATE) * MIX_SAMPLE_RATE;
	return Math.max(0, Math.min(limit, automationEnd, Math.floor(duckEnd)) - sample);
}

/** Add one clip's samples to the mix, scaled by its fades, volume keyframes and ducking. */
function addToMix(
	mix: Float32Array[],
	mixOffset: number,
	channels: Float32Array[],
	automation: EntryAutomation,
	duck: CompiledTargetDuck,
	startSample: number
): void {
	const [left, right] = channels as [Float32Array, Float32Array];
	const [mixLeft, mixRight] = mix as [Float32Array, Float32Array];
	const length = left.length;
	let index = 0;
	while (index < length) {
		const sample = startSample + index;
		const gain = automation.gainAt(sample) * duck.gainAt(sample / MIX_SAMPLE_RATE);
		// Most of a timeline plays at one volume, where asking per sample costs more than the mix.
		const end = index + Math.max(1, steadySamples(automation, duck, sample, startSample + length));
		for (; index < end; index++) {
			mixLeft[mixOffset + index]! += left[index]! * gain;
			mixRight[mixOffset + index]! += right[index]! * gain;
		}
	}
}

/**
 * One clip's processed audio at the mix rate, ending with loudness
 * normalization when the clip asks for it. The normalizer's limiter latency
 * is hidden, so the stream stays sample-aligned with the timeline.
 */
async function* streamEntryAudio(
	entry: MixEntry,
	sources: MixSources,
	recordings: RecordingLevels,
	signal?: AbortSignal,
	diagnostics?: AudioMixDiagnostics
): AsyncGenerator<Float32Array[]> {
	const loudness = entry.loudness;
	if (!loudness) {
		yield* streamEntryChain(entry, sources, signal, diagnostics);
		return;
	}
	const measured = loudness.recordingLufs ?? (await recordings.of(loudness.recording));
	const normalizer = new LoudnessNormalizer(
		MIX_SAMPLE_RATE,
		MIX_CHANNELS,
		loudnessNormalizationGainDb(measured, loudness.targetLufs),
		loudness.ceilingDb
	);
	const runUp = voiceRunUp(entry);
	if (!runUp) {
		for await (const chunk of streamEntryChain(entry, sources, signal, diagnostics)) {
			yield normalizer.process(chunk);
		}
		yield normalizer.process([], true);
		return;
	}
	let skip = Math.round(runUp.before * MIX_SAMPLE_RATE);
	let left = Math.ceil(samplePosition(entry.durationSeconds, MIX_SAMPLE_RATE));
	const clipOnly = (channels: Float32Array[]) => {
		const from = Math.min(skip, channels[0]!.length);
		const to = Math.min(from + left, channels[0]!.length);
		skip -= from;
		left -= to - from;
		return channels.map((channel) => channel.subarray(from, to));
	};
	const reaching: MixEntry = {
		...entry,
		sourceOffsetSeconds: entry.sourceOffsetSeconds - runUp.before,
		durationSeconds: entry.durationSeconds + runUp.before + runUp.after
	};
	for await (const chunk of streamEntryChain(reaching, sources, signal, diagnostics)) {
		yield clipOnly(normalizer.process(chunk));
	}
	yield clipOnly(normalizer.process([], true));
}

const VOICE_RUN_UP_SECONDS = 0.15;
const VOICE_RUN_OUT_SECONDS = 0.01;

/**
 * Seconds of the recording an enhanced clip's EQ and limiter hear around it, so they do not start
 * over at every cut. Null where a clip's source does not run evenly, or an effect rings on.
 */
function voiceRunUp(entry: MixEntry): { before: number; after: number } | null {
	if (
		!entry.voice ||
		entry.reversed ||
		entry.playbackRate !== 1 ||
		entry.playbackRateCurve?.length ||
		Math.abs(entry.pitchShiftSemitones) > ACTIVE_EPSILON ||
		getAudioEffectTailSeconds(entry.audioEffects) > 0
	)
		return null;
	return {
		before: entry.sourceOffsetSeconds >= VOICE_RUN_UP_SECONDS ? VOICE_RUN_UP_SECONDS : 0,
		after: VOICE_RUN_OUT_SECONDS
	};
}

/** Measures what is still unmeasured of a recording, once, when its first piece plays. */
class RecordingLevels {
	private readonly levels = new Map<string, Promise<number>>();

	constructor(
		private readonly entries: readonly MixEntry[],
		private readonly sources: MixSources,
		private readonly signal?: AbortSignal
	) {}

	of(recording: string): Promise<number> {
		let level = this.levels.get(recording);
		if (!level) {
			level = this.measure(recording);
			this.levels.set(recording, level);
		}
		return level;
	}

	private async measure(recording: string): Promise<number> {
		const matching: MixEntry[] = [];
		for (const entry of this.entries) {
			if (entry.loudness?.recording === recording) matching.push(entry);
		}
		// Enhanced voice v2 shares one recording measurement across all its clips.
		const firstVoice = matching.find((entry) => entry.voice !== undefined);
		if (firstVoice) {
			if (firstVoice.loudness?.measuredLufs !== undefined) {
				return firstVoice.loudness.measuredLufs;
			}
			const key = clipLoudnessCacheKey(firstVoice);
			const cached = getCachedClipLoudness(key);
			if (cached !== undefined) return cached;
			const lufs = await integratedLoudness(firstVoice, this.sources, this.signal);
			setCachedClipLoudness(key, lufs);
			return lufs;
		}
		const values = new Array<number>(matching.length);
		const uncached: Array<{ index: number; entry: MixEntry; key: string }> = [];
		for (let i = 0; i < matching.length; i++) {
			const entry = matching[i]!;
			if (entry.loudness?.measuredLufs !== undefined) {
				values[i] = entry.loudness.measuredLufs;
				continue;
			}
			const key = clipLoudnessCacheKey(entry);
			const cached = getCachedClipLoudness(key);
			if (cached !== undefined) {
				values[i] = cached;
				continue;
			}
			uncached.push({ index: i, entry, key });
		}
		uncached.sort(compareEntriesBySourceOrder);
		const measuredByKey = new Map<string, number>();
		for (const item of uncached) {
			const existing = measuredByKey.get(item.key);
			if (existing !== undefined) {
				values[item.index] = existing;
				continue;
			}
			const lufs = await integratedLoudness(item.entry, this.sources, this.signal);
			setCachedClipLoudness(item.key, lufs);
			measuredByKey.set(item.key, lufs);
			values[item.index] = lufs;
		}
		const pieces: LoudnessPiece[] = matching.map((entry, index) => ({
			lufs: values[index]!,
			seconds: entry.durationSeconds
		}));
		return combinedLoudness(pieces);
	}
}

function compareEntriesBySourceOrder(a: { entry: MixEntry }, b: { entry: MixEntry }): number {
	if (a.entry.mediaId !== b.entry.mediaId) return a.entry.mediaId < b.entry.mediaId ? -1 : 1;
	const sa = a.entry.audioStreamIndex ?? -1;
	const sb = b.entry.audioStreamIndex ?? -1;
	if (sa !== sb) return sa - sb;
	return entrySourceStartHint(a.entry) - entrySourceStartHint(b.entry);
}

function entrySourceStartHint(entry: MixEntry): number {
	let start: number;
	if ((entry.playbackRateCurve?.length ?? 0) > 0) {
		start = Math.max(
			0,
			(entry.sourceWindowStartSeconds ?? 0) - (entry.reversed ? SOURCE_GUARD_SECONDS : 0)
		);
	} else if (entry.reversed) {
		start = Math.max(
			0,
			entry.sourceOffsetSeconds -
				(entry.durationSeconds * entry.playbackRate + SOURCE_GUARD_SECONDS)
		);
	} else {
		start = Math.max(0, entry.sourceOffsetSeconds);
	}
	return entry.voice && !entry.reversed ? Math.max(0, start - VOICE_WARMUP_SECONDS) : start;
}

export interface SerializedVoiceProfile {
	mediaId: string;
	audioStreamIndex?: number;
	profile: VoiceProfile | null;
}

/** Seed pre-computed voice profiles into this thread (e.g. inside a worker). */
export function seedSerializedVoiceProfiles(
	profiles: readonly SerializedVoiceProfile[] | undefined
): void {
	if (!profiles) return;
	for (const item of profiles) {
		seedVoiceProfile(item.mediaId, item.audioStreamIndex, item.profile);
	}
}

/**
 * Resolve every enhanced-voice recording profile once and apply `joinVoiceCuts` (cut crossfades
 * and room fill in short gaps) before splitting a timeline across stretches or export ranges.
 */
export async function prepareVoiceMix(
	plannedEntries: readonly MixEntry[],
	signal?: AbortSignal,
	sharedInputs?: SharedInputCache
): Promise<{ entries: MixEntry[]; voiceProfiles: SerializedVoiceProfile[] }> {
	throwIfAborted(signal, 'Export cancelled.');
	const uniqueVoiceSources = new Map<string, { mediaId: string; audioStreamIndex?: number }>();
	for (const entry of plannedEntries) {
		if (!entry.voice || entry.tone) continue;
		const key = `${entry.mediaId}\u0000${entry.audioStreamIndex ?? ''}`;
		if (!uniqueVoiceSources.has(key)) {
			uniqueVoiceSources.set(key, {
				mediaId: entry.mediaId,
				audioStreamIndex: entry.audioStreamIndex
			});
		}
	}
	if (uniqueVoiceSources.size === 0) {
		return { entries: [...plannedEntries], voiceProfiles: [] };
	}

	const sources = new MixSources(
		sharedInputs ? { sharedInputs, fingerprintOf: mediaFingerprint } : undefined
	);
	const profileByKey = new Map<string, VoiceProfile | null>();
	try {
		for (const [key, src] of uniqueVoiceSources) {
			throwIfAborted(signal, 'Export cancelled.');
			const profile = await voiceProfileOf(src.mediaId, src.audioStreamIndex, () =>
				sources.open(src.mediaId, src.audioStreamIndex, signal)
			);
			profileByKey.set(key, profile ?? null);
		}
		const joined = await joinVoiceCuts(plannedEntries, async (entry) => {
			const key = `${entry.mediaId}\u0000${entry.audioStreamIndex ?? ''}`;
			return profileByKey.get(key) ?? undefined;
		});
		const voiceProfiles: SerializedVoiceProfile[] = [];
		for (const [key, src] of uniqueVoiceSources) {
			voiceProfiles.push({
				mediaId: src.mediaId,
				audioStreamIndex: src.audioStreamIndex,
				profile: profileByKey.get(key) ?? null
			});
		}
		return { entries: joined, voiceProfiles };
	} finally {
		await sources.dispose();
	}
}

/**
 * Collect unique entries whose pre-normalization loudness is still unknown (no `recordingLufs`,
 * no `measuredLufs`, and not in the in-memory LRU cache), sorted in source order for sequential decoding.
 */
export function collectUnmeasuredLoudnessEntries(
	entries: readonly MixEntry[]
): Array<{ key: string; entry: MixEntry }> {
	const seen = new Set<string>();
	const unmeasured: Array<{ key: string; entry: MixEntry }> = [];
	for (const entry of entries) {
		const loudness = entry.loudness;
		if (!loudness || loudness.recordingLufs !== undefined || loudness.measuredLufs !== undefined) {
			continue;
		}
		const key = clipLoudnessCacheKey(entry);
		if (getCachedClipLoudness(key) !== undefined || seen.has(key)) continue;
		seen.add(key);
		unmeasured.push({ key, entry });
	}
	unmeasured.sort(compareEntriesBySourceOrder);
	return unmeasured;
}

/**
 * Stamp `recordingLufs` onto every entry whose loudness recording now has all pieces known
 * (from stored `measuredLufs`, `clipLoudnessCache`, or `measuredByKey`).
 */
export function applyResolvedRecordingLevels(
	entries: readonly MixEntry[],
	measuredByKey?: ReadonlyMap<string, number>
): MixEntry[] {
	if (measuredByKey) {
		for (const [key, lufs] of measuredByKey) setCachedClipLoudness(key, lufs);
	}
	const unresolvedRecordings = new Set<string>();
	for (const entry of entries) {
		if (entry.loudness && entry.loudness.recordingLufs === undefined) {
			unresolvedRecordings.add(entry.loudness.recording);
		}
	}
	if (unresolvedRecordings.size === 0) return [...entries];

	const recordingLevels = new Map<string, number>();
	for (const recording of unresolvedRecordings) {
		const pieces: LoudnessPiece[] = [];
		let complete = true;
		let voiceLevel: number | undefined;
		for (const entry of entries) {
			if (entry.loudness?.recording !== recording) continue;
			let lufs = entry.loudness.measuredLufs;
			if (lufs === undefined) {
				const key = clipLoudnessCacheKey(entry);
				lufs = measuredByKey?.get(key) ?? getCachedClipLoudness(key);
			}
			if (lufs === undefined) {
				complete = false;
				break;
			}
			if (entry.voice) {
				voiceLevel = lufs;
				break;
			}
			pieces.push({ lufs, seconds: entry.durationSeconds });
		}
		if (voiceLevel !== undefined) recordingLevels.set(recording, voiceLevel);
		else if (complete) recordingLevels.set(recording, combinedLoudness(pieces));
	}
	if (recordingLevels.size === 0) return [...entries];

	return entries.map((entry) => {
		if (!entry.loudness || entry.loudness.recordingLufs !== undefined) return entry;
		const recordingLufs = recordingLevels.get(entry.loudness.recording);
		if (recordingLufs === undefined) return entry;
		return {
			...entry,
			loudness: {
				...entry.loudness,
				recordingLufs
			}
		};
	});
}

/**
 * Measure a batch of entries in one shared `MixSources` pool (sorted in source order so
 * consecutive cuts from the same file reuse one open decoder).
 */
export async function measureMixEntriesLoudnessBatch(
	items: ReadonlyArray<{ key: string; entry: MixEntry }>,
	signal?: AbortSignal,
	sharedInputs?: SharedInputCache
): Promise<Array<{ key: string; lufs: number }>> {
	if (items.length === 0) return [];
	const ordered = [...items].sort(compareEntriesBySourceOrder);
	const sources = new MixSources(
		sharedInputs ? { sharedInputs, fingerprintOf: mediaFingerprint } : undefined
	);
	try {
		const results: Array<{ key: string; lufs: number }> = [];
		for (const item of ordered) {
			throwIfAborted(signal, 'Export cancelled.');
			const lufs = await integratedLoudness(item.entry, sources, signal);
			results.push({ key: item.key, lufs });
		}
		return results;
	} finally {
		await sources.dispose();
	}
}

/**
 * Integrated loudness (LUFS) of a clip's processed audio before
 * normalization: the same chain export renders, measured per BS.1770.
 */
export async function measureMixEntryLoudness(
	entry: MixEntry,
	signal?: AbortSignal
): Promise<number> {
	const key = clipLoudnessCacheKey(entry);
	const cached = getCachedClipLoudness(key);
	if (cached !== undefined) return cached;
	const sources = new MixSources();
	try {
		const lufs = await integratedLoudness(entry, sources, signal);
		setCachedClipLoudness(key, lufs);
		return lufs;
	} finally {
		await sources.dispose();
	}
}

export interface EnhancedVoiceMeasure {
	/** Level the voice is brought up from, with what the limiter takes counted in. */
	lufs: number;
	/** Decibels the room lies under the voice, in the recording and after the clip chain. */
	roomBefore: number | null;
	roomAfter: number | null;
}

/** Measures an enhanced recording once for all its clips. */
export async function measureEnhancedVoice(
	entry: MixEntry,
	signal?: AbortSignal
): Promise<EnhancedVoiceMeasure> {
	const key = clipLoudnessCacheKey(entry);
	const cached = enhancedVoiceCache.get(key);
	if (cached) return cached;
	const sources = new MixSources();
	try {
		const measured = await enhancedVoice(entry, sources, signal);
		enhancedVoiceCache.set(key, measured);
		setCachedClipLoudness(key, measured.lufs);
		return measured;
	} finally {
		await sources.dispose();
	}
}

async function integratedLoudness(
	entry: MixEntry,
	sources: MixSources,
	signal?: AbortSignal
): Promise<number> {
	if (entry.voice) {
		const key = clipLoudnessCacheKey(entry);
		const cached = enhancedVoiceCache.get(key);
		if (cached) return cached.lufs;
		const measured = await enhancedVoice(entry, sources, signal);
		enhancedVoiceCache.set(key, measured);
		return measured.lufs;
	}
	const meter = new LoudnessMeter(MIX_SAMPLE_RATE, MIX_CHANNELS, { truePeak: false });
	for await (const chunk of streamEntryChain({ ...entry, loudness: undefined }, sources, signal)) {
		meter.push(chunk);
	}
	return meter.integratedLoudness();
}

function voiceProfile(
	entry: MixEntry,
	sources: MixSources,
	signal?: AbortSignal
): Promise<VoiceProfile | undefined> {
	return voiceProfileOf(entry.mediaId, entry.audioStreamIndex, () =>
		sources.open(entry.mediaId, entry.audioStreamIndex, signal)
	);
}

/**
 * The level an enhanced recording is brought up from, measured on the same moments for every
 * clip of it. The limiter takes a little loudness away, which this counts in, so the result
 * lands on the target.
 */
async function enhancedVoice(
	entry: MixEntry,
	sources: MixSources,
	signal?: AbortSignal
): Promise<EnhancedVoiceMeasure> {
	const profile = await voiceProfile(entry, sources, signal);
	const room = new RoomMeter(MIX_SAMPLE_RATE);
	const reader = await sources.open(entry.mediaId, entry.audioStreamIndex, signal);
	let duration: number;
	try {
		duration = await reader.duration();
	} finally {
		await sources.release(reader);
	}
	const chunks: Float32Array[][] = [];
	const meter = new LoudnessMeter(MIX_SAMPLE_RATE, MIX_CHANNELS, { truePeak: false });
	for (const { start, end } of listeningMoments(duration)) {
		const moment: MixEntry = {
			...entry,
			loudness: undefined,
			whenSeconds: 0,
			sourceOffsetSeconds: start,
			durationSeconds: end - start,
			playbackRate: 1,
			playbackRateCurve: undefined,
			reversed: false
		};
		for await (const chunk of streamEntryChain(moment, sources, signal)) {
			chunks.push(chunk);
			meter.push(chunk);
			room.push(chunk);
		}
	}
	const lufs = meter.integratedLoudness();
	const target = entry.loudness?.targetLufs ?? LOUDNESS_TARGET_LUFS;
	const gainDb = loudnessNormalizationGainDb(lufs, target);
	const limited = new LoudnessMeter(MIX_SAMPLE_RATE, MIX_CHANNELS, { truePeak: false });
	const normalizer = new LoudnessNormalizer(
		MIX_SAMPLE_RATE,
		MIX_CHANNELS,
		gainDb,
		entry.loudness?.ceilingDb
	);
	for (const chunk of chunks) limited.push(normalizer.process(chunk));
	const lost = lufs + gainDb - limited.integratedLoudness();
	return {
		lufs: Number.isFinite(lost) ? lufs - lost : lufs,
		roomBefore: profile?.roomBelowVoiceDb ?? null,
		roomAfter: room.belowVoiceDb()
	};
}

async function* streamEntryChain(
	entry: MixEntry,
	sources: MixSources,
	signal?: AbortSignal,
	diagnostics?: AudioMixDiagnostics
): AsyncGenerator<Float32Array[]> {
	const reader = entry.tone
		? null
		: await sources.open(
				entry.mediaId,
				entry.audioStreamIndex,
				signal,
				entry.reversed ? undefined : entrySourceStartHint(entry)
			);
	let failed = false;
	try {
		const profile = entry.voice && reader ? await voiceProfile(entry, sources, signal) : undefined;
		yield* processEntrySource(entry, reader, profile, signal, diagnostics);
	} catch (error) {
		failed = true;
		throw error;
	} finally {
		if (reader) {
			if (failed) await reader.close();
			else await sources.release(reader);
		}
	}
}

async function* processEntrySource(
	entry: MixEntry,
	reader: MixSourceReader | null,
	profile: VoiceProfile | undefined,
	signal?: AbortSignal,
	diagnostics?: AudioMixDiagnostics
): AsyncGenerator<Float32Array[]> {
	const targetFrames = Math.max(
		0,
		Math.ceil(samplePosition(entry.durationSeconds, MIX_SAMPLE_RATE))
	);
	const hasVariableSpeed = (entry.playbackRateCurve?.length ?? 0) > 0;
	const sourceDuration = entry.durationSeconds * entry.playbackRate + SOURCE_GUARD_SECONDS;
	const sourceStart = hasVariableSpeed
		? Math.max(
				0,
				(entry.sourceWindowStartSeconds ?? 0) - (entry.reversed ? SOURCE_GUARD_SECONDS : 0)
			)
		: entry.reversed
			? Math.max(0, entry.sourceOffsetSeconds - sourceDuration)
			: Math.max(0, entry.sourceOffsetSeconds);
	const sourceEnd = hasVariableSpeed
		? Math.max(
				sourceStart,
				(entry.sourceWindowEndSeconds ?? sourceStart) + (entry.reversed ? 0 : SOURCE_GUARD_SECONDS)
			)
		: entry.reversed
			? Math.max(0, entry.sourceOffsetSeconds)
			: sourceStart + sourceDuration;
	const sourceRate = reader?.sampleRate ?? MIX_SAMPLE_RATE;
	const voiceRange =
		profile && !entry.reversed
			? voiceSourceRange(sourceStart, sourceEnd, sourceRate)
			: { inputStart: 0, outputStart: 0, outputEnd: Number.POSITIVE_INFINITY };
	const listens = profile !== undefined && !entry.reversed;
	const readStart = listens ? voiceRange.inputStart / sourceRate : sourceStart;
	const readEnd = listens ? sourceEnd + VOICE_LOOKAHEAD_SECONDS : sourceEnd;
	let voice: VoiceStage | null = null;
	let cursor = entry.reversed ? readEnd : readStart;
	let sampleRate = 0;
	let channelCount = 0;
	let timeStretch: StreamingTimeStretch | null = null;
	let microSpeeds: MicroSpeed[] | null = null;
	let eq: StreamingAudioEq | null = null;
	let effectChain: StreamingAudioEffectChain | null = null;
	let noiseReduction: StreamingNoiseReduction | null = null;
	let resamplers: AbsolutePhaseResampler[] | null = null;
	let emittedFrames = 0;

	while (emittedFrames < targetFrames) {
		throwIfAborted(signal, 'Export cancelled.');
		const currentRate = mixEntryPlaybackRateAtTime(
			entry,
			entry.whenSeconds + emittedFrames / MIX_SAMPLE_RATE
		);
		const sourceWindowSeconds =
			(hasVariableSpeed ? 0.12 : SOURCE_WINDOW_SECONDS) * Math.min(1, currentRate);
		const chunkStart = entry.reversed ? Math.max(readStart, cursor - sourceWindowSeconds) : cursor;
		const chunkEnd = entry.reversed ? cursor : Math.min(readEnd, cursor + sourceWindowSeconds);
		if (chunkEnd <= chunkStart) break;
		let decoded: DecodedAudioChunk;
		try {
			if (!reader) {
				const samples = new Float32Array(Math.ceil((chunkEnd - chunkStart) * MIX_SAMPLE_RATE));
				for (let i = 0; i < samples.length; i++)
					samples[i] = timerToneSample(chunkStart + i / MIX_SAMPLE_RATE, entry.tone!);
				decoded = { channels: [samples], sampleRate: MIX_SAMPLE_RATE };
			} else
				decoded = await reader.read(chunkStart, chunkEnd, entry.reversed ? chunkEnd : undefined);
		} catch (error) {
			if (isAbortError(error)) throw error;
			throw new Error('A timeline clip could not be decoded.', {
				cause: error
			});
		}
		cursor = entry.reversed ? chunkStart : chunkEnd;
		const sourceFinished = entry.reversed ? cursor <= readStart : cursor >= readEnd;
		if (decoded.channels.length === 0 || decoded.channels[0]!.length === 0) {
			if (sourceFinished) break;
			continue;
		}
		diagnostics?.onSourceWindow?.(decoded.channels[0]!.length);
		// The voice stage hears one or two channels.
		if (profile && decoded.channels.length > 2)
			decoded = { ...decoded, channels: downmixToOutputChannels(decoded.channels, 2) };
		if (sampleRate === 0) {
			sampleRate = decoded.sampleRate;
			channelCount = decoded.channels.length;
			if (profile)
				voice = new VoiceStage(
					channelCount,
					sampleRate,
					profile,
					entry.voice!.strength,
					voiceRange
				);
			const needsStretch =
				hasVariableSpeed ||
				needsTimeStretch(entry.playbackRate) ||
				Math.abs(entry.pitchShiftSemitones) > ACTIVE_EPSILON;
			if (needsStretch) {
				timeStretch = await StreamingTimeStretch.create(
					channelCount,
					entry.playbackRate,
					Math.pow(2, entry.pitchShiftSemitones / 12)
				);
			} else if (isMicroSpeed(entry.playbackRate)) {
				microSpeeds = Array.from(
					{ length: channelCount },
					() => new MicroSpeed(entry.playbackRate)
				);
			}
			eq = new StreamingAudioEq(channelCount, sampleRate, entry.audioEqStages);
			effectChain = new StreamingAudioEffectChain(entry.audioEffects, sampleRate, channelCount);
			if (isNoiseReductionActive(entry.noiseReduction)) {
				noiseReduction = new StreamingNoiseReduction(
					channelCount,
					sampleRate,
					entry.noiseReduction!
				);
			}
			if (sampleRate !== MIX_SAMPLE_RATE) {
				resamplers = Array.from(
					{ length: channelCount },
					() => new AbsolutePhaseResampler(sampleRate, MIX_SAMPLE_RATE)
				);
			}
		} else if (decoded.sampleRate !== sampleRate || decoded.channels.length !== channelCount) {
			throw new Error('A timeline clip changed audio format during export.');
		}

		let channels = entry.reversed ? reverseChannels(decoded.channels) : decoded.channels;
		if (voice) channels = voice.process(channels, sourceFinished);
		if (channels[0]?.length === 0) continue;
		if (noiseReduction) channels = noiseReduction.process(channels, sourceFinished, signal);
		if (channels[0]?.length === 0) continue;
		if (microSpeeds)
			channels = channels.map((channel, index) =>
				microSpeeds![index]!.process(channel, sourceFinished)
			);
		if (timeStretch) {
			timeStretch.setTempo(currentRate);
			channels = timeStretch.process(
				channels,
				sourceFinished,
				Math.ceil(samplePosition(entry.durationSeconds, sampleRate))
			);
		}
		if (channels[0]?.length === 0) continue;
		channels = eq!.process(channels);
		if (effectChain && !effectChain.isEmpty()) channels = effectChain.process(channels);
		if (resamplers) {
			channels = channels.map((channel, index) =>
				resamplers![index]!.processChunk(channel, sourceFinished)
			);
		}
		if (channels[0]?.length === 0) continue;
		let mapped = downmixToOutputChannels(channels, MIX_CHANNELS);
		const remaining = targetFrames - emittedFrames;
		if (mapped[0]!.length > remaining)
			mapped = mapped.map((channel) => channel.slice(0, remaining));
		emittedFrames += mapped[0]!.length;
		yield mapped;
		if (sourceFinished) break;
	}
	// Processing latency or a source that stops early leaves a short remainder.
	// Fill it with silence so later clips and effect tails stay on their samples.
	if (emittedFrames < targetFrames) {
		yield silence(targetFrames - emittedFrames);
	}
	const tailSeconds = getAudioEffectTailSeconds(entry.audioEffects);
	if (tailSeconds > 0.001 && effectChain && !effectChain.isEmpty() && sampleRate !== 0) {
		const tailSamplesMix = Math.ceil(samplePosition(tailSeconds, MIX_SAMPLE_RATE));
		let remainingMix = tailSamplesMix;
		const drainChunkMix = 2048;
		while (remainingMix > 0) {
			throwIfAborted(signal, 'Export cancelled.');
			const countMix = Math.min(drainChunkMix, remainingMix);
			const countSrc = Math.max(1, Math.ceil((countMix * sampleRate) / MIX_SAMPLE_RATE));
			let tailChannels = effectChain.drain(countSrc);
			if (sampleRate !== MIX_SAMPLE_RATE && resamplers) {
				tailChannels = tailChannels.map((ch, idx) =>
					resamplers![idx]!.processChunk(ch, remainingMix <= drainChunkMix)
				);
				if (tailChannels[0]!.length === 0) break;
			}
			let mapped = downmixToOutputChannels(tailChannels, MIX_CHANNELS);
			if (mapped[0]!.length > remainingMix) mapped = mapped.map((c) => c.slice(0, remainingMix));
			yield mapped;
			remainingMix -= mapped[0]!.length;
			if (mapped[0]!.length === 0) break;
		}
	}
}

function voiceSourceRange(startSeconds: number, endSeconds: number, sampleRate: number) {
	const outputStart = Math.ceil(samplePosition(startSeconds, sampleRate));
	return {
		inputStart: voiceStageStart(outputStart, sampleRate),
		outputStart,
		outputEnd: Math.ceil(samplePosition(endSeconds, sampleRate))
	};
}

class EntryAudioReader {
	private readonly chunks: AudioChunk[] = [];
	private availableFrames = 0;
	private consumedFrames = 0;

	constructor(private readonly iterator: AsyncGenerator<Float32Array[]>) {}

	async discard(frames: number): Promise<void> {
		if (frames > 0) await this.read(frames, false);
	}

	async take(frames: number): Promise<Float32Array[]> {
		return this.read(frames, true);
	}

	private async read(frames: number, copy: boolean): Promise<Float32Array[]> {
		while (this.availableFrames < frames) {
			const next = await this.iterator.next();
			// An effect tail can drain short; the rest of its span is silence.
			const channels = next.done ? silence(frames - this.availableFrames) : next.value;
			const chunkFrames = channels[0]?.length ?? 0;
			if (chunkFrames === 0) continue;
			this.chunks.push({ channels, frameOffset: 0 });
			this.availableFrames += chunkFrames;
		}
		const output = copy
			? [new Float32Array(frames), new Float32Array(frames)]
			: [new Float32Array(0), new Float32Array(0)];
		let remaining = frames;
		let outputOffset = 0;
		while (remaining > 0) {
			const chunk = this.chunks[0]!;
			const chunkFrames = chunk.channels[0]!.length;
			const count = Math.min(remaining, chunkFrames - chunk.frameOffset);
			if (copy) {
				for (let channel = 0; channel < MIX_CHANNELS; channel++) {
					output[channel]!.set(
						chunk.channels[channel]!.subarray(chunk.frameOffset, chunk.frameOffset + count),
						outputOffset
					);
				}
			}
			chunk.frameOffset += count;
			this.availableFrames -= count;
			this.consumedFrames += count;
			remaining -= count;
			outputOffset += count;
			if (chunk.frameOffset === chunkFrames) this.chunks.shift();
		}
		return output;
	}

	get position(): number {
		return this.consumedFrames;
	}

	async close(): Promise<void> {
		await this.iterator.return(undefined);
	}
}

interface PreparedEntry {
	originalIndex: number;
	entry: MixEntry;
	streamEntry: MixEntry;
	sourceKey: string;
	startSample: number;
	streamStartSample: number;
	endSample: number;
	automation: EntryAutomation;
	duck: CompiledTargetDuck;
	reader: EntryAudioReader | null;
}

export interface MixRangeOptions {
	/** Shared source pool (caller owns disposal when provided). */
	sources?: MixSources;
	/** Total timeline samples to clamp entry end bounds against (defaults to `rangeEndSample`). */
	totalSamples?: number;
	/** Output window size in samples (defaults to 5 s = 240,000 samples). */
	windowSamples?: number;
	/** True when `joinVoiceCuts` has already been applied to `plannedEntries`. */
	cutsAlreadyJoined?: boolean;
}

export interface MixAudioWindow {
	samples: Float32Array[];
	sampleRate: number;
	channels: number;
	leftPeak: number;
	rightPeak: number;
	maxRawPeak: number;
}

function isEntryStateless(entry: MixEntry): boolean {
	return (
		!entry.voice &&
		!entry.loudness &&
		!isNoiseReductionActive(entry.noiseReduction) &&
		!entry.audioEqStages.some(isAudioEqStageActive) &&
		entry.audioEffects.length === 0
	);
}

function canFastStartEntry(entry: MixEntry): boolean {
	return (
		!entry.reversed &&
		!(entry.playbackRateCurve?.length ?? 0) &&
		!needsTimeStretch(entry.playbackRate) &&
		!isMicroSpeed(entry.playbackRate) &&
		Math.abs(entry.pitchShiftSemitones) <= ACTIVE_EPSILON &&
		Math.abs(entry.playbackRate - 1) <= ACTIVE_EPSILON
	);
}

interface RangeStream {
	streamEntry: MixEntry;
	streamStartSample: number;
}

function buildStreamEntryForRange(
	entry: MixEntry,
	entryStartSample: number,
	origTargetFrames: number,
	rangeStartSample: number
): RangeStream {
	const skipSamples = rangeStartSample - entryStartSample;
	if (skipSamples <= 0 || !canFastStartEntry(entry)) {
		return { streamEntry: entry, streamStartSample: entryStartSample };
	}
	let alignedSkip = 0;
	if (isEntryStateless(entry)) {
		if (skipSamples > RESAMPLE_ALIGN_SAMPLES * 2) {
			alignedSkip =
				Math.floor(
					Math.max(0, Math.min(skipSamples, origTargetFrames) - RESAMPLE_ALIGN_SAMPLES) /
						RESAMPLE_ALIGN_SAMPLES
				) * RESAMPLE_ALIGN_SAMPLES;
		}
	} else if (skipSamples > MAX_EXACT_PREROLL_SAMPLES) {
		const warmup = isNoiseReductionActive(entry.noiseReduction)
			? NR_WARMUP_SAMPLES
			: entry.voice
				? VOICE_STAGE_WARMUP_SAMPLES
				: STATEFUL_WARMUP_SAMPLES;
		alignedSkip =
			Math.floor(
				Math.max(0, Math.min(skipSamples, origTargetFrames) - warmup) / RESAMPLE_ALIGN_SAMPLES
			) * RESAMPLE_ALIGN_SAMPLES;
	}
	if (alignedSkip <= 0) {
		return { streamEntry: entry, streamStartSample: entryStartSample };
	}
	const shiftedEntry: MixEntry = {
		...entry,
		sourceOffsetSeconds: entry.sourceOffsetSeconds + alignedSkip / MIX_SAMPLE_RATE,
		durationSeconds: Math.max(0, origTargetFrames - alignedSkip) / MIX_SAMPLE_RATE
	};
	return {
		streamEntry: shiftedEntry,
		streamStartSample: entryStartSample + alignedSkip
	};
}

/**
 * Mixes `[rangeStartSample, rangeEndSample)` of the timeline into bounded windows with exact
 * sample alignment and stateful continuity for clips crossing `rangeStartSample`.
 */
export async function* mixAudioSampleRange(
	plannedEntries: MixEntry[],
	rangeStartSample: number,
	rangeEndSample: number,
	signal?: AbortSignal,
	diagnostics?: AudioMixDiagnostics,
	options?: MixRangeOptions
): AsyncGenerator<MixAudioWindow> {
	throwIfAborted(signal, 'Export cancelled.');
	const startBound = Math.max(0, Math.floor(rangeStartSample));
	const endBound = Math.max(startBound, Math.floor(rangeEndSample));
	if (endBound <= startBound) return;
	const clampTotal = Math.max(endBound, options?.totalSamples ?? endBound);
	const windowStep = Math.max(1, Math.floor(options?.windowSamples ?? MIX_WINDOW_SAMPLES));

	const ownsSources = !options?.sources;
	const sources = options?.sources ?? new MixSources();
	let entries: MixEntry[];
	try {
		entries = options?.cutsAlreadyJoined
			? plannedEntries
			: await joinVoiceCuts(plannedEntries, (entry) => voiceProfile(entry, sources, signal));
	} catch (error) {
		if (ownsSources) await sources.dispose();
		throw error;
	}

	const duckSources = collectMixEntryDuckWindows(plannedEntries);
	const prepared: PreparedEntry[] = [];
	for (let originalIndex = 0; originalIndex < entries.length; originalIndex++) {
		const entry = entries[originalIndex]!;
		const startSample = Math.floor(samplePosition(entry.whenSeconds, MIX_SAMPLE_RATE));
		const origTargetFrames = Math.ceil(samplePosition(entry.durationSeconds, MIX_SAMPLE_RATE));
		const tailSamples = Math.ceil(
			samplePosition(getAudioEffectTailSeconds(entry.audioEffects), MIX_SAMPLE_RATE)
		);
		const endSample = Math.min(clampTotal, startSample + origTargetFrames + tailSamples);
		if (endSample <= startBound || startSample >= endBound) continue;
		const { streamEntry, streamStartSample } = buildStreamEntryForRange(
			entry,
			startSample,
			origTargetFrames,
			startBound
		);
		prepared.push({
			originalIndex,
			entry,
			streamEntry,
			sourceKey: entry.tone
				? `tone:${originalIndex}`
				: `${entry.mediaId}:${entry.audioStreamIndex ?? ''}`,
			startSample,
			streamStartSample,
			endSample,
			automation: new EntryAutomation(entry, diagnostics),
			duck: new CompiledTargetDuck(duckSources, {
				itemId: entry.itemId,
				trackId: entry.trackId,
				trackAliases: entry.duckTrackAliases ?? (entry.trackId ? [entry.trackId] : undefined)
			}),
			reader: null
		});
	}

	prepared.sort((a, b) => a.startSample - b.startSample || a.originalIndex - b.originalIndex);

	const recordings = new RecordingLevels(entries, sources, signal);
	let activeHead = 0;
	try {
		for (let windowStart = startBound; windowStart < endBound; windowStart += windowStep) {
			throwIfAborted(signal, 'Export cancelled.');
			const windowEnd = Math.min(endBound, windowStart + windowStep);
			const windowLength = windowEnd - windowStart;
			diagnostics?.onOutputWindow?.(windowLength);
			const mix = [new Float32Array(windowLength), new Float32Array(windowLength)];

			while (activeHead < prepared.length && prepared[activeHead]!.endSample <= windowStart) {
				activeHead++;
			}

			const bySource = new Map<string, PreparedEntry[]>();
			for (let i = activeHead; i < prepared.length; i++) {
				const current = prepared[i]!;
				if (current.startSample >= windowEnd) break;
				if (current.endSample <= windowStart) continue;
				let group = bySource.get(current.sourceKey);
				if (!group) {
					group = [];
					bySource.set(current.sourceKey, group);
				}
				group.push(current);
			}

			const rendered: Array<{
				current: PreparedEntry;
				channels: Float32Array[];
				startSample: number;
			}> = [];
			await Promise.all(
				Array.from(bySource.values(), async (group) => {
					for (const current of group) {
						const startSample = Math.max(windowStart, current.startSample);
						const endSample = Math.min(windowEnd, current.endSample);
						if (endSample <= startSample) continue;
						current.reader ??= new EntryAudioReader(
							streamEntryAudio(current.streamEntry, sources, recordings, signal, diagnostics)
						);
						const entryOffset = startSample - current.streamStartSample;
						if (current.reader.position < entryOffset) {
							await current.reader.discard(entryOffset - current.reader.position);
						}
						if (current.reader.position !== entryOffset) {
							throw new Error('Audio mix state advanced past its timeline position.');
						}
						const channels = await current.reader.take(endSample - startSample);
						if (endSample === current.endSample) {
							await current.reader.close();
							current.reader = null;
						}
						rendered.push({ current, channels, startSample });
					}
				})
			);

			rendered.sort((a, b) => a.current.originalIndex - b.current.originalIndex);
			for (const overlap of rendered) {
				addToMix(
					mix,
					overlap.startSample - windowStart,
					overlap.channels,
					overlap.current.automation,
					overlap.current.duck,
					overlap.startSample
				);
			}

			const rawPeaks = scanStereoPeaks(mix[0]!, mix[1]!);
			const maxRawPeak = Math.max(rawPeaks.leftPeak, rawPeaks.rightPeak);
			let leftPeak = rawPeaks.leftPeak;
			let rightPeak = rawPeaks.rightPeak;
			if (maxRawPeak > 1) {
				leftPeak = 0;
				rightPeak = 0;
				for (let channelIndex = 0; channelIndex < mix.length; channelIndex++) {
					const channel = mix[channelIndex]!;
					let chPeak = 0;
					for (let sample = 0; sample < channel.length; sample++) {
						const raw = channel[sample]!;
						let out = raw;
						if (Math.abs(raw) > 1) {
							diagnostics?.onClip?.(windowStart + sample, channelIndex, Math.abs(raw));
							out = Math.tanh(raw);
							channel[sample] = out;
						}
						const a = out < 0 ? -out : out;
						if (a > chPeak) chPeak = a;
					}
					if (channelIndex === 0) leftPeak = chPeak;
					else rightPeak = chPeak;
				}
			}

			yield {
				samples: mix,
				sampleRate: MIX_SAMPLE_RATE,
				channels: MIX_CHANNELS,
				leftPeak,
				rightPeak,
				maxRawPeak
			};
		}
	} finally {
		await Promise.all(prepared.map((entry) => entry.reader?.close()));
		if (ownsSources) await sources.dispose();
	}
}

export async function* mixAudioWindows(
	plannedEntries: MixEntry[],
	durationSeconds: number,
	signal?: AbortSignal,
	diagnostics?: AudioMixDiagnostics
): AsyncGenerator<MixAudioWindow> {
	throwIfAborted(signal, 'Export cancelled.');
	if (plannedEntries.length === 0 || durationSeconds <= 0) return;
	const totalSamples = Math.ceil(samplePosition(durationSeconds, MIX_SAMPLE_RATE));
	yield* mixAudioSampleRange(plannedEntries, 0, totalSamples, signal, diagnostics, {
		totalSamples
	});
}

export function mixDurationSeconds(entries: MixEntry[]): number {
	return entries.reduce(
		(max, entry) => Math.max(max, entry.whenSeconds + entry.durationSeconds),
		0
	);
}

import { isAbortError, throwIfAborted } from '@openpost/editor-shared/abort';
import { timerToneSample } from '../timers/audio';
/* oxlint-disable anti-slop/no-conditional-empty-object-spread, anti-slop/require-safety-comment-for-type-assertion */
import { mixEntryPlaybackRateAtTime, type MixEntry } from '../media/render-plan';
import { collectMixEntryDuckWindows, type MixEntryDuckWindow } from './audio-ducking';
import {
	MixSources,
	samplePosition,
	type DecodedAudioChunk,
	type MixSourceReader
} from './mix-sources';
import { StreamingAudioEq } from './audio-eq';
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
import { listeningMoments, voiceProfileOf } from './voice-profile';
import {
	VOICE_LOOKAHEAD_SECONDS,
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
		const pieces: LoudnessPiece[] = [];
		for (const entry of this.entries) {
			if (entry.loudness?.recording !== recording) continue;
			const lufs =
				entry.loudness.measuredLufs ?? (await integratedLoudness(entry, this.sources, this.signal));
			// Every clip of an enhanced voice has the same one.
			if (entry.voice) return lufs;
			pieces.push({ lufs, seconds: entry.durationSeconds });
		}
		return combinedLoudness(pieces);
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
	const sources = new MixSources();
	try {
		return await integratedLoudness(entry, sources, signal);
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
	const sources = new MixSources();
	try {
		return await enhancedVoice(entry, sources, signal);
	} finally {
		await sources.dispose();
	}
}

async function integratedLoudness(
	entry: MixEntry,
	sources: MixSources,
	signal?: AbortSignal
): Promise<number> {
	if (entry.voice) return (await enhancedVoice(entry, sources, signal)).lufs;
	const meter = new LoudnessMeter(MIX_SAMPLE_RATE, MIX_CHANNELS);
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
	const chunks: Float32Array[][] = [];
	const meter = new LoudnessMeter(MIX_SAMPLE_RATE, MIX_CHANNELS, { truePeak: false });
	try {
		for (const { start, end } of listeningMoments(await reader.duration())) {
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
	} finally {
		await reader.close();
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
		: await sources.open(entry.mediaId, entry.audioStreamIndex, signal);
	try {
		const profile = entry.voice && reader ? await voiceProfile(entry, sources, signal) : undefined;
		yield* processEntrySource(entry, reader, profile, signal, diagnostics);
	} finally {
		await reader?.close();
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
			} else decoded = await reader.read(chunkStart, chunkEnd, entry.reversed ? chunkEnd : readEnd);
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
	entry: MixEntry;
	startSample: number;
	endSample: number;
	automation: EntryAutomation;
	reader: EntryAudioReader | null;
}

export async function* mixAudioWindows(
	plannedEntries: MixEntry[],
	durationSeconds: number,
	signal?: AbortSignal,
	diagnostics?: AudioMixDiagnostics
): AsyncGenerator<{
	samples: Float32Array[];
	sampleRate: number;
	channels: number;
}> {
	throwIfAborted(signal, 'Export cancelled.');
	if (plannedEntries.length === 0 || durationSeconds <= 0) return;
	const sources = new MixSources();
	const totalSamples = Math.ceil(samplePosition(durationSeconds, MIX_SAMPLE_RATE));
	const duckSources = collectMixEntryDuckWindows(plannedEntries);
	const entries = await joinVoiceCuts(plannedEntries, (entry) =>
		voiceProfile(entry, sources, signal)
	).catch(async (error: unknown) => {
		await sources.dispose();
		throw error;
	});
	const prepared: PreparedEntry[] = entries.map((entry) => {
		const startSample = Math.floor(samplePosition(entry.whenSeconds, MIX_SAMPLE_RATE));
		const tailSamples = Math.ceil(
			samplePosition(getAudioEffectTailSeconds(entry.audioEffects), MIX_SAMPLE_RATE)
		);
		return {
			entry,
			startSample,
			endSample: Math.min(
				totalSamples,
				startSample +
					Math.ceil(samplePosition(entry.durationSeconds, MIX_SAMPLE_RATE)) +
					tailSamples
			),
			automation: new EntryAutomation(entry, diagnostics),
			reader: null
		};
	});
	const compiledDucks = prepared.map(
		(p) =>
			new CompiledTargetDuck(duckSources, {
				itemId: p.entry.itemId,
				trackId: p.entry.trackId,
				trackAliases: p.entry.duckTrackAliases ?? (p.entry.trackId ? [p.entry.trackId] : undefined)
			})
	);
	const recordings = new RecordingLevels(entries, sources, signal);
	try {
		for (let windowStart = 0; windowStart < totalSamples; windowStart += MIX_WINDOW_SAMPLES) {
			throwIfAborted(signal, 'Export cancelled.');
			const windowEnd = Math.min(totalSamples, windowStart + MIX_WINDOW_SAMPLES);
			const windowLength = windowEnd - windowStart;
			diagnostics?.onOutputWindow?.(windowLength);
			const mix = [new Float32Array(windowLength), new Float32Array(windowLength)];
			// Clips that sound at the same time decode at the same time.
			const overlaps = await Promise.all(
				prepared.map(async (current) => {
					const startSample = Math.max(windowStart, current.startSample);
					const endSample = Math.min(windowEnd, current.endSample);
					if (endSample <= startSample) return null;
					current.reader ??= new EntryAudioReader(
						streamEntryAudio(current.entry, sources, recordings, signal, diagnostics)
					);
					const entryOffset = startSample - current.startSample;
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
					return { channels, startSample };
				})
			);
			overlaps.forEach((overlap, index) => {
				if (!overlap) return;
				addToMix(
					mix,
					overlap.startSample - windowStart,
					overlap.channels,
					prepared[index]!.automation,
					compiledDucks[index]!,
					overlap.startSample
				);
			});
			for (let channelIndex = 0; channelIndex < mix.length; channelIndex++) {
				const channel = mix[channelIndex]!;
				for (let sample = 0; sample < channel.length; sample++) {
					const raw = channel[sample]!;
					if (Math.abs(raw) > 1) {
						diagnostics?.onClip?.(windowStart + sample, channelIndex, Math.abs(raw));
						channel[sample] = Math.tanh(raw);
					}
				}
			}
			yield {
				samples: mix,
				sampleRate: MIX_SAMPLE_RATE,
				channels: MIX_CHANNELS
			};
		}
	} finally {
		await Promise.all(prepared.map((entry) => entry.reader?.close()));
		await sources.dispose();
	}
}

export function mixDurationSeconds(entries: MixEntry[]): number {
	return entries.reduce(
		(max, entry) => Math.max(max, entry.whenSeconds + entry.durationSeconds),
		0
	);
}

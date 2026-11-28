import { isAbortError, throwIfAborted } from '@openpost/editor-shared/abort';
import { timerToneSample } from '../timers/audio';
/* oxlint-disable anti-slop/no-conditional-empty-object-spread, anti-slop/require-safety-comment-for-type-assertion */
import { mixEntryPlaybackRateAtTime, type MixEntry } from '../media/render-plan';
import { collectMixEntryDuckWindows, type MixEntryDuckWindow } from './audio-ducking';
import { mediaPool } from '../media/pool.svelte';
import { resolveMediaBlob } from '../media/resolve-media-blob';
import { ensureAc3DecoderForCodec } from '@openpost/editor-shared/media';
import { StreamingAudioEq } from './audio-eq';
import { getAudioEffectTailSeconds, StreamingAudioEffectChain } from './audio-effects';
import { isNoiseReductionActive, StreamingNoiseReduction } from './audio-noise-reduction';
import { StreamingTimeStretch } from './process-audio';
import { LoudnessMeter, LoudnessNormalizer, loudnessNormalizationGainDb } from './loudness';
import { AbsolutePhaseResampler, downmixToOutputChannels } from './sample-rate-converter';
import { transitionGainAtProgress } from './transition-crossfade';
import { ALL_FORMATS, AudioSampleSink, BlobSource, Input } from 'mediabunny';

export const MIX_SAMPLE_RATE = 48_000;
export const MIX_CHANNELS = 2;
export const MIX_WINDOW_SECONDS = 5;
export const MIX_WINDOW_SAMPLES = MIX_WINDOW_SECONDS * MIX_SAMPLE_RATE;

const SOURCE_WINDOW_SECONDS = 5;
const SOURCE_GUARD_SECONDS = 0;
const ACTIVE_EPSILON = 0.0001;
const SAMPLE_POSITION_TOLERANCE = 1e-7;

// Frame-to-second subtraction can put an exact sample boundary a few ULPs past an integer.
// Preserve floor/ceil semantics for fractional samples without inventing a sample at EOF.
function samplePosition(seconds: number, sampleRate: number): number {
	const position = seconds * sampleRate;
	const nearest = Math.round(position);
	const tolerance = Math.max(SAMPLE_POSITION_TOLERANCE, Math.abs(position) * Number.EPSILON * 4);
	return Math.abs(position - nearest) <= tolerance ? nearest : position;
}

export class CompiledTargetDuck {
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

	get evaluationCount(): number {
		return this.evaluations;
	}
}

export interface AudioMixDiagnostics {
	onOutputWindow?: (frames: number) => void;
	onSourceWindow?: (frames: number) => void;
	onAutomationPrepared?: (gainPoints: number, transitionSpans: number) => void;
}

interface DecodedAudioChunk {
	channels: Float32Array[];
	sampleRate: number;
}

interface AudioChunk {
	channels: Float32Array[];
	frameOffset: number;
}

async function decodeSourceSlice(
	blob: Blob,
	startSeconds: number,
	endSeconds: number,
	signal?: AbortSignal,
	audioStreamIndex?: number
): Promise<DecodedAudioChunk> {
	throwIfAborted(signal, 'Export cancelled.');
	const input = new Input({
		source: new BlobSource(blob),
		formats: ALL_FORMATS
	});
	let sink: AudioSampleSink | null = null;
	try {
		const track =
			audioStreamIndex === undefined
				? await input.getPrimaryAudioTrack()
				: ((await input.getAudioTracks())[audioStreamIndex] ?? null);
		if (!track) throw new Error('The clip has no audio track.');
		await ensureAc3DecoderForCodec(track.codec);
		sink = new AudioSampleSink(track);
		const start = Math.max(0, startSeconds);
		const end = Math.max(start, endSeconds);
		let sampleRate = track.sampleRate || MIX_SAMPLE_RATE;
		let channelCount = 0;
		let totalFrames = 0;
		let decodedEnd = start;
		const chunks: Float32Array[][] = [];
		for await (const sample of sink.samples(start, end)) {
			try {
				throwIfAborted(signal, 'Export cancelled.');
				if (chunks.length > 0 && sample.sampleRate !== sampleRate) {
					throw new Error('The audio sample rate changed while decoding.');
				}
				sampleRate = sample.sampleRate || sampleRate;
				const nextChannelCount = Math.max(1, sample.numberOfChannels);
				if (channelCount > 0 && nextChannelCount !== channelCount) {
					throw new Error('The audio channel layout changed while decoding.');
				}
				channelCount = nextChannelCount;
				const overlapStart = Math.max(start, sample.timestamp);
				const overlapEnd = Math.min(end, sample.timestamp + sample.duration);
				const frameOffset = Math.max(
					0,
					Math.min(
						sample.numberOfFrames,
						Math.ceil(samplePosition(overlapStart - sample.timestamp, sampleRate))
					)
				);
				const frameEnd = Math.max(
					frameOffset,
					Math.min(
						sample.numberOfFrames,
						Math.ceil(samplePosition(overlapEnd - sample.timestamp, sampleRate))
					)
				);
				const frames = frameEnd - frameOffset;
				if (frames === 0) continue;
				const planes = Array.from({ length: channelCount }, (_, channel) => {
					const plane = new Float32Array(frames);
					sample.copyTo(plane, {
						format: 'f32-planar',
						planeIndex: channel,
						frameOffset,
						frameCount: frames
					});
					return plane;
				});
				chunks.push(planes);
				totalFrames += frames;
				decodedEnd = Math.max(decodedEnd, sample.timestamp + sample.duration);
			} finally {
				sample.close();
			}
		}
		// Recordings often end their audio a few frames before their video. Past the
		// audio track's end, the requested window is silence, not a failed export.
		let paddingFrames = 0;
		if (decodedEnd < end) {
			const sourceEnd = await track.computeDuration();
			if (end > sourceEnd && decodedEnd >= sourceEnd - 1 / sampleRate) {
				paddingFrames = Math.max(
					0,
					Math.ceil(samplePosition(end, sampleRate)) -
						Math.ceil(samplePosition(Math.max(start, sourceEnd), sampleRate))
				);
				channelCount ||= track.numberOfChannels;
			}
		}
		totalFrames += paddingFrames;
		if (totalFrames === 0) return { channels: [], sampleRate };
		const channels = Array.from({ length: channelCount }, () => new Float32Array(totalFrames));
		let writeOffset = 0;
		for (const planes of chunks) {
			for (let channel = 0; channel < channelCount; channel++) {
				channels[channel]!.set(planes[channel]!, writeOffset);
			}
			writeOffset += planes[0]!.length;
		}
		return { channels, sampleRate };
	} finally {
		input.dispose?.();
	}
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
}

/**
 * One clip's processed audio at the mix rate, ending with loudness
 * normalization when the clip asks for it. The normalizer's limiter latency
 * is hidden, so the stream stays sample-aligned with the timeline.
 */
async function* streamEntryAudio(
	entry: MixEntry,
	signal?: AbortSignal,
	diagnostics?: AudioMixDiagnostics
): AsyncGenerator<Float32Array[]> {
	const loudness = entry.loudness;
	if (!loudness) {
		yield* streamEntryChain(entry, signal, diagnostics);
		return;
	}
	const measured = loudness.measuredLufs ?? (await measureMixEntryLoudness(entry, signal));
	const normalizer = new LoudnessNormalizer(
		MIX_SAMPLE_RATE,
		MIX_CHANNELS,
		loudnessNormalizationGainDb(measured, loudness.targetLufs),
		loudness.ceilingDb
	);
	for await (const chunk of streamEntryChain(entry, signal, diagnostics)) {
		yield normalizer.process(chunk);
	}
	yield normalizer.process([], true);
}

/**
 * Integrated loudness (LUFS) of a clip's processed audio before
 * normalization: the same chain export renders, measured per BS.1770.
 */
export async function measureMixEntryLoudness(
	entry: MixEntry,
	signal?: AbortSignal
): Promise<number> {
	const meter = new LoudnessMeter(MIX_SAMPLE_RATE, MIX_CHANNELS);
	for await (const chunk of streamEntryChain({ ...entry, loudness: undefined }, signal)) {
		meter.push(chunk);
	}
	return meter.integratedLoudness();
}

async function* streamEntryChain(
	entry: MixEntry,
	signal?: AbortSignal,
	diagnostics?: AudioMixDiagnostics
): AsyncGenerator<Float32Array[]> {
	let blob: Blob | undefined;
	if (!entry.toneFrequency) {
		const media = mediaPool.get(entry.mediaId);
		if (!media) throw new Error("A timeline clip's media is unavailable.");
		try {
			blob = await resolveMediaBlob(media);
		} catch (error) {
			if (isAbortError(error)) throw error;
			throw new Error("A timeline clip's media could not be opened.", {
				cause: error
			});
		}
	}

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
	let cursor = entry.reversed ? sourceEnd : sourceStart;
	let sampleRate = 0;
	let channelCount = 0;
	let timeStretch: StreamingTimeStretch | null = null;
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
		const chunkStart = entry.reversed
			? Math.max(sourceStart, cursor - sourceWindowSeconds)
			: cursor;
		const chunkEnd = entry.reversed ? cursor : Math.min(sourceEnd, cursor + sourceWindowSeconds);
		if (chunkEnd <= chunkStart) break;
		let decoded: DecodedAudioChunk;
		try {
			if (entry.toneFrequency) {
				const samples = new Float32Array(Math.ceil((chunkEnd - chunkStart) * MIX_SAMPLE_RATE));
				for (let i = 0; i < samples.length; i++)
					samples[i] = timerToneSample(chunkStart + i / MIX_SAMPLE_RATE, entry.toneFrequency);
				decoded = { channels: [samples], sampleRate: MIX_SAMPLE_RATE };
			} else
				decoded = await decodeSourceSlice(
					blob!,
					chunkStart,
					chunkEnd,
					signal,
					entry.audioStreamIndex
				);
		} catch (error) {
			if (isAbortError(error)) throw error;
			throw new Error('A timeline clip could not be decoded.', {
				cause: error
			});
		}
		cursor = entry.reversed ? chunkStart : chunkEnd;
		const sourceFinished = entry.reversed ? cursor <= sourceStart : cursor >= sourceEnd;
		if (decoded.channels.length === 0 || decoded.channels[0]!.length === 0) {
			if (sourceFinished) break;
			continue;
		}
		diagnostics?.onSourceWindow?.(decoded.channels[0]!.length);
		if (sampleRate === 0) {
			sampleRate = decoded.sampleRate;
			channelCount = decoded.channels.length;
			const needsStretch =
				hasVariableSpeed ||
				Math.abs(entry.playbackRate - 1) > ACTIVE_EPSILON ||
				Math.abs(entry.pitchShiftSemitones) > ACTIVE_EPSILON;
			if (needsStretch) {
				timeStretch = await StreamingTimeStretch.create(
					channelCount,
					entry.playbackRate,
					Math.pow(2, entry.pitchShiftSemitones / 12)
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
		if (noiseReduction) channels = noiseReduction.process(channels, sourceFinished, signal);
		if (channels[0]?.length === 0) continue;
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
	entries: MixEntry[],
	durationSeconds: number,
	signal?: AbortSignal,
	diagnostics?: AudioMixDiagnostics
): AsyncGenerator<{
	samples: Float32Array[];
	sampleRate: number;
	channels: number;
}> {
	throwIfAborted(signal, 'Export cancelled.');
	if (entries.length === 0 || durationSeconds <= 0) return;
	const totalSamples = Math.ceil(samplePosition(durationSeconds, MIX_SAMPLE_RATE));
	const duckSources = collectMixEntryDuckWindows(entries);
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
	try {
		for (let windowStart = 0; windowStart < totalSamples; windowStart += MIX_WINDOW_SAMPLES) {
			throwIfAborted(signal, 'Export cancelled.');
			const windowEnd = Math.min(totalSamples, windowStart + MIX_WINDOW_SAMPLES);
			const windowLength = windowEnd - windowStart;
			diagnostics?.onOutputWindow?.(windowLength);
			const mix = [new Float32Array(windowLength), new Float32Array(windowLength)];
			for (let idx = 0; idx < prepared.length; idx++) {
				const current = prepared[idx]!;
				const overlapStart = Math.max(windowStart, current.startSample);
				const overlapEnd = Math.min(windowEnd, current.endSample);
				if (overlapEnd <= overlapStart) continue;
				current.reader ??= new EntryAudioReader(
					streamEntryAudio(current.entry, signal, diagnostics)
				);
				const entryOffset = overlapStart - current.startSample;
				if (current.reader.position < entryOffset) {
					await current.reader.discard(entryOffset - current.reader.position);
				}
				if (current.reader.position !== entryOffset) {
					throw new Error('Audio mix state advanced past its timeline position.');
				}
				const overlapLength = overlapEnd - overlapStart;
				const channels = await current.reader.take(overlapLength);
				const windowOffset = overlapStart - windowStart;
				for (let sample = 0; sample < overlapLength; sample++) {
					const timelineSample = overlapStart + sample;
					const baseGain = current.automation.gainAt(timelineSample);
					const duckGain = compiledDucks[idx]!.gainAt(timelineSample / MIX_SAMPLE_RATE);
					const gain = baseGain * duckGain;
					mix[0]![windowOffset + sample]! += (channels[0]![sample] ?? 0) * gain;
					mix[1]![windowOffset + sample]! += (channels[1]![sample] ?? 0) * gain;
				}
			}
			for (const channel of mix) {
				for (let sample = 0; sample < channel.length; sample++) {
					if (Math.abs(channel[sample]!) > 1) channel[sample] = Math.tanh(channel[sample]!);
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
	}
}

export function mixDurationSeconds(entries: MixEntry[]): number {
	return entries.reduce(
		(max, entry) => Math.max(max, entry.whenSeconds + entry.durationSeconds),
		0
	);
}

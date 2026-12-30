import { ensureAc3DecoderForCodec } from '@openpost/editor-shared/media';
import { isAbortError, throwIfAborted } from '@openpost/editor-shared/abort';
import {
	ALL_FORMATS,
	AudioSampleSink,
	Input,
	type AudioSample,
	type InputAudioTrack
} from 'mediabunny';
import { blockSource } from '../media/block-source';
import { mediaPool } from '../media/pool.svelte';
import { resolveMediaBlob } from '../media/resolve-media-blob';

const DEFAULT_SAMPLE_RATE = 48_000;
/**
 * The first packets after a jump depend on ones before them, so decoding starts this much early
 * and drops it. Without it every jump begins with a short dropout.
 */
const SEEK_PREROLL_SECONDS = 0.25;
const SAMPLE_POSITION_TOLERANCE = 1e-7;

// Frame-to-second subtraction can put an exact sample boundary a few ULPs past an integer.
// Preserve floor/ceil semantics for fractional samples without inventing a sample at EOF.
export function samplePosition(seconds: number, sampleRate: number): number {
	const position = seconds * sampleRate;
	const nearest = Math.round(position);
	const tolerance = Math.max(SAMPLE_POSITION_TOLERANCE, Math.abs(position) * Number.EPSILON * 4);
	return Math.abs(position - nearest) <= tolerance ? nearest : position;
}

export interface DecodedAudioChunk {
	channels: Float32Array[];
	sampleRate: number;
}

/** The source files of one mix. Each opens once, however many clips and windows read it. */
export class MixSources {
	private readonly inputs = new Map<string, Promise<Input>>();

	async open(
		mediaId: string,
		audioStreamIndex?: number,
		signal?: AbortSignal
	): Promise<MixSourceReader> {
		const input = await this.input(mediaId);
		const track =
			audioStreamIndex === undefined
				? await input.getPrimaryAudioTrack()
				: ((await input.getAudioTracks())[audioStreamIndex] ?? null);
		if (!track) throw new Error('The clip has no audio track.');
		await ensureAc3DecoderForCodec(track.codec);
		return new MixSourceReader(track, signal);
	}

	private input(mediaId: string): Promise<Input> {
		let input = this.inputs.get(mediaId);
		if (!input) {
			input = openInput(mediaId);
			this.inputs.set(mediaId, input);
		}
		return input;
	}

	async dispose(): Promise<void> {
		const inputs = await Promise.allSettled(this.inputs.values());
		this.inputs.clear();
		for (const input of inputs) if (input.status === 'fulfilled') input.value.dispose();
	}
}

async function openInput(mediaId: string): Promise<Input> {
	const media = mediaPool.get(mediaId);
	if (!media) throw new Error("A timeline clip's media is unavailable.");
	try {
		return new Input({
			source: blockSource(await resolveMediaBlob(media)),
			formats: ALL_FORMATS
		});
	} catch (error) {
		if (isAbortError(error)) throw error;
		throw new Error("A timeline clip's media could not be opened.", { cause: error });
	}
}

/** Decodes ranges of one audio track. Ranges that follow each other share one decoder. */
export class MixSourceReader {
	private samples: AsyncGenerator<AudioSample, void, unknown> | null = null;
	/** Decoded audio that reaches past the last range. */
	private pending: AudioSample | null = null;
	private position = 0;
	private samplesLimit = Number.POSITIVE_INFINITY;

	constructor(
		private readonly track: InputAudioTrack,
		private readonly signal?: AbortSignal
	) {}

	get sampleRate(): number {
		return this.track.sampleRate || DEFAULT_SAMPLE_RATE;
	}

	duration(): Promise<number> {
		return this.track.computeDuration();
	}

	async read(
		startSeconds: number,
		endSeconds: number,
		maxEndSeconds?: number
	): Promise<DecodedAudioChunk> {
		throwIfAborted(this.signal, 'Export cancelled.');
		const start = Math.max(0, startSeconds);
		const end = Math.max(start, endSeconds);
		if (!this.samples || start !== this.position || end > this.samplesLimit) {
			await this.close();
			const limit = maxEndSeconds !== undefined ? Math.max(end, maxEndSeconds) + 0.05 : undefined;
			this.samplesLimit = limit ?? Number.POSITIVE_INFINITY;
			this.samples = new AudioSampleSink(this.track).samples(start - SEEK_PREROLL_SECONDS, limit);
		}
		this.position = end;
		let sampleRate = this.track.sampleRate || DEFAULT_SAMPLE_RATE;
		let channelCount = 0;
		let totalFrames = 0;
		let decodedEnd = start;
		const chunks: Float32Array[][] = [];
		for (;;) {
			const sample = this.pending ?? (await this.samples.next()).value;
			if (!sample) break;
			this.pending = sample;
			throwIfAborted(this.signal, 'Export cancelled.');
			if (sample.timestamp >= end) break;
			if (chunks.length > 0 && sample.sampleRate !== sampleRate) {
				throw new Error('The audio sample rate changed while decoding.');
			}
			sampleRate = sample.sampleRate || sampleRate;
			const nextChannelCount = Math.max(1, sample.numberOfChannels);
			if (channelCount > 0 && nextChannelCount !== channelCount) {
				throw new Error('The audio channel layout changed while decoding.');
			}
			channelCount = nextChannelCount;
			const sampleEnd = sample.timestamp + sample.duration;
			const frameOffset = frameAt(sample, Math.max(start, sample.timestamp), 0);
			const frames = frameAt(sample, Math.min(end, sampleEnd), frameOffset) - frameOffset;
			if (frames > 0) {
				chunks.push(
					Array.from({ length: channelCount }, (_, planeIndex) => {
						const plane = new Float32Array(frames);
						sample.copyTo(plane, {
							format: 'f32-planar',
							planeIndex,
							frameOffset,
							frameCount: frames
						});
						return plane;
					})
				);
				totalFrames += frames;
				decodedEnd = Math.max(decodedEnd, sampleEnd);
			}
			if (sampleEnd > end) break;
			sample.close();
			this.pending = null;
		}
		// Recordings often end their audio a few frames before their video. Past the
		// audio track's end, the requested window is silence, not a failed export.
		if (decodedEnd < end) {
			const sourceEnd = await this.track.computeDuration();
			if (end > sourceEnd && decodedEnd >= sourceEnd - 1 / sampleRate) {
				totalFrames += Math.max(
					0,
					Math.ceil(samplePosition(end, sampleRate)) -
						Math.ceil(samplePosition(Math.max(start, sourceEnd), sampleRate))
				);
				channelCount ||= this.track.numberOfChannels;
			}
		}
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
	}

	async close(): Promise<void> {
		this.pending?.close();
		this.pending = null;
		this.samplesLimit = Number.POSITIVE_INFINITY;
		const { samples } = this;
		this.samples = null;
		await samples?.return();
	}
}

/** The first frame of a decoded sample at or after a time, no earlier than `from`. */
function frameAt(sample: AudioSample, seconds: number, from: number): number {
	const frame = Math.ceil(samplePosition(seconds - sample.timestamp, sample.sampleRate));
	return Math.max(from, Math.min(sample.numberOfFrames, frame));
}

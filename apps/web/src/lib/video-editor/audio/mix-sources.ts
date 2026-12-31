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
/**
 * Gaps between consecutive cuts of a recording are usually shorter than this. Skipping forward on
 * the open decoder avoids tearing down and re-priming WebCodecs on every clip boundary.
 */
const FORWARD_SKIP_SECONDS = 8.0;
/**
 * Retain the most recent decoded packets so consecutive cuts whose 1.15 s voice-stage warmup
 * overlaps the prior clip reuse already-decoded PCM instead of seeking backward.
 */
const RECENT_WINDOW_SECONDS = 2.5;
const MAX_RECENT_PACKET_SECONDS = 0.5;
const MAX_POOLED_READERS_PER_TRACK = 2;
const MAX_SHARED_INPUTS = 2;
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

/**
 * Bounded per-worker cache of parsed Mediabunny `Input` instances, keyed by full
 * media fingerprint so repeated passes over large MP4 files skip re-parsing `moov`.
 */
export class SharedInputCache {
	private readonly entries = new Map<string, Promise<Input>>();

	getOrOpen(mediaId: string, fingerprint: string): Promise<Input> {
		let input = this.entries.get(fingerprint);
		if (input) {
			this.entries.delete(fingerprint);
			this.entries.set(fingerprint, input);
			return input;
		}
		if (this.entries.size >= MAX_SHARED_INPUTS) {
			const oldestKey = this.entries.keys().next().value;
			if (oldestKey !== undefined) {
				const oldest = this.entries.get(oldestKey);
				this.entries.delete(oldestKey);
				void oldest?.then(
					(opened) => opened.dispose(),
					() => undefined
				);
			}
		}
		input = openInput(mediaId);
		input.catch(() => {
			if (this.entries.get(fingerprint) === input) this.entries.delete(fingerprint);
		});
		this.entries.set(fingerprint, input);
		return input;
	}

	async disposeAll(): Promise<void> {
		const pending = [...this.entries.values()];
		this.entries.clear();
		const settled = await Promise.allSettled(pending);
		for (const item of settled) {
			if (item.status === 'fulfilled') item.value.dispose();
		}
	}
}

export interface MixSourcesOptions {
	sharedInputs?: SharedInputCache;
	fingerprintOf?: (mediaId: string) => string;
}

/** The source files of one mix. Each opens once, however many clips and windows read it. */
export class MixSources {
	private readonly inputs = new Map<string, Promise<Input>>();
	private readonly tracks = new Map<string, Promise<InputAudioTrack>>();
	private readonly idle = new Map<string, MixSourceReader[]>();
	private readonly sharedInputs?: SharedInputCache;
	private readonly fingerprintOf?: (mediaId: string) => string;
	private disposed = false;

	constructor(options?: MixSourcesOptions) {
		this.sharedInputs = options?.sharedInputs;
		this.fingerprintOf = options?.fingerprintOf;
	}

	async open(
		mediaId: string,
		audioStreamIndex?: number,
		signal?: AbortSignal,
		hintStartSeconds?: number
	): Promise<MixSourceReader> {
		const key = `${mediaId}:${audioStreamIndex ?? ''}`;
		const pooled = this.checkout(key, hintStartSeconds, signal);
		if (pooled) return pooled;
		const track = await this.track(mediaId, audioStreamIndex, key);
		return new MixSourceReader(track, signal, key);
	}

	async release(reader: MixSourceReader): Promise<void> {
		if (this.disposed || reader.failed || !reader.poolKey) {
			await reader.close();
			return;
		}
		let list = this.idle.get(reader.poolKey);
		if (!list) {
			list = [];
			this.idle.set(reader.poolKey, list);
		}
		if (list.length >= MAX_POOLED_READERS_PER_TRACK) {
			await reader.close();
			return;
		}
		reader.setSignal(undefined);
		list.push(reader);
	}

	private checkout(
		key: string,
		hintStartSeconds: number | undefined,
		signal?: AbortSignal
	): MixSourceReader | null {
		const list = this.idle.get(key);
		if (!list || list.length === 0) return null;
		let chosenIndex = -1;
		if (hintStartSeconds !== undefined) {
			let bestScore = Number.POSITIVE_INFINITY;
			for (let i = 0; i < list.length; i++) {
				const score = list[i]!.reuseDistanceFor(hintStartSeconds);
				if (score !== null && score < bestScore) {
					bestScore = score;
					chosenIndex = i;
				}
			}
		}
		if (chosenIndex < 0) chosenIndex = list.length - 1;
		const [reader] = list.splice(chosenIndex, 1);
		if (!reader) return null;
		reader.setSignal(signal);
		return reader;
	}

	private track(
		mediaId: string,
		audioStreamIndex: number | undefined,
		key: string
	): Promise<InputAudioTrack> {
		let pending = this.tracks.get(key);
		if (!pending) {
			pending = (async () => {
				const input = await this.input(mediaId);
				const track =
					audioStreamIndex === undefined
						? await input.getPrimaryAudioTrack()
						: ((await input.getAudioTracks())[audioStreamIndex] ?? null);
				if (!track) throw new Error('The clip has no audio track.');
				await ensureAc3DecoderForCodec(track.codec);
				return track;
			})();
			pending.catch(() => {
				if (this.tracks.get(key) === pending) this.tracks.delete(key);
			});
			this.tracks.set(key, pending);
		}
		return pending;
	}

	private input(mediaId: string): Promise<Input> {
		if (this.sharedInputs && this.fingerprintOf) {
			return this.sharedInputs.getOrOpen(mediaId, this.fingerprintOf(mediaId));
		}
		let input = this.inputs.get(mediaId);
		if (!input) {
			input = openInput(mediaId);
			input.catch(() => {
				if (this.inputs.get(mediaId) === input) this.inputs.delete(mediaId);
			});
			this.inputs.set(mediaId, input);
		}
		return input;
	}

	async dispose(): Promise<void> {
		this.disposed = true;
		const readers: MixSourceReader[] = [];
		for (const list of this.idle.values()) readers.push(...list);
		this.idle.clear();
		await Promise.allSettled(readers.map((reader) => reader.close()));
		this.tracks.clear();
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

interface CachedPacket {
	timestamp: number;
	duration: number;
	sampleRate: number;
	numberOfFrames: number;
	channels: Float32Array[];
}

/** Decodes ranges of one audio track. Ranges that follow each other share one decoder. */
export class MixSourceReader {
	private samples: AsyncGenerator<AudioSample, void, unknown> | null = null;
	/** Decoded audio that reaches past the last range. */
	private pending: AudioSample | null = null;
	private position = 0;
	private samplesLimit = Number.POSITIVE_INFINITY;
	private cachedDuration: number | null = null;
	private _failed = false;
	/** FIFO of recent decoded packets (~2.5 s max, <= 1 MB) for zero-seek voice warmup overlap. */
	private readonly recent: CachedPacket[] = [];

	constructor(
		private readonly track: InputAudioTrack,
		private signal?: AbortSignal,
		readonly poolKey?: string
	) {}

	get sampleRate(): number {
		return this.track.sampleRate || DEFAULT_SAMPLE_RATE;
	}

	get failed(): boolean {
		return this._failed;
	}

	setSignal(signal?: AbortSignal): void {
		this.signal = signal;
	}

	async duration(): Promise<number> {
		return (this.cachedDuration ??= await this.track.computeDuration());
	}

	/**
	 * Distance in seconds to reach `startSeconds` without seeking, or null if a seek is needed.
	 * Covers both recent-buffer backward overlap (0..2.5 s) and short forward skips (0..8 s).
	 */
	reuseDistanceFor(startSeconds: number): number | null {
		if (!this.samples || this._failed) return null;
		const start = Math.max(0, startSeconds);
		if (start >= this.position) {
			const gap = start - this.position;
			return gap <= FORWARD_SKIP_SECONDS ? gap : null;
		}
		if (this.recent.length > 0 && start >= this.recent[0]!.timestamp - 1e-6) {
			return this.position - start;
		}
		return null;
	}

	private recordRecent(sample: AudioSample, sampleRate: number, channelCount: number): void {
		if (sample.duration <= 0 || sample.duration > MAX_RECENT_PACKET_SECONDS) return;
		const last = this.recent[this.recent.length - 1];
		if (last && sample.timestamp <= last.timestamp + 1e-7) return;
		const channels = Array.from({ length: channelCount }, (_, planeIndex) => {
			const plane = new Float32Array(sample.numberOfFrames);
			sample.copyTo(plane, {
				format: 'f32-planar',
				planeIndex,
				frameOffset: 0,
				frameCount: sample.numberOfFrames
			});
			return plane;
		});
		this.recent.push({
			timestamp: sample.timestamp,
			duration: sample.duration,
			sampleRate,
			numberOfFrames: sample.numberOfFrames,
			channels
		});
		const cutoff = sample.timestamp + sample.duration - RECENT_WINDOW_SECONDS;
		while (
			this.recent.length > 1 &&
			this.recent[0]!.timestamp + this.recent[0]!.duration < cutoff
		) {
			this.recent.shift();
		}
	}

	async read(
		startSeconds: number,
		endSeconds: number,
		maxEndSeconds?: number
	): Promise<DecodedAudioChunk> {
		throwIfAborted(this.signal, 'Export cancelled.');
		const start = Math.max(0, startSeconds);
		const end = Math.max(start, endSeconds);
		const inRecent =
			this.samples !== null &&
			!this._failed &&
			start < this.position &&
			this.recent.length > 0 &&
			start >= this.recent[0]!.timestamp - 1e-6 &&
			end <= this.samplesLimit;
		const canReuseForward =
			this.samples !== null &&
			!this._failed &&
			start >= this.position &&
			start - this.position <= FORWARD_SKIP_SECONDS &&
			end <= this.samplesLimit;
		if (!inRecent && !canReuseForward) {
			await this.close();
			const limit = maxEndSeconds !== undefined ? Math.max(end, maxEndSeconds) + 0.05 : undefined;
			this.samplesLimit = limit ?? Number.POSITIVE_INFINITY;
			this.samples = new AudioSampleSink(this.track).samples(start - SEEK_PREROLL_SECONDS, limit);
		}
		if (end > this.position) this.position = end;

		let sampleRate = this.track.sampleRate || DEFAULT_SAMPLE_RATE;
		let channelCount = 0;
		let totalFrames = 0;
		let decodedEnd = start;
		let buffers: Float32Array[] | null = null;

		const ensureCapacity = (current: Float32Array[] | null, needed: number): Float32Array[] => {
			if (!current) {
				const estimatedFrames = Math.max(
					needed,
					Math.ceil(samplePosition(end - start, sampleRate)) + 64
				);
				return Array.from({ length: channelCount }, () => new Float32Array(estimatedFrames));
			}
			if (needed > current[0]!.length) {
				const nextCapacity = Math.max(current[0]!.length * 2, needed);
				return current.map((buf) => {
					const grown = new Float32Array(nextCapacity);
					grown.set(buf.subarray(0, totalFrames));
					return grown;
				});
			}
			return current;
		};

		// First serve any overlap with already-decoded recent packets (exact same frameAt math).
		let streamCursor = start;
		if (inRecent) {
			for (let i = 0; i < this.recent.length; i++) {
				const pkt = this.recent[i]!;
				if (pkt.timestamp >= end) break;
				const pktEnd = pkt.timestamp + pkt.duration;
				if (pktEnd <= start) continue;
				if (totalFrames > 0 && pkt.sampleRate !== sampleRate) {
					throw new Error('The audio sample rate changed while decoding.');
				}
				sampleRate = pkt.sampleRate || sampleRate;
				const nextChannelCount = Math.max(1, pkt.channels.length);
				if (channelCount > 0 && nextChannelCount !== channelCount) {
					throw new Error('The audio channel layout changed while decoding.');
				}
				channelCount = nextChannelCount;
				const frameOffset = frameAtSpan(
					pkt.timestamp,
					pkt.sampleRate,
					pkt.numberOfFrames,
					Math.max(start, pkt.timestamp),
					0
				);
				const frames =
					frameAtSpan(
						pkt.timestamp,
						pkt.sampleRate,
						pkt.numberOfFrames,
						Math.min(end, pktEnd),
						frameOffset
					) - frameOffset;
				if (frames > 0) {
					buffers = ensureCapacity(buffers, totalFrames + frames);
					for (let c = 0; c < channelCount; c++) {
						buffers[c]!.set(
							pkt.channels[c]!.subarray(frameOffset, frameOffset + frames),
							totalFrames
						);
					}
					totalFrames += frames;
					decodedEnd = Math.max(decodedEnd, pktEnd);
					streamCursor = Math.max(streamCursor, pktEnd);
				}
			}
			// If recent packets already cover through `end`, avoid pulling further from the decoder.
			if (streamCursor >= end - 1e-7) {
				if (totalFrames === 0 || !buffers) return { channels: [], sampleRate };
				return {
					channels:
						buffers[0]!.length === totalFrames
							? buffers
							: buffers.map((buf) => buf.subarray(0, totalFrames)),
					sampleRate
				};
			}
		}

		try {
			for (;;) {
				const sample = this.pending ?? (await this.samples!.next()).value;
				if (!sample) break;
				this.pending = sample;
				throwIfAborted(this.signal, 'Export cancelled.');
				if (sample.timestamp >= end) break;
				const sampleEnd = sample.timestamp + sample.duration;
				if (sampleEnd <= streamCursor) {
					// Keep skipped packets within RECENT_WINDOW_SECONDS of `end` so the next cut's warmup hits cache.
					if (sampleEnd >= end - RECENT_WINDOW_SECONDS) {
						const sr = sample.sampleRate || sampleRate;
						const ch = Math.max(1, sample.numberOfChannels);
						this.recordRecent(sample, sr, ch);
					}
					sample.close();
					this.pending = null;
					continue;
				}
				if (totalFrames > 0 && sample.sampleRate !== sampleRate) {
					throw new Error('The audio sample rate changed while decoding.');
				}
				sampleRate = sample.sampleRate || sampleRate;
				const nextChannelCount = Math.max(1, sample.numberOfChannels);
				if (channelCount > 0 && nextChannelCount !== channelCount) {
					throw new Error('The audio channel layout changed while decoding.');
				}
				channelCount = nextChannelCount;
				const frameOffset = frameAt(sample, Math.max(streamCursor, sample.timestamp), 0);
				const frames = frameAt(sample, Math.min(end, sampleEnd), frameOffset) - frameOffset;
				if (frames > 0) {
					buffers = ensureCapacity(buffers, totalFrames + frames);
					for (let planeIndex = 0; planeIndex < channelCount; planeIndex++) {
						sample.copyTo(buffers[planeIndex]!.subarray(totalFrames, totalFrames + frames), {
							format: 'f32-planar',
							planeIndex,
							frameOffset,
							frameCount: frames
						});
					}
					totalFrames += frames;
					decodedEnd = Math.max(decodedEnd, sampleEnd);
				}
				if (sampleEnd >= end - RECENT_WINDOW_SECONDS) {
					this.recordRecent(sample, sampleRate, channelCount);
				}
				if (sampleEnd > end) break;
				sample.close();
				this.pending = null;
			}
		} catch (error) {
			this._failed = true;
			throw error;
		}
		// Recordings often end their audio a few frames before their video. Past the
		// audio track's end, the requested window is silence, not a failed export.
		if (decodedEnd < end) {
			const sourceEnd = await this.duration();
			if (end > sourceEnd && decodedEnd >= sourceEnd - 1 / sampleRate) {
				const padFrames = Math.max(
					0,
					Math.ceil(samplePosition(end, sampleRate)) -
						Math.ceil(samplePosition(Math.max(start, sourceEnd), sampleRate))
				);
				if (padFrames > 0) {
					channelCount ||= this.track.numberOfChannels;
					const finalFrames = totalFrames + padFrames;
					if (!buffers) {
						buffers = Array.from({ length: channelCount }, () => new Float32Array(finalFrames));
					} else if (finalFrames > buffers[0]!.length) {
						buffers = buffers.map((buf) => {
							const grown = new Float32Array(finalFrames);
							grown.set(buf.subarray(0, totalFrames));
							return grown;
						});
					} else {
						for (let c = 0; c < channelCount; c++) {
							buffers[c]!.fill(0, totalFrames, finalFrames);
						}
					}
					totalFrames = finalFrames;
				}
			}
		}
		if (totalFrames === 0 || !buffers) return { channels: [], sampleRate };
		if (buffers[0]!.length === totalFrames) return { channels: buffers, sampleRate };
		return {
			channels: buffers.map((buf) => buf.subarray(0, totalFrames)),
			sampleRate
		};
	}

	async close(): Promise<void> {
		this.pending?.close();
		this.pending = null;
		this.recent.length = 0;
		this.samplesLimit = Number.POSITIVE_INFINITY;
		this._failed = false;
		const { samples } = this;
		this.samples = null;
		await samples?.return();
	}
}

/** The first frame of a decoded sample at or after a time, no earlier than `from`. */
function frameAt(sample: AudioSample, seconds: number, from: number): number {
	return frameAtSpan(sample.timestamp, sample.sampleRate, sample.numberOfFrames, seconds, from);
}

function frameAtSpan(
	timestamp: number,
	sampleRate: number,
	numberOfFrames: number,
	seconds: number,
	from: number
): number {
	const frame = Math.ceil(samplePosition(seconds - timestamp, sampleRate));
	return Math.max(from, Math.min(numberOfFrames, frame));
}

/**
 * Mixes the timeline sound and encodes it to packets, on the page or in a worker. The packets
 * join into one stream that any container can store.
 */
import {
	ALL_FORMATS,
	AudioSample,
	AudioSampleSource,
	BlobSource,
	EncodedPacket,
	EncodedPacketSink,
	Input,
	MkvOutputFormat,
	NullTarget,
	Output,
	type AudioCodec,
	type EncodedAudioPacketSource,
	type InputAudioTrack
} from 'mediabunny';
import { throwIfAborted } from '@openpost/editor-shared/abort';
import {
	MIX_CHANNELS,
	MIX_SAMPLE_RATE,
	mixAudioSampleRange,
	seedSerializedVoiceProfiles,
	type SerializedVoiceProfile
} from '../audio/bounded-audio-mixer';
import { samplePosition } from '../audio/mix-sources';
import {
	AAC_FRAME_SAMPLES,
	AacLcEncoder,
	buildAacLcAudioSpecificConfig,
	type AacFrameHint
} from './aac-lc-encoder';
import {
	hasSpliceableAudioCandidate,
	isSpliceableAacLcConfig,
	parseAacFrameWindow,
	planAudioSplice,
	refineSpliceBoundaries,
	sourceKey,
	type AacFrameWindowInfo,
	type AudioSplicePiece,
	type CopySplicePiece,
	type EncodeSplicePiece,
	type SpliceableSourceInfo
} from './audio-packet-splice';
import { ensureAudioEncoder } from './audio-encoders';
import {
	audioPacketCount,
	piecesInRange,
	SPLICE_WARMUP_PACKETS,
	type AudioPacketRange
} from './audio-ranges';
import type { MixEntry } from './mix-types';
import { mediaPool } from './pool.svelte';
import { resolveMediaBlob } from './resolve-media-blob';

export interface AudioEncodeJob {
	entries: MixEntry[];
	durationSeconds: number;
	codec: AudioCodec;
	bitrate?: number;
	/** Make only these packets. AAC from the bundled encoder only. */
	range?: AudioPacketRange;
	/** Pre-computed enhanced-voice profiles (seeded in workers before mixing). */
	voiceProfiles?: SerializedVoiceProfile[];
	/** True when `joinVoiceCuts` has already been applied to `entries`. */
	cutsAlreadyJoined?: boolean;
}

export interface EncodedAudioPart {
	decoderConfig?: AudioDecoderConfig;
	/** Timestamps in output seconds. */
	packets: Array<{ data: Uint8Array<ArrayBuffer>; timestamp: number; duration: number }>;
}

/** Mixes and encodes the sound and yields its packets in order. */
export type AudioEncoder = (
	job: AudioEncodeJob,
	signal?: AbortSignal
) => AsyncGenerator<EncodedAudioPart>;

/** Samples handed to a browser encoder at once. */
const ENCODE_CHUNK_SAMPLES = 48_000;
const AAC_PACKET_DURATION = AAC_FRAME_SAMPLES / MIX_SAMPLE_RATE;
const DEFAULT_AAC_BITRATE = 192_000;
/** Packets grouped into one yielded part (~20 s), bounding memory and keeping muxers smooth. */
const PART_PACKETS = 938;
const SPLICE_BOUNDARY_SHIFT_LIMIT = 16;

function aacDecoderConfig(): AudioDecoderConfig {
	return {
		codec: 'mp4a.40.2',
		numberOfChannels: MIX_CHANNELS,
		sampleRate: MIX_SAMPLE_RATE,
		description: buildAacLcAudioSpecificConfig(MIX_SAMPLE_RATE, MIX_CHANNELS)
	};
}

/** One browser encoder and the packets it has produced. */
class PacketEncoder {
	decoderConfig: AudioDecoderConfig | undefined;
	private packets: EncodedAudioPart['packets'] = [];
	private readonly source: AudioSampleSource;
	// The packets are what matters; the container around them is written once, by the caller.
	private readonly output = new Output({ format: new MkvOutputFormat(), target: new NullTarget() });

	constructor({ codec, bitrate }: Pick<AudioEncodeJob, 'codec' | 'bitrate'>) {
		this.source = new AudioSampleSource({
			codec,
			bitrate,
			onEncodedPacket: (packet, meta) => {
				this.decoderConfig ??= meta?.decoderConfig;
				this.packets.push({
					data: packet.data.slice(),
					timestamp: packet.timestamp,
					duration: packet.duration
				});
			}
		});
		this.output.addAudioTrack(this.source);
	}

	async start(): Promise<void> {
		await this.output.start();
	}

	async add(samples: Float32Array[], firstSample: number, signal?: AbortSignal): Promise<void> {
		const length = samples[0]!.length;
		for (let offset = 0; offset < length; offset += ENCODE_CHUNK_SAMPLES) {
			throwIfAborted(signal, 'Export cancelled.');
			const frames = Math.min(ENCODE_CHUNK_SAMPLES, length - offset);
			const data = new Float32Array(frames * MIX_CHANNELS);
			for (let channel = 0; channel < MIX_CHANNELS; channel++)
				data.set(samples[channel]!.subarray(offset, offset + frames), channel * frames);
			const sample = new AudioSample({
				data,
				format: 'f32-planar',
				numberOfChannels: MIX_CHANNELS,
				sampleRate: MIX_SAMPLE_RATE,
				timestamp: (firstSample + offset) / MIX_SAMPLE_RATE
			});
			try {
				await this.source.add(sample);
			} finally {
				sample.close();
			}
		}
	}

	async finish(): Promise<void> {
		await this.output.finalize();
	}

	takePackets(): EncodedAudioPart['packets'] {
		const { packets } = this;
		this.packets = [];
		return packets;
	}

	async cancel(): Promise<void> {
		if (this.output.state === 'started') await this.output.cancel().catch(() => undefined);
	}
}

/** Encode the mix in one pass of the browser's own encoder. */
async function* encodeInOnePass(
	job: AudioEncodeJob,
	signal?: AbortSignal
): AsyncGenerator<EncodedAudioPart> {
	const encoder = new PacketEncoder(job);
	const part = (): EncodedAudioPart => ({
		decoderConfig: encoder.decoderConfig,
		packets: encoder.takePackets()
	});
	try {
		await encoder.start();
		let firstSample = 0;
		const totalSamples = Math.ceil(samplePosition(job.durationSeconds, MIX_SAMPLE_RATE));
		for await (const { samples } of mixAudioSampleRange(
			job.entries,
			0,
			totalSamples,
			signal,
			undefined,
			{ totalSamples, cutsAlreadyJoined: job.cutsAlreadyJoined }
		)) {
			await encoder.add(samples, firstSample, signal);
			firstSample += samples[0]!.length;
			yield part();
		}
		await encoder.finish();
		yield part();
	} finally {
		await encoder.cancel();
	}
}

/** Encode the full mix directly with our fast in-process AAC-LC encoder, yielding parts of ~20 s. */
async function* encodeAacDirect(
	job: AudioEncodeJob,
	signal?: AbortSignal
): AsyncGenerator<EncodedAudioPart> {
	const encoder = new AacLcEncoder({
		sampleRate: MIX_SAMPLE_RATE,
		numberOfChannels: MIX_CHANNELS,
		bitrate: job.bitrate ?? DEFAULT_AAC_BITRATE
	});
	const decoderConfig = aacDecoderConfig();
	const pending = [new Float32Array(AAC_FRAME_SAMPLES), new Float32Array(AAC_FRAME_SAMPLES)];
	let pendingFrames = 0;
	let packetIndex = 0;
	let sentConfig = false;
	let batch: EncodedAudioPart['packets'] = [];

	const pushPacket = (data: Uint8Array<ArrayBuffer>): void => {
		batch.push({
			data,
			timestamp: packetIndex * AAC_PACKET_DURATION,
			duration: AAC_PACKET_DURATION
		});
		packetIndex++;
	};
	const flushBatch = (): EncodedAudioPart => {
		const part: EncodedAudioPart = {
			decoderConfig: sentConfig ? undefined : decoderConfig,
			packets: batch
		};
		sentConfig = true;
		batch = [];
		return part;
	};

	const totalSamples = Math.ceil(samplePosition(job.durationSeconds, MIX_SAMPLE_RATE));
	for await (const { samples } of mixAudioSampleRange(
		job.entries,
		0,
		totalSamples,
		signal,
		undefined,
		{ totalSamples, cutsAlreadyJoined: job.cutsAlreadyJoined }
	)) {
		throwIfAborted(signal, 'Export cancelled.');
		const length = samples[0]!.length;
		let offset = 0;
		if (pendingFrames > 0) {
			const take = Math.min(AAC_FRAME_SAMPLES - pendingFrames, length);
			pending[0]!.set(samples[0]!.subarray(0, take), pendingFrames);
			pending[1]!.set(samples[1]!.subarray(0, take), pendingFrames);
			pendingFrames += take;
			offset += take;
			if (pendingFrames === AAC_FRAME_SAMPLES) {
				const pkt = encoder.encodeBlock(pending, 0);
				if (pkt) pushPacket(pkt);
				pendingFrames = 0;
				if (batch.length >= PART_PACKETS) yield flushBatch();
			}
		}
		while (offset + AAC_FRAME_SAMPLES <= length) {
			const pkt = encoder.encodeBlock(samples, offset);
			if (pkt) pushPacket(pkt);
			offset += AAC_FRAME_SAMPLES;
			if (batch.length >= PART_PACKETS) yield flushBatch();
		}
		if (offset < length) {
			const rem = length - offset;
			pending[0]!.set(samples[0]!.subarray(offset, length), 0);
			pending[1]!.set(samples[1]!.subarray(offset, length), 0);
			pendingFrames = rem;
		}
	}

	if (pendingFrames > 0) {
		pending[0]!.fill(0, pendingFrames, AAC_FRAME_SAMPLES);
		pending[1]!.fill(0, pendingFrames, AAC_FRAME_SAMPLES);
		const pkt = encoder.encodeBlock(pending, 0);
		if (pkt) pushPacket(pkt);
	}
	for (const pkt of encoder.flush()) pushPacket(pkt);
	if (batch.length > 0) yield flushBatch();
}

interface OpenedAacSource {
	input: Input;
	track: InputAudioTrack;
	sink: EncodedPacketSink;
	info: SpliceableSourceInfo;
}

function mightBeAac(mediaId: string): boolean {
	const media = mediaPool.get(mediaId);
	if (!media) return false;
	if (!media.audioCodec) return true;
	const lower = media.audioCodec.toLowerCase();
	return lower.includes('aac') || lower.includes('mp4a');
}

/** Open and verify candidate AAC-LC sources for splicing. Caller must dispose every opened input. */
async function probeSpliceSources(
	entries: readonly MixEntry[],
	signal?: AbortSignal
): Promise<Map<string, OpenedAacSource>> {
	const opened = new Map<string, OpenedAacSource>();
	for (const entry of entries) {
		if (entry.tone || !entry.mediaId) continue;
		const key = sourceKey(entry.mediaId, entry.audioStreamIndex);
		if (opened.has(key) || !mightBeAac(entry.mediaId)) continue;
		const media = mediaPool.get(entry.mediaId);
		if (!media) continue;
		let input: Input | null = null;
		try {
			const blob = await resolveMediaBlob(media, { signal });
			throwIfAborted(signal, 'Export cancelled.');
			input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
			const track =
				entry.audioStreamIndex === undefined
					? await input.getPrimaryAudioTrack()
					: ((await input.getAudioTracks())[entry.audioStreamIndex] ?? null);
			if (!track || (await track.getCodec()) !== 'aac') {
				input.dispose();
				continue;
			}
			const config = await track.getDecoderConfig();
			if (!isSpliceableAacLcConfig(config)) {
				input.dispose();
				continue;
			}
			const sink = new EncodedPacketSink(track);
			const first = await sink.getFirstPacket({ metadataOnly: true });
			if (!first) {
				input.dispose();
				continue;
			}
			const firstPacketSample = Math.round(first.timestamp * MIX_SAMPLE_RATE);
			let count = 0;
			let expectedSample = firstPacketSample;
			let uniform = true;
			for await (const pkt of sink.packets(undefined, undefined, { metadataOnly: true })) {
				throwIfAborted(signal, 'Export cancelled.');
				const smp = Math.round(pkt.timestamp * MIX_SAMPLE_RATE);
				const dur = Math.round(pkt.duration * MIX_SAMPLE_RATE);
				if (Math.abs(smp - expectedSample) > 2 || Math.abs(dur - AAC_FRAME_SAMPLES) > 2) {
					uniform = false;
					break;
				}
				expectedSample += AAC_FRAME_SAMPLES;
				count++;
			}
			if (!uniform || count === 0) {
				input.dispose();
				continue;
			}
			opened.set(key, {
				input,
				track,
				sink,
				info: {
					mediaId: entry.mediaId,
					audioStreamIndex: entry.audioStreamIndex,
					firstPacketSample,
					endPacketSample: firstPacketSample + count * AAC_FRAME_SAMPLES,
					packetCount: count
				}
			});
		} catch (error) {
			input?.dispose();
			if (signal?.aborted) throw error;
		}
	}
	return opened;
}

/** Prefetch window_sequence/window_shape around each copy piece's splice boundaries. */
async function prefetchBoundaryWindows(
	pieces: readonly AudioSplicePiece[],
	opened: ReadonlyMap<string, OpenedAacSource>,
	totalPackets: number,
	signal?: AbortSignal
): Promise<Map<string, AacFrameWindowInfo | null>> {
	const cache = new Map<string, AacFrameWindowInfo | null>();
	const inspectRange = async (
		piece: CopySplicePiece,
		startIdx: number,
		endIdx: number
	): Promise<void> => {
		const src = opened.get(sourceKey(piece.mediaId, piece.audioStreamIndex));
		if (!src) return;
		const lo = Math.max(0, startIdx);
		const hi = Math.min(src.info.packetCount - 1, endIdx);
		if (hi < lo) return;
		const firstTime = (src.info.firstPacketSample + lo * AAC_FRAME_SAMPLES) / MIX_SAMPLE_RATE;
		const anchor = await src.sink.getPacket(firstTime + 1e-6);
		if (!anchor) return;
		let idx = Math.round(
			(Math.round(anchor.timestamp * MIX_SAMPLE_RATE) - src.info.firstPacketSample) /
				AAC_FRAME_SAMPLES
		);
		for await (const pkt of src.sink.packets(anchor)) {
			throwIfAborted(signal, 'Export cancelled.');
			if (idx > hi) break;
			if (idx >= lo)
				cache.set(
					`${sourceKey(piece.mediaId, piece.audioStreamIndex)}#${idx}`,
					parseAacFrameWindow(pkt.data)
				);
			idx++;
		}
	};
	for (const piece of pieces) {
		if (piece.kind !== 'copy') continue;
		const sourceEndPacket = piece.sourceFirstPacket + (piece.endPacket - piece.firstPacket);
		if (piece.firstPacket > 0) {
			await inspectRange(
				piece,
				piece.sourceFirstPacket - 1,
				piece.sourceFirstPacket + SPLICE_BOUNDARY_SHIFT_LIMIT
			);
		}
		if (piece.endPacket < totalPackets) {
			await inspectRange(piece, sourceEndPacket - 1 - SPLICE_BOUNDARY_SHIFT_LIMIT, sourceEndPacket);
		}
	}
	return cache;
}

/** Encode one splice-edge segment with exact MDCT overlap, stateful continuity, and bounded RAM. */
async function* encodeSpliceEdge(
	piece: EncodeSplicePiece,
	job: AudioEncodeJob,
	totalSamples: number,
	totalPackets: number,
	signal?: AbortSignal
): AsyncGenerator<EncodedAudioPart['packets']> {
	const numRealBlocks = totalPackets - 1;
	const warmPackets =
		piece.firstPacket === 0 ? 0 : Math.min(piece.firstPacket, SPLICE_WARMUP_PACKETS);
	const startBlock = piece.firstPacket - warmPackets;
	const atEof = piece.endPacket >= totalPackets;
	const endBlock = atEof ? numRealBlocks : Math.min(numRealBlocks, piece.endPacket + 1);

	const startSample = startBlock * AAC_FRAME_SAMPLES;
	const endSample = Math.min(totalSamples, endBlock * AAC_FRAME_SAMPLES);
	const neededPackets = piece.endPacket - piece.firstPacket;

	const encoder = new AacLcEncoder({
		sampleRate: MIX_SAMPLE_RATE,
		numberOfChannels: MIX_CHANNELS,
		bitrate: job.bitrate ?? DEFAULT_AAC_BITRATE
	});
	const hintForOutputPacket = (outputPacket: number): AacFrameHint | undefined => {
		if (piece.prevCopiedWindowShape !== undefined) {
			if (outputPacket === piece.firstPacket - 1) {
				return { forceLong: true, windowShape: piece.prevCopiedWindowShape };
			}
			if (outputPacket === piece.firstPacket) return { forceLong: true };
		}
		if (piece.nextCopiedPrevWindowShape !== undefined) {
			if (outputPacket === piece.endPacket - 1) {
				return { forceLong: true, windowShape: piece.nextCopiedPrevWindowShape };
			}
			if (outputPacket === piece.endPacket) return { forceLong: true };
		}
		return undefined;
	};

	const pending = [new Float32Array(AAC_FRAME_SAMPLES), new Float32Array(AAC_FRAME_SAMPLES)];
	let pendingFrames = 0;
	let blockCursor = startBlock;
	let emittedRaw = 0;
	let emittedOut = 0;
	let batch: EncodedAudioPart['packets'] = [];

	const acceptPacket = (pkt: Uint8Array<ArrayBuffer>): void => {
		const rawIndex = emittedRaw++;
		if (rawIndex < warmPackets || emittedOut >= neededPackets) return;
		const outputIndex = piece.firstPacket + emittedOut;
		emittedOut++;
		batch.push({
			data: pkt,
			timestamp: outputIndex * AAC_PACKET_DURATION,
			duration: AAC_PACKET_DURATION
		});
	};

	const feedBlock = (planes: readonly Float32Array[], offset: number): void => {
		const pkt = encoder.encodeBlock(planes, offset, hintForOutputPacket(blockCursor));
		blockCursor++;
		if (pkt) acceptPacket(pkt);
	};

	if (job.entries.length > 0 && endSample > startSample) {
		for await (const { samples } of mixAudioSampleRange(
			job.entries,
			startSample,
			endSample,
			signal,
			undefined,
			{ totalSamples, cutsAlreadyJoined: job.cutsAlreadyJoined }
		)) {
			throwIfAborted(signal, 'Export cancelled.');
			const length = samples[0]!.length;
			let offset = 0;
			if (pendingFrames > 0) {
				const take = Math.min(AAC_FRAME_SAMPLES - pendingFrames, length);
				pending[0]!.set(samples[0]!.subarray(0, take), pendingFrames);
				pending[1]!.set(samples[1]!.subarray(0, take), pendingFrames);
				pendingFrames += take;
				offset += take;
				if (pendingFrames === AAC_FRAME_SAMPLES) {
					feedBlock(pending, 0);
					pendingFrames = 0;
					if (batch.length >= PART_PACKETS) {
						yield batch;
						batch = [];
					}
				}
			}
			while (offset + AAC_FRAME_SAMPLES <= length) {
				feedBlock(samples, offset);
				offset += AAC_FRAME_SAMPLES;
				if (batch.length >= PART_PACKETS) {
					yield batch;
					batch = [];
				}
			}
			if (offset < length) {
				const rem = length - offset;
				pending[0]!.set(samples[0]!.subarray(offset, length), 0);
				pending[1]!.set(samples[1]!.subarray(offset, length), 0);
				pendingFrames = rem;
			}
		}
	}
	if (pendingFrames > 0) {
		pending[0]!.fill(0, pendingFrames, AAC_FRAME_SAMPLES);
		pending[1]!.fill(0, pendingFrames, AAC_FRAME_SAMPLES);
		feedBlock(pending, 0);
		pendingFrames = 0;
	}
	// If the window ended in silence past the last entry, pad remaining blocks with silence.
	const zeros = [new Float32Array(AAC_FRAME_SAMPLES), new Float32Array(AAC_FRAME_SAMPLES)];
	while (blockCursor < endBlock) {
		feedBlock(zeros, 0);
		if (batch.length >= PART_PACKETS) {
			yield batch;
			batch = [];
		}
	}

	if (atEof) {
		for (const pkt of encoder.flush(hintForOutputPacket(totalPackets - 1))) acceptPacket(pkt);
	} else {
		// One extra lookahead block ensures output packet `endPacket - 1` has been emitted.
		while (emittedOut < neededPackets) {
			feedBlock(zeros, 0);
		}
	}
	if (batch.length > 0) yield batch;
}

/** Stream copied and encoded splice pieces in order, yielding bounded parts. */
async function* executeAacSplice(
	job: AudioEncodeJob,
	pieces: readonly AudioSplicePiece[],
	opened: ReadonlyMap<string, OpenedAacSource>,
	totalSamples: number,
	totalPackets: number,
	signal?: AbortSignal
): AsyncGenerator<EncodedAudioPart> {
	const decoderConfig = aacDecoderConfig();
	let sentConfig = false;
	const emit = (packets: EncodedAudioPart['packets']): EncodedAudioPart => {
		const part: EncodedAudioPart = {
			decoderConfig: sentConfig ? undefined : decoderConfig,
			packets
		};
		sentConfig = true;
		return part;
	};

	for (const piece of pieces) {
		throwIfAborted(signal, 'Export cancelled.');
		if (piece.kind === 'encode') {
			for await (const batch of encodeSpliceEdge(piece, job, totalSamples, totalPackets, signal)) {
				yield emit(batch);
			}
			continue;
		}
		const src = opened.get(sourceKey(piece.mediaId, piece.audioStreamIndex))!;
		const startTime = piece.sourceFirstSample / MIX_SAMPLE_RATE;
		const anchor = await src.sink.getPacket(startTime + 1e-6);
		if (!anchor) throw new Error('Source AAC packet missing during splice copy.');
		let outputIndex = piece.firstPacket;
		let batch: EncodedAudioPart['packets'] = [];
		for await (const pkt of src.sink.packets(anchor)) {
			throwIfAborted(signal, 'Export cancelled.');
			const pktSample = Math.round(pkt.timestamp * MIX_SAMPLE_RATE);
			if (pktSample < piece.sourceFirstSample - 2) continue;
			if (outputIndex >= piece.endPacket) break;
			batch.push({
				data: pkt.data.slice(),
				timestamp: outputIndex * AAC_PACKET_DURATION,
				duration: AAC_PACKET_DURATION
			});
			outputIndex++;
			if (batch.length >= PART_PACKETS) {
				yield emit(batch);
				batch = [];
			}
		}
		if (outputIndex !== piece.endPacket) {
			throw new Error('Source AAC stream ended early during splice copy.');
		}
		if (batch.length > 0) yield emit(batch);
	}
}

/**
 * Mix and encode on this thread. When exporting AAC and the timeline has unity-gain AAC
 * stretches, those packets are copied directly and only the edges are encoded. Otherwise
 * browsers with a native encoder use one pass and browsers without one use our fast in-process
 * AAC-LC encoder.
 */
export async function* encodeMixedAudio(
	job: AudioEncodeJob,
	signal?: AbortSignal
): AsyncGenerator<EncodedAudioPart> {
	seedSerializedVoiceProfiles(job.voiceProfiles);
	if (
		job.codec === 'aac' &&
		job.entries.length > 0 &&
		job.durationSeconds > 0 &&
		hasSpliceableAudioCandidate(job.entries, job.durationSeconds)
	) {
		const opened = await probeSpliceSources(job.entries, signal);
		try {
			if (opened.size > 0) {
				const totalSamples = Math.ceil(samplePosition(job.durationSeconds, MIX_SAMPLE_RATE));
				const totalPackets = audioPacketCount(job.durationSeconds);
				const sourceInfos = new Map<string, SpliceableSourceInfo>();
				for (const [key, src] of opened) sourceInfos.set(key, src.info);
				const planned = planAudioSplice(job.entries, job.durationSeconds, sourceInfos);
				if (planned.some((piece) => piece.kind === 'copy')) {
					const windowCache = await prefetchBoundaryWindows(planned, opened, totalPackets, signal);
					const refined = refineSpliceBoundaries(
						planned,
						(piece, sourceIdx) =>
							windowCache.get(`${sourceKey(piece.mediaId, piece.audioStreamIndex)}#${sourceIdx}`) ??
							null,
						SPLICE_BOUNDARY_SHIFT_LIMIT
					);
					if (refined.some((piece) => piece.kind === 'copy')) {
						const pieces = job.range ? piecesInRange(refined, job.range) : refined;
						yield* executeAacSplice(job, pieces, opened, totalSamples, totalPackets, signal);
						return;
					}
				}
			}
		} finally {
			for (const src of opened.values()) src.input.dispose();
		}
	}

	if (job.range) {
		const totalSamples = Math.ceil(samplePosition(job.durationSeconds, MIX_SAMPLE_RATE));
		const totalPackets = audioPacketCount(job.durationSeconds);
		const whole = { kind: 'encode', firstPacket: 0, endPacket: totalPackets } as const;
		const pieces = piecesInRange([whole], job.range);
		yield* executeAacSplice(job, pieces, new Map(), totalSamples, totalPackets, signal);
		return;
	}
	const bundled = await ensureAudioEncoder(job.codec);
	if (!bundled) {
		yield* encodeInOnePass(job, signal);
		return;
	}
	yield* encodeAacDirect(job, signal);
}

/** Write encoded parts to a track. Returns how many packets it got. */
export async function writeAudioParts(
	parts: AsyncIterable<EncodedAudioPart>,
	destination: EncodedAudioPacketSource,
	onTime?: (seconds: number) => void | Promise<void>
): Promise<number> {
	let sequence = 0;
	for await (const { decoderConfig, packets } of parts) {
		for (const { data, timestamp, duration } of packets) {
			await destination.add(
				new EncodedPacket(data, 'key', timestamp, duration, sequence),
				sequence === 0 ? { decoderConfig } : undefined
			);
			sequence++;
			await onTime?.(timestamp);
		}
	}
	return sequence;
}

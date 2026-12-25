/**
 * Packet copy: writes ranges of one or more sources into one file without
 * re-encoding video. Audio is copied too, or encoded from a mix the caller
 * feeds while video packets are copied (instant video).
 *
 * Every range starts on a keyframe and ends on a decode-order cut, so each
 * copied range decodes on its own. Output streams to the caller's target.
 */

import {
	ALL_FORMATS,
	EncodedAudioPacketSource,
	EncodedPacketSink,
	EncodedVideoPacketSource,
	Input,
	Output,
	TextSubtitleSource,
	type AudioCodec,
	type EncodedPacket,
	type InputAudioTrack,
	type InputVideoTrack,
	type Source,
	type Target,
	type VideoCodec
} from 'mediabunny';
import { abortError, throwIfAborted } from '@openpost/editor-shared/abort';
import { createOutputFormat, type ExportContainer } from './container-formats';
import { copyContainerMetadata, readTrackMetadata } from './container-metadata';
import { decoderConfigKey } from './instant-sources';

export type PacketCopyErrorCode =
	| 'track-missing'
	| 'codec'
	| 'color'
	| 'decoder-config'
	| 'keyframe'
	| 'out-point'
	| 'rotation'
	| 'empty';

/** A copy precondition failed at runtime. The caller can render instead. */
export class PacketCopyError extends Error {
	constructor(
		readonly code: PacketCopyErrorCode,
		message: string
	) {
		super(message);
		this.name = 'PacketCopyError';
	}
}

export interface PacketCopySource {
	open(): Promise<Source>;
	/** Video track index; `undefined` uses the primary track and `null` copies no video. */
	videoTrack?: number | null;
	/** Audio track indices; `undefined` uses the primary track. */
	audioTracks?: number[];
}

export interface PacketCopyPart {
	sourceId: string;
	sourceStart: number;
	sourceEnd: number;
	outputStart: number;
}

export type PacketCopyAudio =
	| { mode: 'copy' }
	| { mode: 'none' }
	| {
			mode: 'encode';
			codec: AudioCodec;
			/** Write the encoded mix. Call `advance` with output seconds to stay interleaved. */
			feed(
				destination: EncodedAudioPacketSource,
				advance: (seconds: number) => Promise<void>
			): Promise<void>;
	  };

export interface PacketCopyRequest {
	format: ExportContainer;
	target: Target;
	sources: ReadonlyMap<string, PacketCopySource>;
	parts: readonly PacketCopyPart[];
	video: boolean;
	audio: PacketCopyAudio;
	frameRate?: number;
	/** WebVTT text for an embedded subtitle track. */
	subtitles?: string;
	signal?: AbortSignal;
	onProgress?: (fraction: number) => void;
}

export interface PacketCopyResult {
	durationSeconds: number;
	videoPackets: number;
	audioPackets: number;
}

/** B-frame streams reorder at most a handful of frames; look this far past an out-point. */
const REORDER_LOOKAHEAD = 16;
/** Interleave tracks within this many output seconds so muxers flush as they go. */
const INTERLEAVE_WINDOW_SECONDS = 1;
const COMMON_FRAME_RATES = [24000 / 1001, 24, 25, 30000 / 1001, 30, 48, 50, 60000 / 1001, 60];

/** Snap a measured rate to the broadcast rate it approximates, so MP4 gets a clean timescale. */
function canonicalFrameRate(fps: number): number {
	return COMMON_FRAME_RATES.find((rate) => Math.abs(rate - fps) < 0.01) ?? fps;
}

/** Keeps concurrently pumped tracks within a small window of each other. */
class InterleaveClock {
	#times = new Map<string, number>();
	#waiters: Array<() => void> = [];

	constructor(names: readonly string[]) {
		for (const name of names) this.#times.set(name, 0);
	}

	#wake(): void {
		const waiters = this.#waiters;
		this.#waiters = [];
		for (const wake of waiters) wake();
	}

	#othersMin(name: string): number {
		let min = Number.POSITIVE_INFINITY;
		for (const [other, time] of this.#times) if (other !== name) min = Math.min(min, time);
		return min;
	}

	async advance(name: string, seconds: number): Promise<void> {
		this.#times.set(name, seconds);
		this.#wake();
		while (seconds > this.#othersMin(name) + INTERLEAVE_WINDOW_SECONDS) {
			await new Promise<void>((resolve) => this.#waiters.push(resolve));
		}
	}

	close(name: string): void {
		this.#times.set(name, Number.POSITIVE_INFINITY);
		this.#wake();
	}
}

interface OpenedSource {
	input: Input;
	video: InputVideoTrack | null;
	audio: InputAudioTrack[];
}

async function openSource(source: PacketCopySource, wantVideo: boolean): Promise<OpenedSource> {
	const input = new Input({ formats: ALL_FORMATS, source: await source.open() });
	const videoTracks = await input.getVideoTracks();
	const audioTracks = await input.getAudioTracks();
	const video =
		!wantVideo || source.videoTrack === null
			? null
			: source.videoTrack === undefined
				? await input.getPrimaryVideoTrack()
				: (videoTracks[source.videoTrack] ?? null);
	if (wantVideo && !video) {
		input.dispose();
		throw new PacketCopyError('track-missing', 'The source has no video track to copy.');
	}
	let audio: InputAudioTrack[];
	if (source.audioTracks === undefined) {
		const primary = await input.getPrimaryAudioTrack();
		audio = primary ? [primary] : [];
	} else {
		audio = source.audioTracks.map((index) => audioTracks[index]).filter((track) => !!track);
	}
	return { input, video, audio };
}

/** Copy one video range in decode order, from its keyframe to its decode-order cut. */
async function copyVideoPart(
	track: InputVideoTrack,
	destination: EncodedVideoPacketSource,
	part: PacketCopyPart,
	state: { sequence: number; meta: EncodedVideoChunkMetadata | undefined; packets: number },
	clock: InterleaveClock,
	request: PacketCopyRequest,
	totalSeconds: number,
	guard: () => void
): Promise<void> {
	const sink = new EncodedPacketSink(track);
	const fallbackDuration = 1 / Math.max(1, request.frameRate ?? 30);
	const tolerance = Math.max(0.001, fallbackDuration / 2);
	const key = await sink.getKeyPacket(part.sourceStart + tolerance, { verifyKeyPackets: true });
	if (!key || Math.abs(key.timestamp - part.sourceStart) > tolerance) {
		throw new PacketCopyError('keyframe', `No keyframe at ${part.sourceStart.toFixed(3)} s.`);
	}
	const end = part.sourceEnd - tolerance;
	let pastEnd = 0;
	let copied = 0;
	for await (const packet of sink.packets(key)) {
		guard();
		if (packet.timestamp >= end) {
			if (++pastEnd > REORDER_LOOKAHEAD) break;
			continue;
		}
		if (pastEnd > 0) {
			throw new PacketCopyError(
				'out-point',
				`The cut at ${part.sourceEnd.toFixed(3)} s splits a group of reordered frames.`
			);
		}
		// Open-GOP leading frames reference the previous group and are not shown after the cut.
		if (packet.timestamp < key.timestamp - tolerance) continue;
		const relative = packet.timestamp - key.timestamp;
		const timestamp = part.outputStart + relative;
		const duration = Math.max(
			1e-6,
			Math.min(
				packet.duration > 0 ? packet.duration : fallbackDuration,
				part.sourceEnd - packet.timestamp
			)
		);
		await destination.add(
			packet.clone({ timestamp, duration, sequenceNumber: state.sequence++ }),
			state.meta
		);
		state.meta = undefined;
		state.packets++;
		copied++;
		request.onProgress?.(Math.min(1, (timestamp + duration) / Math.max(totalSeconds, 1e-6)));
		await clock.advance('video', timestamp);
	}
	if (copied === 0) throw new PacketCopyError('empty', 'The range has no video packets.');
}

/** Copy one audio range, choosing whole packets nearest to the cut points. */
async function copyAudioPart(
	track: InputAudioTrack,
	destination: EncodedAudioPacketSource,
	part: PacketCopyPart,
	state: {
		sequence: number;
		meta: EncodedAudioChunkMetadata | undefined;
		lastEnd: number;
		packets: number;
	},
	clock: InterleaveClock,
	clockName: string,
	guard: () => void
): Promise<void> {
	const sink = new EncodedPacketSink(track);
	const before = await sink.getPacket(part.sourceStart);
	const after = before ? await sink.getNextPacket(before) : await sink.getFirstPacket();
	const first =
		before && after
			? part.sourceStart - before.timestamp <= after.timestamp - part.sourceStart
				? before
				: after
			: (before ?? after);
	if (!first) return;
	const length = part.sourceEnd - part.sourceStart;
	const offset = Math.max(part.outputStart, state.lastEnd) - first.timestamp;
	let previous: EncodedPacket | null = null;
	const add = async (packet: EncodedPacket, nextTimestamp: number | null): Promise<void> => {
		const duration =
			packet.duration > 0
				? packet.duration
				: Math.max(0, (nextTimestamp ?? packet.timestamp) - packet.timestamp);
		const relative = packet.timestamp - first.timestamp;
		if (relative + duration / 2 > length) return;
		const timestamp = packet.timestamp + offset;
		await destination.add(
			packet.clone({ timestamp, duration, sequenceNumber: state.sequence++ }),
			state.meta
		);
		state.meta = undefined;
		state.packets++;
		state.lastEnd = timestamp + duration;
		await clock.advance(clockName, timestamp);
	};
	for await (const packet of sink.packets(first)) {
		guard();
		if (previous) await add(previous, packet.timestamp);
		previous = packet;
		if (packet.timestamp - first.timestamp > length) {
			previous = null;
			break;
		}
	}
	if (previous) await add(previous, null);
}

/** Copy the planned ranges into one file. Rejects with PacketCopyError when a precondition fails. */
export async function copyPackets(request: PacketCopyRequest): Promise<PacketCopyResult> {
	throwIfAborted(request.signal);
	const opened = new Map<string, OpenedSource>();
	const format = createOutputFormat(request.format);
	const output = new Output({ format, target: request.target });
	const onAbort = (): void => {
		if (output.state === 'started') void output.cancel().catch(() => undefined);
	};
	request.signal?.addEventListener('abort', onAbort, { once: true });
	try {
		for (const part of request.parts) {
			if (opened.has(part.sourceId)) continue;
			const source = request.sources.get(part.sourceId);
			if (!source) throw new PacketCopyError('track-missing', 'A planned source is missing.');
			opened.set(part.sourceId, await openSource(source, request.video));
		}
		const firstPart = request.parts[0];
		if (!firstPart) throw new PacketCopyError('empty', 'Nothing to copy.');
		const first = opened.get(firstPart.sourceId)!;
		await copyContainerMetadata(first.input, output);

		let videoSource: EncodedVideoPacketSource | null = null;
		let videoMeta: EncodedVideoChunkMetadata | undefined;
		if (request.video && first.video) {
			const codec: VideoCodec | null = await first.video.getCodec();
			if (!codec) throw new PacketCopyError('codec', 'The video codec is unknown.');
			const firstColor = await first.video.getColorSpace().catch(() => null);
			const colorKey = JSON.stringify({
				primaries: firstColor?.primaries ?? null,
				transfer: firstColor?.transfer ?? null,
				matrix: firstColor?.matrix ?? null,
				fullRange: firstColor?.fullRange ?? null
			});
			const config = await first.video.getDecoderConfig();
			const key = decoderConfigKey(config);
			for (const source of opened.values()) {
				if ((await source.video!.getCodec()) !== codec) {
					throw new PacketCopyError('codec', 'Sources use different video codecs.');
				}
				const otherColor = await source.video!.getColorSpace().catch(() => null);
				const otherColorKey = JSON.stringify({
					primaries: otherColor?.primaries ?? null,
					transfer: otherColor?.transfer ?? null,
					matrix: otherColor?.matrix ?? null,
					fullRange: otherColor?.fullRange ?? null
				});
				if (otherColorKey !== colorKey) {
					throw new PacketCopyError('color', 'Sources use different color spaces.');
				}
				if (decoderConfigKey(await source.video!.getDecoderConfig()) !== key) {
					throw new PacketCopyError('decoder-config', 'Sources use different encoder settings.');
				}
			}
			const rotation = first.video.rotation;
			if (rotation !== 0 && !format.supportsVideoRotationMetadata) {
				throw new PacketCopyError('rotation', 'This container cannot store the video rotation.');
			}
			videoSource = new EncodedVideoPacketSource(codec);
			output.addVideoTrack(videoSource, {
				...(await readTrackMetadata(first.video)),
				frameRate: request.frameRate ? canonicalFrameRate(request.frameRate) : undefined,
				rotation
			});
			const preservedColorSpace =
				config?.colorSpace ??
				(firstColor &&
				firstColor.primaries &&
				firstColor.transfer &&
				firstColor.matrix &&
				firstColor.fullRange !== undefined
					? firstColor
					: undefined);
			videoMeta = config
				? {
						decoderConfig: preservedColorSpace
							? { ...config, colorSpace: preservedColorSpace }
							: config
					}
				: undefined;
		}

		const audioCopies: Array<{
			source: EncodedAudioPacketSource;
			index: number;
			meta: EncodedAudioChunkMetadata | undefined;
		}> = [];
		let encodedAudio: EncodedAudioPacketSource | null = null;
		if (request.audio.mode === 'copy') {
			for (let index = 0; index < first.audio.length; index++) {
				const track = first.audio[index]!;
				const codec = await track.getCodec();
				if (!codec) throw new PacketCopyError('codec', 'The audio codec is unknown.');
				const config = await track.getDecoderConfig();
				const key = decoderConfigKey(config);
				for (const source of opened.values()) {
					const other = source.audio[index];
					if (!other || decoderConfigKey(await other.getDecoderConfig()) !== key) {
						throw new PacketCopyError('decoder-config', 'Sources use different audio settings.');
					}
				}
				const destination = new EncodedAudioPacketSource(codec);
				output.addAudioTrack(destination, await readTrackMetadata(track));
				audioCopies.push({
					source: destination,
					index,
					meta: { decoderConfig: config ?? undefined }
				});
			}
		} else if (request.audio.mode === 'encode') {
			encodedAudio = new EncodedAudioPacketSource(request.audio.codec);
			output.addAudioTrack(encodedAudio);
		}
		let subtitleSource: TextSubtitleSource | null = null;
		if (request.subtitles) {
			subtitleSource = new TextSubtitleSource('webvtt');
			output.addSubtitleTrack(subtitleSource);
		}

		await output.start();
		if (subtitleSource) {
			await subtitleSource.add(request.subtitles!);
			subtitleSource.close();
		}

		const totalSeconds = request.parts.reduce(
			(total, part) => Math.max(total, part.outputStart + part.sourceEnd - part.sourceStart),
			0
		);
		const names = [
			...(videoSource ? ['video'] : []),
			...audioCopies.map((copy) => `audio-${copy.index}`),
			...(encodedAudio ? ['audio-mix'] : [])
		];
		const clock = new InterleaveClock(names);
		const videoState = { sequence: 0, meta: videoMeta, packets: 0 };
		const audioPackets = { count: 0 };

		let pumpFailure: { error: unknown } | null = null;
		const guard = (): void => {
			throwIfAborted(request.signal);
			if (pumpFailure) throw pumpFailure.error;
		};
		const pumps: Promise<void>[] = [];
		const run = (name: string, pump: () => Promise<void>): void => {
			pumps.push(
				pump()
					.catch((error) => {
						pumpFailure ??= { error };
						throw error;
					})
					.finally(() => clock.close(name))
			);
		};
		if (videoSource) {
			const destination = videoSource;
			run('video', async () => {
				for (const part of request.parts) {
					const track = opened.get(part.sourceId)!.video!;
					await copyVideoPart(
						track,
						destination,
						part,
						videoState,
						clock,
						request,
						totalSeconds,
						guard
					);
				}
				destination.close();
			});
		}
		for (const copy of audioCopies) {
			const name = `audio-${copy.index}`;
			run(name, async () => {
				const state = { sequence: 0, meta: copy.meta, lastEnd: 0, packets: 0 };
				for (const part of request.parts) {
					const track = opened.get(part.sourceId)!.audio[copy.index]!;
					await copyAudioPart(track, copy.source, part, state, clock, name, guard);
					if (!videoSource) {
						request.onProgress?.(
							Math.min(1, (part.outputStart + part.sourceEnd - part.sourceStart) / totalSeconds)
						);
					}
				}
				copy.source.close();
				audioPackets.count += state.packets;
			});
		}
		if (encodedAudio && request.audio.mode === 'encode') {
			const destination = encodedAudio;
			const feed = request.audio.feed;
			run('audio-mix', async () => {
				await feed(destination, async (seconds) => {
					guard();
					await clock.advance('audio-mix', seconds);
				});
				destination.close();
			});
		}
		const settled = await Promise.allSettled(pumps);
		const failure = settled.find((result) => result.status === 'rejected');
		if (failure) throw failure.reason;
		throwIfAborted(request.signal);
		await output.finalize();
		request.onProgress?.(1);
		return {
			durationSeconds: totalSeconds,
			videoPackets: videoState.packets,
			audioPackets: audioPackets.count
		};
	} catch (error) {
		if (output.state === 'started') await output.cancel().catch(() => undefined);
		if (request.signal?.aborted) throw abortError('Export cancelled.');
		throw error;
	} finally {
		request.signal?.removeEventListener('abort', onAbort);
		for (const source of opened.values()) source.input.dispose();
	}
}

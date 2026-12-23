/** Probe the stream facts instant export needs: decoder config bytes, keyframes and clean cut points. */

import {
	ALL_FORMATS,
	BlobSource,
	EncodedPacketSink,
	Input,
	UrlSource,
	type InputAudioTrack,
	type InputVideoTrack,
	type Source
} from 'mediabunny';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { resolveMediaBlob } from '../media/resolve-media-blob';
import type { InstantAudioStream, InstantSourceInfo, InstantVideoStream } from './instant-plan';

export interface InstantProbeOptions {
	/** Index into the file's video tracks. Defaults to the primary track. */
	videoTrack?: number | null;
	/** Index into the file's audio tracks. Defaults to the primary track. */
	audioTrack?: number | null;
	signal?: AbortSignal;
}

/** What the probe learns beyond the planner's needs, for exports that change copied pictures. */
export interface ProbedVideoStream extends InstantVideoStream {
	/** Presentation time of every packet, in decoding order. */
	packetTimes: readonly number[];
	/** Bytes of all packets together. */
	byteLength: number;
	/** Decoder description bytes (avcC and the like), when the container keeps them. */
	description: Uint8Array | null;
}

export interface ProbedSourceInfo extends InstantSourceInfo {
	video: ProbedVideoStream | null;
}

function descriptionBytes(description: AllowSharedBufferSource): Uint8Array {
	return ArrayBuffer.isView(description)
		? new Uint8Array(description.buffer, description.byteOffset, description.byteLength)
		: new Uint8Array(description);
}

/** A stable key for decoder configs: equal keys can share one sample description. */
export function decoderConfigKey(
	config: { codec: string; description?: AllowSharedBufferSource } | null
): string {
	if (!config) return '';
	const description = config.description;
	let bytes = '';
	if (description) {
		for (const byte of descriptionBytes(description)) bytes += byte.toString(16).padStart(2, '0');
	}
	return `${config.codec}|${bytes}`;
}

/**
 * Cut points where every frame shown before the cut is decoded before every frame after it.
 * B-frame streams store a later anchor before the frames that precede it on screen, so only
 * some frame boundaries can end a copied range without a missing reference.
 */
function closedCutPoints(decodeOrderTimestamps: readonly number[]): number[] | null {
	const count = decodeOrderTimestamps.length;
	let reordered = false;
	for (let index = 1; index < count; index++) {
		if (decodeOrderTimestamps[index]! < decodeOrderTimestamps[index - 1]!) {
			reordered = true;
			break;
		}
	}
	if (!reordered) return null;
	const suffixMin = new Float64Array(count + 1);
	suffixMin[count] = Number.POSITIVE_INFINITY;
	for (let index = count - 1; index >= 0; index--) {
		suffixMin[index] = Math.min(decodeOrderTimestamps[index]!, suffixMin[index + 1]!);
	}
	const cuts: number[] = [];
	let prefixMax = Number.NEGATIVE_INFINITY;
	for (let index = 0; index < count - 1; index++) {
		prefixMax = Math.max(prefixMax, decodeOrderTimestamps[index]!);
		if (prefixMax < suffixMin[index + 1]!) cuts.push(suffixMin[index + 1]!);
	}
	return cuts;
}

async function probeVideo(
	tracks: InputVideoTrack[],
	track: InputVideoTrack,
	signal?: AbortSignal
): Promise<ProbedVideoStream | null> {
	const codec = await track.getCodec();
	const config = await track.getDecoderConfig();
	if (!codec || !config) return null;
	const colorSpace = await track.getColorSpace();
	const timestamps: number[] = [];
	const keyframes: number[] = [];
	let end = 0;
	let byteLength = 0;
	for await (const packet of new EncodedPacketSink(track).packets(undefined, undefined, {
		metadataOnly: true
	})) {
		signal?.throwIfAborted();
		timestamps.push(packet.timestamp);
		if (packet.type === 'key') keyframes.push(packet.timestamp);
		end = Math.max(end, packet.timestamp + packet.duration);
		byteLength += packet.byteLength;
	}
	if (timestamps.length === 0) return null;
	const sorted = [...timestamps].sort((left, right) => left - right);
	const span = sorted.at(-1)! - sorted[0]!;
	const fps = sorted.length > 1 && span > 0 ? (sorted.length - 1) / span : 0;
	return {
		trackIndex: tracks.indexOf(track),
		codec,
		codedWidth: track.codedWidth,
		codedHeight: track.codedHeight,
		rotation: track.rotation,
		fps,
		colorKey: JSON.stringify({
			primaries: colorSpace.primaries ?? null,
			transfer: colorSpace.transfer ?? null,
			matrix: colorSpace.matrix ?? null,
			fullRange: colorSpace.fullRange ?? null
		}),
		configKey: decoderConfigKey(config),
		keyframes: keyframes.sort((left, right) => left - right),
		closedCuts: closedCutPoints(timestamps),
		duration: end,
		packetTimes: timestamps,
		byteLength,
		description: config.description ? descriptionBytes(config.description).slice() : null
	};
}

async function probeAudio(
	tracks: InputAudioTrack[],
	track: InputAudioTrack
): Promise<InstantAudioStream | null> {
	const codec = await track.getCodec();
	const config = await track.getDecoderConfig();
	if (!codec || !config) return null;
	const first = await new EncodedPacketSink(track).getFirstPacket({ metadataOnly: true });
	return {
		trackIndex: tracks.indexOf(track),
		codec,
		sampleRate: config.sampleRate,
		channels: config.numberOfChannels,
		configKey: decoderConfigKey(config),
		packetDuration: first?.duration ?? 0
	};
}

/** Probe one file. Each call reads the container headers and the packet index. */
export async function probeInstantSourceFile(
	mediaId: string,
	source: Source,
	options: InstantProbeOptions = {}
): Promise<ProbedSourceInfo> {
	const input = new Input({ formats: ALL_FORMATS, source });
	try {
		const videoTracks = await input.getVideoTracks();
		const audioTracks = await input.getAudioTracks();
		const videoTrack =
			options.videoTrack === null
				? null
				: options.videoTrack !== undefined
					? (videoTracks[options.videoTrack] ?? null)
					: await input.getPrimaryVideoTrack();
		const audioTrack =
			options.audioTrack === null
				? null
				: options.audioTrack !== undefined
					? (audioTracks[options.audioTrack] ?? null)
					: await input.getPrimaryAudioTrack();
		const video = videoTrack ? await probeVideo(videoTracks, videoTrack, options.signal) : null;
		const audio = audioTrack ? await probeAudio(audioTracks, audioTrack) : null;
		return {
			mediaId,
			duration: await input.computeDuration(),
			video,
			audio
		};
	} finally {
		input.dispose();
	}
}

const cache = new Map<string, Promise<ProbedSourceInfo>>();

function cacheKey(media: MediaMetadata): string {
	return [
		media.id,
		media.fileSize,
		media.fileLastModified ?? '',
		media.contentHash ?? '',
		media.remoteUrl ?? ''
	].join('|');
}

async function mediaSource(media: MediaMetadata, signal?: AbortSignal): Promise<Source> {
	if (media.storageType === 'cloud' && media.remoteUrl) {
		// Range requests read the index without downloading the whole original.
		return new UrlSource(media.remoteUrl, { requestInit: { credentials: 'include' } });
	}
	return new BlobSource(await resolveMediaBlob(media, { signal }));
}

/** Probe a project media item once; later calls reuse the result until the file changes. */
export function probeInstantSource(
	media: MediaMetadata,
	signal?: AbortSignal
): Promise<ProbedSourceInfo> {
	const key = cacheKey(media);
	const cached = cache.get(key);
	if (cached) return cached;
	const pending = mediaSource(media, signal).then((source) =>
		probeInstantSourceFile(media.id, source, { signal })
	);
	cache.set(key, pending);
	pending.catch(() => cache.delete(key));
	return pending;
}

/** Probe every media item referenced by visual and audio clips. Unreadable sources are left out. */
export async function probeInstantSources(
	media: readonly MediaMetadata[],
	signal?: AbortSignal
): Promise<Map<string, InstantSourceInfo>> {
	const entries = await Promise.all(
		media.map(async (entry) => {
			try {
				return [entry.id, await probeInstantSource(entry, signal)] as const;
			} catch (error) {
				if (error instanceof DOMException && error.name === 'AbortError') throw error;
				return null;
			}
		})
	);
	return new Map(entries.filter((entry) => entry !== null));
}

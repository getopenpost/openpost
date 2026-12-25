/**
 * Bounded direct WebCodecs packet decoder for sequential export reads.
 *
 * Mediabunny's `VideoSampleSink.samples()` leaves `endPacket` unbounded and bumps its queue
 * ceiling to 40 packets whenever the output queue momentarily empties. On 4K recordings across
 * parallel segment workers, that decodes 15 to 40 overshoot 4K frames per segment and holds up to
 * 40 decoded 4K frames (~500 MB) in RAM per worker.
 *
 * This sink reads packets via `EncodedPacketSink`, keeps a tight bounded decode/output queue
 * woken on both `output` and `dequeue`, and stops feeding packets cleanly at `endTimestamp` using
 * a bounded metadata-only lookahead (16 consecutive packets past `endTimestamp`) so both monotonic
 * and B-frame-reordered streams emit the exact same frames without overshoot.
 */
import {
	EncodedPacketSink,
	VideoSample,
	VideoSampleSink,
	type EncodedPacket,
	type InputVideoTrack,
	type VideoCodec,
	type VideoSinkDecoderOptions
} from 'mediabunny';
import { joinNals, nalType, packetNals } from '../export/avc/bits';
import { parseAvcC } from '../export/avc/parameter-sets';

type HardwareAcceleration = NonNullable<VideoSinkDecoderOptions['hardwareAcceleration']>;
type SampleSink = Pick<VideoSampleSink, 'samples' | 'samplesAtTimestamps'>;

const DIRECT_CODECS: ReadonlySet<VideoCodec> = new Set(['avc', 'hevc', 'vp9', 'vp8', 'av1']);
const HD_PIXELS = 1920 * 1080;
/** Exceeds H.264/HEVC maximum DPB reorder depth (16 frames) to bound B-frame lookahead. */
const MAX_REORDER_LOOKAHEAD = 16;

const AVC_NAL_AUD = 9;
const HEVC_NAL_RASL_N = 8;
const HEVC_NAL_RASL_R = 9;

export interface BoundedVideoSinkOptions {
	hardwareAcceleration?: HardwareAcceleration;
	/** Hint the decoder to minimize internal buffering and per-decoder thread oversubscription. */
	optimizeForLatency?: boolean;
}

interface DirectDecodeSupport {
	codec: VideoCodec;
	config: VideoDecoderConfig;
	timeResolution: number;
	rotation: 0 | 90 | 180 | 270;
	avcLengthSize: number;
	hevcLengthSize: number;
}

function isWebKitBrowser(): boolean {
	const ua = globalThis.navigator?.userAgent ?? '';
	return /safari/i.test(ua) && !/chrome|chromium|crios|android|edg/i.test(ua);
}

function isChromiumBrowser(): boolean {
	const ua = globalThis.navigator?.userAgent ?? '';
	return /chrome|chromium|crios|edg/i.test(ua);
}

function descriptionBytes(description: AllowSharedBufferSource | undefined): Uint8Array | null {
	if (!description) return null;
	return ArrayBuffer.isView(description)
		? new Uint8Array(description.buffer, description.byteOffset, description.byteLength)
		: new Uint8Array(description);
}

function hevcLengthSizeFromDescription(description: AllowSharedBufferSource | undefined): number {
	const bytes = descriptionBytes(description);
	if (!bytes || bytes.length < 22) return 0;
	return (bytes[21]! & 0x03) + 1;
}

/**
 * Strips leading AUD and reserved NAL units (20..31) from the first AVC key packet on Chromium
 * (https://issues.chromium.org/issues/470109459). Returns the original buffer when unchanged.
 */
export function sanitizeAvcKeyPacket(data: Uint8Array, lengthSize: number): Uint8Array {
	if (lengthSize < 1 || lengthSize > 4) return data;
	let needsRewrite = false;
	for (const nal of packetNals(data, lengthSize)) {
		const type = nalType(nal);
		if (type === AVC_NAL_AUD || (type >= 20 && type <= 31)) {
			needsRewrite = true;
			break;
		}
	}
	if (!needsRewrite) return data;
	const kept: Uint8Array[] = [];
	let hasFrameData = false;
	for (const nal of packetNals(data, lengthSize)) {
		const type = nalType(nal);
		if (type >= 1 && type <= 5) hasFrameData = true;
		if (type === AVC_NAL_AUD) {
			if (hasFrameData) break;
			kept.length = 0;
			continue;
		}
		if (type < 20 || type > 31) kept.push(nal);
	}
	return kept.length > 0 ? joinNals(kept, lengthSize) : data;
}

function hasHevcRaslPicture(data: Uint8Array, lengthSize: number): boolean {
	if (lengthSize < 1 || lengthSize > 4) return false;
	for (const nal of packetNals(data, lengthSize)) {
		if (nal.length < 2) continue;
		const type = (nal[0]! >> 1) & 0x3f;
		if (type === HEVC_NAL_RASL_N || type === HEVC_NAL_RASL_R) return true;
	}
	return false;
}

function insertSortedNumber(values: number[], value: number): void {
	let lo = 0;
	let hi = values.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (values[mid]! <= value) lo = mid + 1;
		else hi = mid;
	}
	values.splice(lo, 0, value);
}

export interface LookaheadPacketReader {
	getNextPacket(
		packet: EncodedPacket,
		options?: { metadataOnly?: boolean }
	): Promise<EncodedPacket | null>;
}

/**
 * Given the first packet with `timestamp >= endTimestamp`, peeks ahead in metadata-only mode up to
 * 16 consecutive packets past `endTimestamp` to find the last decode-order packet still needed for
 * any reordered B-frame with `timestamp < endTimestamp`. Returns `-1` when no further packet
 * (including `firstPastPacket`) is needed.
 */
export async function findLastNeededSequence(
	reader: LookaheadPacketReader,
	firstPastPacket: EncodedPacket,
	endTimestamp: number
): Promise<number> {
	let probe: EncodedPacket | null = firstPastPacket;
	let lastNeededSeq = -1;
	let consecutivePast = 0;
	while (probe && consecutivePast < MAX_REORDER_LOOKAHEAD) {
		if (probe.timestamp < endTimestamp) {
			lastNeededSeq = probe.sequenceNumber;
			consecutivePast = 0;
		} else {
			consecutivePast++;
		}
		probe = await reader.getNextPacket(probe, { metadataOnly: true });
	}
	return lastNeededSeq;
}

function isInterlacedAvc(description: Uint8Array | null): boolean {
	if (!description) return false;
	try {
		return parseAvcC(description).sps.some((sps) => sps.unsupported === 'interlaced');
	} catch {
		return false;
	}
}

function avcLengthSizeFromDescription(description: Uint8Array | null): number {
	if (!description || description.length < 5) return 0;
	return (description[4]! & 0x03) + 1;
}

/**
 * Creates a sequential sample sink backed by a tightly bounded WebCodecs `VideoDecoder` when the
 * browser and track codec support it, delegating reverse reads and unsupported tracks (ProRes,
 * alpha side-data, WebKit) to Mediabunny's `VideoSampleSink`.
 */
export function createBoundedVideoSampleSink(
	track: InputVideoTrack,
	options: BoundedVideoSinkOptions = {}
): SampleSink {
	const hardwareAcceleration = options.hardwareAcceleration ?? 'no-preference';
	const optimizeForLatency = options.optimizeForLatency === true;
	let fallback: VideoSampleSink | null = null;
	let packetSink: EncodedPacketSink | null = null;
	let supportPromise: Promise<DirectDecodeSupport | null> | null = null;

	const getFallback = (): VideoSampleSink => {
		fallback ??= new VideoSampleSink(track, { hardwareAcceleration });
		return fallback;
	};

	const getPacketSink = (): EncodedPacketSink => {
		packetSink ??= new EncodedPacketSink(track);
		return packetSink;
	};

	const resolveSupport = (): Promise<DirectDecodeSupport | null> => {
		if (supportPromise) return supportPromise;
		supportPromise = (async (): Promise<DirectDecodeSupport | null> => {
			if (!globalThis.VideoDecoder || isWebKitBrowser()) return null;
			const codec = await track.getCodec();
			if (!codec || !DIRECT_CODECS.has(codec)) return null;
			const baseConfig = await track.getDecoderConfig();
			if (!baseConfig) return null;
			const desc = descriptionBytes(baseConfig.description);
			const avcLengthSize = codec === 'avc' ? avcLengthSizeFromDescription(desc) : 0;
			const hevcLengthSize =
				codec === 'hevc' ? hevcLengthSizeFromDescription(baseConfig.description) : 0;
			// Match Mediabunny's Chromium interlaced-AVC software workaround.
			const effectiveHw: HardwareAcceleration =
				codec === 'avc' && isChromiumBrowser() && isInterlacedAvc(desc)
					? 'prefer-software'
					: hardwareAcceleration;
			const preferred: VideoDecoderConfig = {
				...baseConfig,
				hardwareAcceleration: effectiveHw
			};
			if (optimizeForLatency) preferred.optimizeForLatency = true;
			let config: VideoDecoderConfig | null = null;
			try {
				if ((await VideoDecoder.isConfigSupported(preferred)).supported) config = preferred;
			} catch {
				// Fall through to check without optimizeForLatency.
			}
			if (!config && optimizeForLatency) {
				const plain: VideoDecoderConfig = { ...baseConfig, hardwareAcceleration: effectiveHw };
				try {
					if ((await VideoDecoder.isConfigSupported(plain)).supported) config = plain;
				} catch {
					// Unsupported by direct WebCodecs; delegate to Mediabunny.
				}
			}
			if (!config) return null;
			const timeResolution = await track.getTimeResolution();
			return {
				codec,
				config,
				timeResolution,
				rotation: track.rotation,
				avcLengthSize,
				hevcLengthSize
			};
		})();
		return supportPromise;
	};

	return {
		samplesAtTimestamps(timestamps, retrievalOptions) {
			return getFallback().samplesAtTimestamps(timestamps, retrievalOptions);
		},

		async *samples(startTimestamp = -Infinity, endTimestamp = Infinity, retrievalOptions) {
			const support = await resolveSupport();
			if (!support) {
				yield* getFallback().samples(startTimestamp, endTimestamp, retrievalOptions);
				return;
			}
			const packets = getPacketSink();
			const startKey =
				(await packets.getKeyPacket(startTimestamp, {
					...retrievalOptions,
					verifyKeyPackets: true
				})) ??
				(await packets.getFirstKeyPacket({
					...retrievalOptions,
					verifyKeyPackets: true
				}));
			if (!startKey) return;
			// Alpha side-data tracks (e.g. VP9 with alpha) use Mediabunny's dual-decoder merger.
			if (startKey.sideData.alpha) {
				yield* getFallback().samples(startTimestamp, endTimestamp, retrievalOptions);
				return;
			}

			const pixels = (support.config.codedWidth ?? 1920) * (support.config.codedHeight ?? 1080);
			const isLarge = pixels > HD_PIXELS;
			const maxReadyFrames = isLarge ? 4 : 6;
			const maxTotalQueue = isLarge ? 6 : 10;
			const maxSeekQueue = isLarge ? 8 : 12;

			const sampleQueue: VideoSample[] = [];
			const inputTimestamps: number[] = [];
			let lastSample: VideoSample | null = null;
			let firstSampleQueued = false;
			let ended = false;
			let terminated = false;
			let flushed = false;
			let outOfBandError: Error | null = null;
			let hasError = false;
			let consumerWake: (() => void) | null = null;
			let pumpWake: (() => void) | null = null;

			const wakeConsumer = (): void => {
				const resolve = consumerWake;
				consumerWake = null;
				resolve?.();
			};
			const wakePump = (): void => {
				const resolve = pumpWake;
				pumpWake = null;
				resolve?.();
			};
			const closeQueued = (): void => {
				lastSample?.close();
				lastSample = null;
				while (sampleQueue.length > 0) sampleQueue.shift()?.close();
			};

			const decoder = new VideoDecoder({
				output: (frame) => {
					const rawTimestamp = inputTimestamps.shift() ?? frame.timestamp / 1_000_000;
					const timestamp =
						Math.round(rawTimestamp * support.timeResolution) / support.timeResolution;
					const duration =
						Math.round(((frame.duration ?? 0) / 1_000_000) * support.timeResolution) /
						support.timeResolution;
					if (terminated || ended || timestamp >= endTimestamp) {
						if (timestamp >= endTimestamp) ended = true;
						frame.close();
						wakePump();
						return;
					}
					const sample = new VideoSample(frame, {
						timestamp,
						duration,
						rotation: support.rotation
					});
					if (lastSample) {
						if (timestamp > startTimestamp) {
							sampleQueue.push(lastSample);
							firstSampleQueued = true;
						} else {
							lastSample.close();
						}
					}
					if (timestamp >= startTimestamp) {
						sampleQueue.push(sample);
						firstSampleQueued = true;
					}
					lastSample = firstSampleQueued ? null : sample;
					if (sampleQueue.length > 0) wakeConsumer();
					wakePump();
				},
				error: (error) => {
					if (!hasError) {
						outOfBandError = error instanceof Error ? error : new Error(String(error));
						hasError = true;
					}
					wakePump();
					wakeConsumer();
				}
			});
			decoder.addEventListener('dequeue', wakePump);

			const pumpDone = (async () => {
				try {
					decoder.configure(support.config);
					let current: EncodedPacket | null = startKey;
					let packetIndex = 0;
					let raslSkipped = false;
					let stopAtSeq: number | null = null;
					const chromium = isChromiumBrowser();

					while (current && !terminated && !ended && !hasError) {
						if (
							Number.isFinite(endTimestamp) &&
							stopAtSeq === null &&
							current.timestamp >= endTimestamp
						) {
							const lastNeeded = await findLastNeededSequence(packets, current, endTimestamp);
							if (lastNeeded < 0) break;
							stopAtSeq = lastNeeded;
						}

						while (!terminated && !ended && !hasError) {
							const limit = firstSampleQueued ? maxTotalQueue : maxSeekQueue;
							if (
								sampleQueue.length < maxReadyFrames &&
								sampleQueue.length + decoder.decodeQueueSize < limit
							) {
								break;
							}
							await new Promise<void>((resolve) => {
								pumpWake = resolve;
							});
						}
						if (terminated || ended || hasError) break;

						let skipPacket = false;
						if (support.codec === 'hevc' && packetIndex > 0 && !raslSkipped) {
							if (hasHevcRaslPicture(current.data, support.hevcLengthSize)) {
								skipPacket = true;
							} else {
								raslSkipped = true;
							}
						}

						if (!skipPacket) {
							insertSortedNumber(inputTimestamps, current.timestamp);
							if (
								chromium &&
								packetIndex === 0 &&
								support.codec === 'avc' &&
								support.avcLengthSize > 0
							) {
								const sanitized = sanitizeAvcKeyPacket(current.data, support.avcLengthSize);
								const chunk =
									sanitized === current.data
										? current.toEncodedVideoChunk()
										: new EncodedVideoChunk({
												type: current.type,
												timestamp: current.microsecondTimestamp,
												duration: current.microsecondDuration,
												data: sanitized
											});
								decoder.decode(chunk);
							} else {
								decoder.decode(current.toEncodedVideoChunk());
							}
						}
						packetIndex++;
						if (stopAtSeq !== null && current.sequenceNumber >= stopAtSeq) break;
						current = await packets.getNextPacket(current, {
							...retrievalOptions,
							metadataOnly: false
						});
					}

					if (!terminated && !hasError && decoder.state === 'configured') {
						await decoder.flush();
					}
					if (!terminated && !hasError && !firstSampleQueued && lastSample) {
						sampleQueue.push(lastSample);
						lastSample = null;
					}
				} catch (error) {
					if (!hasError) {
						outOfBandError = error instanceof Error ? error : new Error(String(error));
						hasError = true;
					}
				} finally {
					flushed = true;
					if (decoder.state !== 'closed') {
						try {
							decoder.close();
						} catch {
							// Ignore secondary close errors after a decode fault.
						}
					}
					wakeConsumer();
				}
			})();

			try {
				while (true) {
					if (hasError) {
						closeQueued();
						throw outOfBandError;
					}
					if (sampleQueue.length > 0) {
						const next = sampleQueue.shift()!;
						wakePump();
						yield next;
						continue;
					}
					if (flushed) return;
					await new Promise<void>((resolve) => {
						consumerWake = resolve;
					});
				}
			} finally {
				terminated = true;
				ended = true;
				wakePump();
				wakeConsumer();
				await pumpDone;
				closeQueued();
			}
		}
	};
}

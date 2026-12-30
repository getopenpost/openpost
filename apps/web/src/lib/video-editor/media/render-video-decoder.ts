import { startProfileSpan } from '#lib/performance/profiling.ts';
import type { VideoSample, VideoSampleSink, VideoSinkDecoderOptions } from 'mediabunny';
import { isHdrColorSpace, type HdrColorSpaceInit } from './hdr-color-info';
import { toneMapHdrVideoFrameToSdr } from './hdr-tone-map';
import { SAME_TIME } from './render-plan';

type HardwareAcceleration = NonNullable<VideoSinkDecoderOptions['hardwareAcceleration']>;
type SampleSink = Pick<VideoSampleSink, 'samples' | 'samplesAtTimestamps'>;
/** Asked again when decoding has to start over. */
type UpcomingTimes = () => Iterable<number>;

interface RenderedVideoFrame {
	source: VideoFrame;
	width: number;
	height: number;
	referenceSize: { width: number; height: number };
	timestamp: number;
	/** Known to have no see-through parts. */
	opaque: boolean;
	/** Quarters clockwise the frame still has to be turned. Only on decoded frames. */
	turns?: number;
}

// Scrubbing across a gap should seek, not decode every skipped frame.
const MAX_SEQUENTIAL_DECODE_SECONDS = 1;
const REVERSE_CACHE_BYTES = 64 * 1024 * 1024;
const MAX_REVERSE_CACHE_FRAMES = 30;
const OPAQUE_FORMATS: ReadonlySet<string | null> = new Set([
	'I420',
	'I420P10',
	'I420P12',
	'I422',
	'I444',
	'NV12'
]);

interface DecoderOptions {
	width: number;
	height: number;
	preserveSource?: boolean;
	reverse?: boolean;
	/** Preferred hardware acceleration for the underlying WebCodecs decoder. */
	hardwareAcceleration?: HardwareAcceleration;
	/** Return native full-size VideoFrames directly so the GPU compositor scales in one pass. */
	directGpuFrame?: boolean;
	/** Probed track colorSpace, used when decoded frames omit HDR transfer tags. */
	sourceColorSpace?: HdrColorSpaceInit | null;
	/** Probed codec string (for Dolby Vision detection). */
	sourceCodec?: string | null;
	/** Max forward source-time gap (seconds) to read through instead of seeking to the prior IDR. */
	maxSequentialGapSeconds?: number;
}

function isWebCodecsDecodingError(error: unknown): boolean {
	const message = error instanceof Error ? error.message : String(error);
	const normalizedMessage = message.trim().toLowerCase().replace(/[.]+$/, '');
	if (normalizedMessage === 'decoding error') return true;

	return (
		typeof DOMException !== 'undefined' &&
		error instanceof DOMException &&
		error.name === 'EncodingError'
	);
}

async function scaledFrame(
	sample: VideoSample,
	width: number,
	height: number
): Promise<VideoFrame> {
	const transformed = await sample.transform({ width, height, fit: 'fill' });
	try {
		return transformed.toVideoFrame();
	} finally {
		transformed.close();
	}
}

/** Keeps sequential reads on one bounded decoder, with a software retry on decode failure. */
export class ResilientVideoFrameDecoder {
	private sink: SampleSink;
	private software = false;
	private stream: ReturnType<VideoSampleSink['samples']> | null = null;
	/** The last time the stream has a frame for. */
	private streamEnd = -Infinity;
	private current: VideoSample | null = null;
	private next: VideoSample | null = null;
	private rendered: RenderedVideoFrame | null = null;
	private decoded: RenderedVideoFrame | null = null;
	private lastTimestamp = -Infinity;
	private reading: Promise<unknown> = Promise.resolve();
	private readonly reverseFrames = new Map<number, RenderedVideoFrame | null>();
	private reverseStream: ReturnType<VideoSampleSink['samplesAtTimestamps']> | null = null;
	private readonly reverseCapacity: number;

	constructor(
		private readonly createSink: (hardwareAcceleration: HardwareAcceleration) => SampleSink,
		private readonly options: DecoderOptions
	) {
		this.reverseCapacity =
			options.reverse === true
				? Math.max(
						1,
						Math.min(
							MAX_REVERSE_CACHE_FRAMES,
							Math.floor(
								REVERSE_CACHE_BYTES /
									((options.preserveSource ? 3840 * 3840 : options.width * options.height) * 4)
							)
						)
					)
				: 0;
		const preferred = options.hardwareAcceleration ?? 'no-preference';
		this.software = preferred === 'prefer-software';
		this.sink = createSink(preferred);
	}

	/**
	 * The returned frame is borrowed until the next read or disposal. `upcoming` gives the times that
	 * will be read next: nothing after them is decoded. `asDecoded` gives the decoder's own frame
	 * at its own size, not turned, together with the size it would be drawn from otherwise.
	 * Reversed clips do not have it.
	 */
	async getFrame(
		timestamp: number,
		upcoming: UpcomingTimes = () => [],
		asDecoded = false
	): Promise<RenderedVideoFrame | null> {
		// Clips that share a decoder can ask at once.
		const result = this.reading.then(() => this.readWithRetry(timestamp, upcoming, asDecoded));
		this.reading = result.catch(() => undefined);
		return result;
	}

	private async readWithRetry(
		timestamp: number,
		upcoming: UpcomingTimes,
		asDecoded: boolean
	): Promise<RenderedVideoFrame | null> {
		const finishProfile = startProfileSpan('Video decode', 'Frame');
		try {
			return await this.read(timestamp, upcoming, asDecoded);
		} catch (error) {
			if (this.software || !isWebCodecsDecodingError(error)) throw error;
			await this.reset();
			this.software = true;
			this.sink = this.createSink('prefer-software');
			return await this.read(timestamp, upcoming, asDecoded);
		} finally {
			finishProfile?.();
		}
	}

	private async read(
		timestamp: number,
		upcoming: UpcomingTimes,
		asDecoded: boolean
	): Promise<RenderedVideoFrame | null> {
		if (this.reverseCapacity > 0) return this.readReverse(timestamp, upcoming);
		if (!this.stream || Math.abs(timestamp - this.lastTimestamp) > SAME_TIME)
			await this.advance(timestamp, upcoming);
		if (!this.current) return null;
		if (asDecoded) {
			if (!this.decoded) {
				if (this.isHdrSample(this.current)) {
					const raw = this.current.toVideoFrame();
					const size = this.drawnSize(this.current);
					const quarterTurns = Math.abs(Math.round(this.current.rotation / 90)) % 2;
					try {
						const mapped = await toneMapHdrVideoFrameToSdr(raw, {
							colorSpace: this.effectiveColorSpace(raw),
							targetWidth: quarterTurns === 1 ? size.height : size.width,
							targetHeight: quarterTurns === 1 ? size.width : size.height,
							halveOnly: true
						});
						this.decoded = {
							...size,
							source: mapped,
							turns: this.current.rotation / 90
						};
					} finally {
						raw.close();
					}
				} else {
					this.decoded = {
						...this.drawnSize(this.current),
						source: this.current.toVideoFrame(),
						turns: this.current.rotation / 90
					};
				}
			}
			return this.decoded;
		}
		this.rendered ??= await this.renderSample(this.current);
		return this.rendered;
	}

	private effectiveColorSpace(frame: VideoFrame): HdrColorSpaceInit {
		const frameSpace: HdrColorSpaceInit = frame.colorSpace;
		const track = this.options.sourceColorSpace;
		return {
			primaries: frameSpace.primaries ?? track?.primaries ?? undefined,
			transfer: frameSpace.transfer ?? track?.transfer ?? undefined,
			matrix: frameSpace.matrix ?? track?.matrix ?? undefined,
			fullRange: frameSpace.fullRange ?? track?.fullRange ?? undefined
		};
	}

	private isHdrSample(sample: VideoSample): boolean {
		return (
			isHdrColorSpace(sample.colorSpace, this.options.sourceCodec) ||
			isHdrColorSpace(this.options.sourceColorSpace, this.options.sourceCodec)
		);
	}

	private async advance(timestamp: number, upcoming: UpcomingTimes): Promise<void> {
		const maxGap = Math.max(
			MAX_SEQUENTIAL_DECODE_SECONDS,
			this.options.maxSequentialGapSeconds ?? MAX_SEQUENTIAL_DECODE_SECONDS
		);
		if (
			timestamp < this.lastTimestamp ||
			timestamp - this.lastTimestamp > maxGap ||
			timestamp > this.streamEnd + SAME_TIME
		)
			await this.reset();
		this.lastTimestamp = timestamp;
		if (!this.stream) {
			this.streamEnd = timestamp;
			for (const next of upcoming()) this.streamEnd = Math.max(this.streamEnd, next);
			// In file order. Asking for each time makes some containers read a large part of the file
			// again for every frame.
			this.stream = this.sink.samples(timestamp, this.streamEnd + 2 * SAME_TIME);
		}
		while (true) {
			this.next ??= (await this.stream.next()).value ?? null;
			if (!this.next || this.next.timestamp > timestamp + SAME_TIME) return;
			this.closeRendered();
			this.current?.close();
			this.current = this.next;
			this.next = null;
		}
	}

	private async readReverse(
		timestamp: number,
		upcoming: UpcomingTimes
	): Promise<RenderedVideoFrame | null> {
		if (this.reverseFrames.has(timestamp)) return this.reverseFrames.get(timestamp)!;
		await this.reset();
		const requested = [timestamp];
		for (const next of upcoming()) {
			if (
				requested.length >= this.reverseCapacity ||
				Math.abs(next - timestamp) > MAX_SEQUENTIAL_DECODE_SECONDS
			)
				break;
			requested.push(next);
		}
		// Sorting lets the decoder visit each packet once. Cache by requested time, because
		// variable frame rates and speed ramps need not land on source frame boundaries.
		const timestamps = [...new Set(requested)].sort((a, b) => a - b);
		const stream = this.sink.samplesAtTimestamps(timestamps);
		this.reverseStream = stream;
		try {
			let index = 0;
			for await (const sample of stream) {
				try {
					this.reverseFrames.set(
						timestamps[index++]!,
						sample ? await this.renderSample(sample) : null
					);
				} finally {
					sample?.close();
				}
			}
		} finally {
			await stream.return();
			this.reverseStream = null;
		}
		return this.reverseFrames.get(timestamp) ?? null;
	}

	private closeRendered(): void {
		this.rendered?.source.close();
		this.decoded?.source.close();
		this.rendered = null;
		this.decoded = null;
	}

	private drawnSize(sample: VideoSample): Omit<RenderedVideoFrame, 'source'> {
		// Decode a bounded source image, not a project-sized letterboxed canvas. The compositor
		// owns placement and crop; padding here would be stretched into the clip's transform.
		// Cover scaling (`Math.max`) preserves vertical resolution when landscape 4K footage is
		// cropped into a vertical 9:16 frame (1080x1920 -> 3413x1920 instead of 1080x608).
		const scale = this.options.preserveSource
			? Math.min(1, 3840 / Math.max(sample.displayWidth, sample.displayHeight))
			: Math.min(
					1,
					Math.max(
						this.options.width / sample.displayWidth,
						this.options.height / sample.displayHeight
					)
				);
		const width = Math.max(1, Math.round(sample.displayWidth * scale));
		const height = Math.max(1, Math.round(sample.displayHeight * scale));
		return {
			width,
			height,
			referenceSize: {
				width: sample.displayWidth,
				height: sample.displayHeight
			},
			timestamp: sample.timestamp,
			opaque: OPAQUE_FORMATS.has(sample.format)
		};
	}

	private async renderSample(sample: VideoSample): Promise<RenderedVideoFrame> {
		const size = this.drawnSize(sample);
		const { width, height } = size;
		if (this.isHdrSample(sample)) {
			const raw = sample.toVideoFrame();
			try {
				return {
					...size,
					source: await toneMapHdrVideoFrameToSdr(raw, {
						colorSpace: this.effectiveColorSpace(raw),
						targetWidth: width,
						targetHeight: height,
						rotation: sample.rotation
					})
				};
			} finally {
				raw.close();
			}
		}
		if (this.options.directGpuFrame && this.reverseCapacity === 0 && sample.rotation === 0) {
			return {
				width: sample.displayWidth,
				height: sample.displayHeight,
				referenceSize: {
					width: sample.displayWidth,
					height: sample.displayHeight
				},
				timestamp: sample.timestamp,
				opaque: OPAQUE_FORMATS.has(sample.format),
				source: sample.toVideoFrame()
			};
		}
		return {
			...size,
			source:
				this.unscaledFrame(sample, width, height) ?? (await scaledFrame(sample, width, height))
		};
	}

	/** The decoded frame itself when it already has its final size, which saves a full redraw. */
	private unscaledFrame(sample: VideoSample, width: number, height: number): VideoFrame | null {
		// Reverse reads keep many frames, and holding the decoder's own would stall it.
		if (this.reverseCapacity > 0 || sample.rotation !== 0) return null;
		const frame = sample.toVideoFrame();
		if (frame.displayWidth === width && frame.displayHeight === height) return frame;
		frame.close();
		return null;
	}

	private async reset(): Promise<void> {
		const stream = this.stream;
		const reverseStream = this.reverseStream;
		this.stream = null;
		this.reverseStream = null;
		this.streamEnd = -Infinity;
		this.current?.close();
		this.next?.close();
		this.next = null;
		this.closeRendered();
		this.current = null;
		for (const frame of this.reverseFrames.values()) frame?.source.close();
		this.reverseFrames.clear();
		await stream?.return();
		await reverseStream?.return();
	}

	dispose(): void {
		void this.reset().catch(() => undefined);
	}
}

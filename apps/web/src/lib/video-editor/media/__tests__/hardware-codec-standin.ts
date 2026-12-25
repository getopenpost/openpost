/**
 * Configurable VideoEncoder and VideoDecoder stand-in for testing hardware-accelerated
 * export behaviour on machines without a browser hardware encoder.
 *
 * Models shared media-engine limits across sessions:
 * - Aggregate and per-session frame rates scaled by pixel count
 * - Concurrent session caps (hard rejection or throttle contention)
 * - In-flight pipeline depth and asynchronous chunk delivery
 * - Session open and flush drain latencies
 * - GPU-resident decoded VideoFrames with realistic copyTo() readback cost
 *
 * Includes three desktop/laptop profiles (Intel laptop, Apple M series, NVIDIA desktop)
 * plus slow and failing hardware drivers for fallback verification.
 */

export interface SimulatedHardwareMachine {
	readonly name: string;
	readonly cores: number;
	readonly deviceMemory: number;
	readonly encode: {
		readonly maxSessions: number;
		readonly overflowMode: 'error' | 'throttle';
		readonly aggregateFps1080p: number;
		readonly perSessionFps1080p: number;
		readonly maxInFlight: number;
		readonly openMs: number;
		readonly flushMs: number;
		readonly cpuUploadMs1080p: number;
		readonly gpuConvertMs1080p: number;
		readonly gpuNv12Ms1080p: number;
		readonly failOnEncode?: boolean;
	};
	readonly decode: {
		readonly aggregateFps1080p: number;
		readonly maxInFlight: number;
		readonly readbackMs1080p: number;
	};
}

/** Three representative hardware profiles plus adversarial slow/broken drivers. */
export const SIMULATED_HARDWARE_MACHINES = {
	'intel-laptop': {
		name: 'intel-laptop',
		cores: 12,
		deviceMemory: 8,
		encode: {
			maxSessions: 2,
			overflowMode: 'error',
			aggregateFps1080p: 340,
			perSessionFps1080p: 220,
			maxInFlight: 5,
			openMs: 45,
			flushMs: 70,
			cpuUploadMs1080p: 0.6,
			gpuConvertMs1080p: 0.35,
			gpuNv12Ms1080p: 0.08
		},
		decode: {
			aggregateFps1080p: 480,
			maxInFlight: 8,
			readbackMs1080p: 2.4
		}
	},
	'apple-m': {
		name: 'apple-m',
		cores: 10,
		deviceMemory: 8,
		encode: {
			maxSessions: 3,
			overflowMode: 'throttle',
			aggregateFps1080p: 520,
			perSessionFps1080p: 260,
			maxInFlight: 6,
			openMs: 35,
			flushMs: 50,
			cpuUploadMs1080p: 0.25,
			gpuConvertMs1080p: 0.2,
			gpuNv12Ms1080p: 0.05
		},
		decode: {
			aggregateFps1080p: 640,
			maxInFlight: 8,
			readbackMs1080p: 0.8
		}
	},
	'nvidia-desktop': {
		name: 'nvidia-desktop',
		cores: 16,
		deviceMemory: 8,
		encode: {
			maxSessions: 5,
			overflowMode: 'error',
			aggregateFps1080p: 680,
			perSessionFps1080p: 240,
			maxInFlight: 8,
			openMs: 40,
			flushMs: 45,
			cpuUploadMs1080p: 0.9,
			gpuConvertMs1080p: 0.25,
			gpuNv12Ms1080p: 0.06
		},
		decode: {
			aggregateFps1080p: 800,
			maxInFlight: 10,
			readbackMs1080p: 3.5
		}
	},
	'slow-hw': {
		name: 'slow-hw',
		cores: 16,
		deviceMemory: 8,
		encode: {
			maxSessions: 1,
			overflowMode: 'error',
			aggregateFps1080p: 35,
			perSessionFps1080p: 35,
			maxInFlight: 2,
			openMs: 120,
			flushMs: 150,
			cpuUploadMs1080p: 1.0,
			gpuConvertMs1080p: 0.5,
			gpuNv12Ms1080p: 0.2
		},
		decode: {
			aggregateFps1080p: 100,
			maxInFlight: 4,
			readbackMs1080p: 4.0
		}
	},
	'broken-hw': {
		name: 'broken-hw',
		cores: 16,
		deviceMemory: 8,
		encode: {
			maxSessions: 2,
			overflowMode: 'error',
			aggregateFps1080p: 340,
			perSessionFps1080p: 220,
			maxInFlight: 5,
			openMs: 30,
			flushMs: 50,
			cpuUploadMs1080p: 0.5,
			gpuConvertMs1080p: 0.3,
			gpuNv12Ms1080p: 0.08,
			failOnEncode: true
		},
		decode: {
			aggregateFps1080p: 480,
			maxInFlight: 8,
			readbackMs1080p: 2.4
		}
	}
} as const satisfies Record<string, SimulatedHardwareMachine>;

export type SimulatedHardwareMachineName = keyof typeof SIMULATED_HARDWARE_MACHINES;

export interface StandinMediaCounters {
	hwSessionsOpened: number;
	hwSessionsRejected: number;
	hwPeakSessions: number;
	hwFramesEncoded: number;
	swFramesEncoded: number;
	hwFlushes: number;
	hwDecodeFrames: number;
	readbackCount: number;
	lastConfiguredBitrateMode?: VideoEncoderBitrateMode;
	lastConfiguredLatencyMode?: LatencyMode;
	lastConfiguredFramerate?: number;
}

const HD_PIXELS = 1920 * 1080;

/**
 * Shared in-process hardware media engine for deterministic Vitest tests.
 * Uses a scale factor (default 0.05 in unit tests) to model relative timing
 * relationships without slowing unit suites or asserting wall milliseconds.
 */
export class HardwareCodecStandin {
	readonly counters: StandinMediaCounters = {
		hwSessionsOpened: 0,
		hwSessionsRejected: 0,
		hwPeakSessions: 0,
		hwFramesEncoded: 0,
		swFramesEncoded: 0,
		hwFlushes: 0,
		hwDecodeFrames: 0,
		readbackCount: 0
	};
	private readonly activeEncoders = new Map<number, { freeAt: number }>();
	private nextSessionId = 1;
	private encodeFreeAt = 0;
	private decodeFreeAt = 0;

	constructor(
		readonly machine: SimulatedHardwareMachine,
		/** Scales simulated delays (use 1.0 for real-time benchmarks, smaller for fast unit tests). */
		private readonly timeScale = 1.0,
		/** Optional fake avcC description emitted by simulated HW encoders. */
		private readonly hwDescription: Uint8Array = new Uint8Array([
			1, 0x64, 0x00, 0x28, 0xff, 0xe1, 0x00, 0x04, 0x67, 0x64, 0x00, 0x28, 0x01, 0x00, 0x02, 0x68,
			0xee
		]),
		private readonly swFps1080p = 65
	) {}

	private delayMs(ms: number): number {
		return ms * this.timeScale;
	}

	private waitUntil(targetMs: number, fn: () => void): void {
		const delay = targetMs - performance.now();
		if (delay <= 0.2) queueMicrotask(fn);
		else setTimeout(fn, delay);
	}

	/** Install stand-in VideoEncoder/VideoDecoder on globalThis and return a restore callback. */
	install(): () => void {
		return installStandinGlobals(this);
	}

	/** Internal helpers used by the installed stand-in codec classes. */
	computeDelayMs(ms: number): number {
		return this.delayMs(ms);
	}

	scheduleAt(targetMs: number, fn: () => void): void {
		this.waitUntil(targetMs, fn);
	}

	get descriptionBytes(): Uint8Array {
		return this.hwDescription;
	}

	get softwareFps1080p(): number {
		return this.swFps1080p;
	}

	openEncoderSession(): number {
		const id = this.nextSessionId++;
		const openDone = performance.now() + this.delayMs(this.machine.encode.openMs);
		this.activeEncoders.set(id, { freeAt: openDone });
		this.counters.hwSessionsOpened++;
		this.counters.hwPeakSessions = Math.max(this.counters.hwPeakSessions, this.activeEncoders.size);
		return id;
	}

	activeEncoderCount(): number {
		return this.activeEncoders.size;
	}

	closeEncoderSession(id: number): void {
		this.activeEncoders.delete(id);
	}

	scheduleHwEncode(sessionId: number, scale: number): number {
		const now = performance.now();
		const session = this.activeEncoders.get(sessionId);
		const overflow = this.activeEncoders.size > this.machine.encode.maxSessions ? 1.45 : 1.0;
		const engineStep = this.delayMs(
			(1000 / this.machine.encode.aggregateFps1080p) * scale * overflow
		);
		const sessionStep = this.delayMs(
			(1000 / this.machine.encode.perSessionFps1080p) * scale * overflow
		);
		const startAt = Math.max(now, this.encodeFreeAt, session?.freeAt ?? now);
		const engineEnd = startAt + engineStep;
		const doneAt = Math.max(engineEnd, startAt + sessionStep);
		this.encodeFreeAt = engineEnd;
		if (session) session.freeAt = doneAt;
		this.counters.hwFramesEncoded++;
		return doneAt;
	}

	scheduleHwDecode(scale: number): number {
		const step = this.delayMs((1000 / this.machine.decode.aggregateFps1080p) * scale);
		const startAt = Math.max(performance.now(), this.decodeFreeAt);
		const doneAt = startAt + step;
		this.decodeFreeAt = doneAt;
		this.counters.hwDecodeFrames++;
		return doneAt;
	}
}

function installStandinGlobals(standin: HardwareCodecStandin): () => void {
	const prevEncoder = globalThis.VideoEncoder;
	const prevDecoder = globalThis.VideoDecoder;
	const prevChunk = globalThis.EncodedVideoChunk;
	const prevFrame = globalThis.VideoFrame;

	class FakeEncodedVideoChunk implements EncodedVideoChunk {
		readonly type: EncodedVideoChunkType;
		readonly timestamp: number;
		readonly duration: number | null;
		readonly byteLength: number;
		private readonly bytes: Uint8Array;

		constructor(init: EncodedVideoChunkInit) {
			this.type = init.type;
			this.timestamp = init.timestamp;
			this.duration = init.duration ?? null;
			const view = ArrayBuffer.isView(init.data)
				? new Uint8Array(init.data.buffer, init.data.byteOffset, init.data.byteLength)
				: new Uint8Array(init.data);
			this.bytes = view.slice();
			this.byteLength = this.bytes.byteLength;
		}

		copyTo(destination: AllowSharedBufferSource): void {
			const out = ArrayBuffer.isView(destination)
				? new Uint8Array(destination.buffer, destination.byteOffset, destination.byteLength)
				: new Uint8Array(destination);
			out.set(this.bytes);
		}
	}

	class FakeVideoFrame implements VideoFrame {
		readonly format: VideoPixelFormat | null;
		readonly codedWidth: number;
		readonly codedHeight: number;
		readonly codedRect: DOMRectReadOnly;
		readonly displayWidth: number;
		readonly displayHeight: number;
		readonly visibleRect: DOMRectReadOnly;
		readonly timestamp: number;
		readonly duration: number | null;
		readonly colorSpace: VideoColorSpace;
		readonly rotation = 0;
		readonly flip = false;
		readonly gpuResident: boolean;
		private closed = false;

		constructor(
			source: AllowSharedBufferSource | FakeVideoFrame,
			init?: VideoFrameBufferInit & { gpuResident?: boolean }
		) {
			if (source instanceof FakeVideoFrame) {
				this.format = source.format;
				this.codedWidth = source.codedWidth;
				this.codedHeight = source.codedHeight;
				this.codedRect = source.codedRect;
				this.displayWidth = source.displayWidth;
				this.displayHeight = source.displayHeight;
				this.visibleRect = source.visibleRect;
				this.timestamp = init?.timestamp ?? source.timestamp;
				this.duration = init?.duration ?? source.duration;
				this.colorSpace = source.colorSpace;
				this.gpuResident = source.gpuResident;
				return;
			}
			this.format = init?.format ?? 'I420';
			this.codedWidth = init?.codedWidth ?? 16;
			this.codedHeight = init?.codedHeight ?? 16;
			this.displayWidth = init?.displayWidth ?? this.codedWidth;
			this.displayHeight = init?.displayHeight ?? this.codedHeight;
			const rect: DOMRectReadOnly = {
				x: 0,
				y: 0,
				width: this.codedWidth,
				height: this.codedHeight,
				top: 0,
				left: 0,
				bottom: this.codedHeight,
				right: this.codedWidth,
				toJSON: () => ({
					x: 0,
					y: 0,
					width: this.codedWidth,
					height: this.codedHeight
				})
			};
			this.codedRect = rect;
			this.visibleRect = rect;
			this.timestamp = init?.timestamp ?? 0;
			this.duration = init?.duration ?? null;
			const cs = init?.colorSpace ?? {
				primaries: 'bt709',
				transfer: 'bt709',
				matrix: 'bt709',
				fullRange: false
			};
			this.colorSpace = {
				primaries: cs.primaries ?? null,
				transfer: cs.transfer ?? null,
				matrix: cs.matrix ?? null,
				fullRange: cs.fullRange ?? null,
				toJSON: () => cs
			};
			this.gpuResident = init?.gpuResident === true;
		}

		allocationSize(): number {
			return Math.floor((this.codedWidth * this.codedHeight * 3) / 2);
		}

		async copyTo(destination: AllowSharedBufferSource): Promise<PlaneLayout[]> {
			if (this.closed) throw new DOMException('Frame is closed', 'InvalidStateError');
			if (this.gpuResident) {
				const scale = (this.codedWidth * this.codedHeight) / HD_PIXELS;
				const waitMs = standin.computeDelayMs(standin.machine.decode.readbackMs1080p * scale);
				if (waitMs > 0.2) await new Promise((resolve) => setTimeout(resolve, waitMs));
				standin.counters.readbackCount++;
			}
			const out = ArrayBuffer.isView(destination)
				? new Uint8Array(destination.buffer, destination.byteOffset, destination.byteLength)
				: new Uint8Array(destination);
			out.fill(128, 0, Math.min(out.length, this.allocationSize()));
			return [{ offset: 0, stride: this.codedWidth }];
		}

		clone(): FakeVideoFrame {
			if (this.closed) throw new DOMException('Frame is closed', 'InvalidStateError');
			return new FakeVideoFrame(this);
		}

		close(): void {
			this.closed = true;
		}
	}

	const makeChunk = (init: EncodedVideoChunkInit): EncodedVideoChunk =>
		prevChunk ? new prevChunk(init) : new FakeEncodedVideoChunk(init);

	class StandinVideoEncoder extends EventTarget {
		private readonly outputCb: EncodedVideoChunkOutputCallback;
		private readonly errorCb: WebCodecsErrorCallback;
		private _state: CodecState = 'unconfigured';
		private _queueSize = 0;
		private isHw = false;
		private sessionId = 0;
		private config: VideoEncoderConfig | null = null;
		private sentMeta = false;
		private failed: DOMException | null = null;
		private pending = 0;
		private swFreeAt = 0;
		private outputTail: Promise<void> = Promise.resolve();
		private flushResolvers: Array<() => void> = [];

		constructor(init: VideoEncoderInit) {
			super();
			this.outputCb = init.output;
			this.errorCb = init.error;
		}

		get state(): CodecState {
			return this._state;
		}

		get encodeQueueSize(): number {
			return this._queueSize;
		}

		static async isConfigSupported(config: VideoEncoderConfig): Promise<VideoEncoderSupport> {
			const even = config.width % 2 === 0 && config.height % 2 === 0;
			return {
				supported: even && config.width <= 4096 && config.height <= 4096,
				config: { ...config }
			};
		}

		configure(config: VideoEncoderConfig): void {
			this.config = config;
			this.isHw = config.hardwareAcceleration !== 'prefer-software';
			this.sentMeta = false;
			this.failed = null;
			this._state = 'configured';
			standin.counters.lastConfiguredBitrateMode = config.bitrateMode;
			standin.counters.lastConfiguredLatencyMode = config.latencyMode;
			standin.counters.lastConfiguredFramerate = config.framerate;

			if (!this.isHw) return;

			if (standin.machine.encode.failOnEncode) {
				standin.counters.hwSessionsRejected++;
				this.fail(new DOMException('Simulated hardware encoder failure', 'EncodingError'));
				return;
			}
			if (
				standin.activeEncoderCount() >= standin.machine.encode.maxSessions &&
				standin.machine.encode.overflowMode === 'error'
			) {
				standin.counters.hwSessionsRejected++;
				this.fail(
					new DOMException(
						`Hardware session limit (${standin.machine.encode.maxSessions}) exceeded`,
						'EncodingError'
					)
				);
				return;
			}
			this.sessionId = standin.openEncoderSession();
		}

		private fail(error: DOMException): void {
			if (this._state === 'closed') return;
			this.failed = error;
			this._state = 'closed';
			this._queueSize = 0;
			if (this.sessionId) {
				standin.closeEncoderSession(this.sessionId);
				this.sessionId = 0;
			}
			const waiters = this.flushResolvers.splice(0);
			for (const resolve of waiters) resolve();
			this.errorCb(error);
			this.dispatchEvent(new Event('dequeue'));
		}

		encode(frame: VideoFrame, options?: VideoEncoderEncodeOptions): void {
			if (this._state !== 'configured' || !this.config) {
				throw new DOMException('Encoder is not configured', 'InvalidStateError');
			}
			const { width, height, codec } = this.config;
			const scale = Math.max(0.25, (width * height) / HD_PIXELS);
			const timestamp = frame.timestamp;
			const duration = frame.duration ?? undefined;
			const keyFrame = options?.keyFrame === true || !this.sentMeta;
			this._queueSize++;
			this.pending++;

			let doneAt: number;
			if (this.isHw) {
				doneAt = standin.scheduleHwEncode(this.sessionId, scale);
			} else {
				const swStep = standin.computeDelayMs((1000 / standin.softwareFps1080p) * scale);
				const startAt = Math.max(performance.now(), this.swFreeAt);
				doneAt = startAt + swStep;
				this.swFreeAt = doneAt;
				standin.counters.swFramesEncoded++;
			}

			// Preserve strict FIFO output ordering per encoder session.
			const prev = this.outputTail;
			this.outputTail = prev.then(
				() =>
					new Promise<void>((resolve) => {
						standin.scheduleAt(doneAt, () => {
							this._queueSize = Math.max(0, this._queueSize - 1);
							this.pending = Math.max(0, this.pending - 1);
							if (this._state === 'configured') {
								const meta: EncodedVideoChunkMetadata | undefined = !this.sentMeta
									? {
											decoderConfig: {
												codec,
												codedWidth: width,
												codedHeight: height,
												description: standin.descriptionBytes
											}
										}
									: undefined;
								this.sentMeta = true;
								const chunk = makeChunk({
									type: keyFrame ? 'key' : 'delta',
									timestamp,
									duration,
									data: new Uint8Array([0, 0, 0, 2, keyFrame ? 0x65 : 0x41, 0x88])
								});
								this.outputCb(chunk, meta);
							}
							this.dispatchEvent(new Event('dequeue'));
							if (this.pending === 0 && this.flushResolvers.length > 0) {
								const waiters = this.flushResolvers.splice(0);
								for (const wake of waiters) wake();
							}
							resolve();
						});
					})
			);
		}

		async flush(): Promise<void> {
			if (this.failed) throw this.failed;
			if (this._state !== 'configured') return;
			if (this.pending > 0) {
				await new Promise<void>((resolve) => this.flushResolvers.push(resolve));
			}
			if (this.isHw && this._state === 'configured') {
				standin.counters.hwFlushes++;
				const flushWait = standin.computeDelayMs(standin.machine.encode.flushMs);
				if (flushWait > 0.2) await new Promise((resolve) => setTimeout(resolve, flushWait));
			}
			if (this.failed) throw this.failed;
		}

		reset(): void {
			this.close();
			this._state = 'unconfigured';
		}

		close(): void {
			if (this._state === 'closed') return;
			this._state = 'closed';
			this._queueSize = 0;
			this.pending = 0;
			if (this.sessionId) {
				standin.closeEncoderSession(this.sessionId);
				this.sessionId = 0;
			}
			const waiters = this.flushResolvers.splice(0);
			for (const resolve of waiters) resolve();
		}
	}

	class StandinVideoDecoder extends EventTarget {
		private readonly outputCb: VideoFrameOutputCallback;
		private _state: CodecState = 'unconfigured';
		private _queueSize = 0;
		private width = 1920;
		private height = 1080;
		private isHw = true;
		private flushResolvers: Array<() => void> = [];

		constructor(init: VideoDecoderInit) {
			super();
			this.outputCb = init.output;
		}

		get state(): CodecState {
			return this._state;
		}

		get decodeQueueSize(): number {
			return this._queueSize;
		}

		static async isConfigSupported(config: VideoDecoderConfig): Promise<VideoDecoderSupport> {
			return { supported: true, config: { ...config } };
		}

		configure(config: VideoDecoderConfig): void {
			this.width = config.codedWidth ?? 1920;
			this.height = config.codedHeight ?? 1080;
			this.isHw = config.hardwareAcceleration !== 'prefer-software';
			this._state = 'configured';
		}

		decode(chunk: EncodedVideoChunk): void {
			if (this._state !== 'configured') {
				throw new DOMException('Decoder not configured', 'InvalidStateError');
			}
			this._queueSize++;
			const scale = Math.max(0.25, (this.width * this.height) / HD_PIXELS);
			const doneAt = standin.scheduleHwDecode(scale);

			standin.scheduleAt(doneAt, () => {
				this._queueSize = Math.max(0, this._queueSize - 1);
				if (this._state === 'configured') {
					const frame = new FakeVideoFrame(new Uint8Array(4), {
						format: 'NV12',
						codedWidth: this.width,
						codedHeight: this.height,
						timestamp: chunk.timestamp,
						duration: chunk.duration ?? undefined,
						gpuResident: this.isHw
					});
					this.outputCb(frame);
				}
				this.dispatchEvent(new Event('dequeue'));
				if (this._queueSize === 0 && this.flushResolvers.length > 0) {
					const waiters = this.flushResolvers.splice(0);
					for (const resolve of waiters) resolve();
				}
			});
		}

		async flush(): Promise<void> {
			if (this._queueSize > 0) {
				await new Promise<void>((resolve) => this.flushResolvers.push(resolve));
			}
		}

		reset(): void {
			this._state = 'unconfigured';
			this._queueSize = 0;
		}

		close(): void {
			this._state = 'closed';
			this._queueSize = 0;
		}
	}

	Object.defineProperty(globalThis, 'VideoEncoder', {
		value: StandinVideoEncoder,
		configurable: true,
		writable: true
	});
	Object.defineProperty(globalThis, 'VideoDecoder', {
		value: StandinVideoDecoder,
		configurable: true,
		writable: true
	});
	if (!prevChunk) {
		Object.defineProperty(globalThis, 'EncodedVideoChunk', {
			value: FakeEncodedVideoChunk,
			configurable: true,
			writable: true
		});
	}
	if (!prevFrame) {
		Object.defineProperty(globalThis, 'VideoFrame', {
			value: FakeVideoFrame,
			configurable: true,
			writable: true
		});
	}

	return () => {
		Object.defineProperty(globalThis, 'VideoEncoder', {
			value: prevEncoder,
			configurable: true,
			writable: true
		});
		Object.defineProperty(globalThis, 'VideoDecoder', {
			value: prevDecoder,
			configurable: true,
			writable: true
		});
		if (!prevChunk) {
			Object.defineProperty(globalThis, 'EncodedVideoChunk', {
				value: prevChunk,
				configurable: true,
				writable: true
			});
		}
		if (!prevFrame) {
			Object.defineProperty(globalThis, 'VideoFrame', {
				value: prevFrame,
				configurable: true,
				writable: true
			});
		}
	};
}

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	buildDirectVideoCodecString,
	buildDirectVideoEncoderConfig,
	buildDirectVideoEncoderConfigFallbacks,
	DirectPacketEncoder,
	resetDirectVideoEncoderCachesForTests,
	resolveSegmentEncoder
} from './direct-video-encoder';

describe('direct-video-encoder', () => {
	afterEach(() => {
		resetDirectVideoEncoderCachesForTests();
		vi.unstubAllGlobals();
	});

	it('matches Mediabunny codec strings across resolutions, bitrates, and codecs', () => {
		expect(buildDirectVideoCodecString('avc', 1920, 1080, 10_000_000)).toBe('avc1.640028');
		expect(buildDirectVideoCodecString('avc', 1920, 1080, 25_000_000)).toBe('avc1.640029');
		expect(buildDirectVideoCodecString('avc', 3840, 2160, 35_000_000)).toBe('avc1.640033');
		expect(buildDirectVideoCodecString('hevc', 1920, 1080, 10_000_000)).toBe('hev1.1.6.L120.B0');
		expect(buildDirectVideoCodecString('hevc', 3840, 2160, 35_000_000)).toBe('hev1.1.6.H150.B0');
		expect(buildDirectVideoCodecString('vp9', 1920, 1080, 10_000_000)).toBe('vp09.00.40.08');
		expect(buildDirectVideoCodecString('av1', 1920, 1080, 10_000_000)).toBe('av01.0.08M.08');
		expect(buildDirectVideoCodecString('vp8', 1920, 1080, 10_000_000)).toBe('vp8');
		expect(buildDirectVideoCodecString('prores', 1920, 1080, 100_000_000)).toBeNull();
	});

	it('builds complete WebCodecs configs and rejects odd AVC/HEVC dimensions', () => {
		const avc = buildDirectVideoEncoderConfig({
			codec: 'avc',
			width: 1920,
			height: 1080,
			bitrate: 10_000_000,
			fps: 30
		});
		expect(avc).toEqual({
			codec: 'avc1.640028',
			width: 1920,
			height: 1080,
			displayWidth: 1920,
			displayHeight: 1080,
			bitrate: 10_000_000,
			bitrateMode: 'variable',
			alpha: 'discard',
			latencyMode: 'quality',
			framerate: 30,
			avc: { format: 'avc' }
		});
		expect(
			buildDirectVideoEncoderConfig({
				codec: 'avc',
				width: 1921,
				height: 1080,
				bitrate: 10_000_000,
				fps: 30
			})
		).toBeNull();
		expect(
			buildDirectVideoEncoderConfig({
				codec: 'vp9',
				width: 1921,
				height: 1080,
				bitrate: 10_000_000,
				fps: 30
			})?.codec
		).toBe('vp09.00.40.08');
	});

	it('caches isConfigSupported results and prefers hardware probe first', async () => {
		const calls: VideoEncoderConfig[] = [];
		const FakeVideoEncoder = {
			isConfigSupported: vi.fn(async (cfg: VideoEncoderConfig) => {
				calls.push(cfg);
				return {
					supported: cfg.hardwareAcceleration !== 'prefer-hardware',
					config: cfg
				};
			})
		};
		vi.stubGlobal('VideoEncoder', FakeVideoEncoder);

		const first = await resolveSegmentEncoder('avc', ['avc', 'hevc'], {
			width: 1920,
			height: 1080,
			bitrate: 10_000_000,
			fps: 30
		});
		const second = await resolveSegmentEncoder('avc', ['avc', 'hevc'], {
			width: 1920,
			height: 1080,
			bitrate: 10_000_000,
			fps: 30
		});

		expect(first?.codec).toBe('avc');
		expect(first?.hardware).toBe(false);
		expect(first?.encoderConfig?.codec).toBe('avc1.640028');
		expect(second).toEqual(first);
		// Second resolution hits the cache completely (only 2 probes total: hw + default).
		expect(calls).toHaveLength(2);
	});

	it('skips software probe completely when hardware acceleration is supported', async () => {
		const calls: VideoEncoderConfig[] = [];
		vi.stubGlobal('VideoEncoder', {
			isConfigSupported: vi.fn(async (cfg: VideoEncoderConfig) => {
				calls.push(cfg);
				return { supported: true, config: cfg };
			})
		});

		const resolved = await resolveSegmentEncoder('avc', ['avc'], {
			width: 1920,
			height: 1080,
			bitrate: 10_000_000,
			fps: 30
		});

		expect(resolved?.hardware).toBe(true);
		expect(resolved?.encoderConfig?.hardwareAcceleration).toBeUndefined();
		expect(calls).toHaveLength(1);
		expect(calls[0]?.hardwareAcceleration).toBe('prefer-hardware');
	});

	it('drops warm-up packets while retaining decoderConfig and keyframe cadence', async () => {
		const encodedCalls: Array<{ timestamp: number; keyFrame: boolean }> = [];
		class MockVideoFrame {
			closed = false;
			constructor(
				readonly source: OffscreenCanvas,
				readonly init: { timestamp: number; duration?: number }
			) {}
			close(): void {
				this.closed = true;
			}
		}
		class MockVideoEncoder {
			state: CodecState = 'unconfigured';
			encodeQueueSize = 0;
			private output: EncodedVideoChunkOutputCallback;
			constructor(init: VideoEncoderInit) {
				this.output = init.output;
			}
			addEventListener(): void {}
			configure(): void {
				this.state = 'configured';
			}
			encode(frame: MockVideoFrame, options?: VideoEncoderEncodeOptions): void {
				const keyFrame = options?.keyFrame === true;
				encodedCalls.push({ timestamp: frame.init.timestamp, keyFrame });
				const payload = new Uint8Array([encodedCalls.length]);
				// SAFETY: mock chunk implements every EncodedVideoChunk member DirectPacketEncoder reads.
				const chunk = {
					type: keyFrame ? 'key' : 'delta',
					timestamp: frame.init.timestamp,
					duration: frame.init.duration ?? 0,
					byteLength: payload.byteLength,
					copyTo: (dest: BufferSource) => {
						new Uint8Array(
							ArrayBuffer.isView(dest) ? dest.buffer : dest,
							ArrayBuffer.isView(dest) ? dest.byteOffset : 0,
							payload.byteLength
						).set(payload);
					}
				} as EncodedVideoChunk;
				this.output(
					chunk,
					encodedCalls.length === 1
						? {
								decoderConfig: {
									codec: 'avc1.640028',
									description: new Uint8Array([1, 2, 3])
								}
							}
						: undefined
				);
			}
			async flush(): Promise<void> {}
			close(): void {
				this.state = 'closed';
			}
		}
		vi.stubGlobal('VideoFrame', MockVideoFrame);
		vi.stubGlobal('VideoEncoder', MockVideoEncoder);

		const config = buildDirectVideoEncoderConfig({
			codec: 'avc',
			width: 1920,
			height: 1080,
			bitrate: 10_000_000,
			fps: 30
		})!;
		const encoder = new DirectPacketEncoder(config, {
			fps: 30,
			keyFrameSeconds: 2,
			startSeconds: 2,
			firstFrame: 60
		});
		// Submit 2 warm-up frames (-2, -1) and 3 real frames (0, 1, 2).
		// SAFETY: MockVideoFrame records the reference without reading canvas internals.
		const picture = {} as OffscreenCanvas;
		for (let frame = -2; frame < 3; frame++) {
			await encoder.add(picture, 2 + frame / 30);
		}
		const { decoderConfig, packets } = await encoder.finish();

		// Both first warm-up frame and frame 0 (at 2.0s boundary) must be keyframes.
		expect(encodedCalls.map((c) => c.keyFrame)).toEqual([true, false, true, false, false]);
		expect(decoderConfig.codec).toBe('avc1.640028');
		expect(decoderConfig.codedWidth).toBe(1920);
		expect(decoderConfig.codedHeight).toBe(1080);
		expect(packets).toHaveLength(3);
		expect(packets[0]!.type).toBe('key');
		expect(packets[0]!.timestamp).toBeCloseTo(2, 6);
		expect(packets[2]!.timestamp).toBeCloseTo(62 / 30, 6);
		expect(packets[0]!.duration).toBeCloseTo(1 / 30, 9);
	});

	it('reuses one configured VideoEncoder across out-of-order segments with monotonic timestamps', async () => {
		let configureCount = 0;
		const submittedTimestamps: number[] = [];
		const keyFlags: boolean[] = [];

		class MockVideoFrame {
			closed = false;
			constructor(
				readonly source: OffscreenCanvas,
				readonly init: { timestamp: number; duration?: number }
			) {}
			close(): void {
				this.closed = true;
			}
		}
		class MockVideoEncoder {
			state: CodecState = 'unconfigured';
			encodeQueueSize = 0;
			private output: EncodedVideoChunkOutputCallback;
			constructor(init: VideoEncoderInit) {
				this.output = init.output;
			}
			addEventListener(): void {}
			configure(): void {
				configureCount++;
				this.state = 'configured';
			}
			encode(frame: MockVideoFrame, options?: VideoEncoderEncodeOptions): void {
				const keyFrame = options?.keyFrame === true;
				submittedTimestamps.push(frame.init.timestamp);
				keyFlags.push(keyFrame);
				const payload = new Uint8Array([submittedTimestamps.length]);
				// SAFETY: mock chunk implements every EncodedVideoChunk member DirectPacketEncoder reads.
				const chunk = {
					type: keyFrame ? 'key' : 'delta',
					timestamp: frame.init.timestamp,
					duration: frame.init.duration ?? 0,
					byteLength: payload.byteLength,
					copyTo: (dest: BufferSource) => {
						new Uint8Array(
							ArrayBuffer.isView(dest) ? dest.buffer : dest,
							ArrayBuffer.isView(dest) ? dest.byteOffset : 0,
							payload.byteLength
						).set(payload);
					}
				} as EncodedVideoChunk;
				this.output(
					chunk,
					submittedTimestamps.length === 1
						? {
								decoderConfig: {
									codec: 'avc1.640028',
									description: new Uint8Array([1, 2, 3])
								}
							}
						: undefined
				);
			}
			async flush(): Promise<void> {}
			close(): void {
				this.state = 'closed';
			}
		}
		vi.stubGlobal('VideoFrame', MockVideoFrame);
		vi.stubGlobal('VideoEncoder', MockVideoEncoder);

		const fallbacks = buildDirectVideoEncoderConfigFallbacks({
			codec: 'avc',
			width: 1920,
			height: 1080,
			bitrate: 10_000_000,
			fps: 30,
			hardwareAcceleration: 'prefer-hardware'
		});
		expect(fallbacks[0]).toMatchObject({
			codec: 'avc1.640028',
			bitrateMode: 'variable',
			latencyMode: 'quality',
			framerate: 30,
			hardwareAcceleration: 'prefer-hardware',
			alpha: 'discard',
			avc: { format: 'avc' }
		});
		expect(fallbacks.some((c) => c.bitrateMode === 'constant')).toBe(true);
		expect(fallbacks.some((c) => c.codec.startsWith('avc1.4d40'))).toBe(true);

		const encoder = new DirectPacketEncoder(fallbacks[0]!, {
			fps: 30,
			keyFrameSeconds: 2,
			maxInFlight: 6,
			isHardware: true
		});
		// SAFETY: MockVideoFrame records the reference without reading canvas internals.
		const picture = {} as OffscreenCanvas;

		// Segment 1 (frames 60..62 with 2 warm-up frames) before Segment 0 (frames 0..2).
		encoder.beginSegment(60);
		for (let f = -2; f < 3; f++) {
			await encoder.addSegmentFrame(picture, f, f === -2, 'gpu');
		}
		const seg1 = await encoder.flushSegment();

		encoder.beginSegment(0);
		for (let f = 0; f < 3; f++) {
			await encoder.addSegmentFrame(picture, f, f === 0, 'passthrough');
		}
		const seg0 = await encoder.flushSegment();
		encoder.close();

		expect(configureCount).toBe(1);
		expect(seg1.stats.encoderOpens).toBe(1);
		expect(seg0.stats.encoderOpens).toBe(0);
		expect(seg1.stats.encoderFlushes).toBe(1);
		expect(seg0.stats.encoderFlushes).toBe(1);
		expect(seg1.stats.gpuFrames).toBe(5);
		expect(seg0.stats.passthroughFrames).toBe(3);
		expect(seg1.stats.hwEncodedFrames).toBe(5);
		expect(seg0.stats.hwEncodedFrames).toBe(3);
		expect(seg1.packets).toHaveLength(3);
		expect(seg0.packets).toHaveLength(3);
		expect(seg1.packets[0]!.timestamp).toBeCloseTo(2, 6);
		expect(seg0.packets[0]!.timestamp).toBeCloseTo(0, 6);
		// Every timestamp submitted to the reused encoder strictly rises.
		for (let i = 1; i < submittedTimestamps.length; i++) {
			expect(submittedTimestamps[i]!).toBeGreaterThan(submittedTimestamps[i - 1]!);
		}
		expect(keyFlags).toEqual([true, false, true, false, false, true, false, false]);
	});
});

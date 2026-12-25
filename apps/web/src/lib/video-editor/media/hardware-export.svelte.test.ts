import { afterEach, describe, expect, it } from 'vitest';
import {
	DirectPacketEncoder,
	resetDirectVideoEncoderCachesForTests,
	resolveSupportedDirectEncoderConfig
} from './direct-video-encoder';
import { GpuCanvasRing } from './gpu-canvas-ring';
import { VIDEO_COLOR_SPACE, planarByteLength } from './planar-picture';
import { clearHardwareExportProbeCache, probeHardwareCapabilities } from './hardware-export-probe';
import {
	HardwareCodecStandin,
	SIMULATED_HARDWARE_MACHINES
} from './__tests__/hardware-codec-standin';

const WIDTH = 128;
const HEIGHT = 128;
const FPS = 30;

function makeNumberedI420Frame(index: number): VideoFrame {
	const planes = new Uint8Array(planarByteLength(WIDTH, HEIGHT));
	// Distinct luma gradient per frame so decoding verifies exact frame order.
	planes.fill(32 + ((index * 5) % 180), 0, WIDTH * HEIGHT);
	planes.fill(128, WIDTH * HEIGHT);
	return new VideoFrame(planes, {
		format: 'I420',
		codedWidth: WIDTH,
		codedHeight: HEIGHT,
		timestamp: 0,
		colorSpace: VIDEO_COLOR_SPACE
	});
}

let restoreStandin: (() => void) | null = null;

afterEach(() => {
	restoreStandin?.();
	restoreStandin = null;
	clearHardwareExportProbeCache();
	resetDirectVideoEncoderCachesForTests();
});

describe('hardware export browser components', () => {
	it('rotates OffscreenCanvas slots in GpuCanvasRing and bounds memory at 4K', () => {
		const hdRing = new GpuCanvasRing(1920, 1080, 8, true);
		try {
			expect(hdRing.size).toBe(8);
			const seen = new Set<OffscreenCanvas>();
			for (let i = 0; i < 8; i++) seen.add(hdRing.next().canvas);
			expect(seen.size).toBe(8);
			// Wraps cleanly back to slot 0.
			expect(seen.has(hdRing.next().canvas)).toBe(true);
		} finally {
			hdRing.dispose();
		}

		// 4K ring stays capped within MAX_RING_BYTES (128 MB => at most 4 RGBA canvases).
		const uhdRing = new GpuCanvasRing(3840, 2160, 8, true);
		try {
			expect(uhdRing.size).toBeLessThanOrEqual(4);
			expect(uhdRing.size).toBeGreaterThanOrEqual(1);
		} finally {
			uhdRing.dispose();
		}
	});

	it('reuses a real WebCodecs VideoEncoder across out-of-order segments and decodes every frame', async () => {
		const config = (await resolveSupportedDirectEncoderConfig({
			codec: 'avc',
			width: WIDTH,
			height: HEIGHT,
			bitrate: 1_500_000,
			fps: FPS,
			hardwareAcceleration: 'prefer-software'
		}))!;
		const encoder = new DirectPacketEncoder(config, {
			fps: FPS,
			keyFrameSeconds: 2,
			maxInFlight: 4,
			isHardware: false
		});

		try {
			// Encode segment 1 (frames 30..49) before segment 0 (frames 0..29).
			encoder.beginSegment(30);
			for (let offset = -3; offset < 20; offset++) {
				const frame = makeNumberedI420Frame(30 + offset);
				try {
					await encoder.addSegmentFrame(frame, offset, offset === -3, 'memory');
				} finally {
					frame.close();
				}
			}
			const seg1 = await encoder.flushSegment();

			encoder.beginSegment(0);
			for (let offset = 0; offset < 30; offset++) {
				const frame = makeNumberedI420Frame(offset);
				try {
					await encoder.addSegmentFrame(frame, offset, offset === 0, 'memory');
				} finally {
					frame.close();
				}
			}
			const seg0 = await encoder.flushSegment();

			// One VideoEncoder session handled both segments.
			expect(seg1.stats.encoderOpens).toBe(1);
			expect(seg0.stats.encoderOpens).toBe(0);
			expect(seg1.stats.encoderFlushes).toBe(1);
			expect(seg0.stats.encoderFlushes).toBe(1);
			expect(seg0.packets).toHaveLength(30);
			expect(seg1.packets).toHaveLength(20);
			expect(seg0.packets[0]!.type).toBe('key');
			expect(seg1.packets[0]!.type).toBe('key');

			// Decode all 50 packets in timeline order through real Chrome VideoDecoder.
			const decodedTimestamps: number[] = [];
			const decoder = new VideoDecoder({
				output: (frame) => {
					decodedTimestamps.push(frame.timestamp);
					frame.close();
				},
				error: (err) => {
					throw err;
				}
			});
			try {
				decoder.configure(seg0.decoderConfig);
				for (const seg of [seg0, seg1]) {
					for (const packet of seg.packets) {
						decoder.decode(
							new EncodedVideoChunk({
								type: packet.type,
								timestamp: Math.round(packet.timestamp * 1_000_000),
								duration: Math.round(packet.duration * 1_000_000),
								data: packet.data
							})
						);
					}
				}
				await decoder.flush();
			} finally {
				decoder.close();
			}

			expect(decodedTimestamps).toHaveLength(50);
			for (let i = 1; i < decodedTimestamps.length; i++) {
				expect(decodedTimestamps[i]!).toBeGreaterThan(decodedTimestamps[i - 1]!);
			}
		} finally {
			encoder.close();
		}
	}, 30_000);

	it('probes simulated laptop hardware and falls back cleanly on broken hardware in browser', async () => {
		const broken = new HardwareCodecStandin(SIMULATED_HARDWARE_MACHINES['broken-hw'], 0.02);
		restoreStandin = broken.install();

		const brokenCaps = await probeHardwareCapabilities({
			codec: 'avc',
			width: 320,
			height: 180,
			bitrate: 4_000_000,
			fps: 30,
			cores: 16,
			memoryGb: 8
		});
		expect(brokenCaps.hwSupported).toBe(false);
		expect(brokenCaps.fallbackReason).toBe('probe-failed');
		restoreStandin();
		restoreStandin = null;
		clearHardwareExportProbeCache();

		const nvidia = new HardwareCodecStandin(SIMULATED_HARDWARE_MACHINES['nvidia-desktop'], 0.25);
		restoreStandin = nvidia.install();
		const nvidiaCaps = await probeHardwareCapabilities({
			codec: 'avc',
			width: 320,
			height: 180,
			bitrate: 4_000_000,
			fps: 30,
			cores: 16,
			memoryGb: 8
		});
		expect(nvidiaCaps.hwSupported).toBe(true);
		expect(nvidiaCaps.hwSessions).toBe(5);
		expect(nvidia.counters.lastConfiguredBitrateMode).toBe('variable');
		expect(nvidia.counters.lastConfiguredLatencyMode).toBe('quality');
		expect(nvidia.counters.lastConfiguredFramerate).toBe(30);
	}, 30_000);
});

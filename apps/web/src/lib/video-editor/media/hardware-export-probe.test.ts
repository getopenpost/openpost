import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Project } from '../project/types';
import {
	buildExportEncoderConfigs,
	chooseExportExecutionPlan,
	clearHardwareExportProbeCache,
	inspectProjectEffects,
	markHardwareEncoderFailed,
	probeHardwareCapabilities,
	probeHardwareCapabilitiesForExport,
	probeHardwareCapabilitiesInBackground,
	recordFirstSegmentHardwareMeasurement,
	seedProvisionalHardwareFromDescribe,
	type HardwareCapabilities,
	type HardwareProbeWorkerRequest,
	type ProbeWorkerPort
} from './hardware-export-probe';
import {
	HardwareCodecStandin,
	SIMULATED_HARDWARE_MACHINES
} from './__tests__/hardware-codec-standin';
import {
	DirectPacketEncoder,
	resetDirectVideoEncoderCachesForTests,
	resolveSupportedDirectEncoderConfig
} from './direct-video-encoder';
import { coalesceHardwareSegments } from './hardware-segment-plan';
import {
	emptySegmentTimingStats,
	finalizeExportTimingReport,
	lastExportTimingReport,
	mergeSegmentTimingStats,
	recordExportTimingReport
} from './export-timing-report';
import { buildAvcC, writePps, writeSps } from '../export/avc/parameter-sets';
import type { PictureParameters, SequenceParameters } from '../export/avc/stream-types';

function makeValidAvcC(profileIdc = 100, maxRefFrames = 2): Uint8Array {
	const sps: SequenceParameters = {
		id: 0,
		profileIdc,
		constraintFlags: 0,
		levelIdc: 40,
		log2MaxFrameNum: 4,
		pocType: 0,
		log2MaxPocLsb: 4,
		deltaPicOrderAlwaysZero: false,
		maxRefFrames,
		gapsInFrameNumAllowed: false,
		mbWidth: 120,
		mbHeight: 68,
		direct8x8Inference: true,
		crop: { left: 0, right: 0, top: 0, bottom: 8 },
		colour: { primaries: 1, transfer: 1, matrix: 1, fullRange: false },
		maxReorderFrames: 0,
		maxDecFrameBuffering: maxRefFrames
	};
	const pps: PictureParameters = {
		id: 0,
		spsId: 0,
		cabac: true,
		picOrderPresent: false,
		numRefIdxDefault: 1,
		numRefIdxL1Default: 1,
		weightedPred: false,
		weightedBipredIdc: 0,
		initQp: 26,
		chromaQpOffset: 0,
		secondChromaQpOffset: 0,
		deblockingControl: true,
		constrainedIntraPred: false,
		redundantPicCnt: false,
		transform8x8Mode: profileIdc >= 100
	};
	return buildAvcC(writeSps(sps), [writePps(pps)]);
}

/** Drive Vitest fake timers forward in deterministic steps until `promise` settles. */
async function settleWithFakeTimers<T>(
	promise: Promise<T>,
	stepMs = 25,
	maxSteps = 2000
): Promise<T> {
	let done = false;
	let result!: T;
	let error: unknown;
	let hasError = false;
	promise.then(
		(value) => {
			result = value;
			done = true;
		},
		(err) => {
			error = err;
			hasError = true;
			done = true;
		}
	);
	for (let i = 0; i < maxSteps && !done; i++) {
		await vi.advanceTimersByTimeAsync(stepMs);
	}
	if (!done) throw new Error('Timed out waiting for promise under fake timers');
	if (hasError) throw error;
	return result;
}

let restoreStandin: (() => void) | null = null;

afterEach(() => {
	restoreStandin?.();
	restoreStandin = null;
	clearHardwareExportProbeCache();
	resetDirectVideoEncoderCachesForTests();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('hardware export probe and planner', () => {
	it('builds quality-preserving hardware encoder configs with VBR, quality latencyMode, and framerate', () => {
		const configs = buildExportEncoderConfigs({
			codec: 'avc',
			width: 1920,
			height: 1080,
			bitrate: 12_000_000,
			fps: 60,
			hardwareAcceleration: 'prefer-hardware'
		});
		expect(configs[0]).toMatchObject({
			codec: 'avc1.640028',
			width: 1920,
			height: 1080,
			bitrate: 12_000_000,
			framerate: 60,
			bitrateMode: 'variable',
			latencyMode: 'quality',
			hardwareAcceleration: 'prefer-hardware',
			alpha: 'discard',
			avc: { format: 'avc' }
		});
		// Includes fallback variants when a driver rejects bitrateMode or latencyMode.
		expect(configs.some((c) => c.bitrateMode === 'constant')).toBe(true);
		expect(configs.some((c) => c.codec.startsWith('avc1.4d40'))).toBe(true);
	});

	it('probes Intel laptop (2 hard sessions) without exceeding its session cap', async () => {
		vi.useFakeTimers();
		const standin = new HardwareCodecStandin(
			SIMULATED_HARDWARE_MACHINES['intel-laptop'],
			1,
			makeValidAvcC()
		);
		restoreStandin = standin.install();

		const caps = await settleWithFakeTimers(
			probeHardwareCapabilities({
				codec: 'avc',
				width: 1920,
				height: 1080,
				bitrate: 10_000_000,
				fps: 30,
				cores: 12,
				memoryGb: 8
			})
		);

		expect(caps.hwSupported).toBe(true);
		expect(caps.hwSessions).toBe(2);
		expect(caps.fallbackReason).toBeNull();
		expect(caps.hwConfig?.bitrateMode).toBe('variable');
		expect(caps.hwConfig?.latencyMode).toBe('quality');
	});

	it('probes Apple M series (3 unthrottled sessions) and caps concurrency before throttling', async () => {
		vi.useFakeTimers();
		const standin = new HardwareCodecStandin(
			SIMULATED_HARDWARE_MACHINES['apple-m'],
			1,
			makeValidAvcC()
		);
		restoreStandin = standin.install();

		const caps = await settleWithFakeTimers(
			probeHardwareCapabilities({
				codec: 'avc',
				width: 1920,
				height: 1080,
				bitrate: 10_000_000,
				fps: 30,
				cores: 10,
				memoryGb: 8
			})
		);

		expect(caps.hwSupported).toBe(true);
		expect(caps.hwSessions).toBeLessThanOrEqual(4);
		expect(caps.hwSessions).toBeGreaterThanOrEqual(2);
		expect(caps.fallbackReason).toBeNull();
	});

	it('probes NVIDIA desktop (5 hard sessions) past the old 4-worker cap', async () => {
		vi.useFakeTimers();
		const standin = new HardwareCodecStandin(
			SIMULATED_HARDWARE_MACHINES['nvidia-desktop'],
			1,
			makeValidAvcC()
		);
		restoreStandin = standin.install();

		const caps = await settleWithFakeTimers(
			probeHardwareCapabilities({
				codec: 'avc',
				width: 1920,
				height: 1080,
				bitrate: 12_000_000,
				fps: 30,
				cores: 16,
				memoryGb: 8
			})
		);

		expect(caps.hwSupported).toBe(true);
		expect(caps.hwSessions).toBe(5);
		expect(caps.fallbackReason).toBeNull();
	});

	it('automatically falls back to software when hardware fails on encode', async () => {
		vi.useFakeTimers();
		const standin = new HardwareCodecStandin(
			SIMULATED_HARDWARE_MACHINES['broken-hw'],
			1,
			makeValidAvcC()
		);
		restoreStandin = standin.install();

		const caps = await settleWithFakeTimers(
			probeHardwareCapabilities({
				codec: 'avc',
				width: 1920,
				height: 1080,
				bitrate: 10_000_000,
				fps: 30,
				cores: 16,
				memoryGb: 8
			})
		);

		expect(caps.hwSupported).toBe(false);
		expect(caps.fallbackReason).toBe('probe-failed');

		const plan = chooseExportExecutionPlan(caps, {
			codec: 'avc',
			width: 1920,
			height: 1080,
			fps: 30,
			totalFrames: 1200,
			cores: 16,
			memoryGb: 8,
			sourcePixels: 1920 * 1080,
			hasSplices: false,
			hasPlanarEffects: false,
			hasCanvasOnlyEffects: false
		});
		expect(plan.mode).toBe('software');
		expect(plan.composition).toBe('memory');
		expect(plan.hwWorkers).toBe(0);
		expect(plan.swWorkers).toBeGreaterThan(0);
	});

	it('automatically falls back to software when hardware is slower than software', async () => {
		vi.useFakeTimers();
		const standin = new HardwareCodecStandin(
			SIMULATED_HARDWARE_MACHINES['slow-hw'],
			1,
			makeValidAvcC(),
			80
		);
		restoreStandin = standin.install();

		const caps = await settleWithFakeTimers(
			probeHardwareCapabilities({
				codec: 'avc',
				width: 1920,
				height: 1080,
				bitrate: 10_000_000,
				fps: 30,
				cores: 16,
				memoryGb: 8
			})
		);

		expect(caps.hwSupported).toBe(false);
		expect(caps.fallbackReason).toBe('slower-than-software');
	});

	it('caches probe results for repeated exports of the same codec and size', async () => {
		vi.useFakeTimers();
		const standin = new HardwareCodecStandin(
			SIMULATED_HARDWARE_MACHINES['intel-laptop'],
			1,
			makeValidAvcC()
		);
		restoreStandin = standin.install();

		const params = {
			codec: 'avc' as const,
			width: 1920,
			height: 1080,
			bitrate: 10_000_000,
			fps: 30,
			cores: 12,
			memoryGb: 8
		};
		const first = await settleWithFakeTimers(probeHardwareCapabilities(params));
		const opensAfterFirst = standin.counters.hwSessionsOpened;
		const second = await settleWithFakeTimers(probeHardwareCapabilities(params));
		expect(second).toBe(first);
		expect(standin.counters.hwSessionsOpened).toBe(opensAfterFirst);
	});

	it('picks GPU composition for plain video, memory for planar color grades and splices, and full copy workers', () => {
		const avcC = makeValidAvcC();
		const intelCaps: HardwareCapabilities = {
			hwSupported: true,
			hwSingleFps: 210,
			hwAggregateFps: 330,
			hwSessions: 2,
			hwOpenMs: 45,
			hwFlushMs: 70,
			hwGpuCanvasMs: 2.0,
			hwConfig: {
				codec: 'avc1.640028',
				width: 1920,
				height: 1080,
				bitrate: 10_000_000
			},
			hwDescription: avcC,
			swSingleFps: 65,
			swConfig: {
				codec: 'avc1.640028',
				width: 1920,
				height: 1080,
				bitrate: 10_000_000
			},
			fallbackReason: null,
			probeMs: 120
		};

		const plainGpu = chooseExportExecutionPlan(intelCaps, {
			codec: 'avc',
			width: 1920,
			height: 1080,
			fps: 30,
			totalFrames: 1200,
			cores: 12,
			memoryGb: 8,
			sourcePixels: 1920 * 1080,
			hasSplices: false,
			hasPlanarEffects: false,
			hasCanvasOnlyEffects: false
		});
		expect(plainGpu.mode).toBe('hardware');
		expect(plainGpu.composition).toBe('gpu');
		expect(plainGpu.hwWorkers).toBe(2);
		expect(plainGpu.swWorkers).toBe(0);
		expect(plainGpu.segmentFlushCostFrames).toBeGreaterThan(0);

		const gradedMemory = chooseExportExecutionPlan(intelCaps, {
			codec: 'avc',
			width: 1920,
			height: 1080,
			fps: 30,
			totalFrames: 1200,
			cores: 12,
			memoryGb: 8,
			sourcePixels: 1920 * 1080,
			hasSplices: false,
			hasPlanarEffects: true,
			hasCanvasOnlyEffects: false
		});
		expect(gradedMemory.mode).toBe('hardware');
		expect(gradedMemory.composition).toBe('memory');
		expect(gradedMemory.hwWorkers).toBe(2);
		expect(gradedMemory.swWorkers).toBe(0);

		// When measured GPU downscale (e.g. 4K -> 1080p) exceeds threshold, switch empirically to memory.
		const slowDownscale = chooseExportExecutionPlan(intelCaps, {
			codec: 'avc',
			width: 1920,
			height: 1080,
			fps: 30,
			totalFrames: 1200,
			cores: 12,
			memoryGb: 8,
			sourcePixels: 3840 * 2160,
			gpuDrawMs: 18,
			hasSplices: false,
			hasPlanarEffects: false,
			hasCanvasOnlyEffects: false
		});
		expect(slowDownscale.composition).toBe('memory');
		expect(slowDownscale.hwWorkers).toBe(2);

		// Spliced hardware exports keep the same total worker pool that segmentWorkerLimits allows for copies.
		const splicedHw = chooseExportExecutionPlan(intelCaps, {
			codec: 'avc',
			width: 1920,
			height: 1080,
			fps: 30,
			totalFrames: 1200,
			cores: 12,
			memoryGb: 8,
			sourcePixels: 1920 * 1080,
			hasSplices: true,
			hasPlanarEffects: false,
			hasCanvasOnlyEffects: false
		});
		expect(splicedHw.hwWorkers).toBe(2);
		expect(splicedHw.encodingWorkers).toBe(2);
		expect(splicedHw.totalWorkers).toBe(8);
	});

	it('marks a failed hardware bucket software-only for subsequent calls in the same session', async () => {
		markHardwareEncoderFailed('avc', 1920, 1080, 30);
		const caps = await probeHardwareCapabilities(
			{
				codec: 'avc',
				width: 1920,
				height: 1080,
				bitrate: 10_000_000,
				fps: 30,
				cores: 12,
				memoryGb: 8
			},
			{ timeoutMs: 30_000 }
		);
		expect(caps.hwSupported).toBe(false);
		expect(caps.fallbackReason).toBe('runtime-fallback');
	});

	it('classifies planar color grades vs canvas-only effects accurately', () => {
		const baseProject = (effectId: string): Project => ({
			id: 'p',
			name: 'P',
			description: '',
			createdAt: 0,
			updatedAt: 0,
			duration: 10,
			metadata: { width: 1920, height: 1080, fps: 30 },
			timeline: {
				tracks: [],
				items: [
					{
						id: 'c',
						type: 'video',
						trackId: 'v0',
						from: 0,
						durationInFrames: 300,
						label: 'Clip',
						effects: [{ id: 'e1', type: 'gpu', effectId, enabled: true, params: {} }]
					}
				]
			}
		});
		expect(inspectProjectEffects(baseProject('gpu-exposure'), 1920, 1080)).toEqual({
			hasPlanarEffects: true,
			hasCanvasOnlyEffects: false
		});
		expect(inspectProjectEffects(baseProject('gpu-glitch'), 1920, 1080)).toEqual({
			hasPlanarEffects: false,
			hasCanvasOnlyEffects: true
		});
	});

	it('reuses one VideoEncoder across multiple segments in DirectPacketEncoder with exact frame order', async () => {
		const standin = new HardwareCodecStandin(
			SIMULATED_HARDWARE_MACHINES['apple-m'],
			0.02,
			makeValidAvcC()
		);
		restoreStandin = standin.install();

		const config = (await resolveSupportedDirectEncoderConfig({
			codec: 'avc',
			width: 320,
			height: 180,
			bitrate: 4_000_000,
			fps: 30,
			hardwareAcceleration: 'prefer-hardware'
		}))!;
		const encoder = new DirectPacketEncoder(config, {
			fps: 30,
			keyFrameSeconds: 2,
			maxInFlight: 6,
			isHardware: true
		});

		const makeFrame = () =>
			new VideoFrame(new Uint8Array((320 * 180 * 3) / 2), {
				format: 'I420',
				codedWidth: 320,
				codedHeight: 180,
				timestamp: 0
			});

		try {
			// Encode segment 2 before segment 0 to prove non-monotonic segment reuse works.
			encoder.beginSegment(60);
			for (let f = -3; f < 15; f++) {
				const frame = makeFrame();
				try {
					await encoder.addSegmentFrame(frame, f, f === -3, 'gpu');
				} finally {
					frame.close();
				}
			}
			const seg2 = await encoder.flushSegment();

			encoder.beginSegment(0);
			for (let f = 0; f < 20; f++) {
				const frame = makeFrame();
				try {
					await encoder.addSegmentFrame(frame, f, f === 0, 'gpu');
				} finally {
					frame.close();
				}
			}
			const seg0 = await encoder.flushSegment();

			expect(standin.counters.hwSessionsOpened).toBe(1);
			expect(standin.counters.hwFlushes).toBe(2);
			expect(seg2.packets).toHaveLength(15);
			expect(seg2.packets[0]!.type).toBe('key');
			expect(seg2.packets[0]!.timestamp).toBeCloseTo(60 / 30, 5);
			expect(seg2.packets[14]!.timestamp).toBeCloseTo(74 / 30, 5);
			expect(seg0.packets).toHaveLength(20);
			expect(seg0.packets[0]!.type).toBe('key');
			expect(seg0.packets[0]!.timestamp).toBeCloseTo(0, 5);
			expect(seg0.packets[19]!.timestamp).toBeCloseTo(19 / 30, 5);
			expect(seg2.stats.encoderOpens).toBe(1);
			expect(seg0.stats.encoderOpens).toBe(0);
		} finally {
			encoder.close();
		}
	});

	it('caches probe results per browser version and settings with bounded expiry', async () => {
		const store = new Map<string, string>();
		const fakeStorage: Storage = {
			get length() {
				return store.size;
			},
			clear: () => store.clear(),
			getItem: (key: string) => store.get(key) ?? null,
			key: (index: number) => [...store.keys()][index] ?? null,
			removeItem: (key: string) => {
				store.delete(key);
			},
			setItem: (key: string, value: string) => {
				store.set(key, value);
			}
		};
		vi.stubGlobal('localStorage', fakeStorage);
		let ua = 'Chrome/140.0.0.0';
		vi.stubGlobal('navigator', {
			get userAgent() {
				return ua;
			}
		});

		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-06-01T00:00:00Z'));
		const standin = new HardwareCodecStandin(
			SIMULATED_HARDWARE_MACHINES['intel-laptop'],
			1,
			makeValidAvcC()
		);
		restoreStandin = standin.install();

		const baseInput = {
			codec: 'avc' as const,
			width: 1920,
			height: 1080,
			bitrate: 10_000_000,
			fps: 30,
			cores: 12,
			memoryGb: 8
		};
		const first = await settleWithFakeTimers(probeHardwareCapabilities(baseInput));
		expect(first.hwSupported).toBe(true);
		const opensAfterFirst = standin.counters.hwSessionsOpened;
		expect(opensAfterFirst).toBeGreaterThan(0);

		// Same browser version + settings hits cache without opening any hardware sessions.
		const second = await settleWithFakeTimers(probeHardwareCapabilities(baseInput));
		expect(second.hwSupported).toBe(true);
		expect(standin.counters.hwSessionsOpened).toBe(opensAfterFirst);

		// Different browser version must re-probe rather than reusing stale browser cache.
		ua = 'Chrome/141.0.0.0';
		const afterUpgrade = await settleWithFakeTimers(probeHardwareCapabilities(baseInput));
		expect(afterUpgrade.hwSupported).toBe(true);
		expect(standin.counters.hwSessionsOpened).toBeGreaterThan(opensAfterFirst);
		const opensAfterUpgrade = standin.counters.hwSessionsOpened;

		// Different export settings (4K) must probe independently.
		const uhd = await settleWithFakeTimers(
			probeHardwareCapabilities({ ...baseInput, width: 3840, height: 2160 })
		);
		expect(uhd.hwSupported).toBe(true);
		expect(standin.counters.hwSessionsOpened).toBeGreaterThan(opensAfterUpgrade);

		// Runtime failure persists software-only fallback for that browser+settings bucket.
		markHardwareEncoderFailed('avc', 1920, 1080, 30, null, 10_000_000);
		const afterFail = await settleWithFakeTimers(probeHardwareCapabilities(baseInput));
		expect(afterFail.hwSupported).toBe(false);
		expect(afterFail.fallbackReason).toBe('runtime-fallback');

		// Expiring the stored entry forces a fresh probe (never stuck disabled forever).
		for (const [k, raw] of store.entries()) {
			// SAFETY: record was serialized by writeStoredProbe inside this test.
			const parsed = JSON.parse(raw) as { expiresAt: number };
			parsed.expiresAt = Date.now() - 1000;
			store.set(k, JSON.stringify(parsed));
		}
		// Simulate a fresh page reload (in-memory cache cleared while expired storage remains).
		const savedEntries = new Map(store);
		clearHardwareExportProbeCache();
		for (const [k, v] of savedEntries) store.set(k, v);
		const opensBeforeExpiredReload = standin.counters.hwSessionsOpened;
		const afterExpiry = await settleWithFakeTimers(probeHardwareCapabilities(baseInput));
		expect(afterExpiry.hwSupported).toBe(true);
		expect(standin.counters.hwSessionsOpened).toBeGreaterThan(opensBeforeExpiredReload);
	});

	it('coalesces adjacent non-splice segments for hardware encoders while preserving coverage and splice boundaries', () => {
		const segments = [
			{ index: 0, firstFrame: 0, frameCount: 240, warmUpFrames: 0 },
			{ index: 1, firstFrame: 240, frameCount: 240, warmUpFrames: 15 },
			{ index: 2, firstFrame: 480, frameCount: 240, warmUpFrames: 15 },
			{ index: 3, firstFrame: 720, frameCount: 240, warmUpFrames: 15 },
			{ index: 4, firstFrame: 960, frameCount: 240, warmUpFrames: 15 }
		];
		const costs = segments.map((s) => s.frameCount + (s.warmUpFrames ?? 0));
		const merged = coalesceHardwareSegments(segments, costs, {
			fps: 30,
			bitrate: 12_000_000,
			hwWorkers: 2,
			flushCostFrames: 25
		});
		// 40s video on 2 HW workers coalesces from 5 segments down to 2 contiguous runs.
		expect(merged.segments.length).toBeLessThanOrEqual(3);
		expect(merged.segments.length).toBeGreaterThanOrEqual(2);
		let next = 0;
		for (let i = 0; i < merged.segments.length; i++) {
			expect(merged.segments[i]!.index).toBe(i);
			expect(merged.segments[i]!.firstFrame).toBe(next);
			next += merged.segments[i]!.frameCount;
		}
		expect(next).toBe(1200);

		// Never leaves hardware workers idle when enough segments exist (5 clips across 3 HW workers >= 3).
		const threeWorkers = coalesceHardwareSegments(segments, costs, {
			fps: 30,
			bitrate: 12_000_000,
			hwWorkers: 3,
			flushCostFrames: 25
		});
		expect(threeWorkers.segments.length).toBeGreaterThanOrEqual(3);

		// Never merges across a copied (spliced) stretch.
		const mixed = [
			{ index: 0, firstFrame: 0, frameCount: 150, warmUpFrames: 0 },
			{
				index: 1,
				firstFrame: 150,
				frameCount: 300,
				splice: { itemId: 'c1', mediaId: 'm1', input: 1, groups: [] }
			},
			{ index: 2, firstFrame: 450, frameCount: 150, warmUpFrames: 3 }
		];
		const mixedMerged = coalesceHardwareSegments(mixed, [150, 30, 153], {
			fps: 30,
			bitrate: 12_000_000,
			hwWorkers: 2,
			flushCostFrames: 25
		});
		expect(mixedMerged.segments).toHaveLength(3);
		expect(mixedMerged.segments[1]!.splice).toBeDefined();

		// Locked prepared-piece boundaries are never merged across.
		const lockedMerged = coalesceHardwareSegments(segments, costs, {
			fps: 30,
			bitrate: 12_000_000,
			hwWorkers: 2,
			flushCostFrames: 25,
			lockedBoundaries: new Set([240, 480, 720, 960])
		});
		expect(lockedMerged.segments.map((s) => s.firstFrame)).toEqual([0, 240, 480, 720, 960]);
	});

	it('runs background probes off-thread at most once at a time and terminates on abort', async () => {
		const created: Array<{
			port: ProbeWorkerPort;
			terminated: boolean;
			lastRequestId: string | null;
			emitResult: (caps: HardwareCapabilities) => void;
		}> = [];

		const createWorker = (): ProbeWorkerPort => {
			const target = new EventTarget();
			let lastRequestId: string | null = null;
			const record = {
				terminated: false,
				get lastRequestId() {
					return lastRequestId;
				},
				emitResult: (capabilities: HardwareCapabilities) => {
					target.dispatchEvent(
						new MessageEvent('message', {
							data: {
								type: 'hardware-probe-result',
								requestId: lastRequestId,
								capabilities
							}
						})
					);
				},
				port: Object.assign(target, {
					postMessage: (msg: HardwareProbeWorkerRequest) => {
						lastRequestId = msg.requestId;
					},
					terminate: () => {
						record.terminated = true;
					}
				})
			};
			created.push(record);
			return record.port;
		};

		const input = {
			codec: 'avc' as const,
			width: 1920,
			height: 1080,
			bitrate: 10_000_000,
			fps: 30,
			cores: 12,
			memoryGb: 8
		};

		// Abort while in flight terminates the worker without caching a result.
		const abortCtrl = new AbortController();
		const abortedProbe = probeHardwareCapabilitiesInBackground(input, {
			signal: abortCtrl.signal,
			createWorker
		});
		expect(created).toHaveLength(1);
		abortCtrl.abort();
		expect(await abortedProbe).toBeNull();
		expect(created[0]!.terminated).toBe(true);

		// Concurrent callers share one worker for the same settings; a different setting does not spawn a second.
		const p1 = probeHardwareCapabilitiesInBackground(input, { createWorker });
		const p2 = probeHardwareCapabilitiesInBackground(input, { createWorker });
		const pOther = probeHardwareCapabilitiesInBackground(
			{ ...input, width: 1280, height: 720 },
			{ createWorker }
		);
		expect(created).toHaveLength(2);
		expect(await pOther).toBeNull();

		const sampleCaps: HardwareCapabilities = {
			hwSupported: true,
			hwSingleFps: 210,
			hwAggregateFps: 330,
			hwSessions: 2,
			hwOpenMs: 45,
			hwFlushMs: 70,
			hwGpuCanvasMs: 0,
			hwConfig: { codec: 'avc1.640028', width: 1920, height: 1080, bitrate: 10_000_000 },
			hwDescription: makeValidAvcC(),
			swSingleFps: 50,
			swConfig: null,
			fallbackReason: null,
			probeMs: 0
		};
		created[1]!.emitResult(sampleCaps);
		const [r1, r2] = await Promise.all([p1, p2]);
		expect(r1?.hwSupported).toBe(true);
		expect(r2?.hwSessions).toBe(2);
		expect(created[1]!.terminated).toBe(true);

		// Export lookup hits the cached background result immediately without opening any encoder.
		const fromExport = await probeHardwareCapabilitiesForExport(input);
		expect(fromExport.hwSupported).toBe(true);
		expect(fromExport.hwSessions).toBe(2);
		expect(fromExport.provisional).toBe(false);
	});

	it('runs a quick single-session export check when uncached and refines after the first real segment', async () => {
		// Software-only hint short-circuits without opening any hardware sessions.
		const swOnly = await probeHardwareCapabilitiesForExport({
			codec: 'avc',
			width: 1920,
			height: 1080,
			bitrate: 10_000_000,
			fps: 30,
			cores: 16,
			memoryGb: 8,
			knownHardwareHint: false,
			knownSoftwareConfig: {
				codec: 'avc1.640028',
				width: 1920,
				height: 1080,
				bitrate: 10_000_000
			}
		});
		expect(swOnly.hwSupported).toBe(false);
		expect(swOnly.fallbackReason).toBe('unsupported');
		clearHardwareExportProbeCache();

		// Cold export on simulated laptop opens only one quick probe session (not a concurrent batch).
		vi.useFakeTimers();
		const standin = new HardwareCodecStandin(
			SIMULATED_HARDWARE_MACHINES['intel-laptop'],
			1,
			makeValidAvcC()
		);
		restoreStandin = standin.install();

		const input = {
			codec: 'avc' as const,
			width: 1920,
			height: 1080,
			bitrate: 10_000_000,
			fps: 30,
			cores: 12,
			memoryGb: 8
		};
		const quick = await settleWithFakeTimers(probeHardwareCapabilitiesForExport(input));
		expect(quick.hwSupported).toBe(true);
		expect(quick.provisional).toBe(true);
		expect(standin.counters.hwSessionsOpened).toBe(1);
		expect(standin.counters.hwFlushes).toBe(1);

		// If the first real segment runs slower than threshold, verdict is 'fallback' and
		// subsequent exports switch to software immediately.
		const verdict = recordFirstSegmentHardwareMeasurement(
			{ codec: 'avc', width: 1920, height: 1080, fps: 30, bitrate: 10_000_000 },
			quick,
			{ encodedFrames: 150, encodeMs: 12_000, flushMs: 500 }
		);
		expect(verdict).toBe('fallback');
		const afterSlowSegment = await probeHardwareCapabilitiesForExport(input);
		expect(afterSlowSegment.hwSupported).toBe(false);
		expect(afterSlowSegment.fallbackReason).toBe('slower-than-software');
	});

	it('seeds provisional hardware capabilities from describeEncoder without opening extra sessions', async () => {
		const standin = new HardwareCodecStandin(
			SIMULATED_HARDWARE_MACHINES['intel-laptop'],
			0.05,
			makeValidAvcC()
		);
		restoreStandin = standin.install();

		const input = {
			codec: 'avc' as const,
			width: 1920,
			height: 1080,
			bitrate: 10_000_000,
			fps: 30,
			cores: 12,
			memoryGb: 8
		};
		const hwConfig: VideoEncoderConfig = {
			codec: 'avc1.640028',
			width: 1920,
			height: 1080,
			bitrate: 10_000_000,
			hardwareAcceleration: 'prefer-hardware'
		};
		seedProvisionalHardwareFromDescribe(input, hwConfig, makeValidAvcC(), 90);
		const fromExport = await probeHardwareCapabilitiesForExport(input);
		expect(fromExport.hwSupported).toBe(true);
		expect(fromExport.provisional).toBe(true);
		expect(fromExport.hwDescription).not.toBeNull();
		expect(standin.counters.hwSessionsOpened).toBe(0);

		const fastVerdict = recordFirstSegmentHardwareMeasurement(
			{ codec: 'avc', width: 1920, height: 1080, fps: 30, bitrate: 10_000_000 },
			fromExport,
			{ encodedFrames: 150, encodeMs: 700, flushMs: 70 }
		);
		expect(fastVerdict).toBe('ok');
		const refined = await probeHardwareCapabilitiesForExport(input);
		expect(refined.hwSupported).toBe(true);
		expect(refined.hwSingleFps).toBeGreaterThan(150);
	});

	it('never preserves a prefer-hardware config as swConfig when quick check falls back', async () => {
		const standin = new HardwareCodecStandin(
			SIMULATED_HARDWARE_MACHINES['broken-hw'],
			0.02,
			makeValidAvcC()
		);
		restoreStandin = standin.install();

		const fallback = await probeHardwareCapabilitiesForExport({
			codec: 'avc',
			width: 1920,
			height: 1080,
			bitrate: 10_000_000,
			fps: 30,
			cores: 12,
			memoryGb: 8,
			knownSoftwareConfig: {
				codec: 'avc1.640028',
				width: 1920,
				height: 1080,
				bitrate: 10_000_000,
				hardwareAcceleration: 'prefer-hardware'
			}
		});
		expect(fallback.hwSupported).toBe(false);
		expect(fallback.swConfig?.hardwareAcceleration).toBe('prefer-software');
	});

	it('aggregates numeric export timing reports without user content', () => {
		const total = emptySegmentTimingStats();
		mergeSegmentTimingStats(total, {
			decodeAndComposeMs: 120,
			encodeSubmitMs: 15,
			encodeWaitMs: 30,
			flushMs: 50,
			encoderOpens: 1,
			encoderFlushes: 1,
			gpuFrames: 600,
			memoryFrames: 0,
			passthroughFrames: 0,
			hwEncodedFrames: 600,
			swEncodedFrames: 0,
			copiedFrames: 0,
			staticFrames: 90,
			partialFrames: 0,
			repeatedFrames: 0
		});
		mergeSegmentTimingStats(total, {
			decodeAndComposeMs: 100,
			encodeSubmitMs: 10,
			encodeWaitMs: 20,
			flushMs: 45,
			encoderOpens: 1,
			encoderFlushes: 1,
			gpuFrames: 600,
			memoryFrames: 0,
			passthroughFrames: 0,
			hwEncodedFrames: 600,
			swEncodedFrames: 0,
			copiedFrames: 0,
			staticFrames: 0,
			partialFrames: 60,
			repeatedFrames: 30
		});
		const report = finalizeExportTimingReport({
			mode: 'hardware',
			composition: 'gpu',
			width: 1920,
			height: 1080,
			fps: 30,
			totalFrames: 1200,
			segments: 2,
			hwWorkers: 2,
			swWorkers: 0,
			copyWorkers: 0,
			probeMs: 110,
			totalMs: 4000,
			finalizeMs: 80,
			stats: total,
			probe: null
		});
		recordExportTimingReport(report);
		expect(lastExportTimingReport()).toEqual(report);
		expect(report.effectiveFps).toBe(300);
		expect(report.encoderOpens).toBe(2);
		expect(report.encoderFlushes).toBe(2);
		expect(report.hwEncodedFrames).toBe(1200);
		expect(report.staticFrames).toBe(90);
		expect(report.partialFrames).toBe(60);
		expect(report.repeatedFrames).toBe(30);
	});

	it('treats single-session and concurrent probe timeouts as transient without persisting to storage, then retries after cooldown', async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-06-01T00:00:00Z'));
		const store = new Map<string, string>();
		const fakeStorage: Storage = {
			get length() {
				return store.size;
			},
			clear: () => store.clear(),
			getItem: (key: string) => store.get(key) ?? null,
			key: (index: number) => [...store.keys()][index] ?? null,
			removeItem: (key: string) => {
				store.delete(key);
			},
			setItem: (key: string, value: string) => {
				store.set(key, value);
			}
		};
		vi.stubGlobal('localStorage', fakeStorage);

		// Stub a VideoEncoder whose hardware probe stalls past PROBE_TIMEOUT_MS.
		let hwOpens = 0;
		let stallMode: 'single' | 'concurrent' | 'none' = 'single';
		const validAvcC = makeValidAvcC();
		class FakeVideoFrame {
			readonly timestamp: number;
			readonly duration: number | null;
			constructor(_data: unknown, init: { timestamp: number; duration?: number }) {
				this.timestamp = init.timestamp;
				this.duration = init.duration ?? null;
			}
			close(): void {}
		}
		class FakeVideoEncoder extends EventTarget {
			state: 'unconfigured' | 'configured' | 'closed' = 'unconfigured';
			encodeQueueSize = 0;
			private readonly outputCb: (
				chunk: unknown,
				meta?: { decoderConfig?: VideoDecoderConfig }
			) => void;
			private config: VideoEncoderConfig | null = null;
			private openOrdinal = 0;
			private queued: Array<{ timestamp: number; key: boolean }> = [];
			constructor(init: {
				output: (chunk: unknown, meta?: { decoderConfig?: VideoDecoderConfig }) => void;
				error: (err: Error) => void;
			}) {
				super();
				this.outputCb = init.output;
			}
			static async isConfigSupported(config: VideoEncoderConfig) {
				return { supported: true, config };
			}
			configure(config: VideoEncoderConfig): void {
				this.config = config;
				this.state = 'configured';
				if (config.hardwareAcceleration === 'prefer-hardware') {
					hwOpens++;
					this.openOrdinal = hwOpens;
				}
			}
			encode(frame: { timestamp: number }, opts?: { keyFrame?: boolean }): void {
				this.queued.push({ timestamp: frame.timestamp, key: Boolean(opts?.keyFrame) });
			}
			flush(): Promise<void> {
				const isHw = this.config?.hardwareAcceleration === 'prefer-hardware';
				if (
					isHw &&
					(stallMode === 'single' || (stallMode === 'concurrent' && this.openOrdinal > 1))
				) {
					// Never resolves: simulates a busy driver stalling past the probe timeout.
					return new Promise(() => {});
				}
				return new Promise<void>((resolve) => {
					setTimeout(() => {
						if (this.state === 'closed') {
							resolve();
							return;
						}
						for (let i = 0; i < this.queued.length; i++) {
							const item = this.queued[i]!;
							this.outputCb(
								{
									type: item.key ? 'key' : 'delta',
									timestamp: item.timestamp,
									byteLength: 16,
									copyTo: (dst: Uint8Array) => dst.fill(1)
								},
								i === 0
									? {
											decoderConfig: {
												codec: this.config?.codec ?? 'avc1.640028',
												description: validAvcC
											}
										}
									: undefined
							);
						}
						this.queued = [];
						resolve();
					}, 2);
				});
			}
			close(): void {
				this.state = 'closed';
			}
		}
		vi.stubGlobal('VideoFrame', FakeVideoFrame);
		vi.stubGlobal('VideoEncoder', FakeVideoEncoder);

		const input = {
			codec: 'avc' as const,
			width: 640,
			height: 360,
			bitrate: 4_000_000,
			fps: 30,
			cores: 12,
			memoryGb: 8
		};

		// 1. Single-session timeout returns 'probe-timeout', stores nothing, and honors cooldown.
		const timedOutPromise = probeHardwareCapabilities(input, {
			timeoutMs: 1500,
			cooldownMs: 30_000
		});
		await vi.advanceTimersByTimeAsync(2000);
		const timedOut = await timedOutPromise;
		expect(timedOut.hwSupported).toBe(false);
		expect(timedOut.fallbackReason).toBe('probe-timeout');
		expect(timedOut.transient).toBe(true);
		expect(store.size).toBe(0);

		const opensAfterTimeout = hwOpens;
		// Immediate retry stays inside cooldown (no tight loop).
		const cooled = await probeHardwareCapabilities(input, { timeoutMs: 1500, cooldownMs: 30_000 });
		expect(cooled.fallbackReason).toBe('probe-timeout');
		expect(hwOpens).toBe(opensAfterTimeout);

		// 2. Concurrent-batch timeout after cooldown keeps one working HW session without persisting.
		await vi.advanceTimersByTimeAsync(31_000);
		hwOpens = 0;
		stallMode = 'concurrent';
		const concPromise = probeHardwareCapabilities(input, { timeoutMs: 1500, cooldownMs: 30_000 });
		await vi.advanceTimersByTimeAsync(2000);
		const conc = await concPromise;
		expect(conc.hwSupported).toBe(true);
		expect(conc.hwSessions).toBe(1);
		expect(conc.transient).toBe(true);
		expect(store.size).toBe(0);

		// 3. Once the laptop is no longer busy and cooldown elapses, probe runs again and stores HW.
		await vi.advanceTimersByTimeAsync(31_000);
		stallMode = 'none';
		const okPromise = probeHardwareCapabilities(input, { timeoutMs: 1500, cooldownMs: 30_000 });
		await vi.advanceTimersByTimeAsync(500);
		const ok = await okPromise;
		expect(ok.hwSupported).toBe(true);
		expect(ok.hwSessions).toBeGreaterThanOrEqual(2);
		expect(ok.transient).toBeUndefined();
		expect(store.size).toBe(1);

		// 4. A subsequent transient timeout from a background worker never replaces a stored good result.
		const savedGoodRaw = [...store.values()][0]!;
		const fakeBgWorker = (): ProbeWorkerPort => {
			const target = new EventTarget();
			return Object.assign(target, {
				postMessage: (msg: HardwareProbeWorkerRequest) => {
					queueMicrotask(() => {
						target.dispatchEvent(
							new MessageEvent('message', {
								data: {
									type: 'hardware-probe-result',
									requestId: msg.requestId,
									capabilities: {
										...timedOut,
										fallbackReason: 'probe-timeout',
										transient: true
									}
								}
							})
						);
					});
				},
				terminate: () => {}
			});
		};
		const bgRes = await probeHardwareCapabilitiesInBackground(input, {
			createWorker: fakeBgWorker
		});
		expect(bgRes?.hwSupported).toBe(true);
		expect([...store.values()][0]).toBe(savedGoodRaw);
	});

	it('stores real full-probe encoder failures for 6 hours while unsupported keeps 24 hours', async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-06-01T00:00:00Z'));
		const store = new Map<string, string>();
		const fakeStorage: Storage = {
			get length() {
				return store.size;
			},
			clear: () => store.clear(),
			getItem: (key: string) => store.get(key) ?? null,
			key: (index: number) => [...store.keys()][index] ?? null,
			removeItem: (key: string) => {
				store.delete(key);
			},
			setItem: (key: string, value: string) => {
				store.set(key, value);
			}
		};
		vi.stubGlobal('localStorage', fakeStorage);

		// Real encoder failure from full probe stores for 6 h (RUNTIME_FALLBACK_TTL_MS), not 24 h.
		const broken = new HardwareCodecStandin(
			SIMULATED_HARDWARE_MACHINES['broken-hw'],
			0.02,
			makeValidAvcC()
		);
		restoreStandin = broken.install();
		const input = {
			codec: 'avc' as const,
			width: 640,
			height: 360,
			bitrate: 4_000_000,
			fps: 30,
			cores: 12,
			memoryGb: 8
		};
		const failPromise = probeHardwareCapabilities(input);
		await vi.advanceTimersByTimeAsync(500);
		const failed = await failPromise;
		expect(failed.hwSupported).toBe(false);
		expect(failed.fallbackReason).toBe('probe-failed');
		expect(store.size).toBe(1);
		// SAFETY: record was serialized by writeStoredProbe inside this test.
		const failRecord = JSON.parse([...store.values()][0]!) as {
			savedAt: number;
			expiresAt: number;
		};
		expect(failRecord.expiresAt - failRecord.savedAt).toBe(6 * 60 * 60 * 1000);

		// Unsupported hardware keeps 24 h TTL.
		restoreStandin();
		restoreStandin = null;
		clearHardwareExportProbeCache();
		resetDirectVideoEncoderCachesForTests();

		class SwOnlyVideoEncoder {
			static async isConfigSupported(config: VideoEncoderConfig) {
				return { supported: config.hardwareAcceleration !== 'prefer-hardware', config };
			}
		}
		vi.stubGlobal('VideoEncoder', SwOnlyVideoEncoder);
		vi.stubGlobal('VideoFrame', class {});
		const unsup = await probeHardwareCapabilities(input);
		expect(unsup.hwSupported).toBe(false);
		expect(unsup.fallbackReason).toBe('unsupported');
		expect(store.size).toBe(1);
		// SAFETY: record was serialized by writeStoredProbe inside this test.
		const unsupRecord = JSON.parse([...store.values()][0]!) as {
			savedAt: number;
			expiresAt: number;
		};
		expect(unsupRecord.expiresAt - unsupRecord.savedAt).toBe(24 * 60 * 60 * 1000);
	});
});

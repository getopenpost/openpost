/**
 * Empirical hardware-encoder probe and execution planner for video export.
 *
 * Replaces blind `isConfigSupported('prefer-hardware')` booleans and hardcoded
 * worker caps with a short measurement cached per browser version and export
 * settings (with bounded expiry so driver or browser updates re-probe cleanly):
 * - Verifies that the hardware encoder actually encodes frames without failing.
 * - Measures single-session speed, flush overhead, concurrent session capacity,
 *   and scale-aware GPU canvas draw speed.
 * - Falls back automatically to software when hardware fails or is slower than
 *   software.
 * - Enables hybrid hardware + software encoding for H.264 when spare CPU cores
 *   add meaningful throughput and StreamJoiner accepts both parameter sets.
 */
import type { VideoCodec } from 'mediabunny';
import type { Project, TimelineItem } from '../project/types';
import { StreamJoiner } from '../export/avc/stream-joiner';
import { planarByteLength, VIDEO_COLOR_SPACE } from './planar-picture';
import { planarEffects } from './planar-effects';
import { planarPlacement } from './planar-placement';
import {
	buildDirectVideoCodecString,
	buildDirectVideoEncoderConfigFallbacks,
	resolveSupportedDirectEncoderConfig
} from './direct-video-encoder';
import type {
	ExportAccelerationMode,
	ExportCompositionMode,
	HardwareProbeSummary
} from './export-timing-report';
import { segmentWorkerCount, segmentWorkerLimits } from './render-segments';

const HD_PIXELS = 1920 * 1080;
const PROBE_TIMEOUT_MS = 1500;
const SINGLE_PROBE_FRAMES = 6;
const CONCURRENT_PROBE_FRAMES = 5;
const SOFTWARE_PROBE_FRAMES = 3;
const MAX_PROBE_SESSIONS = 6;
const MAX_HARDWARE_COPY_WORKERS = 2;
const SLOW_GPU_CANVAS_MS = 8;
const MIN_HYBRID_FRAMES = 900;
const MIN_HYBRID_SW_FPS = 45;
const MIN_HYBRID_SW_TO_HW_RATIO = 0.28;
const MIN_HYBRID_GAIN_RATIO = 0.2;

const PROBE_STORAGE_VERSION = 1;
const PROBE_STORAGE_PREFIX = 'openpost:hw-export-probe:v1:';
const PROBE_STORAGE_TTL_MS = 24 * 60 * 60 * 1000;
const RUNTIME_FALLBACK_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_STORED_PROBE_ENTRIES = 16;

export interface EncoderConfigInput {
	codec: VideoCodec;
	width: number;
	height: number;
	bitrate: number;
	fps: number;
	hardwareAcceleration: HardwareAcceleration;
}

export interface HardwareCapabilities {
	hwSupported: boolean;
	hwSingleFps: number;
	hwAggregateFps: number;
	hwSessions: number;
	hwOpenMs: number;
	hwFlushMs: number;
	hwGpuCanvasMs: number;
	hwConfig: VideoEncoderConfig | null;
	hwDescription: Uint8Array | null;
	swSingleFps: number;
	swConfig: VideoEncoderConfig | null;
	swDescription: Uint8Array | null;
	canHybridJoin: boolean;
	fallbackReason: string | null;
	probeMs: number;
}

export interface ExportWorkloadProfile {
	codec: VideoCodec;
	width: number;
	height: number;
	fps: number;
	bitrate?: number;
	totalFrames: number;
	cores: number;
	memoryGb: number | undefined;
	sourcePixels: number;
	/** Optional measured GPU canvas draw time (ms/frame) for this export's actual source->output scale. */
	gpuDrawMs?: number;
	hasSplices: boolean;
	hasPlanarEffects: boolean;
	hasCanvasOnlyEffects: boolean;
}

export interface ExportExecutionPlan {
	mode: ExportAccelerationMode;
	composition: ExportCompositionMode;
	hwWorkers: number;
	swWorkers: number;
	totalWorkers: number;
	encodingWorkers: number;
	hwMaxInFlight: number;
	swMaxInFlight: number;
	hwConfig: VideoEncoderConfig | null;
	swConfig: VideoEncoderConfig | null;
	/** Equivalent frames of flush/open overhead for hardware-aware segment planning. */
	segmentFlushCostFrames: number;
	/** True when HW and SW encoders both produce H.264 packets joined by StreamJoiner. */
	joinHybridEncoders: boolean;
	hwDescription: Uint8Array | null;
	swDescription: Uint8Array | null;
}

interface StoredProbeRecord {
	version: number;
	ua: string;
	savedAt: number;
	expiresAt: number;
	capabilities: Omit<HardwareCapabilities, 'hwDescription' | 'swDescription' | 'probeMs'> & {
		hwDescriptionHex: string | null;
		swDescriptionHex: string | null;
	};
}

/**
 * Build ordered WebCodecs VideoEncoderConfig candidates that preserve preset quality
 * (`bitrateMode: 'variable'`, `latencyMode: 'quality'`, accurate framerate, and MP4-ready
 * AVC/HEVC framing) by delegating directly to `direct-video-encoder.ts`.
 */
export function buildExportEncoderConfigs(input: EncoderConfigInput): VideoEncoderConfig[] {
	return buildDirectVideoEncoderConfigFallbacks(input);
}

export function resolveSupportedEncoderConfig(
	input: EncoderConfigInput
): Promise<VideoEncoderConfig | null> {
	return resolveSupportedDirectEncoderConfig(input);
}

function browserVersionFingerprint(): string {
	return globalThis.navigator?.userAgent || 'unknown';
}

function probeCacheKey(input: {
	codec: VideoCodec;
	width: number;
	height: number;
	fps: number;
	bitrate?: number;
}): string {
	const codecTag =
		(input.bitrate
			? buildDirectVideoCodecString(input.codec, input.width, input.height, input.bitrate)
			: null) ?? input.codec;
	return [
		browserVersionFingerprint(),
		input.codec,
		codecTag,
		`${input.width}x${input.height}`,
		Math.round(input.fps)
	].join('|');
}

function probeSettingsPrefix(
	codec: VideoCodec,
	width: number,
	height: number,
	fps: number
): string {
	return `${browserVersionFingerprint()}|${codec}|`;
}

function probeSettingsSuffix(width: number, height: number, fps: number): string {
	return `|${width}x${height}|${Math.round(fps)}`;
}

function bytesToHex(bytes: Uint8Array | null): string | null {
	if (!bytes || bytes.byteLength === 0) return null;
	let out = '';
	for (let i = 0; i < bytes.length; i++) {
		out += bytes[i]!.toString(16).padStart(2, '0');
	}
	return out;
}

function hexToBytes(hex: string | null): Uint8Array | null {
	if (!hex || hex.length % 2 !== 0) return null;
	const out = new Uint8Array(hex.length / 2);
	for (let i = 0; i < out.length; i++) {
		const byte = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
		if (Number.isNaN(byte)) return null;
		out[i] = byte;
	}
	return out;
}

function getProbeStorage(): Storage | null {
	try {
		return globalThis.localStorage ?? null;
	} catch {
		return null;
	}
}

function readStoredProbe(key: string): HardwareCapabilities | null {
	const storage = getProbeStorage();
	if (!storage) return null;
	try {
		const raw = storage.getItem(`${PROBE_STORAGE_PREFIX}${key}`);
		if (!raw) return null;
		// SAFETY: JSON from localStorage is validated field-by-field before use below.
		const parsed = JSON.parse(raw) as Partial<StoredProbeRecord>;
		if (
			parsed.version !== PROBE_STORAGE_VERSION ||
			parsed.ua !== browserVersionFingerprint() ||
			!Number.isFinite(parsed.expiresAt) ||
			(parsed.expiresAt ?? 0) <= Date.now() ||
			!parsed.capabilities
		) {
			storage.removeItem(`${PROBE_STORAGE_PREFIX}${key}`);
			return null;
		}
		const { hwDescriptionHex, swDescriptionHex, ...rest } = parsed.capabilities;
		return {
			...rest,
			hwDescription: hexToBytes(hwDescriptionHex ?? null),
			swDescription: hexToBytes(swDescriptionHex ?? null),
			probeMs: 0
		};
	} catch {
		return null;
	}
}

function writeStoredProbe(
	key: string,
	capabilities: HardwareCapabilities,
	ttlMs = PROBE_STORAGE_TTL_MS
): void {
	const storage = getProbeStorage();
	if (!storage) return;
	try {
		const now = Date.now();
		// Evict expired or oldest entries when bounded capacity is reached.
		const keys: Array<{ key: string; savedAt: number }> = [];
		for (let i = 0; i < storage.length; i++) {
			const k = storage.key(i);
			if (!k || !k.startsWith(PROBE_STORAGE_PREFIX)) continue;
			try {
				// SAFETY: JSON from localStorage is checked for a finite expiry timestamp below.
				const rec = JSON.parse(storage.getItem(k) ?? '') as Partial<StoredProbeRecord>;
				if (!Number.isFinite(rec.expiresAt) || (rec.expiresAt ?? 0) <= now) {
					storage.removeItem(k);
				} else {
					keys.push({ key: k, savedAt: rec.savedAt ?? 0 });
				}
			} catch {
				storage.removeItem(k);
			}
		}
		const fullKey = `${PROBE_STORAGE_PREFIX}${key}`;
		if (keys.length >= MAX_STORED_PROBE_ENTRIES && !keys.some((entry) => entry.key === fullKey)) {
			keys.sort((a, b) => a.savedAt - b.savedAt);
			for (const stale of keys.slice(0, keys.length - MAX_STORED_PROBE_ENTRIES + 1)) {
				storage.removeItem(stale.key);
			}
		}
		const { hwDescription, swDescription, probeMs: _ignored, ...rest } = capabilities;
		const record: StoredProbeRecord = {
			version: PROBE_STORAGE_VERSION,
			ua: browserVersionFingerprint(),
			savedAt: now,
			expiresAt: now + ttlMs,
			capabilities: {
				...rest,
				hwDescriptionHex: bytesToHex(hwDescription),
				swDescriptionHex: bytesToHex(swDescription)
			}
		};
		storage.setItem(fullKey, JSON.stringify(record));
	} catch {
		// Ignore quota or private-mode storage errors.
	}
}

function copyDescription(config: VideoDecoderConfig | undefined): Uint8Array | null {
	const description = config?.description;
	if (!description) return null;
	return ArrayBuffer.isView(description)
		? new Uint8Array(description.buffer, description.byteOffset, description.byteLength).slice()
		: new Uint8Array(description).slice();
}

interface SessionProbeResult {
	ok: boolean;
	frames: number;
	totalMs: number;
	openMs: number;
	steadyFps: number;
	flushMs: number;
	description: Uint8Array | null;
}

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	return Promise.race([
		promise.finally(() => {
			if (timer !== undefined) clearTimeout(timer);
		}),
		new Promise<T>((resolve) => {
			timer = setTimeout(() => resolve(fallback), ms);
		})
	]);
}

async function runEncoderSessionProbe(
	config: VideoEncoderConfig,
	frameCount: number,
	fps: number,
	frames: readonly Uint8Array<ArrayBuffer>[],
	useTotalSpan = false
): Promise<SessionProbeResult> {
	const fail: SessionProbeResult = {
		ok: false,
		frames: 0,
		totalMs: 0,
		openMs: 0,
		steadyFps: 0,
		flushMs: 0,
		description: null
	};
	const frameDurationUs = Math.max(1, Math.round(1_000_000 / Math.max(1, fps)));
	let chunks = 0;
	let firstOutMs = 0;
	let lastOutMs = 0;
	let description: Uint8Array | null = null;
	let failed = false;
	let encoder: VideoEncoder | null = null;
	const firstChunkReady = Promise.withResolvers<boolean>();
	const t0 = performance.now();

	try {
		encoder = new VideoEncoder({
			output: (_chunk, meta) => {
				const now = performance.now();
				if (chunks === 0) {
					firstOutMs = now;
					firstChunkReady.resolve(true);
				}
				lastOutMs = now;
				chunks++;
				if (!description) description = copyDescription(meta?.decoderConfig);
			},
			error: () => {
				failed = true;
				firstChunkReady.resolve(false);
			}
		});
		encoder.configure(config);
		const submit = (index: number): boolean => {
			if (failed || !encoder || encoder.state !== 'configured') return false;
			const planes = frames[index % frames.length]!;
			const vf = new VideoFrame(planes, {
				format: 'I420',
				codedWidth: config.width,
				codedHeight: config.height,
				timestamp: index * frameDurationUs,
				duration: frameDurationUs,
				colorSpace: VIDEO_COLOR_SPACE
			});
			try {
				encoder.encode(vf, { keyFrame: index === 0 });
			} finally {
				vf.close();
			}
			return true;
		};

		if (useTotalSpan) {
			for (let i = 0; i < frameCount; i++) {
				if (!submit(i)) return fail;
			}
			await encoder.flush();
			if (failed || chunks < frameCount) return fail;
			const tEnd = performance.now();
			const totalMs = Math.max(0.5, tEnd - t0);
			const openMs = Math.max(0, firstOutMs - t0);
			const flushMs = Math.max(0, tEnd - lastOutMs);
			const steadyFps = (chunks / Math.max(0.5, lastOutMs - t0)) * 1000;
			return { ok: true, frames: chunks, totalMs, openMs, steadyFps, flushMs, description };
		}

		// Wait for the first encoded chunk (flushing if needed on lookahead encoders) so
		// session open / shader init latency does not distort steady-state throughput.
		if (!submit(0)) return fail;
		const firstReady = await withTimeout(firstChunkReady.promise, 150, null);
		if (firstReady === false || failed || encoder.state !== 'configured') return fail;
		if (firstReady === null) {
			await encoder.flush();
			if (failed || chunks < 1) return fail;
		}
		const openMs = Math.max(0, firstOutMs - t0);

		const steadyCount = Math.max(0, frameCount - 1);
		const tSteadyStart = performance.now();
		for (let i = 1; i < frameCount; i++) {
			if (!submit(i)) return fail;
		}
		await encoder.flush();
		if (failed || chunks < frameCount) return fail;
		const tEnd = performance.now();
		const totalMs = Math.max(0.5, tEnd - t0);
		const flushMs = Math.max(0, tEnd - lastOutMs);
		const steadyMs = Math.max(0.5, lastOutMs - tSteadyStart);
		const steadyFps =
			steadyCount > 0 ? (steadyCount / steadyMs) * 1000 : (frameCount / totalMs) * 1000;
		return {
			ok: true,
			frames: chunks,
			totalMs,
			openMs,
			steadyFps,
			flushMs,
			description
		};
	} catch {
		return fail;
	} finally {
		try {
			if (encoder && encoder.state !== 'closed') encoder.close();
		} catch {
			// Ignore close errors on failed probe sessions.
		}
	}
}

async function runConcurrentSessionProbe(
	config: VideoEncoderConfig,
	sessionCount: number,
	framesPerSession: number,
	fps: number,
	frames: readonly Uint8Array<ArrayBuffer>[]
): Promise<{ succeeded: number; aggregateFps: number; wallMs: number }> {
	const t0 = performance.now();
	const results = await Promise.all(
		Array.from({ length: sessionCount }, () =>
			withTimeout(runEncoderSessionProbe(config, framesPerSession, fps, frames), PROBE_TIMEOUT_MS, {
				ok: false,
				frames: 0,
				totalMs: 0,
				openMs: 0,
				steadyFps: 0,
				flushMs: 0,
				description: null
			})
		)
	);
	const wallMs = Math.max(1, performance.now() - t0);
	const ok = results.filter((result) => result.ok);
	if (ok.length === 0) return { succeeded: 0, aggregateFps: 0, wallMs };
	const aggregateFps = ok.reduce((sum, result) => sum + result.steadyFps, 0);
	return {
		succeeded: ok.length,
		aggregateFps,
		wallMs
	};
}

const gpuDrawMsCache = new Map<string, number>();

export function clearGpuDrawProbeCache(): void {
	gpuDrawMsCache.clear();
}

/**
 * Measure cached GPU Canvas2D scaled draw + VideoFrame snapshot time (ms/frame)
 * for a source->target resolution pair with high-quality resampling enabled.
 */
export function measureGpuDrawMs(
	sourceWidth: number,
	sourceHeight: number,
	targetWidth: number,
	targetHeight: number
): number {
	if (typeof OffscreenCanvas === 'undefined' || typeof VideoFrame === 'undefined') return 0;
	const srcW = Math.max(16, Math.round(sourceWidth));
	const srcH = Math.max(16, Math.round(sourceHeight));
	const dstW = Math.max(16, Math.round(targetWidth));
	const dstH = Math.max(16, Math.round(targetHeight));
	const key = `${srcW}x${srcH}->${dstW}x${dstH}`;
	const cached = gpuDrawMsCache.get(key);
	if (cached !== undefined) return cached;
	try {
		const src = new OffscreenCanvas(srcW, srcH);
		const sctx = src.getContext('2d', { alpha: false });
		const dst = new OffscreenCanvas(dstW, dstH);
		const dctx = dst.getContext('2d', { alpha: false });
		if (!sctx || !dctx) return 0;
		sctx.fillStyle = '#305070';
		sctx.fillRect(0, 0, srcW, srcH);
		dctx.imageSmoothingEnabled = true;
		dctx.imageSmoothingQuality = 'high';
		// Slight zoom ensures the driver exercises real resampling rather than a trivial blit.
		const dx = -dstW * 0.025;
		const dy = -dstH * 0.025;
		const dw = dstW * 1.05;
		const dh = dstH * 1.05;
		dctx.drawImage(src, 0, 0, srcW, srcH, dx, dy, dw, dh);
		new VideoFrame(dst, { timestamp: 0 }).close();
		const t0 = performance.now();
		for (let i = 0; i < 3; i++) {
			dctx.drawImage(src, 0, 0, srcW, srcH, dx, dy, dw, dh);
			new VideoFrame(dst, { timestamp: (i + 1) * 33333 }).close();
		}
		const ms = (performance.now() - t0) / 3;
		src.width = 0;
		src.height = 0;
		dst.width = 0;
		dst.height = 0;
		gpuDrawMsCache.set(key, ms);
		return ms;
	} catch {
		return 0;
	}
}

function canJoinStreams(first: Uint8Array | null, second: Uint8Array | null): boolean {
	if (!first || !second) return false;
	try {
		return new StreamJoiner([first, second]).inputs.length === 2;
	} catch {
		return false;
	}
}

/**
 * Build a small sequence of distinct textured I420 frames with motion so software
 * encoders cannot collapse probe frames into trivial SKIP macroblocks.
 */
function makeProbeFrames(width: number, height: number, count = 2): Uint8Array<ArrayBuffer>[] {
	const totalBytes = planarByteLength(width, height);
	const lumaSize = width * height;
	const tileW = Math.min(width, 128);
	const tileH = Math.min(height, 64);
	const tile = new Uint8Array(tileW * tileH);
	let state = 0x12345678;
	for (let i = 0; i < tile.length; i++) {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
		tile[i] = 32 + ((state >>> 24) & 0xbf);
	}
	const frames: Uint8Array<ArrayBuffer>[] = [];
	const wideRows = new Uint8Array(tileH * width);
	for (let ty = 0; ty < tileH; ty++) {
		const srcRow = ty * tileW;
		const dstRow = ty * width;
		for (let x = 0; x < width; x += tileW) {
			const chunk = Math.min(tileW, width - x);
			wideRows.set(tile.subarray(srcRow, srcRow + chunk), dstRow + x);
		}
	}
	for (let f = 0; f < count; f++) {
		const planes = new Uint8Array(totalBytes);
		const shiftX = (f * 29) % tileW;
		const shiftY = (f * 17) % tileH;
		for (let y = 0; y < height; y++) {
			const srcOff = ((y + shiftY) % tileH) * width;
			const dstRow = y * width;
			if (shiftX === 0) {
				planes.set(wideRows.subarray(srcOff, srcOff + width), dstRow);
			} else {
				const tail = width - shiftX;
				planes.set(wideRows.subarray(srcOff + shiftX, srcOff + width), dstRow);
				planes.set(wideRows.subarray(srcOff, srcOff + shiftX), dstRow + tail);
			}
		}
		planes.fill(116 + ((f * 11) % 24), lumaSize);
		frames.push(planes);
	}
	return frames;
}

function softwareOnlyCapabilities(
	swConfig: VideoEncoderConfig | null,
	fallbackReason: string,
	probeMs: number
): HardwareCapabilities {
	return {
		hwSupported: false,
		hwSingleFps: 0,
		hwAggregateFps: 0,
		hwSessions: 0,
		hwOpenMs: 0,
		hwFlushMs: 0,
		hwGpuCanvasMs: 0,
		hwConfig: null,
		hwDescription: null,
		swSingleFps: 0,
		swConfig,
		swDescription: null,
		canHybridJoin: false,
		fallbackReason,
		probeMs
	};
}

const probeCache = new Map<string, Promise<HardwareCapabilities>>();

export function clearHardwareExportProbeCache(): void {
	probeCache.clear();
	gpuDrawMsCache.clear();
	const storage = getProbeStorage();
	if (!storage) return;
	try {
		const toRemove: string[] = [];
		for (let i = 0; i < storage.length; i++) {
			const k = storage.key(i);
			if (k && k.startsWith(PROBE_STORAGE_PREFIX)) toRemove.push(k);
		}
		for (const k of toRemove) storage.removeItem(k);
	} catch {
		// Ignore storage cleanup errors.
	}
}

/**
 * Mark a browser-version + settings bucket as software-only after a runtime hardware
 * encoder failure so retries and subsequent exports on this failing driver stay in
 * software without permanently disabling hardware after driver or browser updates.
 */
export function markHardwareEncoderFailed(
	codec: VideoCodec,
	width: number,
	height: number,
	fps: number,
	swConfig: VideoEncoderConfig | null = null,
	bitrate?: number
): void {
	const fallback = softwareOnlyCapabilities(swConfig, 'runtime-fallback', 0);
	const key = probeCacheKey({ codec, width, height, fps, bitrate });
	probeCache.set(key, Promise.resolve(fallback));
	writeStoredProbe(key, fallback, RUNTIME_FALLBACK_TTL_MS);
	// When bitrate is omitted, also mark the wildcard/base bucket so any bitrate in this
	// codec/size/fps tier immediately respects the runtime failure.
	if (bitrate === undefined) {
		const prefix = probeSettingsPrefix(codec, width, height, fps);
		const suffix = probeSettingsSuffix(width, height, fps);
		for (const existingKey of probeCache.keys()) {
			if (existingKey.startsWith(prefix) && existingKey.endsWith(suffix)) {
				probeCache.set(existingKey, Promise.resolve(fallback));
				writeStoredProbe(existingKey, fallback, RUNTIME_FALLBACK_TTL_MS);
			}
		}
	}
}

/**
 * Probe hardware encoder capabilities once per browser version and export settings
 * tuple, caching in memory and in bounded expiring storage for subsequent exports.
 */
export function probeHardwareCapabilities(input: {
	codec: VideoCodec;
	width: number;
	height: number;
	bitrate: number;
	fps: number;
	cores: number;
	memoryGb: number | undefined;
}): Promise<HardwareCapabilities> {
	const key = probeCacheKey(input);
	const wildcardKey = probeCacheKey({
		codec: input.codec,
		width: input.width,
		height: input.height,
		fps: input.fps
	});
	const failedWildcard = probeCache.get(wildcardKey);
	if (failedWildcard && wildcardKey !== key) return failedWildcard;
	let cached = probeCache.get(key);
	if (!cached) {
		const storedWildcard = wildcardKey !== key ? readStoredProbe(wildcardKey) : null;
		if (storedWildcard && !storedWildcard.hwSupported) {
			cached = Promise.resolve(storedWildcard);
			probeCache.set(key, cached);
			return cached;
		}
		const stored = readStoredProbe(key);
		if (stored) {
			cached = Promise.resolve(stored);
			probeCache.set(key, cached);
			return cached;
		}
		cached = runHardwareProbe(input)
			.then((caps) => {
				writeStoredProbe(key, caps, PROBE_STORAGE_TTL_MS);
				return caps;
			})
			.catch(() => softwareOnlyCapabilities(null, 'probe-error', 0));
		probeCache.set(key, cached);
	}
	return cached;
}

async function runHardwareProbe(input: {
	codec: VideoCodec;
	width: number;
	height: number;
	bitrate: number;
	fps: number;
	cores: number;
	memoryGb: number | undefined;
}): Promise<HardwareCapabilities> {
	const tStart = performance.now();
	const { codec, width, height, bitrate, fps, cores, memoryGb } = input;
	if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') {
		return softwareOnlyCapabilities(null, 'unsupported', performance.now() - tStart);
	}

	const hwConfig = await resolveSupportedEncoderConfig({
		codec,
		width,
		height,
		bitrate,
		fps,
		hardwareAcceleration: 'prefer-hardware'
	});
	if (!hwConfig) {
		const swConfig = await resolveSupportedEncoderConfig({
			codec,
			width,
			height,
			bitrate,
			fps,
			hardwareAcceleration: 'prefer-software'
		});
		return softwareOnlyCapabilities(swConfig, 'unsupported', performance.now() - tStart);
	}

	const probeFrames = makeProbeFrames(width, height);
	const single = await withTimeout(
		runEncoderSessionProbe(hwConfig, SINGLE_PROBE_FRAMES, fps, probeFrames),
		PROBE_TIMEOUT_MS,
		{
			ok: false,
			frames: 0,
			totalMs: 0,
			openMs: 0,
			steadyFps: 0,
			flushMs: 0,
			description: null
		}
	);
	if (!single.ok) {
		const swConfig = await resolveSupportedEncoderConfig({
			codec,
			width,
			height,
			bitrate,
			fps,
			hardwareAcceleration: 'prefer-software'
		});
		return softwareOnlyCapabilities(swConfig, 'probe-failed', performance.now() - tStart);
	}

	// GPU canvas resampling speed is probed lazily for the export's actual source->output scale
	// only when composition is not already decided by splices or planar effects.
	const gpuCanvasMs = 0;

	// Probe concurrent hardware session capacity in one parallel batch.
	const safeCores = Math.max(1, Math.floor(Number.isFinite(cores) ? cores : 1));
	const memCap = Math.max(
		1,
		segmentWorkerCount(Math.max(safeCores, 12), memoryGb, {
			width,
			height,
			hardware: false
		})
	);
	const probeMax = Math.min(
		MAX_PROBE_SESSIONS,
		Math.max(2, memCap),
		Math.max(2, Math.floor(safeCores / 2))
	);

	let hwSessions = 1;
	let hwAggregateFps = single.steadyFps;

	if (probeMax >= 2) {
		const maxBatch = await runConcurrentSessionProbe(
			hwConfig,
			probeMax,
			CONCURRENT_PROBE_FRAMES,
			fps,
			probeFrames
		);
		if (maxBatch.succeeded === 0) {
			const swConfig = await resolveSupportedEncoderConfig({
				codec,
				width,
				height,
				bitrate,
				fps,
				hardwareAcceleration: 'prefer-software'
			});
			return softwareOnlyCapabilities(swConfig, 'probe-failed', performance.now() - tStart);
		}
		if (maxBatch.succeeded < probeMax) {
			hwSessions = maxBatch.succeeded;
			hwAggregateFps = Math.max(single.steadyFps, maxBatch.aggregateFps);
		} else {
			const midCount = Math.min(3, probeMax - 1);
			if (midCount >= 2 && probeMax > 3) {
				const midBatch = await runConcurrentSessionProbe(
					hwConfig,
					midCount,
					CONCURRENT_PROBE_FRAMES,
					fps,
					probeFrames
				);
				if (
					midBatch.succeeded === midCount &&
					midBatch.aggregateFps >= maxBatch.aggregateFps * 0.92
				) {
					hwSessions = midCount;
					hwAggregateFps = Math.max(single.steadyFps, midBatch.aggregateFps);
				} else {
					hwSessions = maxBatch.succeeded;
					hwAggregateFps = Math.max(single.steadyFps, maxBatch.aggregateFps);
				}
			} else {
				hwSessions = maxBatch.succeeded;
				hwAggregateFps = Math.max(single.steadyFps, maxBatch.aggregateFps);
			}
		}
	}

	// Quick software baseline to catch slow hardware drivers and check H.264 hybrid compatibility.
	const swConfig = await resolveSupportedEncoderConfig({
		codec,
		width,
		height,
		bitrate,
		fps,
		hardwareAcceleration: 'prefer-software'
	});
	let swSingleFps = 0;
	let swDescription: Uint8Array | null = null;
	if (swConfig) {
		const swProbe = await withTimeout(
			runEncoderSessionProbe(swConfig, SOFTWARE_PROBE_FRAMES, fps, probeFrames, true),
			PROBE_TIMEOUT_MS,
			{
				ok: false,
				frames: 0,
				totalMs: 0,
				openMs: 0,
				steadyFps: 0,
				flushMs: 0,
				description: null
			}
		);
		if (swProbe.ok) {
			swSingleFps = swProbe.steadyFps;
			swDescription = swProbe.description;
		}
	}

	const swWorkersEstimate = segmentWorkerCount(safeCores, memoryGb, {
		width,
		height,
		hardware: false
	});
	const swAggregateEstimate = swSingleFps * Math.min(4, swWorkersEstimate * 0.5);
	const pixelScale = Math.max(1, (width * height) / HD_PIXELS);
	const minUsefulHwFps = 60 / pixelScale;

	if (
		swSingleFps > 0 &&
		(hwAggregateFps < minUsefulHwFps || hwAggregateFps < swAggregateEstimate * 0.8)
	) {
		return {
			hwSupported: false,
			hwSingleFps: single.steadyFps,
			hwAggregateFps,
			hwSessions,
			hwOpenMs: single.openMs,
			hwFlushMs: single.flushMs,
			hwGpuCanvasMs: gpuCanvasMs,
			hwConfig: null,
			hwDescription: single.description,
			swSingleFps,
			swConfig,
			swDescription,
			canHybridJoin: false,
			fallbackReason: 'slower-than-software',
			probeMs: performance.now() - tStart
		};
	}

	const canHybridJoin =
		codec === 'avc' &&
		swConfig !== null &&
		swSingleFps > 0 &&
		canJoinStreams(single.description, swDescription);

	return {
		hwSupported: true,
		hwSingleFps: single.steadyFps,
		hwAggregateFps,
		hwSessions,
		hwOpenMs: single.openMs,
		hwFlushMs: single.flushMs,
		hwGpuCanvasMs: gpuCanvasMs,
		hwConfig,
		hwDescription: single.description,
		swSingleFps,
		swConfig,
		swDescription,
		canHybridJoin,
		fallbackReason: null,
		probeMs: performance.now() - tStart
	};
}

export interface ProjectEffectSummary {
	hasPlanarEffects: boolean;
	hasCanvasOnlyEffects: boolean;
}

/** Inspect timeline items to classify whether effects fit PlanarCompositor or require WebGL2/Canvas. */
export function inspectProjectEffects(
	project: Project,
	width: number,
	height: number
): ProjectEffectSummary {
	let hasPlanarEffects = false;
	let hasCanvasOnlyEffects = false;
	const items: readonly TimelineItem[] = project.timeline?.items ?? [];
	for (const item of items) {
		if (item.disabled) continue;
		const enabledEffects = item.effects?.filter((effect) => effect.enabled) ?? [];
		if (enabledEffects.length === 0) continue;
		const planar = planarEffects(enabledEffects);
		if (!planar) {
			hasCanvasOnlyEffects = true;
			continue;
		}
		if (item.type === 'adjustment') {
			if (planar.blur) hasCanvasOnlyEffects = true;
			else if (planar.look) hasPlanarEffects = true;
			continue;
		}
		const source = {
			width: item.sourceWidth ?? width,
			height: item.sourceHeight ?? height
		};
		const placed = planarPlacement({ item, source, alpha: 1 }, width, height);
		if (placed && (placed.look || placed.blur || placed.first)) hasPlanarEffects = true;
		else hasCanvasOnlyEffects = true;
	}
	return { hasPlanarEffects, hasCanvasOnlyEffects };
}

/**
 * Pure execution planner: turns cached machine capabilities and current export
 * workload into worker counts, composition mode, queue depth, and hybrid policy.
 */
export function chooseExportExecutionPlan(
	capabilities: HardwareCapabilities,
	workload: ExportWorkloadProfile
): ExportExecutionPlan {
	const {
		cores,
		memoryGb,
		width,
		height,
		fps,
		bitrate,
		totalFrames,
		sourcePixels,
		hasSplices,
		hasPlanarEffects,
		hasCanvasOnlyEffects
	} = workload;

	const evenSize = width % 2 === 0 && height % 2 === 0;
	const stampConfig = (config: VideoEncoderConfig | null): VideoEncoderConfig | null =>
		config
			? {
					...config,
					bitrate: bitrate ?? config.bitrate,
					framerate: fps
				}
			: null;

	if (!capabilities.hwSupported || !capabilities.hwConfig) {
		const limits = segmentWorkerLimits(cores, memoryGb, hasSplices, {
			width,
			height,
			hardware: false,
			sourcePixels
		});
		return {
			mode: 'software',
			composition: evenSize ? 'memory' : 'gpu',
			hwWorkers: 0,
			swWorkers: limits.encoding,
			totalWorkers: limits.total,
			encodingWorkers: limits.encoding,
			hwMaxInFlight: 4,
			swMaxInFlight: 4,
			hwConfig: null,
			swConfig: stampConfig(capabilities.swConfig),
			segmentFlushCostFrames: 0,
			joinHybridEncoders: false,
			hwDescription: null,
			swDescription: capabilities.swDescription
		};
	}

	const memLimits = segmentWorkerLimits(cores, memoryGb, hasSplices, {
		width,
		height,
		hardware: false,
		sourcePixels
	});
	const safeCores = Math.max(1, Math.floor(Number.isFinite(cores) ? cores : 1));
	const hwWorkers = Math.max(1, Math.min(capabilities.hwSessions, memLimits.encoding));
	const pixelScale = Math.max(1, (width * height) / HD_PIXELS);
	const hwMaxInFlight = pixelScale > 2 ? 4 : Math.min(8, Math.max(6, hwWorkers + 3));

	// Convert measured flush + amortized open cost into frame equivalents for segment planning.
	const flushSeconds = (capabilities.hwFlushMs + capabilities.hwOpenMs * 0.25) / 1000;
	const segmentFlushCostFrames = Math.round(flushSeconds * Math.max(fps, capabilities.hwSingleFps));

	// Planar WASM avoids WebGL2 <-> Canvas2D bounces for LUT color grades and blurs, beats slow
	// GPU high-quality resampling when measured above threshold, and preserves BT.709 limited
	// range when joining copied H.264 segments.
	const effectiveGpuDrawMs = Math.max(capabilities.hwGpuCanvasMs, workload.gpuDrawMs ?? 0);
	const preferMemory =
		evenSize &&
		(hasSplices ||
			(hasPlanarEffects && !hasCanvasOnlyEffects) ||
			(!hasCanvasOnlyEffects && effectiveGpuDrawMs > SLOW_GPU_CANVAS_MS));

	// Add software workers beside hardware only when H.264 streams join cleanly, software
	// encoding is fast enough not to create long-pole stragglers, and spare CPU cores add
	// meaningful aggregate throughput.
	let swWorkers = 0;
	if (
		preferMemory &&
		capabilities.canHybridJoin &&
		capabilities.swConfig &&
		totalFrames >= MIN_HYBRID_FRAMES &&
		capabilities.swSingleFps >= MIN_HYBRID_SW_FPS &&
		capabilities.swSingleFps >= capabilities.hwSingleFps * MIN_HYBRID_SW_TO_HW_RATIO
	) {
		const spareByCores = Math.floor(Math.max(0, safeCores - hwWorkers * 2 - 2) / 2);
		const spareByMem = Math.max(0, memLimits.encoding - hwWorkers);
		const candidateSw = Math.min(2, spareByCores, spareByMem);
		const extraSwFps = candidateSw * capabilities.swSingleFps * 0.7;
		if (candidateSw >= 1 && extraSwFps >= capabilities.hwAggregateFps * MIN_HYBRID_GAIN_RATIO) {
			swWorkers = candidateSw;
		}
	}

	const mode: ExportAccelerationMode = swWorkers > 0 ? 'hybrid' : 'hardware';
	const composition: ExportCompositionMode =
		evenSize && (mode === 'hybrid' || preferMemory) ? 'memory' : 'gpu';
	const encodingWorkers = hwWorkers + swWorkers;
	const totalWorkers = hasSplices
		? Math.min(memLimits.total, encodingWorkers + MAX_HARDWARE_COPY_WORKERS)
		: encodingWorkers;

	return {
		mode,
		composition,
		hwWorkers,
		swWorkers,
		totalWorkers,
		encodingWorkers,
		hwMaxInFlight,
		swMaxInFlight: 4,
		hwConfig: stampConfig(capabilities.hwConfig),
		swConfig: stampConfig(capabilities.swConfig),
		segmentFlushCostFrames,
		joinHybridEncoders: mode === 'hybrid',
		hwDescription: capabilities.hwDescription,
		swDescription: capabilities.swDescription
	};
}

export function probeSummaryFromCapabilities(
	capabilities: HardwareCapabilities
): HardwareProbeSummary {
	return {
		hwSupported: capabilities.hwSupported,
		hwSingleFps: capabilities.hwSingleFps,
		hwAggregateFps: capabilities.hwAggregateFps,
		hwSessions: capabilities.hwSessions,
		hwOpenMs: capabilities.hwOpenMs,
		hwFlushMs: capabilities.hwFlushMs,
		hwGpuCanvasMs: capabilities.hwGpuCanvasMs,
		swSingleFps: capabilities.swSingleFps,
		canHybridJoin: capabilities.canHybridJoin,
		fallbackReason: capabilities.fallbackReason
	};
}

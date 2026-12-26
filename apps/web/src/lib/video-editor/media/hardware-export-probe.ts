/**
 * Probes hardware video encoders empirically and caches results per browser version and
 * export settings so slow or broken drivers fall back to software automatically.
 */
import type { VideoCodec } from 'mediabunny';
import type { Project, TimelineItem } from '../project/types';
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
import {
	segmentWorkerCount,
	segmentWorkerLimits,
	type VideoSegmentSettings
} from './render-segments';

const HD_PIXELS = 1920 * 1080;
const PROBE_TIMEOUT_MS = 1500;
const QUICK_PROBE_TIMEOUT_MS = 200;
const QUICK_PROBE_FRAMES = 1;
const SINGLE_PROBE_FRAMES = 6;
const CONCURRENT_PROBE_FRAMES = 5;
const SOFTWARE_PROBE_FRAMES = 3;
const MAX_PROBE_SESSIONS = 6;
const SLOW_GPU_CANVAS_MS = 8;

const PROBE_STORAGE_VERSION = 2;
const PROBE_STORAGE_PREFIX = 'openpost:hw-export-probe:v2:';
const PROBE_STORAGE_TTL_MS = 24 * 60 * 60 * 1000;
const RUNTIME_FALLBACK_TTL_MS = 6 * 60 * 60 * 1000;
const TRANSIENT_PROBE_COOLDOWN_MS = 30 * 1000;
const MAX_STORED_PROBE_ENTRIES = 16;

export interface HardwareProbeRuntimeOptions {
	/** Override per-session probe timeout (defaults to PROBE_TIMEOUT_MS). */
	timeoutMs?: number;
	/** Override in-memory cooldown after a transient timeout (defaults to 30 s). */
	cooldownMs?: number;
	/** Optional clock for deterministic tests (defaults to Date.now). */
	now?: () => number;
}

export interface HardwareProbeInput {
	codec: VideoCodec;
	width: number;
	height: number;
	bitrate: number;
	fps: number;
	cores: number;
	memoryGb: number | undefined;
	/** Optional pre-resolved software config to skip redundant probes on software-only devices. */
	knownSoftwareConfig?: VideoEncoderConfig | null;
	/** Optional pre-probed hardware hint from `resolveSegmentEncoder` (false skips hardware probing). */
	knownHardwareHint?: boolean;
}

export interface HardwareProbeWorkerRequest {
	type: 'probe-hardware';
	requestId: string;
	input: HardwareProbeInput;
}

export interface ProbeWorkerPort extends EventTarget {
	postMessage(message: HardwareProbeWorkerRequest): void;
	terminate(): void;
}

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
	fallbackReason: string | null;
	probeMs: number;
	/** True when produced by the <=200 ms quick check before a full background probe completed. */
	provisional?: boolean;
	/** True when a probe timed out under load and must not be persisted to storage. */
	transient?: boolean;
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
	hwDescription: Uint8Array | null;
}

interface StoredProbeRecord {
	version: number;
	ua: string;
	savedAt: number;
	expiresAt: number;
	capabilities: Omit<HardwareCapabilities, 'hwDescription' | 'probeMs'> & {
		hwDescriptionHex: string | null;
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
		const { hwDescriptionHex, ...rest } = parsed.capabilities;
		return {
			...rest,
			hwDescription: hexToBytes(hwDescriptionHex ?? null),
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
		const { hwDescription, probeMs: _ignored, ...rest } = capabilities;
		const record: StoredProbeRecord = {
			version: PROBE_STORAGE_VERSION,
			ua: browserVersionFingerprint(),
			savedAt: now,
			expiresAt: now + ttlMs,
			capabilities: {
				...rest,
				hwDescriptionHex: bytesToHex(hwDescription)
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

function withTimeout<T, F>(promise: Promise<T>, ms: number, fallback: F): Promise<T | F> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	return Promise.race([
		promise.finally(() => {
			if (timer !== undefined) clearTimeout(timer);
		}),
		new Promise<F>((resolve) => {
			timer = setTimeout(() => resolve(fallback), ms);
		})
	]);
}

async function runEncoderSessionProbe(
	config: VideoEncoderConfig,
	frameCount: number,
	fps: number,
	frames: readonly Uint8Array<ArrayBuffer>[],
	useTotalSpan = false,
	signal?: AbortSignal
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
	if (signal?.aborted) return fail;
	const frameDurationUs = Math.max(1, Math.round(1_000_000 / Math.max(1, fps)));
	let chunks = 0;
	let firstOutMs = 0;
	let lastOutMs = 0;
	let description: Uint8Array | null = null;
	let failed = false;
	let encoder: VideoEncoder | null = null;
	const firstChunkReady = Promise.withResolvers<boolean>();
	const onAbort = (): void => {
		failed = true;
		firstChunkReady.resolve(false);
		try {
			if (encoder && encoder.state !== 'closed') encoder.close();
		} catch {
			// Ignore close errors during probe cancellation.
		}
	};
	signal?.addEventListener('abort', onAbort, { once: true });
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
		signal?.removeEventListener('abort', onAbort);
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
	frames: readonly Uint8Array<ArrayBuffer>[],
	timeoutMs: number
): Promise<{ succeeded: number; timedOut: number; aggregateFps: number; wallMs: number }> {
	const t0 = performance.now();
	const results = await Promise.all(
		Array.from({ length: sessionCount }, async () => {
			const abort = new AbortController();
			const result = await withTimeout(
				runEncoderSessionProbe(config, framesPerSession, fps, frames, false, abort.signal),
				timeoutMs,
				'timeout' as const
			);
			if (result === 'timeout') {
				abort.abort();
				return 'timeout' as const;
			}
			return result;
		})
	);
	const wallMs = Math.max(1, performance.now() - t0);
	let timedOut = 0;
	const ok: SessionProbeResult[] = [];
	for (const result of results) {
		if (result === 'timeout') timedOut++;
		else if (result.ok) ok.push(result);
	}
	if (ok.length === 0) return { succeeded: 0, timedOut, aggregateFps: 0, wallMs };
	const aggregateFps = ok.reduce((sum, result) => sum + result.steadyFps, 0);
	return {
		succeeded: ok.length,
		timedOut,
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
	probeMs: number,
	transient?: boolean
): HardwareCapabilities {
	const caps: HardwareCapabilities = {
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
		fallbackReason,
		probeMs
	};
	if (transient) caps.transient = true;
	return caps;
}

interface ActiveBackgroundProbe {
	key: string;
	promise: Promise<HardwareCapabilities | null>;
	cancel: () => void;
}

const probeCache = new Map<string, Promise<HardwareCapabilities>>();
const transientProbeCooldowns = new Map<string, { caps: HardwareCapabilities; until: number }>();
let activeBackgroundProbe: ActiveBackgroundProbe | null = null;

function isTransientResult(caps: HardwareCapabilities): boolean {
	return caps.transient === true || caps.fallbackReason === 'probe-timeout';
}

function storageTtlForCapabilities(caps: HardwareCapabilities): number | null {
	if (isTransientResult(caps)) return null;
	if (!caps.hwSupported) {
		return caps.fallbackReason === 'unsupported' ? PROBE_STORAGE_TTL_MS : RUNTIME_FALLBACK_TTL_MS;
	}
	return PROBE_STORAGE_TTL_MS;
}

function recordCompletedProbeResult(
	key: string,
	caps: HardwareCapabilities,
	options: HardwareProbeRuntimeOptions = {}
): void {
	const ttl = storageTtlForCapabilities(caps);
	if (ttl === null) {
		// Never persist timeouts or replace a stored good result; keep a short in-memory cooldown
		// so this export does not retry in a tight loop while the next export or idle pass retries.
		const now = (options.now ?? Date.now)();
		const cooldownMs = Math.max(0, options.cooldownMs ?? TRANSIENT_PROBE_COOLDOWN_MS);
		if (cooldownMs > 0) {
			transientProbeCooldowns.set(key, { caps, until: now + cooldownMs });
		}
		return;
	}
	transientProbeCooldowns.delete(key);
	writeStoredProbe(key, caps, ttl);
}

/** Cancel any in-flight off-thread background hardware probe (e.g. when editing or playing). */
export function cancelBackgroundHardwareProbe(): void {
	const current = activeBackgroundProbe;
	if (!current) return;
	activeBackgroundProbe = null;
	current.cancel();
}

export function clearHardwareExportProbeCache(): void {
	cancelBackgroundHardwareProbe();
	probeCache.clear();
	transientProbeCooldowns.clear();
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
 * encoder failure so retries and subsequent exports stay in software with bounded expiry.
 */
export function markHardwareEncoderFailed(
	codec: VideoCodec,
	width: number,
	height: number,
	fps: number,
	swConfig: VideoEncoderConfig | null = null,
	bitrate?: number,
	reason: 'runtime-fallback' | 'slower-than-software' | 'probe-failed' = 'runtime-fallback'
): void {
	const fallback = softwareOnlyCapabilities(swConfig, reason, 0);
	const key = probeCacheKey({ codec, width, height, fps, bitrate });
	probeCache.set(key, Promise.resolve(fallback));
	writeStoredProbe(key, fallback, RUNTIME_FALLBACK_TTL_MS);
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

function readCachedCapabilities(
	input: HardwareProbeInput,
	now = Date.now()
): Promise<HardwareCapabilities> | null {
	const key = probeCacheKey(input);
	const wildcardKey = probeCacheKey({
		codec: input.codec,
		width: input.width,
		height: input.height,
		fps: input.fps
	});
	const failedWildcard = probeCache.get(wildcardKey);
	if (failedWildcard && wildcardKey !== key) return failedWildcard;
	const mem = probeCache.get(key);
	if (mem) return mem;
	const storedWildcard = wildcardKey !== key ? readStoredProbe(wildcardKey) : null;
	if (storedWildcard && !storedWildcard.hwSupported) {
		const resolved = Promise.resolve(storedWildcard);
		probeCache.set(key, resolved);
		return resolved;
	}
	const stored = readStoredProbe(key);
	if (stored) {
		const resolved = Promise.resolve(stored);
		probeCache.set(key, resolved);
		return resolved;
	}
	const transient = transientProbeCooldowns.get(key);
	if (transient) {
		if (now < transient.until) return Promise.resolve(transient.caps);
		transientProbeCooldowns.delete(key);
	}
	return null;
}

/**
 * Return any already-cached hardware capability result without starting a new probe.
 * Returns null when no memory or persisted probe exists for these settings.
 */
export function getCachedHardwareCapabilities(
	input: HardwareProbeInput
): Promise<HardwareCapabilities> | null {
	return readCachedCapabilities(input);
}

/**
 * Full empirical probe executed directly in the current thread (used by the background
 * probe worker and direct unit tests).
 */
export function runHardwareProbeInCurrentThread(
	input: HardwareProbeInput,
	options: HardwareProbeRuntimeOptions = {}
): Promise<HardwareCapabilities> {
	return runHardwareProbe(input, options);
}

/**
 * Probe hardware encoder capabilities once per browser version and export settings
 * tuple, caching in memory and in bounded expiring storage for subsequent exports.
 */
export function probeHardwareCapabilities(
	input: HardwareProbeInput,
	options: HardwareProbeRuntimeOptions = {}
): Promise<HardwareCapabilities> {
	const now = (options.now ?? Date.now)();
	const existing = readCachedCapabilities(input, now);
	if (existing) return existing;
	const key = probeCacheKey(input);
	const pending = runHardwareProbe(input, options)
		.then((caps) => {
			if (isTransientResult(caps)) {
				if (probeCache.get(key) === pending) probeCache.delete(key);
			}
			recordCompletedProbeResult(key, caps, options);
			return caps;
		})
		.catch(() => {
			if (probeCache.get(key) === pending) probeCache.delete(key);
			return softwareOnlyCapabilities(null, 'probe-error', 0);
		});
	probeCache.set(key, pending);
	return pending;
}

/**
 * Run the full hardware probe off the page's thread during idle render-ahead or Export
 * dialog warmup. At most one probe runs at a time, and aborting `signal` terminates its
 * worker immediately so editing or playback is never disturbed.
 */
export function probeHardwareCapabilitiesInBackground(
	input: HardwareProbeInput,
	options: {
		signal?: AbortSignal;
		createWorker?: () => ProbeWorkerPort;
		cooldownMs?: number;
		now?: () => number;
	} = {}
): Promise<HardwareCapabilities | null> {
	if (options.signal?.aborted) return Promise.resolve(null);
	const now = (options.now ?? Date.now)();
	const existing = readCachedCapabilities(input, now);
	if (existing) {
		return existing.then((caps) => (caps.provisional ? null : caps));
	}
	const key = probeCacheKey(input);
	if (activeBackgroundProbe) {
		// At most one background probe runs at a time across the app.
		return activeBackgroundProbe.key === key
			? activeBackgroundProbe.promise
			: Promise.resolve(null);
	}
	const makeWorker =
		options.createWorker ??
		(typeof Worker !== 'undefined'
			? () =>
					new Worker(new URL('./render-export.worker.ts', import.meta.url), {
						type: 'module'
					})
			: null);
	if (!makeWorker) return Promise.resolve(null);

	let worker: ProbeWorkerPort;
	try {
		worker = makeWorker();
	} catch {
		return Promise.resolve(null);
	}

	const requestId = crypto.randomUUID();
	const deferred = Promise.withResolvers<HardwareCapabilities | null>();
	let settled = false;

	const finish = (result: HardwareCapabilities | null): void => {
		if (settled) return;
		settled = true;
		options.signal?.removeEventListener('abort', onAbort);
		if (activeBackgroundProbe?.promise === deferred.promise) {
			activeBackgroundProbe = null;
		}
		try {
			worker.terminate();
		} catch {
			// Ignore worker teardown errors.
		}
		if (result) {
			if (!isTransientResult(result)) {
				probeCache.set(key, Promise.resolve(result));
			}
			recordCompletedProbeResult(key, result, options);
		}
		deferred.resolve(result);
	};

	const onAbort = (): void => finish(null);
	options.signal?.addEventListener('abort', onAbort, { once: true });

	worker.addEventListener('message', (event) => {
		if (!(event instanceof MessageEvent)) return;
		// SAFETY: worker responses follow RenderExportWorkerResponse; every field is checked below.
		const data = event.data as {
			type?: string;
			requestId?: string;
			capabilities?: HardwareCapabilities;
		} | null;
		if (!data || data.requestId !== requestId) return;
		if (data.type === 'hardware-probe-result' && data.capabilities) {
			finish({ ...data.capabilities, provisional: false });
		} else if (data.type === 'error' || data.type === 'cancelled') {
			finish(null);
		}
	});
	worker.addEventListener('error', () => finish(null));
	worker.addEventListener('messageerror', () => finish(null));

	activeBackgroundProbe = {
		key,
		promise: deferred.promise,
		cancel: () => finish(null)
	};

	try {
		worker.postMessage({
			type: 'probe-hardware',
			requestId,
			input: {
				codec: input.codec,
				width: input.width,
				height: input.height,
				bitrate: input.bitrate,
				fps: input.fps,
				cores: input.cores,
				memoryGb: input.memoryGb
			}
		});
	} catch {
		finish(null);
	}

	return deferred.promise;
}

function sanitizeSoftwareConfig(
	config: VideoEncoderConfig | null | undefined
): VideoEncoderConfig | null {
	if (!config || config.hardwareAcceleration === 'prefer-hardware') return null;
	return config;
}

function makeQuickProbeFrame(width: number, height: number): Uint8Array<ArrayBuffer> {
	return new Uint8Array(planarByteLength(width, height)).fill(128);
}

function buildProvisionalHardwareCapabilities(
	input: HardwareProbeInput,
	hwConfig: VideoEncoderConfig,
	options: {
		description: Uint8Array | null;
		steadyFps?: number;
		openMs?: number;
		flushMs?: number;
		probeMs: number;
		knownSwConfig: VideoEncoderConfig | null;
	}
): HardwareCapabilities {
	const pixelScale = Math.max(1, (input.width * input.height) / HD_PIXELS);
	const provisionalSingleFps = Math.max(options.steadyFps ?? 0, Math.round(180 / pixelScale));
	const safeCores = Math.max(1, Math.floor(Number.isFinite(input.cores) ? input.cores : 1));
	const memCap = Math.max(
		1,
		segmentWorkerCount(Math.max(safeCores, 12), input.memoryGb, {
			width: input.width,
			height: input.height,
			hardware: false
		})
	);
	const provisionalSessions = Math.min(2, memCap);
	return {
		hwSupported: true,
		hwSingleFps: provisionalSingleFps,
		hwAggregateFps: provisionalSingleFps * provisionalSessions,
		hwSessions: provisionalSessions,
		hwOpenMs: options.openMs ?? 45,
		hwFlushMs: options.flushMs ?? 60,
		hwGpuCanvasMs: 0,
		hwConfig,
		hwDescription: options.description ? options.description.slice() : null,
		swSingleFps: 0,
		swConfig: options.knownSwConfig,
		fallbackReason: null,
		probeMs: options.probeMs,
		provisional: true
	};
}

/**
 * Seed a provisional hardware cache entry from an already-completed encoder description
 * probe (e.g. `describeEncoder` on spliced exports) so the export does not open a second
 * hardware session just to re-check startup.
 */
export function seedProvisionalHardwareFromDescribe(
	input: HardwareProbeInput,
	hwConfig: VideoEncoderConfig,
	description: Uint8Array | null,
	elapsedMs: number
): HardwareCapabilities {
	const key = probeCacheKey(input);
	const caps = buildProvisionalHardwareCapabilities(input, hwConfig, {
		description,
		openMs: Math.min(80, elapsedMs * 0.4),
		flushMs: Math.min(80, Math.max(30, elapsedMs * 0.4)),
		probeMs: elapsedMs,
		knownSwConfig: sanitizeSoftwareConfig(input.knownSoftwareConfig)
	});
	probeCache.set(key, Promise.resolve(caps));
	return caps;
}

/**
 * Export-time hardware capability lookup bounded to ~200 ms on cold start.
 * Uses any cached or nearly-finished background probe immediately; otherwise runs one
 * quick single-session check and lets the first real segment measure steady-state speed.
 */
export async function probeHardwareCapabilitiesForExport(
	input: HardwareProbeInput,
	options: { quickTimeoutMs?: number } = {}
): Promise<HardwareCapabilities> {
	const existing = readCachedCapabilities(input);
	if (existing) return existing;

	const tStart = performance.now();
	const quickBudgetMs = Math.max(80, options.quickTimeoutMs ?? QUICK_PROBE_TIMEOUT_MS);
	const key = probeCacheKey(input);
	const knownSwConfig = sanitizeSoftwareConfig(input.knownSoftwareConfig);

	// Fast short-circuit when the caller already verified prefer-hardware is unsupported.
	if (input.knownHardwareHint === false) {
		const fallback = softwareOnlyCapabilities(
			knownSwConfig,
			'unsupported',
			performance.now() - tStart
		);
		probeCache.set(key, Promise.resolve(fallback));
		return fallback;
	}

	// If an off-thread background probe is already running for these settings, wait briefly
	// within the quick budget before falling back to a single-session check.
	if (activeBackgroundProbe && activeBackgroundProbe.key === key) {
		const bg = await withTimeout(activeBackgroundProbe.promise, quickBudgetMs, null);
		if (bg) return bg;
		// Stop the background probe so it does not compete for hardware sessions during export.
		cancelBackgroundHardwareProbe();
	}

	if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') {
		return softwareOnlyCapabilities(knownSwConfig, 'unsupported', performance.now() - tStart);
	}

	const hwConfig = await resolveSupportedEncoderConfig({
		codec: input.codec,
		width: input.width,
		height: input.height,
		bitrate: input.bitrate,
		fps: input.fps,
		hardwareAcceleration: 'prefer-hardware'
	});
	if (!hwConfig) {
		const swConfig =
			knownSwConfig ??
			(await resolveSupportedEncoderConfig({
				codec: input.codec,
				width: input.width,
				height: input.height,
				bitrate: input.bitrate,
				fps: input.fps,
				hardwareAcceleration: 'prefer-software'
			}));
		const fallback = softwareOnlyCapabilities(swConfig, 'unsupported', performance.now() - tStart);
		probeCache.set(key, Promise.resolve(fallback));
		writeStoredProbe(key, fallback, PROBE_STORAGE_TTL_MS);
		return fallback;
	}

	const remainingMs = Math.max(80, quickBudgetMs - (performance.now() - tStart));
	const quickFrames = [makeQuickProbeFrame(input.width, input.height)];
	const quickAbort = new AbortController();
	// Submit a single keyframe and flush once (useTotalSpan = true) so lookahead hardware
	// encoders do not stall on per-frame waiting inside the ~200 ms cold startup budget.
	const quickResult = await withTimeout(
		runEncoderSessionProbe(
			hwConfig,
			QUICK_PROBE_FRAMES,
			input.fps,
			quickFrames,
			true,
			quickAbort.signal
		),
		remainingMs,
		'timeout' as const
	);

	if (quickResult === 'timeout') {
		// Cold driver initialization exceeded ~200 ms without throwing an error: stop waiting,
		// start provisionally with hardware, and let the first real segment measure throughput.
		quickAbort.abort();
		const caps = buildProvisionalHardwareCapabilities(input, hwConfig, {
			description: null,
			probeMs: performance.now() - tStart,
			knownSwConfig
		});
		probeCache.set(key, Promise.resolve(caps));
		return caps;
	}

	if (!quickResult.ok) {
		const swConfig =
			knownSwConfig ??
			(await resolveSupportedEncoderConfig({
				codec: input.codec,
				width: input.width,
				height: input.height,
				bitrate: input.bitrate,
				fps: input.fps,
				hardwareAcceleration: 'prefer-software'
			}));
		const fallback = softwareOnlyCapabilities(swConfig, 'probe-failed', performance.now() - tStart);
		probeCache.set(key, Promise.resolve(fallback));
		writeStoredProbe(key, fallback, RUNTIME_FALLBACK_TTL_MS);
		return fallback;
	}

	const caps = buildProvisionalHardwareCapabilities(input, hwConfig, {
		description: quickResult.description,
		steadyFps: quickResult.steadyFps,
		openMs: Math.min(quickResult.openMs, quickResult.totalMs * 0.5),
		flushMs: Math.max(quickResult.flushMs, Math.min(80, quickResult.totalMs * 0.5)),
		probeMs: performance.now() - tStart,
		knownSwConfig
	});
	probeCache.set(key, Promise.resolve(caps));
	return caps;
}

/**
 * Refine a provisional quick-check entry using the first real hardware-encoded segment's
 * throughput. Returns 'fallback' when hardware is too slow so the caller can switch to
 * software immediately and avoid wasting the rest of a long export.
 */
export function recordFirstSegmentHardwareMeasurement(
	input: {
		codec: VideoCodec;
		width: number;
		height: number;
		fps: number;
		bitrate: number;
	},
	capabilities: HardwareCapabilities,
	segment: { encodedFrames: number; encodeMs: number; flushMs: number }
): 'ok' | 'fallback' {
	if (!capabilities.provisional || !capabilities.hwSupported) return 'ok';
	if (segment.encodedFrames < 30) return 'ok';
	const encodeSeconds = Math.max(0.001, (segment.encodeMs + segment.flushMs) / 1000);
	const measuredFps = segment.encodedFrames / encodeSeconds;
	const pixelScale = Math.max(1, (input.width * input.height) / HD_PIXELS);
	const minUsefulHwFps = 60 / pixelScale;
	if (measuredFps < minUsefulHwFps * 0.7) {
		markHardwareEncoderFailed(
			input.codec,
			input.width,
			input.height,
			input.fps,
			capabilities.swConfig,
			input.bitrate,
			'slower-than-software'
		);
		return 'fallback';
	}
	const key = probeCacheKey(input);
	const refined: HardwareCapabilities = {
		...capabilities,
		hwSingleFps: measuredFps,
		hwAggregateFps: measuredFps * Math.max(1, capabilities.hwSessions),
		hwFlushMs: segment.flushMs > 0 ? segment.flushMs : capabilities.hwFlushMs,
		provisional: true
	};
	probeCache.set(key, Promise.resolve(refined));
	writeStoredProbe(key, refined, PROBE_STORAGE_TTL_MS);
	return 'ok';
}

async function runHardwareProbe(
	input: {
		codec: VideoCodec;
		width: number;
		height: number;
		bitrate: number;
		fps: number;
		cores: number;
		memoryGb: number | undefined;
	},
	options: HardwareProbeRuntimeOptions = {}
): Promise<HardwareCapabilities> {
	const tStart = performance.now();
	const timeoutMs = Math.max(1, options.timeoutMs ?? PROBE_TIMEOUT_MS);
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
	const singleAbort = new AbortController();
	const single = await withTimeout(
		runEncoderSessionProbe(
			hwConfig,
			SINGLE_PROBE_FRAMES,
			fps,
			probeFrames,
			false,
			singleAbort.signal
		),
		timeoutMs,
		'timeout' as const
	);
	if (single === 'timeout') {
		singleAbort.abort();
		const swConfig = await resolveSupportedEncoderConfig({
			codec,
			width,
			height,
			bitrate,
			fps,
			hardwareAcceleration: 'prefer-software'
		});
		return softwareOnlyCapabilities(swConfig, 'probe-timeout', performance.now() - tStart, true);
	}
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
	let transient = false;

	if (probeMax >= 2) {
		const maxBatch = await runConcurrentSessionProbe(
			hwConfig,
			probeMax,
			CONCURRENT_PROBE_FRAMES,
			fps,
			probeFrames,
			timeoutMs
		);
		if (maxBatch.succeeded === 0) {
			if (maxBatch.timedOut > 0) {
				// Concurrent batch timed out under load: keep the working single session without
				// persisting a degraded count to storage.
				hwSessions = 1;
				hwAggregateFps = single.steadyFps;
				transient = true;
			} else {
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
		} else {
			if (maxBatch.timedOut > 0) transient = true;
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
						probeFrames,
						timeoutMs
					);
					if (midBatch.timedOut > 0) transient = true;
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
	}

	// Quick software baseline to catch slow hardware drivers.
	const swConfig = await resolveSupportedEncoderConfig({
		codec,
		width,
		height,
		bitrate,
		fps,
		hardwareAcceleration: 'prefer-software'
	});
	let swSingleFps = 0;
	if (swConfig) {
		const swAbort = new AbortController();
		const swProbe = await withTimeout(
			runEncoderSessionProbe(
				swConfig,
				SOFTWARE_PROBE_FRAMES,
				fps,
				probeFrames,
				true,
				swAbort.signal
			),
			timeoutMs,
			'timeout' as const
		);
		if (swProbe === 'timeout') {
			swAbort.abort();
		} else if (swProbe.ok) {
			swSingleFps = swProbe.steadyFps;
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
		!transient &&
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
			fallbackReason: 'slower-than-software',
			probeMs: performance.now() - tStart
		};
	}

	const caps: HardwareCapabilities = {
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
		fallbackReason: null,
		probeMs: performance.now() - tStart
	};
	if (transient) caps.transient = true;
	return caps;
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
 * Pure execution planner: turns cached machine capabilities and export workload
 * into worker counts, composition mode, and queue depth.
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
			hwDescription: null
		};
	}

	const memLimits = segmentWorkerLimits(cores, memoryGb, hasSplices, {
		width,
		height,
		hardware: false,
		sourcePixels
	});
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

	const composition: ExportCompositionMode = evenSize && preferMemory ? 'memory' : 'gpu';
	// Give copy work the full worker pool that segmentWorkerLimits allows, while keeping
	// copy-only workers off hardware encoder sessions.
	const totalWorkers = hasSplices ? Math.max(hwWorkers, memLimits.total) : hwWorkers;

	return {
		mode: 'hardware',
		composition,
		hwWorkers,
		swWorkers: 0,
		totalWorkers,
		encodingWorkers: hwWorkers,
		hwMaxInFlight,
		swMaxInFlight: 4,
		hwConfig: stampConfig(capabilities.hwConfig),
		swConfig: stampConfig(capabilities.swConfig),
		segmentFlushCostFrames,
		hwDescription: capabilities.hwDescription
	};
}

export function applyExecutionPlanToSettings(
	settings: VideoSegmentSettings,
	plan: ExportExecutionPlan
): VideoSegmentSettings {
	const useHw = plan.hwWorkers > 0;
	return {
		...settings,
		hardwareEncode: useHw,
		acceleration: useHw ? 'prefer-hardware' : 'prefer-software',
		composition: plan.composition,
		decoderHardwareAcceleration:
			useHw && plan.composition === 'gpu' ? 'prefer-hardware' : 'no-preference',
		maxInFlight: useHw ? plan.hwMaxInFlight : plan.swMaxInFlight,
		encoderConfig: (useHw ? plan.hwConfig : plan.swConfig) ?? settings.encoderConfig
	};
}

export function inferCompositionBeforeProbe(input: {
	hardwareEncode: boolean;
	width: number;
	height: number;
	hasSplices: boolean;
	hasPlanarEffects: boolean;
	hasCanvasOnlyEffects: boolean;
}): ExportCompositionMode {
	const evenSize = input.width % 2 === 0 && input.height % 2 === 0;
	if (!evenSize) return 'gpu';
	if (!input.hardwareEncode) return 'memory';
	return input.hasSplices || (input.hasPlanarEffects && !input.hasCanvasOnlyEffects)
		? 'memory'
		: 'gpu';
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
		fallbackReason: capabilities.fallbackReason
	};
}

/**
 * Pre-warms export workers, encoder probes, and codecs while the Export dialog is open so short
 * exports do not spend a second starting up after the user clicks Export.
 *
 * Idle warm workers are capped and automatically terminated after a short TTL so leaving the
 * editor open never leaks worker memory.
 */
import type { VideoCodec } from 'mediabunny';
import type { ExportContainer } from '../export/container-formats';
import { pageFontFaces, type TextFontFace } from '../typography/text-fonts.svelte';
import { describeDirectEncoder, resolveSegmentEncoder } from './direct-video-encoder';
import {
	cancelBackgroundHardwareProbe,
	probeHardwareCapabilitiesInBackground
} from './hardware-export-probe';
import { segmentWorkerCount } from './render-segments';

import type { RenderExportWorkerRequest } from './render-export-worker.types';

export interface WarmWorkerPort extends EventTarget {
	postMessage(message: RenderExportWorkerRequest): void;
	terminate(): void;
}

export interface ExportWarmupOptions {
	format: ExportContainer;
	codec: VideoCodec;
	width: number;
	height: number;
	bitrate: number;
	fps: number;
	/** Highest source pixel count on the timeline (used to size the worker pool accurately). */
	sourcePixels?: number;
	/** Optional explicit worker count override (for tests or deterministic warmups). */
	workerCount?: number;
	/** Set false to skip spawning workers (probe/kernel warmup only). */
	spawnWorkers?: boolean;
	/** Aborts off-thread hardware probing when the dialog closes or the person edits/plays. */
	signal?: AbortSignal;
}

interface WarmWorkerEntry {
	worker: WarmWorkerPort;
	onError: EventListener;
}

export interface ExportWarmupPoolOptions {
	createWorker: () => WarmWorkerPort;
	readFonts: () => TextFontFace[];
	idleTtlMs?: number;
}

const DEFAULT_IDLE_TTL_MS = 30_000;
const POST_CLOSE_TTL_MS = 10_000;
const MAX_WARM_WORKERS = 8;

export class ExportWorkerWarmPool {
	private readonly entries: WarmWorkerEntry[] = [];
	private idleTimer: ReturnType<typeof setTimeout> | null = null;
	private readonly idleTtlMs: number;

	constructor(private readonly options: ExportWarmupPoolOptions) {
		this.idleTtlMs = options.idleTtlMs ?? DEFAULT_IDLE_TTL_MS;
	}

	get size(): number {
		return this.entries.length;
	}

	/** Ensure up to `targetCount` warm workers are booted and initialized with current page fonts. */
	warm(targetCount: number, ttlMs = this.idleTtlMs): void {
		const capped = Math.max(0, Math.min(MAX_WARM_WORKERS, Math.floor(targetCount)));
		if (capped === 0) return;
		const fonts = this.options.readFonts();
		while (this.entries.length < capped) {
			let worker: WarmWorkerPort;
			try {
				worker = this.options.createWorker();
			} catch {
				break;
			}
			const entry: WarmWorkerEntry = {
				worker,
				onError: () => {
					this.drop(entry);
				}
			};
			worker.addEventListener('error', entry.onError);
			try {
				worker.postMessage({ type: 'warmup', fonts });
				this.entries.push(entry);
			} catch {
				worker.removeEventListener('error', entry.onError);
				worker.terminate();
				break;
			}
		}
		this.armIdleTimer(ttlMs);
	}

	/** Check out one pre-warmed worker for immediate use, or null when the pool is empty. */
	acquire(): WarmWorkerPort | null {
		const entry = this.entries.shift();
		if (!entry) return null;
		entry.worker.removeEventListener('error', entry.onError);
		if (this.entries.length === 0) this.clearTimer();
		return entry.worker;
	}

	/** Shorten the idle TTL (e.g. after the Export dialog closes) without dropping queued handoffs. */
	scheduleRelease(delayMs = POST_CLOSE_TTL_MS): void {
		if (this.entries.length === 0) return;
		this.armIdleTimer(delayMs);
	}

	/** Immediately terminate and clear all idle warm workers. */
	releaseAll(): void {
		this.clearTimer();
		while (this.entries.length > 0) {
			const entry = this.entries.pop()!;
			entry.worker.removeEventListener('error', entry.onError);
			entry.worker.terminate();
		}
	}

	private drop(target: WarmWorkerEntry): void {
		const idx = this.entries.indexOf(target);
		if (idx >= 0) this.entries.splice(idx, 1);
		target.worker.removeEventListener('error', target.onError);
		target.worker.terminate();
		if (this.entries.length === 0) this.clearTimer();
	}

	private armIdleTimer(delayMs: number): void {
		this.clearTimer();
		this.idleTimer = setTimeout(() => {
			this.idleTimer = null;
			this.releaseAll();
		}, delayMs);
	}

	private clearTimer(): void {
		if (this.idleTimer !== null) {
			clearTimeout(this.idleTimer);
			this.idleTimer = null;
		}
	}
}

let defaultPool: ExportWorkerWarmPool | null = null;
let avcKernelWarmup: Promise<void> | null = null;

export function openRenderExportWorker(): Worker {
	return new Worker(new URL('./render-export.worker.ts', import.meta.url), { type: 'module' });
}

function getDefaultPool(): ExportWorkerWarmPool | null {
	if (typeof Worker === 'undefined') return null;
	defaultPool ??= new ExportWorkerWarmPool({
		createWorker: openRenderExportWorker,
		readFonts: () => (globalThis.document ? pageFontFaces() : [])
	});
	return defaultPool;
}

/**
 * Pre-warm the export pipeline for an imminent video export:
 * 1. Probe and cache the WebCodecs encoder config (+ hardware flag).
 * 2. When AVC splicing is possible, pre-load the AVC WASM kernel and cache encoder avcC bytes.
 * 3. Pre-boot render workers (module import, planar WASM compilation, font registration).
 */
export async function warmExportPipeline(options: ExportWarmupOptions): Promise<void> {
	const { format, codec, width, height, bitrate, fps, sourcePixels = 0 } = options;
	const resolved = await resolveSegmentEncoder(codec, [codec], {
		width,
		height,
		bitrate,
		fps
	}).catch(() => null);
	if (options.signal?.aborted) return;

	// Run the full hardware probe off-thread while the Export dialog is open so Export
	// starts immediately without waiting on session probing.
	if (resolved?.hardware) {
		// SAFETY: Chromium reports deviceMemory; elsewhere it is absent and cores bound concurrency.
		const { deviceMemory } = navigator as Navigator & { deviceMemory?: number };
		void probeHardwareCapabilitiesInBackground(
			{
				codec: resolved.codec,
				width,
				height,
				bitrate,
				fps,
				cores: navigator.hardwareConcurrency || 4,
				memoryGb: deviceMemory
			},
			{ signal: options.signal, createWorker: openRenderExportWorker }
		);
	}

	if (options.spawnWorkers !== false) {
		const pool = getDefaultPool();
		if (pool) {
			// SAFETY: Chromium reports deviceMemory; elsewhere it is absent and cores bound concurrency.
			const { deviceMemory } = navigator as Navigator & { deviceMemory?: number };
			const desired =
				options.workerCount ??
				segmentWorkerCount(navigator.hardwareConcurrency || 4, deviceMemory, {
					width,
					height,
					hardware: resolved?.hardware ?? false,
					sourcePixels
				});
			pool.warm(desired);
		}
	}

	if (codec === 'avc' && format !== 'webm' && width % 2 === 0 && height % 2 === 0) {
		const tasks: Promise<unknown>[] = [];
		if (!avcKernelWarmup) {
			avcKernelWarmup = import('../export/avc/kernel/kernel')
				.then(({ loadAvcKernel }) => loadAvcKernel())
				.then(
					() => undefined,
					() => {
						avcKernelWarmup = null;
					}
				);
		}
		tasks.push(avcKernelWarmup);
		if (resolved?.encoderConfig && globalThis.VideoEncoder) {
			tasks.push(describeDirectEncoder(resolved.encoderConfig, fps).catch(() => null));
		}
		await Promise.all(tasks);
	}
}

/** Check out a pre-warmed render worker from the default pool, or null when none are waiting. */
export function acquireWarmRenderWorker(): WarmWorkerPort | null {
	return defaultPool?.acquire() ?? null;
}

/** Keep warm workers briefly for an imminent queued export, then reclaim any unused ones. */
export function scheduleWarmExportRelease(delayMs = POST_CLOSE_TTL_MS): void {
	defaultPool?.scheduleRelease(delayMs);
}

/** Immediately terminate any idle warm workers. */
export function releaseWarmExportResources(): void {
	cancelBackgroundHardwareProbe();
	defaultPool?.releaseAll();
}

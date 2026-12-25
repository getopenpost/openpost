/* oxlint-disable anti-slop/no-unsafe-dictionary-type, anti-slop/no-runtime-typeof, anti-slop/no-unknown-parameters -- Agent arguments arrive as untrusted MCP JSON; this module checks each field before starting a job and answers with a JSON record. */
/**
 * Runs `audio_analyze` and `media_parts` for the connected agent. A short
 * source answers in the same request. A long one keeps running in its worker:
 * the same call reports progress and later returns the result, so no job id has
 * to be remembered. Completed results persist in OPFS so reloads reuse them
 * instead of re-decoding long recordings.
 */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { isAbortError } from '#lib/errors.ts';
import type { AnalysisRunOptions } from '#lib/video-editor/media/analysis-worker-client.ts';
import { resolveMediaBlob } from '#lib/video-editor/media/import.svelte.ts';
import {
	getOpfsCacheDirectory,
	readOpfsBlob,
	removeOpfsEntry,
	writeOpfsBlob
} from '#lib/video-editor/media/opfs-cache.ts';
import { EditorAgentOperationError } from './browser-relay';

export const MAX_RANGES = 60;
const MAX_CACHED = 24;
/** Shorter than the MCP server's own wait, so the agent reads progress instead of a pending request. */
const WAIT_MS = 8000;
const OPFS_ANALYSIS_KIND = 'agent-analysis';
const OPFS_ANALYSIS_VERSION = 1;
export const MAX_OPFS_ANALYSIS_FILES_PER_MEDIA = 8;

const mediaCleanupHooks = new Set<(mediaId: string) => void>();
const persistedMemoryCache = new Map<string, { mediaId: string; analysis: unknown }>();

function memoryCacheKey(toolName: string, key: string): string {
	return `${toolName}:${key}`;
}

export function registerAgentAnalysisCleanup(hook: (mediaId: string) => void): void {
	mediaCleanupHooks.add(hook);
}

export async function clearAgentAnalysisCache(mediaId: string): Promise<void> {
	for (const cleanup of mediaCleanupHooks) cleanup(mediaId);
	for (const [cacheKey, entry] of persistedMemoryCache) {
		if (entry.mediaId === mediaId) persistedMemoryCache.delete(cacheKey);
	}
	await removeOpfsEntry(OPFS_ANALYSIS_KIND, mediaId);
}

interface AnalysisJob<Analysis> {
	mediaId: string;
	controller: AbortController;
	progress: number;
	settled: Promise<void>;
	analysis?: Analysis;
	error?: string;
}

interface AnalysisRequest {
	blob: Blob;
	startSeconds?: number;
	endSeconds?: number;
}

interface AnalysisTool<Analysis> {
	/** The MCP tool the agent repeats. */
	name: string;
	/** Starts its messages, such as `Audio analysis`. */
	label: string;
	run: (request: AnalysisRequest, options: AnalysisRunOptions) => Promise<Analysis>;
	record: (
		analysis: Analysis,
		media: MediaMetadata,
		args: Record<string, unknown>
	) => Record<string, unknown> | Promise<Record<string, unknown>>;
}

/** The stored bytes and the range, so a replaced file is measured again. */
export function analysisJobKey(
	media: MediaMetadata,
	range: { start?: number; end?: number } = {}
): string {
	return JSON.stringify([
		media.id,
		media.fileSize,
		media.contentHash ?? media.fileLastModified ?? null,
		range.start ?? null,
		range.end ?? null
	]);
}

function jobKey(media: MediaMetadata, range: { start?: number; end?: number }): string {
	return analysisJobKey(media, range);
}

async function persistedKeyFileName(toolName: string, key: string): Promise<string> {
	const safeTool = toolName.replace(/[^a-zA-Z0-9_-]+/g, '_');
	if (typeof globalThis.crypto?.subtle?.digest === 'function') {
		const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
		const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0'))
			.join('')
			.slice(0, 32);
		return `${safeTool}-v${OPFS_ANALYSIS_VERSION}-${hex}.json`;
	}
	return `${safeTool}-v${OPFS_ANALYSIS_VERSION}-${key.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 64)}.json`;
}

async function prunePersistedAnalysisForMedia(
	mediaId: string,
	keepFileName: string
): Promise<void> {
	try {
		const dir = await getOpfsCacheDirectory(OPFS_ANALYSIS_KIND, mediaId, false);
		if (!dir) return;
		const entries: Array<{ name: string; lastModified: number }> = [];
		// SAFETY: Chromium/WHATWG FileSystemDirectoryHandle exposes entries() at runtime; optional-chaining guards environments without it.
		const iter = (
			dir as FileSystemDirectoryHandle & {
				entries?: () => AsyncIterableIterator<[string, FileSystemHandle]>;
			}
		).entries?.();
		if (!iter) return;
		for await (const [name, handle] of iter) {
			if (handle.kind !== 'file') continue;
			try {
				// SAFETY: handle.kind === 'file' is checked immediately above.
				const file = await (handle as FileSystemFileHandle).getFile();
				entries.push({ name, lastModified: file.lastModified });
			} catch {
				entries.push({ name, lastModified: 0 });
			}
		}
		if (entries.length <= MAX_OPFS_ANALYSIS_FILES_PER_MEDIA) return;
		entries.sort((left, right) => left.lastModified - right.lastModified);
		let remaining = entries.length;
		for (const entry of entries) {
			if (remaining <= MAX_OPFS_ANALYSIS_FILES_PER_MEDIA) break;
			if (entry.name === keepFileName) continue;
			await dir.removeEntry(entry.name).catch(() => undefined);
			remaining -= 1;
		}
	} catch {
		// Best-effort OPFS eviction.
	}
}

export async function loadPersistedAnalysis<Analysis>(
	toolName: string,
	mediaId: string,
	key: string
): Promise<Analysis | null> {
	const cached = persistedMemoryCache.get(memoryCacheKey(toolName, key));
	if (cached && cached.mediaId === mediaId) {
		// SAFETY: memoryCacheKey scopes the entry to toolName and key written by savePersistedAnalysis.
		return cached.analysis as Analysis;
	}
	try {
		const fileName = await persistedKeyFileName(toolName, key);
		const blob = await readOpfsBlob(OPFS_ANALYSIS_KIND, mediaId, fileName);
		if (!blob) return null;
		// SAFETY: This OPFS file is written only by savePersistedAnalysis below; version, tool, and key are verified immediately.
		const parsed = JSON.parse(await blob.text()) as {
			version?: number;
			tool?: string;
			key?: string;
			analysis?: Analysis;
		};
		if (
			parsed?.version !== OPFS_ANALYSIS_VERSION ||
			parsed.tool !== toolName ||
			parsed.key !== key ||
			!parsed.analysis
		) {
			return null;
		}
		return parsed.analysis;
	} catch {
		return null;
	}
}

export async function savePersistedAnalysis<Analysis>(
	toolName: string,
	mediaId: string,
	key: string,
	analysis: Analysis
): Promise<void> {
	const memKey = memoryCacheKey(toolName, key);
	persistedMemoryCache.delete(memKey);
	persistedMemoryCache.set(memKey, { mediaId, analysis });
	while (persistedMemoryCache.size > MAX_CACHED) {
		const oldest = persistedMemoryCache.keys().next().value;
		if (oldest === undefined) break;
		persistedMemoryCache.delete(oldest);
	}
	try {
		const fileName = await persistedKeyFileName(toolName, key);
		const payload = new Blob(
			[JSON.stringify({ version: OPFS_ANALYSIS_VERSION, tool: toolName, key, analysis })],
			{ type: 'application/json' }
		);
		await writeOpfsBlob(OPFS_ANALYSIS_KIND, mediaId, fileName, payload);
		await prunePersistedAnalysisForMedia(mediaId, fileName);
	} catch {
		// OPFS persistence is best-effort; in-memory caching still serves the open tab.
	}
}

export function round(value: number, digits: number): number {
	const scale = 10 ** digits;
	return Math.round(value * scale) / scale;
}

/** Keeps the longest ranges, in time order. */
function longestRanges<Range extends { start: number; end: number }>(
	ranges: readonly Range[]
): Range[] {
	return [...ranges]
		.sort((left, right) => right.end - right.start - (left.end - left.start))
		.slice(0, MAX_RANGES)
		.sort((left, right) => left.start - right.start);
}

/** The longest ranges as `[start, end]` pairs. */
export function rangePairs(
	ranges: ReadonlyArray<{ start: number; end: number }>
): Array<[number, number]> {
	return longestRanges(ranges).map(({ start, end }) => [round(start, 1), round(end, 1)]);
}

function optionalSeconds(value: unknown, name: string): number | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== 'number' || !Number.isFinite(value) || value < 0)
		throw new EditorAgentOperationError('invalid_operation', `${name} must be nonnegative`);
	return value;
}

/** Each tool keeps its own queue and persisted cache so audio and video analysis run in parallel. */
export function createAnalysisTool<Analysis>(tool: AnalysisTool<Analysis>) {
	const jobs = new Map<string, AnalysisJob<Analysis>>();
	let queue: Promise<void> = Promise.resolve();
	mediaCleanupHooks.add((mediaId) => {
		for (const [key, job] of jobs) {
			if (job.mediaId !== mediaId) continue;
			job.controller.abort();
			jobs.delete(key);
		}
	});

	function startJob(
		media: MediaMetadata,
		range: { start?: number; end?: number },
		key: string
	): AnalysisJob<Analysis> {
		const controller = new AbortController();
		const job: AnalysisJob<Analysis> = {
			mediaId: media.id,
			controller,
			progress: 0,
			settled: Promise.resolve()
		};
		job.settled = queue.then(async () => {
			try {
				controller.signal.throwIfAborted();
				const persisted = await loadPersistedAnalysis<Analysis>(tool.name, media.id, key);
				if (persisted) {
					job.analysis = persisted;
					job.progress = 1;
					return;
				}
				controller.signal.throwIfAborted();
				job.analysis = await tool.run(
					{ blob: await resolveMediaBlob(media), startSeconds: range.start, endSeconds: range.end },
					{ signal: controller.signal, onProgress: (progress) => (job.progress = progress) }
				);
				await savePersistedAnalysis(tool.name, media.id, key, job.analysis);
			} catch (error) {
				job.error = isAbortError(error)
					? 'cancelled'
					: error instanceof Error
						? error.message
						: String(error);
			}
		});
		queue = job.settled;
		return job;
	}

	return async (
		media: MediaMetadata,
		args: Record<string, unknown>
	): Promise<Record<string, unknown>> => {
		const start = optionalSeconds(args.start_seconds, 'start_seconds');
		const end = optionalSeconds(args.end_seconds, 'end_seconds');
		if (
			(end ?? media.duration) <= (start ?? 0) ||
			(media.duration > 0 && (end ?? 0) > media.duration)
		)
			throw new EditorAgentOperationError(
				'invalid_operation',
				`start_seconds and end_seconds must be a range within 0 to ${media.duration}`
			);
		const range = { start, end };
		const key = jobKey(media, range);
		let job = jobs.get(key);
		if (args.cancel === true) {
			if (!job || job.analysis) return { media_id: media.id, status: 'no_change' };
			job.controller.abort();
			jobs.delete(key);
			return { media_id: media.id, status: 'cancelled' };
		}
		if (!job) {
			job = startJob(media, range, key);
			jobs.set(key, job);
			for (const [oldKey, old] of jobs) {
				if (jobs.size <= MAX_CACHED) break;
				if (old.analysis) jobs.delete(oldKey);
			}
		}
		let timer: ReturnType<typeof setTimeout> | undefined;
		await Promise.race([
			job.settled,
			new Promise<void>((resolve) => (timer = setTimeout(resolve, WAIT_MS)))
		]);
		clearTimeout(timer);
		if (job.error !== undefined) {
			if (jobs.get(key) === job) jobs.delete(key);
			throw new EditorAgentOperationError(
				job.error === 'cancelled' ? 'cancelled' : 'analysis_failed',
				job.error === 'cancelled' ? `${tool.label} was cancelled` : job.error
			);
		}
		if (!job.analysis)
			return {
				media_id: media.id,
				status: 'running',
				progress: round(job.progress, 2),
				next: `Call ${tool.name} again with the same arguments for the result`
			};
		return {
			media_id: media.id,
			status: 'completed',
			...(await tool.record(job.analysis, media, args))
		};
	};
}

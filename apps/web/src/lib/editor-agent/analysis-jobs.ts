/* oxlint-disable anti-slop/no-unsafe-dictionary-type, anti-slop/no-runtime-typeof, anti-slop/no-unknown-parameters -- Agent arguments arrive as untrusted MCP JSON; this module checks each field before starting a job and answers with a JSON record. */
/**
 * Runs `audio_analyze` and `media_parts` for the connected agent. A short
 * source answers in the same request. A long one keeps running in its worker:
 * the same call reports progress and later returns the result, so no job id has
 * to be remembered.
 */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { isAbortError } from '#lib/errors.ts';
import type { AnalysisRunOptions } from '#lib/video-editor/media/analysis-worker-client.ts';
import { resolveMediaBlob } from '#lib/video-editor/media/import.svelte.ts';
import { EditorAgentOperationError } from './browser-relay';

export const MAX_RANGES = 60;
const MAX_CACHED = 24;
/** Shorter than the MCP server's own wait, so the agent reads progress instead of a pending request. */
const WAIT_MS = 8000;

interface AnalysisJob<Analysis> {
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

/** Decoding is heavy: jobs of every tool run one after another. */
let queue: Promise<void> = Promise.resolve();

/** The stored bytes and the range, so a replaced file is measured again. */
function jobKey(media: MediaMetadata, range: { start?: number; end?: number }): string {
	return JSON.stringify([
		media.id,
		media.fileSize,
		media.contentHash ?? media.fileLastModified ?? null,
		range.start ?? null,
		range.end ?? null
	]);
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

/** Each tool keeps its own results while the tab stays open. */
export function createAnalysisTool<Analysis>(tool: AnalysisTool<Analysis>) {
	const jobs = new Map<string, AnalysisJob<Analysis>>();

	function startJob(
		media: MediaMetadata,
		range: { start?: number; end?: number }
	): AnalysisJob<Analysis> {
		const controller = new AbortController();
		const job: AnalysisJob<Analysis> = { controller, progress: 0, settled: Promise.resolve() };
		job.settled = queue.then(async () => {
			try {
				controller.signal.throwIfAborted();
				job.analysis = await tool.run(
					{ blob: await resolveMediaBlob(media), startSeconds: range.start, endSeconds: range.end },
					{ signal: controller.signal, onProgress: (progress) => (job.progress = progress) }
				);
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
			job = startJob(media, range);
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

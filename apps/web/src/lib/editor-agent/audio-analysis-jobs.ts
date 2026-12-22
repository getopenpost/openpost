/* oxlint-disable anti-slop/no-unsafe-dictionary-type, anti-slop/no-runtime-typeof, anti-slop/no-unknown-parameters -- Agent arguments arrive as untrusted MCP JSON; this module checks each field before starting a job and answers with a JSON record. */
/**
 * Runs `audio_analyze` for the connected agent. A short source answers in the
 * same request. A long one keeps running in its worker: the same call reports
 * progress and later returns the result, so no job id has to be remembered.
 */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { isAbortError } from '#lib/errors.ts';
import { resolveMediaBlob } from '#lib/video-editor/media/import.svelte.ts';
import type {
	SourceAudioAnalysis,
	TimeRange
} from '#lib/video-editor/audio/source-analysis/source-audio.ts';
import { analyzeSourceAudio } from '#lib/video-editor/audio/source-analysis/source-audio-client.ts';
import { EditorAgentOperationError } from './browser-relay';

const MAX_BEEPS = 300;
const MAX_RANGES = 60;
const MAX_CACHED = 24;
/** Shorter than the MCP server's own wait, so the agent reads progress instead of a pending request. */
const WAIT_MS = 8000;

interface AudioJob {
	controller: AbortController;
	progress: number;
	settled: Promise<void>;
	analysis?: SourceAudioAnalysis;
	error?: string;
}

const jobs = new Map<string, AudioJob>();
/** Decoding is heavy: jobs run one after another. */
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

function round(value: number, digits: number): number {
	const scale = 10 ** digits;
	return Math.round(value * scale) / scale;
}

/** Keeps the longest ranges, in time order, as `[start, end]` pairs. */
function rangePairs(ranges: readonly TimeRange[]): Array<[number, number]> {
	return [...ranges]
		.sort((left, right) => right.end - right.start - (left.end - left.start))
		.slice(0, MAX_RANGES)
		.sort((left, right) => left.start - right.start)
		.map(({ start, end }) => [round(start, 1), round(end, 1)]);
}

function audioAnalysisRecord(analysis: SourceAudioAnalysis) {
	const { tempo, range, levels, beeps, silences, sounds } = analysis;
	return {
		range_seconds: [round(range.start, 1), round(range.end, 1)],
		bpm: tempo?.bpm ?? null,
		...(tempo && {
			bpm_confidence: tempo.confidence,
			...(tempo.alternatives.length > 0 && { bpm_alternatives: tempo.alternatives }),
			first_downbeat_seconds: round(tempo.firstDownbeatSeconds, 3),
			bpm_window_seconds: [round(tempo.window.start, 1), round(tempo.window.end, 1)]
		}),
		loudness: {
			integrated_lufs: analysis.integratedLufs === null ? null : round(analysis.integratedLufs, 1),
			window_seconds: round(levels.windowSeconds, 1),
			levels_lufs: levels.lufs.map((level) => Math.max(-90, Math.round(level)))
		},
		beeps: beeps.slice(0, MAX_BEEPS).map((beep) => ({
			time_seconds: round(beep.timeSeconds, 2),
			frequency_hz: Math.round(beep.frequencyHz)
		})),
		...(beeps.length > MAX_BEEPS && { beeps_total: beeps.length }),
		intervals: analysis.intervals.map((run) => ({
			period_seconds: round(run.periodSeconds, 2),
			start_seconds: round(run.startSeconds, 2),
			end_seconds: round(run.endSeconds, 2),
			count: run.count,
			missing: run.missing.map((time) => round(time, 2))
		})),
		quiet_below_lufs: round(analysis.quietBelowLufs, 1),
		silences: rangePairs(silences),
		...(silences.length > MAX_RANGES && { silences_total: silences.length }),
		sounds: rangePairs(sounds),
		...(sounds.length > MAX_RANGES && { sounds_total: sounds.length })
	};
}

function startJob(media: MediaMetadata, range: { start?: number; end?: number }): AudioJob {
	const controller = new AbortController();
	const job: AudioJob = { controller, progress: 0, settled: Promise.resolve() };
	job.settled = queue.then(async () => {
		try {
			controller.signal.throwIfAborted();
			job.analysis = await analyzeSourceAudio(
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

function optionalSeconds(value: unknown, name: string): number | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== 'number' || !Number.isFinite(value) || value < 0)
		throw new EditorAgentOperationError('invalid_operation', `${name} must be nonnegative`);
	return value;
}

export async function analyzeAudioForAgent(
	media: MediaMetadata,
	args: Record<string, unknown>
): Promise<Record<string, unknown>> {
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
			job.error === 'cancelled' ? 'Audio analysis was cancelled' : job.error
		);
	}
	if (!job.analysis)
		return {
			media_id: media.id,
			status: 'running',
			progress: round(job.progress, 2),
			next: 'Call audio_analyze again with the same arguments for the result'
		};
	return { media_id: media.id, status: 'completed', ...audioAnalysisRecord(job.analysis) };
}

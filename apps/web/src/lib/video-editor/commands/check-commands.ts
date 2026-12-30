/*
 * Read-only command `timeline.check`: inspects the active sequence for common
 * editing faults and returns findings with times, item ids, plain sentences,
 * skipped checks and safe fix commands.
 */
import { z } from 'zod';
import { m } from '#lib/paraglide/messages.js';
import { mediaRecovery } from '../media/media-recovery.svelte';
import { mediaPool } from '../media/pool.svelte';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { canCloseGapAtPosition } from '../timeline/actions/items';
import {
	checkTimeline,
	TIMELINE_CHECK_IDS,
	type TimelineCheckId,
	type TimelineCheckLimits,
	type TimelineCheckReport
} from '../timeline/check-timeline';
import {
	resolveLoadedTimelineCheckMeasurements,
	type TimelineCheckMeasurements
} from '../timeline/check-measurements-state';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { loadRecordingLevels, recordingLevels } from '../transcript/recording-levels.svelte';
import {
	loadTimelineTranscripts,
	transcriptWordsByMedia
} from '../transcript/timeline-transcript.svelte';
import { createCanvasTextMeasurer, type TextMeasurer } from '../typography/text-measurer';
import { isQuietAt } from '../transcript/sound-levels';
import { defineEditorCommand } from './types';

/** Measures sound and black edges only when the sequence holds clips to measure. */
export async function loadTimelineCheckMeasurements(options?: {
	includeBlackEdges?: boolean;
	edgeReadMs?: number;
}): Promise<TimelineCheckMeasurements> {
	const hasCheckableMedia = timelineStore.items.some(
		(item) =>
			(item.type === 'video' || item.type === 'audio') &&
			Boolean(item.mediaId) &&
			mediaPool.get(item.mediaId!) !== undefined
	);
	if (!hasCheckableMedia) {
		return {
			sourceSilencesByMedia: new Map(),
			sourceLoudnessByMedia: new Map(),
			clipBlackEdgesByItem: new Map()
		};
	}
	const mod = await import('../timeline/check-measurements');
	return mod.loadTimelineCheckMeasurements(options);
}

const checkIdSchema = z.enum(TIMELINE_CHECK_IDS);

const limitsSchema = z.strictObject({
	min_gap_frames: z.number().int().min(1).max(3000).optional(),
	min_clip_frames: z.number().int().min(1).max(300).optional(),
	max_cps: z.number().min(5).max(80).optional(),
	safe_margin_percent: z.number().min(0).max(40).optional(),
	min_silence_seconds: z.number().positive().max(60).optional(),
	max_volume_jump_db: z.number().positive().max(48).optional(),
	max_caption_drift_frames: z.number().int().min(0).max(300).optional(),
	max_scale_percent: z.number().min(100).max(1000).optional(),
	mid_word_margin_seconds: z.number().min(0).max(0.5).optional()
});

/** One longer look costs an agent less than asking again for every second of reading. */
const EDGE_READ_MS = 10_000;
const DEFAULT_CHECK_LIMIT = 7;
const MAX_CHECK_LIMIT = 100;

const checkArgs = z.strictObject({
	checks: z
		.array(checkIdSchema)
		.min(1)
		.max(TIMELINE_CHECK_IDS.length)
		.optional()
		.describe('Subset of checks to run; omit to run all checks'),
	limits: limitsSchema
		.optional()
		.describe(
			'Override thresholds such as min_clip_frames, max_cps, min_silence_seconds, max_volume_jump_db or max_scale_percent'
		),
	offset: z
		.number()
		.int()
		.nonnegative()
		.optional()
		.describe('Starting finding index for paging; default 0'),
	limit: z
		.number()
		.int()
		.min(1)
		.max(MAX_CHECK_LIMIT)
		.optional()
		.describe('Findings per page (1 to 100, default 7); check counts_by_check for totals')
});

let cachedCanvasMeasurer: TextMeasurer | null | undefined;

function getLiveTextMeasurer(): TextMeasurer | undefined {
	if (cachedCanvasMeasurer !== undefined) return cachedCanvasMeasurer ?? undefined;
	try {
		if (typeof OffscreenCanvas === 'function') {
			const ctx = new OffscreenCanvas(1, 1).getContext('2d');
			if (ctx) {
				cachedCanvasMeasurer = createCanvasTextMeasurer(ctx);
				return cachedCanvasMeasurer;
			}
		}
		if (typeof document !== 'undefined') {
			const ctx = document.createElement('canvas').getContext('2d');
			if (ctx) {
				cachedCanvasMeasurer = createCanvasTextMeasurer(ctx);
				return cachedCanvasMeasurer;
			}
		}
	} catch {
		// Headless environments without 2D canvas fall back to the deterministic measurer.
	}
	cachedCanvasMeasurer = null;
	return undefined;
}

export function runLiveTimelineCheck(options?: {
	checks?: readonly TimelineCheckId[];
	limits?: TimelineCheckLimits;
	textMeasurer?: TextMeasurer;
	measurements?: TimelineCheckMeasurements;
}): TimelineCheckReport {
	const mediaEntries = new Map(
		mediaPool.order.flatMap((id) => {
			const entry = mediaPool.entry(id);
			return entry ? [[id, entry] as const] : [];
		})
	);
	const offlineMediaIds = new Set(mediaRecovery.sourceIssues.map((issue) => issue.mediaId));
	const words = transcriptWordsByMedia(timelineStore.items, timelineStore.fps);
	const measurements =
		options?.measurements ??
		resolveLoadedTimelineCheckMeasurements(timelineStore.items, mediaEntries, timelineStore.fps);

	return checkTimeline({
		items: timelineStore.items,
		tracks: timelineStore.tracks,
		fps: timelineStore.fps,
		canvasWidth: sequenceStore.activeWidth,
		canvasHeight: sequenceStore.activeHeight,
		mediaEntries,
		offlineMediaIds,
		transcriptWordsByMedia: words,
		isQuietAt: (mediaId, seconds) => {
			const levels = recordingLevels(mediaId);
			return levels && isQuietAt(levels, seconds);
		},
		sourceSilencesByMedia: measurements.sourceSilencesByMedia,
		sourceLoudnessByMedia: measurements.sourceLoudnessByMedia,
		clipBlackEdgesByItem: measurements.clipBlackEdgesByItem,
		checks: options?.checks,
		limits: options?.limits,
		textMeasurer: options?.textMeasurer ?? getLiveTextMeasurer(),
		canCloseGap: canCloseGapAtPosition
	});
}

export const checkTimelineCommand = defineEditorCommand({
	id: 'timeline.check',
	label: m.video_editor_check_video,
	scope: 'timeline',
	description:
		'Read-only audit of the active sequence for gaps, short clips, text overlap/safe area/readability, mid-word cuts, speech overlap, silences, volume jumps, caption drift, source/missing/upscaled media and black edges. Returns counts_by_check and paged findings (offset/limit) with fixes.',
	keywords: ['audit', 'lint', 'verify', 'inspect', 'errors', 'quality', 'problems'],
	args: checkArgs,
	prepare: async (args) => {
		const includeBlackEdges = !args.checks || args.checks.includes('black_frames');
		await Promise.all([
			loadTimelineTranscripts(),
			loadTimelineCheckMeasurements({ includeBlackEdges, edgeReadMs: EDGE_READ_MS })
		]);
		if (!args.checks || args.checks.includes('mid_word_cut'))
			await loadRecordingLevels(
				transcriptWordsByMedia(timelineStore.items, timelineStore.fps).keys()
			);
	},
	run: (_ctx, args) => {
		const report = runLiveTimelineCheck({
			checks: args.checks,
			limits: args.limits
		});
		const offset = args.offset ?? 0;
		const limit = args.limit ?? DEFAULT_CHECK_LIMIT;
		const countsByCheck: Partial<Record<TimelineCheckId, number>> = {};
		for (let i = 0; i < report.findings.length; i++) {
			const check = report.findings[i]!.check;
			countsByCheck[check] = (countsByCheck[check] ?? 0) + 1;
		}
		const page = report.findings
			.slice(offset, offset + limit)
			.map(({ details: _details, ...rest }) => rest);
		const hasMore = offset + limit < report.findings.length;
		return {
			ok: true as const,
			changed: false,
			count: report.count,
			...(report.count > 0 && { counts_by_check: countsByCheck }),
			offset,
			has_more: hasMore,
			...(hasMore && { next_offset: offset + limit }),
			findings: page,
			...(report.skipped.length > 0 && {
				skipped: report.skipped.map(({ check, reason }) => ({ check, reason }))
			})
		};
	}
});

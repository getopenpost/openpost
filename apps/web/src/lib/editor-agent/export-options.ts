/**
 * Export options and preflight results for agents: the same settings, plan,
 * blockers and fixes the export dialog shows, in snake_case tool shapes.
 */
import { z } from 'zod';
import { EditorAgentOperationError, type EditorAgentRequest } from './browser-relay';
import type { ExportPreflightSettings } from '#lib/video-editor/media/export-preflight.ts';
import type { PreflightExportResult } from '#lib/video-editor/export/export-plan.ts';
import type { InstantBlocker, InstantFix } from '#lib/video-editor/export/instant-plan.ts';
import { exportReasons, type ExportReason } from '#lib/video-editor/export/export-fixes.ts';
import type { RenderAheadReadiness } from '#lib/video-editor/export/render-ahead/cached-export.ts';
import type { SpliceFix, SpliceRefusal } from '#lib/video-editor/export/splice-reasons.ts';
import type { Project } from '#lib/video-editor/project/types.ts';

export interface AgentExportOptions {
	settings: ExportPreflightSettings & {
		format: 'mp4' | 'mov' | 'webm' | 'mkv';
		range: { startFrame: number; endFrame: number };
	};
}

const exportArguments = z.object({
	format: z.enum(['mp4', 'mov', 'webm', 'mkv']).default('mp4'),
	codec: z.enum(['avc', 'hevc', 'vp9', 'av1']).optional(),
	quality: z.enum(['draft', 'standard', 'high']).default('standard'),
	width: z.number().int().min(16).max(7680).multipleOf(2).optional(),
	height: z.number().int().min(16).max(7680).multipleOf(2).optional(),
	start_frame: z.number().int().nonnegative().optional(),
	end_frame: z.number().int().positive().optional(),
	captions: z.enum(['burn', 'sidecar', 'embedded', 'none']).default('burn')
});

/** Parse `export_preflight` and `export_start` options against the sequence being exported. */
export function parseAgentExportOptions(
	args: EditorAgentRequest['arguments'],
	project: Project,
	durationInFrames: number
): AgentExportOptions {
	const parsed = exportArguments.safeParse(args);
	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		throw new EditorAgentOperationError(
			'invalid_operation',
			`${issue?.path.join('.') || 'arguments'}: ${issue?.message ?? 'invalid'}`
		);
	}
	const options = parsed.data;
	if ((options.width === undefined) !== (options.height === undefined))
		throw new EditorAgentOperationError('invalid_operation', 'width and height go together');
	const startFrame = options.start_frame ?? 0;
	const endFrame = options.end_frame ?? durationInFrames;
	if (endFrame <= startFrame)
		throw new EditorAgentOperationError('invalid_operation', 'end_frame must be after start_frame');
	return {
		settings: {
			format: options.format,
			codec: options.codec,
			quality: options.quality,
			width: options.width ?? project.metadata.width,
			height: options.height ?? project.metadata.height,
			subtitleMode: options.captions,
			range: { startFrame, endFrame }
		}
	};
}

function blockerRecord(blocker: InstantBlocker) {
	return {
		code: blocker.code,
		item_ids: blocker.itemIds,
		frame: blocker.frame ?? null,
		detail: blocker.detail ?? null
	};
}

/** One fix an agent can apply: an editor command, or export options to change. */
function fixRecord(fix: InstantFix | undefined) {
	switch (fix?.kind) {
		case 'close-gap':
			return { kind: 'close_gap', command: 'gap.close', arguments: { frame: fix.frame } };
		case 'use-source-size':
			return {
				kind: 'use_source_size',
				export_options: { width: fix.width, height: fix.height }
			};
		case 'set-canvas-size':
			return { kind: 'set_canvas_size', width: fix.width, height: fix.height };
		case 'use-source-codec':
			return { kind: 'use_source_codec', export_options: { codec: fix.codec } };
		case 'use-container':
			return { kind: 'use_container', export_options: { format: fix.format } };
		case 'use-sidecar-captions':
			return { kind: 'use_sidecar_captions', export_options: { captions: 'sidecar' } };
		case 'show-on-timeline':
			return { kind: 'inspect_items', ...listedItems(fix.itemIds) };
		default:
			return null;
	}
}

function spliceFixRecord(fix: SpliceFix | undefined) {
	switch (fix?.kind) {
		case 'use-standard-quality':
			return { kind: 'use_standard_quality' as const, export_options: { quality: 'standard' } };
		case 'use-high-quality':
			return { kind: 'use_high_quality' as const, export_options: { quality: 'high' } };
		case 'use-source-codec':
			return { kind: 'use_source_codec' as const, export_options: { codec: fix.codec } };
		case 'use-container':
			return { kind: 'use_container' as const, export_options: { format: fix.format } };
		case 'use-source-size':
			return {
				kind: 'use_source_size' as const,
				export_options: { width: fix.width, height: fix.height }
			};
		case 'show-on-timeline':
			return { kind: 'inspect_items' as const, ...listedItems(fix.itemIds) };
		default:
			return null;
	}
}

function spliceRefusalRecord(refusal: SpliceRefusal) {
	return {
		code: refusal.code,
		item_ids: refusal.itemIds,
		frame: refusal.frame ?? null,
		detail: refusal.detail ?? null,
		fix: spliceFixRecord(refusal.fix)
	};
}

/** Item ids listed per reason; the first ones are enough to find what it is about. */
const LISTED_ITEMS = 5;
/** More cuts than this are not moved to keyframes: that changes the edit to save little. */
const SNAPPED_CUTS = 20;

function listedItems(ids: readonly string[]) {
	const items = [...new Set(ids)];
	return {
		item_ids: items.slice(0, LISTED_ITEMS),
		...(items.length > LISTED_ITEMS && { item_count: items.length })
	};
}

/** One entry per code. A long edit has a reason for every cut, which nobody reads. */
function byCode<T extends { code: string; item_ids: string[] }>(records: readonly T[]) {
	return [...Map.groupBy(records, (record) => record.code).values()].map((same) => ({
		...same[0]!,
		...listedItems(same.flatMap((record) => record.item_ids)),
		...(same.length > 1 && { count: same.length })
	}));
}

interface AgentPreflightRecord {
	render_path: PreflightExportResult['plan']['kind'];
	can_export: boolean;
	duration_seconds: number;
	estimated_bytes: number;
	reencoded_seconds: number;
	kept_pictures_share: number;
	estimated_seconds?: number;
	prepared?: {
		ready_pieces: number;
		total_pieces: number;
		ready_frames: number;
		total_frames: number;
		ready_fraction: number;
		audio_ready: boolean;
	};
	blockers: Array<ReturnType<typeof blockerRecord> & { fix: ReturnType<typeof fixRecord> }>;
	splice_refusals: Array<ReturnType<typeof spliceRefusalRecord>>;
	audio_reencoded_because: Array<ReturnType<typeof blockerRecord>>;
	fixes: Array<
		| {
				kind: 'snap_cuts';
				command: 'cuts.snapToKeyframes';
				arguments: { cuts: Extract<ExportReason, { kind: 'cuts' }>['cuts'] };
				delta_seconds: number;
				item_ids: string[];
		  }
		| NonNullable<ReturnType<typeof fixRecord>>
		| NonNullable<ReturnType<typeof spliceFixRecord>>
	>;
	checks: Array<{ id: string; severity: string }>;
}

/** The `export_preflight` result: the path, why it is not instant, and how to make it so. */
export function agentPreflightRecord(
	result: PreflightExportResult,
	readiness?: RenderAheadReadiness
): AgentPreflightRecord {
	const { plan, splice } = result;
	const baseFixes = exportReasons(plan, Number.POSITIVE_INFINITY)
		.filter((reason) => reason.kind !== 'cuts' || reason.cuts.length <= SNAPPED_CUTS)
		.map((reason) =>
			reason.kind === 'cuts'
				? {
						kind: 'snap_cuts' as const,
						command: 'cuts.snapToKeyframes' as const,
						arguments: { cuts: reason.cuts },
						delta_seconds: reason.deltaSeconds,
						item_ids: reason.itemIds
					}
				: reason.kind === 'blocker'
					? fixRecord(reason.blocker.fix)
					: spliceFixRecord(reason.refusal.fix)
		)
		.filter((fix) => fix !== null);
	const seenFixKinds = new Set<string>(baseFixes.map((fix) => fix.kind));
	const spliceFixes = (splice?.refusals ?? [])
		.map((refusal) => spliceFixRecord(refusal.fix))
		.filter((fix): fix is NonNullable<typeof fix> => {
			if (fix === null || seenFixKinds.has(fix.kind)) return false;
			seenFixKinds.add(fix.kind);
			return true;
		});
	const prepared = readiness
		? {
				ready_pieces: readiness.readyPieces,
				total_pieces: readiness.totalPieces,
				ready_frames: readiness.readyFrames,
				total_frames: readiness.totalFrames,
				ready_fraction: Math.round(readiness.readyFraction * 1000) / 1000,
				audio_ready: readiness.audioReady
			}
		: undefined;
	const record: AgentPreflightRecord = {
		render_path: plan.kind,
		can_export: result.canExport,
		duration_seconds: plan.durationSeconds,
		estimated_bytes: result.estimatedFileSizeBytes,
		// Splicing keeps source pictures that the instant plan alone would encode again.
		reencoded_seconds: plan.reencodedSeconds * (1 - (splice?.keptShare ?? 0)),
		kept_pictures_share: splice ? splice.keptShare : plan.kind === 'render' ? 0 : 1,
		blockers: byCode(
			plan.blockers.map((blocker) => ({ ...blockerRecord(blocker), fix: fixRecord(blocker.fix) }))
		),
		splice_refusals: byCode((splice?.refusals ?? []).map(spliceRefusalRecord)),
		audio_reencoded_because: byCode(plan.audioPlan.reasons.map(blockerRecord)),
		fixes: [...baseFixes, ...spliceFixes],
		checks: result.checks
			.filter((check) => check.severity !== 'ok')
			.map((check) => ({ id: check.id, severity: check.severity }))
	};
	if (readiness && prepared) {
		record.estimated_seconds = Math.round(readiness.estimatedRemainingSeconds * 10) / 10;
		record.prepared = prepared;
	}
	return record;
}

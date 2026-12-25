/*
 * Read-only command `export.mapTime`: translate times or ranges from an older
 * finished export (e.g. review notes like "at 26:30 cut this") into where that
 * material sits on the current timeline, or report "removed".
 */
import { z } from 'zod';
import { m } from '#lib/paraglide/messages.js';
import { editorSession } from '../editor.svelte';
import {
	getCachedExportReceipts,
	listExportReceipts,
	mapExportRangeToTimeline,
	mapExportTimeToTimeline,
	parseExportTimeInput,
	type ExportReceiptMap
} from '../export/export-time-map';
import { mediaPool } from '../media/pool.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { commandFailure, defineEditorCommand } from './types';

const timeValue = z
	.union([z.number().min(0), z.string().min(1).max(40)])
	.describe('Seconds (e.g. 1590) or timecode (e.g. "26:30", "1:02:15", "00:26:30:00", "450f")');

const rangeValue = z.strictObject({
	start: timeValue,
	end: timeValue,
	note: z.string().max(240).optional()
});

const mapTimeArgs = z.strictObject({
	export: z
		.string()
		.min(1)
		.optional()
		.describe('Export id, file name or saved path; defaults to the latest finished export'),
	time: timeValue
		.optional()
		.describe('One time in the older export to locate on the current timeline'),
	times: z
		.array(timeValue)
		.min(1)
		.max(200)
		.optional()
		.describe('Multiple times in the older export'),
	ranges: z
		.array(rangeValue)
		.min(1)
		.max(200)
		.optional()
		.describe('One or more [start, end] ranges in the older export')
});

type MapTimeArgs = z.infer<typeof mapTimeArgs>;
const preparedReceipts = new WeakMap<MapTimeArgs, ExportReceiptMap[]>();

function summarizeReceipt(receipt: ExportReceiptMap) {
	return {
		export_id: receipt.exportId,
		file_name: receipt.fileName,
		saved_path: receipt.savedPath,
		exported_at: new Date(receipt.exportedAt).toISOString(),
		sequence_id: receipt.sequenceId,
		revision: receipt.revision,
		fps: receipt.fps,
		duration_seconds:
			Math.round(((receipt.endFrame - receipt.startFrame) / Math.max(1, receipt.fps)) * 1000) /
			1000,
		stretch_count: receipt.stretches.length
	};
}

function findReceipt(
	receipts: readonly ExportReceiptMap[],
	selector: string | undefined
): ExportReceiptMap | undefined {
	if (!selector) return receipts[0];
	const needle = selector.trim().toLowerCase();
	return (
		receipts.find((entry) => entry.exportId === selector) ??
		receipts.find((entry) => entry.fileName.toLowerCase() === needle) ??
		receipts.find((entry) => entry.savedPath.toLowerCase() === needle)
	);
}

interface MapTimeSuccessResult {
	ok: true;
	changed: false;
	export: ReturnType<typeof summarizeReceipt>;
	result?: ReturnType<typeof mapExportTimeToTimeline>;
	results?: ReturnType<typeof mapExportTimeToTimeline>[];
	ranges?: ReturnType<typeof mapExportRangeToTimeline>[];
}

export const mapExportTimeCommand = defineEditorCommand({
	id: 'export.mapTime',
	palette: false,
	label: m.video_editor_go_to_older_export_time,
	scope: 'timeline',
	description:
		'Map times or ranges from an older finished export onto the current timeline across later cuts, trims, moves and speed changes. Omit time, times and ranges to list saved export maps; export defaults to the latest. Read only; returns current item_id and frame or removed.',
	keywords: ['review', 'notes', 'timestamp', 'timecode', 'translate', 'older'],
	args: mapTimeArgs,
	enabled: () => editorSession.project !== null || m.video_editor_command_reason_unavailable(),
	prepare: async (args) => {
		const projectId = editorSession.project?.id;
		if (!projectId) return;
		preparedReceipts.set(args, await listExportReceipts(projectId));
	},
	run: (_ctx, args) => {
		const projectId = editorSession.project?.id;
		if (!projectId) {
			return commandFailure('unavailable', m.video_editor_command_reason_unavailable());
		}
		const receipts = preparedReceipts.get(args) ?? getCachedExportReceipts(projectId);
		if (args.time === undefined && args.times === undefined && args.ranges === undefined) {
			return {
				ok: true as const,
				changed: false,
				exports: receipts.map(summarizeReceipt)
			};
		}
		if (receipts.length === 0) {
			return commandFailure(
				'missing',
				'No saved export time maps exist for this project yet; finish an export first'
			);
		}
		const receipt = findReceipt(receipts, args.export);
		if (!receipt) {
			return commandFailure(
				'missing',
				`No export map matches "${args.export}". Available: ${receipts
					.slice(0, 5)
					.map((entry) => entry.fileName)
					.join(', ')}`
			);
		}

		const current = {
			items: timelineStore.items,
			tracks: timelineStore.tracks,
			fps: timelineStore.fps,
			mediaList: mediaPool.mediaList
		};

		const singleResult =
			args.time !== undefined
				? (() => {
						const frame = parseExportTimeInput(args.time, receipt.fps);
						if (frame === null) return { error: `invalid time "${args.time}"` };
						return { value: mapExportTimeToTimeline(receipt, frame, current) };
					})()
				: null;
		if (singleResult && singleResult.error) {
			return commandFailure('invalid-arguments', singleResult.error);
		}

		const results = [];
		for (let i = 0; i < (args.times?.length ?? 0); i++) {
			const raw = args.times![i]!;
			const frame = parseExportTimeInput(raw, receipt.fps);
			if (frame === null) {
				return commandFailure('invalid-arguments', `times[${i}]: invalid time "${raw}"`);
			}
			results.push(mapExportTimeToTimeline(receipt, frame, current));
		}

		const rangeResults = [];
		for (let i = 0; i < (args.ranges?.length ?? 0); i++) {
			const entry = args.ranges![i]!;
			const startFrame = parseExportTimeInput(entry.start, receipt.fps);
			const endFrame = parseExportTimeInput(entry.end, receipt.fps);
			if (startFrame === null || endFrame === null || endFrame <= startFrame) {
				return commandFailure(
					'invalid-arguments',
					`ranges[${i}]: start and end must be valid times with end after start`
				);
			}
			rangeResults.push(
				mapExportRangeToTimeline(receipt, startFrame, endFrame, current, entry.note)
			);
		}

		const response: MapTimeSuccessResult = {
			ok: true,
			changed: false,
			export: summarizeReceipt(receipt)
		};
		if (singleResult && 'value' in singleResult) response.result = singleResult.value;
		if (args.times) response.results = results;
		if (args.ranges) response.ranges = rangeResults;
		return response;
	}
});

/* oxlint-disable anti-slop/no-unsafe-dictionary-type, anti-slop/no-unknown-parameters -- Agent arguments arrive as untrusted MCP JSON; each field is checked before use, and the answer is a JSON record. */
/** What `media_parts` answers to the connected agent: a recording as numbered parts with a picture of each. */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import {
	SPARSE_SAMPLE_SECONDS,
	type SourceMotionAnalysis
} from '#lib/video-editor/media/source-motion/source-motion.ts';
import { analyzeSourceMotion } from '#lib/video-editor/media/source-motion/source-motion-client.ts';
import { joinShortParts } from '#lib/video-editor/media/source-motion/source-parts.ts';
import { createAnalysisTool, rangePairs, round } from './analysis-jobs';
import { EditorAgentOperationError } from './browser-relay';
import { renderSourceRows } from './storyboard-render';

/** Longer ranges use keyframes only: decoding every frame of an hour takes minutes. */
const MAX_EXACT_SECONDS = 1200;
const DEFAULT_MIN_SECONDS = 20;
const MAX_MIN_SECONDS = 600;

function wholeNumber(
	value: unknown,
	name: string,
	fallback: number,
	least: number,
	most: number
): number {
	const number = value ?? fallback;
	if (!Number.isSafeInteger(number) || Number(number) < least || Number(number) > most)
		throw new EditorAgentOperationError(
			'invalid_operation',
			`${name} must be a whole number from ${least} to ${most}`
		);
	return Number(number);
}

async function mediaPartsRecord(
	{ parts, range, sampleSeconds }: SourceMotionAnalysis,
	media: MediaMetadata,
	args: Record<string, unknown>
): Promise<Record<string, unknown>> {
	const minSeconds = wholeNumber(
		args.min_seconds,
		'min_seconds',
		DEFAULT_MIN_SECONDS,
		5,
		MAX_MIN_SECONDS
	);
	const long = joinShortParts(parts, minSeconds).filter(
		(part) => part.end - part.start >= minSeconds
	);
	const numbered = long
		.filter((part) => part.kind !== 'still')
		.map((part, index) => ({ ...part, number: index + 1 }));
	const rowsPerPage = media.height > media.width ? 5 : 10;
	const pages = Math.max(1, Math.ceil(numbered.length / rowsPerPage));
	const page = wholeNumber(args.page, 'page', 1, 1, pages);
	const shown = numbered.slice((page - 1) * rowsPerPage, page * rowsPerPage);
	return {
		range_seconds: [round(range.start, 1), round(range.end, 1)],
		page,
		pages,
		parts_total: numbered.length,
		parts: shown.map(({ number, kind, start, end, settled, pauses }) => ({
			part: number,
			...(kind === 'large' && { kind: 'large_change' }),
			start_seconds: round(start, 1),
			end_seconds: round(end, 1),
			in_seconds: round(settled.start, 1),
			out_seconds: round(settled.end, 1),
			usable_seconds: Math.floor(settled.end - settled.start),
			...(pauses.length > 0 && { pauses: rangePairs(pauses) })
		})),
		still: rangePairs(long.filter((part) => part.kind === 'still')),
		...(sampleSeconds > SPARSE_SAMPLE_SECONDS && {
			note: `Times are rough because this file has few keyframes. Ask for at most ${MAX_EXACT_SECONDS} seconds at a time for better ones`
		}),
		...(page < pages && { next: `Call again with page ${page + 1} to see the other parts` }),
		...(shown.length > 0 && (await renderSourceRows(media, shown)))
	};
}

export const mediaPartsForAgent = createAnalysisTool({
	name: 'media_parts',
	label: 'Splitting the recording',
	run: (request, options) =>
		analyzeSourceMotion({ ...request, maxExactSeconds: MAX_EXACT_SECONDS }, options),
	record: mediaPartsRecord
});

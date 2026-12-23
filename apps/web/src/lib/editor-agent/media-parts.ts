/* oxlint-disable anti-slop/no-unsafe-dictionary-type, anti-slop/no-unknown-parameters -- Agent arguments arrive as untrusted MCP JSON; each field is checked before use, and the answer is a JSON record. */
/** What `media_parts` answers to the connected agent: a recording as numbered parts with a picture of each. */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import {
	SPARSE_SAMPLE_SECONDS,
	type SourceMotionAnalysis
} from '#lib/video-editor/media/source-motion/source-motion.ts';
import { analyzeSourceMotion } from '#lib/video-editor/media/source-motion/source-motion-client.ts';
import {
	clipIn,
	joinShortParts,
	splitLongParts,
	stillStretches
} from '#lib/video-editor/media/source-motion/source-parts.ts';
import { createAnalysisTool, rangePairs, round } from './analysis-jobs';
import { EditorAgentOperationError } from './browser-relay';
import { renderSourceRows } from './storyboard-render';

/** Longer ranges use keyframes only: decoding every frame of an hour takes minutes. */
const MAX_EXACT_SECONDS = 1200;
/** Without a clip length, shorter parts are more noise than help. */
const DEFAULT_MIN_SECONDS = 20;
const MAX_CLIP_SECONDS = 600;
/** A part this much shorter than the clip is still shown: she may start a little early. */
const SHORTEST_CLIP = 0.85;
const MIN_STILL_SECONDS = 8;
/** More rows would make hands and small objects unreadable. */
const ROWS_PER_PAGE = 6;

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
	const clipSeconds =
		args.clip_seconds === undefined
			? null
			: wholeNumber(args.clip_seconds, 'clip_seconds', 0, 5, MAX_CLIP_SECONDS);
	const minSeconds = clipSeconds === null ? DEFAULT_MIN_SECONDS : clipSeconds * SHORTEST_CLIP;
	const long = joinShortParts(parts, minSeconds).filter(
		(part) => part.kind !== 'still' && part.end - part.start >= minSeconds
	);
	const numbered = splitLongParts(long, clipSeconds ?? Number.POSITIVE_INFINITY).map(
		(part, index) => ({
			...part,
			number: index + 1,
			clip: clipSeconds === null ? part.settled : clipIn(part, clipSeconds)
		})
	);
	const pages = Math.max(1, Math.ceil(numbered.length / ROWS_PER_PAGE));
	const page = wholeNumber(args.page, 'page', 1, 1, pages);
	const shown = numbered.slice((page - 1) * ROWS_PER_PAGE, page * ROWS_PER_PAGE);
	return {
		range_seconds: [round(range.start, 1), round(range.end, 1)],
		page,
		pages,
		parts_total: numbered.length,
		parts: shown.map(({ number, kind, start, end, clip, pauses, continues }) => {
			const stops = pauses.filter((pause) => pause.end > clip.start && pause.start < clip.end);
			return {
				part: number,
				...(kind === 'large' && { kind: 'large_change' }),
				...(continues && { continues: true }),
				clip: [round(clip.start, 1), round(clip.end, 1)],
				start_seconds: round(start, 1),
				end_seconds: round(end, 1),
				...(stops.length > 0 && { pauses: rangePairs(stops) })
			};
		}),
		still: rangePairs(stillStretches(parts, MIN_STILL_SECONDS)),
		...(sampleSeconds > SPARSE_SAMPLE_SECONDS && {
			note: `Times are rough because this file has few keyframes. Ask for at most ${MAX_EXACT_SECONDS} seconds at a time for better ones`
		}),
		...(page < pages && { next: `Call again with page ${page + 1} to see the other parts` }),
		...(shown.length > 0 &&
			(await renderSourceRows(
				media,
				shown.map(({ number, clip }) => ({ number, ...clip }))
			)))
	};
}

export const mediaPartsForAgent = createAnalysisTool({
	name: 'media_parts',
	label: 'Splitting the recording',
	run: (request, options) =>
		analyzeSourceMotion({ ...request, maxExactSeconds: MAX_EXACT_SECONDS }, options),
	record: mediaPartsRecord
});

/*
 * Agent command `timeline.place`: place 1 to 400 clips at exact times and
 * tracks with exact source ranges in one atomic undoable edit.
 */
import { z } from 'zod';
import { m } from '#lib/paraglide/messages.js';
import { findMissingFolderMediaMatches } from '../media/resolve-media-ref';
import {
	MAX_PLACE_ENTRIES,
	placeTimeline,
	type PlaceEntryInput,
	type PlaceProblem
} from '../timeline/actions/place-timeline';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { loadNumberedWords, numberedWords } from '../transcript/speech-workflow.svelte';
import { commandFailure, defineEditorCommand } from './types';

const mediaRef = z
	.string()
	.min(1)
	.describe('A media_id, or the file name or folder path of imported media');

const atSchema = z
	.union([
		z.number().min(0).describe('Timeline position in seconds'),
		z.literal('after').describe('Immediately after the previous entry'),
		z
			.string()
			.regex(/^after:.+/u, 'Use "after" or "after:<ref_or_name_or_index>"')
			.describe('Immediately after an earlier entry by ref, name or 0-based index'),
		z.strictObject({ seconds: z.number().min(0) }),
		z.strictObject({ frames: z.number().int().min(0) }),
		z.strictObject({
			after: z.union([z.number().int().min(0), z.string().min(1)]),
			gap_seconds: z.number().min(-3600).max(3600).optional(),
			gap_frames: z.number().int().min(-108000).max(108000).optional()
		})
	])
	.meta({ id: 'PlaceAt' });

const transformSchema = z
	.strictObject({
		x: z.number().finite().optional(),
		y: z.number().finite().optional(),
		width: z.number().finite().positive().optional(),
		height: z.number().finite().positive().optional(),
		scale: z.number().finite().positive().max(20).optional(),
		scaleX: z.number().finite().positive().max(20).optional(),
		scaleY: z.number().finite().positive().max(20).optional(),
		rotation: z.number().finite().optional(),
		opacity: z.number().min(0).max(1).optional()
	})
	.meta({ id: 'PlaceTransform' });

const overlapSchema = z.enum(['error', 'above']);

const placeEntrySchema = z.strictObject({
	ref: z
		.string()
		.min(1)
		.max(80)
		.optional()
		.describe('Short label so later entries can use at: { after: ref }'),
	media: mediaRef,
	words: z
		.string()
		.min(1)
		.optional()
		.describe(
			'Show it while these words are spoken, by number, such as "40-52". Replaces at and seconds; with seconds it only sets the start.'
		),
	in: z.number().min(0).optional().describe('Source start in seconds (default 0)'),
	out: z.number().positive().optional().describe('Source end in seconds (instead of seconds)'),
	seconds: z
		.number()
		.positive()
		.max(43_200)
		.optional()
		.describe('Timeline duration in seconds (instead of out)'),
	at: atSchema
		.optional()
		.describe(
			'Timeline start: seconds, { frames }, { seconds }, "after", or { after, gap_seconds? }. Defaults to 0 for entry 0 and "after" for later entries.'
		),
	track: z
		.string()
		.min(1)
		.optional()
		.describe('Target track label (V1, V2, A1), track id, track name, or "auto" (default)'),
	rate: z.number().min(0.1).max(16).optional().describe('Playback speed (default 1)'),
	volume_db: z.number().min(-60).max(12).optional().describe('Clip volume in dB (-60 to +12)'),
	fade_in: z.number().min(0).max(30).optional().describe('Fade in seconds'),
	fade_out: z.number().min(0).max(30).optional().describe('Fade out seconds'),
	transform: transformSchema
		.optional()
		.describe('Canvas position, size, scale, rotation or opacity'),
	fill: z.enum(['fit', 'fill', 'cover', 'contain']).optional().describe('Reframe inside canvas'),
	name: z.string().min(1).max(120).optional().describe('Clip label'),
	sound: z.boolean().optional().describe('Include clip sound (default true; false mutes the clip)'),
	overlap: overlapSchema.optional().describe('Override top-level overlap rule for this entry')
});

const placeArgs = z.strictObject({
	entries: z.array(placeEntrySchema).min(1).max(MAX_PLACE_ENTRIES),
	overlap: overlapSchema
		.optional()
		.describe(
			'On a named track, "error" (default) fails on overlap; "above" moves the clip to the next free track'
		)
});

type PlaceArgs = z.infer<typeof placeArgs>;
const preparedFolderMatches = new WeakMap<PlaceArgs, Map<string, string[]>>();
const MAX_REPORTED_PROBLEMS = 25;

/** Turns `words` into the frames they are spoken at, which cuts may have moved. */
function placeOnWords(entries: PlaceArgs['entries']) {
	const { fps } = timelineStore;
	const problems: PlaceProblem[] = [];
	const placed = entries.map(({ words: choice, ...entry }, index): PlaceEntryInput => {
		if (choice === undefined) return entry;
		if (entry.at !== undefined || entry.out !== undefined) {
			problems.push({ index, message: 'words already says when; leave out at and out' });
			return entry;
		}
		const named = numberedWords(choice);
		if (!named.ok) {
			problems.push({ index, message: named.message });
			return entry;
		}
		const start = Math.min(...named.words.map((word) => word.timelineStartFrame));
		const end = Math.max(...named.words.map((word) => word.timelineEndFrame));
		return { ...entry, at: { frames: start }, seconds: entry.seconds ?? (end - start) / fps };
	});
	return { entries: placed, problems };
}

function invalidPlan(problems: readonly PlaceProblem[]) {
	const shown = problems
		.slice(0, MAX_REPORTED_PROBLEMS)
		.map((problem) => `entries[${problem.index}]: ${problem.message}`);
	const rest = problems.length - shown.length;
	return commandFailure(
		'invalid-plan',
		`${shown.join('; ')}${rest > 0 ? `; and ${rest} more` : ''}`
	);
}

export const placeTimelineCommand = defineEditorCommand({
	id: 'timeline.place',
	label: m.video_editor_command_place,
	scope: 'timeline',
	description:
		'Place 1 to 400 clips in one undo step, each at a time or while numbered words are spoken (words: "40-52"), on a track, with a source range. overlap defaults to error on named tracks; above stacks onto free tracks. Use timeline.assemble for clips in a row with music.',
	keywords: ['bulk', 'insert', 'stack', 'broll', 'multitrack', 'cuts'],
	args: placeArgs,
	prepare: async (args) => {
		if (args.entries.some((entry) => entry.words)) await loadNumberedWords();
		const matches = await findMissingFolderMediaMatches(args.entries.map((entry) => entry.media));
		if (matches.size > 0) preparedFolderMatches.set(args, matches);
	},
	run: (_ctx, args) => {
		const { entries, problems } = placeOnWords(args.entries);
		if (problems.length > 0) return invalidPlan(problems);
		const result = placeTimeline({
			entries,
			overlap: args.overlap,
			folderMatches: preparedFolderMatches.get(args)
		});
		if (!result.ok) return invalidPlan(result.problems);
		return {
			ok: true as const,
			changed: true,
			itemIds: result.itemIds,
			entries: result.entries.map(({ id, name, start, end, track }) => ({
				id,
				name,
				start,
				end,
				track
			}))
		};
	}
});

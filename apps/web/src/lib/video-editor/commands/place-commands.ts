/*
 * Agent command `timeline.place`: place 1 to 400 clips at exact times and
 * tracks with exact source ranges in one atomic undoable edit.
 */
import { z } from 'zod';
import { m } from '#lib/paraglide/messages.js';
import { mediaTimelineKind } from '../media/media-drop-placement';
import { findMissingFolderMediaMatches, resolveProjectMediaRef } from '../media/resolve-media-ref';
import {
	MAX_PLACE_ENTRIES,
	placeTimeline,
	type PlaceEntryInput,
	type PlaceProblem
} from '../timeline/actions/place-timeline';
import { cueParts } from '../timeline/place-cues';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { loadNumberedWords, spokenFrames } from '../transcript/speech-workflow.svelte';
import { TIMELINE_INSPECT_HINT } from './reply-summary';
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
			'Show it while these words are spoken, by number, such as "40-52". Replaces at and seconds; with seconds it only sets the start. A shorter video waits on its last picture. It stays until the next one on its track when that starts within a second.'
		),
	cues: z
		.array(
			z.strictObject({
				seconds: z.number().min(0).describe('Moment in the file'),
				word: z.union([z.number().int().min(0), z.string().min(1)]).describe('Number of the word')
			})
		)
		.min(1)
		.max(60)
		.optional()
		.describe('Moments of a video that must land on a word; the parts between them are fitted'),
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

/** Between two graphics the footage under them would only flash by. */
const FLASH_SECONDS = 1;

interface SpokenPlan {
	entries: PlaceEntryInput[];
	/** For each planned entry, the one it was asked for in. */
	origins: number[];
	/** Asked entries that became one clip per part, and the seconds each waits for the speech. */
	fitted: Map<number, number>;
	problems: PlaceProblem[];
}

/** Turns `words` and `cues` into the frames they are spoken at, which cuts may have moved. */
function placeOnWords(
	entries: PlaceArgs['entries'],
	folderMatches: ReadonlyMap<string, string[]> | undefined
): SpokenPlan {
	const { fps } = timelineStore;
	const plan: SpokenPlan = { entries: [], origins: [], fitted: new Map(), problems: [] };
	const place = (index: number, entry: PlaceEntryInput) => {
		plan.entries.push(entry);
		plan.origins.push(index);
	};
	const spans = entries.map(({ words, track }) => {
		const range = words === undefined ? undefined : spokenFrames(words);
		return range?.ok ? { start: range.start, end: range.end, track } : null;
	});
	const until = (index: number) => {
		const { end, start, track } = spans[index]!;
		const next = Math.min(
			...spans.flatMap((span) =>
				span && span.track === track && span.start > start ? [span.start] : []
			)
		);
		return next > end && next - end < FLASH_SECONDS * fps ? next : end;
	};
	for (const [index, { words, cues, ...entry }] of entries.entries()) {
		const refuse = (message: string) => plan.problems.push({ index, message });
		if (words === undefined && cues === undefined) {
			place(index, entry);
			continue;
		}
		if (entry.at !== undefined || (words !== undefined && !cues && entry.out !== undefined)) {
			refuse('words already says when; leave out at and out');
			continue;
		}
		const spokenRange = words === undefined ? undefined : spokenFrames(words);
		if (spokenRange?.ok === false) {
			refuse(spokenRange.message);
			continue;
		}
		const range = spokenRange && { start: spokenRange.start, end: until(index) };
		const media = resolveProjectMediaRef(entry.media, folderMatches).media;
		const moves = media !== null && mediaTimelineKind(media) === 'video' && media.duration > 0;
		const seconds = range && (range.end - range.start) / fps;
		const start = entry.in ?? 0;
		const short = moves && seconds !== undefined && start + seconds > media.duration + 0.05;
		if (!cues && (!short || entry.seconds !== undefined || entry.rate !== undefined)) {
			place(index, {
				...entry,
				at: { frames: range!.start },
				seconds: entry.seconds ?? seconds
			});
			continue;
		}
		if (!moves) {
			// An unknown file is reported with the other problems of the plan.
			if (media) refuse('cues are for videos; a still has no moments');
			else place(index, { ...entry, at: 0 });
			continue;
		}
		if (entry.rate !== undefined || entry.seconds !== undefined) {
			refuse('cues set the pace; leave out rate and seconds');
			continue;
		}
		const spoken = (cues ?? []).map((cue) => ({ ...cue, at: spokenFrames(String(cue.word)) }));
		const unknown = spoken.find((cue) => !cue.at.ok)?.at;
		if (unknown?.ok === false) {
			refuse(unknown.message);
			continue;
		}
		const fit = cueParts({
			cues: spoken.flatMap(({ seconds, at }) => (at.ok ? [{ seconds, frame: at.start }] : [])),
			in: start,
			out: Math.min(entry.out ?? media.duration, media.duration),
			range: range && { from: range.start, to: range.end },
			fps
		});
		if (!fit.ok) {
			refuse(fit.message);
			continue;
		}
		const { fade_in, fade_out, out: _out, ...rest } = entry;
		for (const [position, part] of fit.parts.entries())
			place(index, {
				...rest,
				in: part.in,
				seconds: part.durationInFrames / fps,
				rate: part.rate,
				at: { frames: part.from },
				...(position === 0 && { fade_in }),
				...(position === fit.parts.length - 1 && { fade_out })
			});
		const waiting = fit.parts.filter((part) => part.waits);
		plan.fitted.set(
			index,
			waiting.reduce((sum, part) => sum + part.durationInFrames / fps, 0)
		);
	}
	if (plan.entries.length > MAX_PLACE_ENTRIES)
		plan.problems.push({
			index: entries.length - 1,
			message: `cues make ${plan.entries.length} clips; send at most ${MAX_PLACE_ENTRIES} in one action`
		});
	return plan;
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
		'Place 1 to 2000 clips in one undo step, each at a time or while numbered words are spoken (words: "40-52"), on a track, with a source range. cues puts moments of a video on words. overlap defaults to error on named tracks; above stacks onto free tracks. For clips in a row use timeline.assemble.',
	keywords: [
		'bulk',
		'insert',
		'stack',
		'broll',
		'multitrack',
		'cuts',
		'sync',
		'graphics',
		'timing'
	],
	args: placeArgs,
	prepare: async (args) => {
		if (args.entries.some((entry) => entry.words || entry.cues)) await loadNumberedWords();
		const matches = await findMissingFolderMediaMatches(args.entries.map((entry) => entry.media));
		if (matches.size > 0) preparedFolderMatches.set(args, matches);
	},
	run: (_ctx, args) => {
		const folderMatches = preparedFolderMatches.get(args);
		const plan = placeOnWords(args.entries, folderMatches);
		if (plan.problems.length > 0) return invalidPlan(plan.problems);
		const result = placeTimeline({ entries: plan.entries, overlap: args.overlap, folderMatches });
		if (!result.ok)
			return invalidPlan(
				result.problems.map(({ index, message }) => ({ index: plan.origins[index]!, message }))
			);
		const placed = Map.groupBy(result.entries, (_entry, index) => plan.origins[index]!);
		const compactEntries = [...placed].map(([origin, parts]) => {
			const { id, name, start, track } = parts[0]!;
			const waits = plan.fitted.get(origin);
			return {
				id,
				name,
				start,
				end: parts.at(-1)!.end,
				track,
				...(waits !== undefined && {
					clips: parts.length,
					waits_seconds: Math.round(waits * 10) / 10
				})
			};
		});
		if (compactEntries.length <= 15) {
			return {
				ok: true as const,
				changed: true,
				itemIds: result.itemIds,
				entries: compactEntries
			};
		}
		return {
			ok: true as const,
			changed: true,
			count: compactEntries.length,
			tracks: [...new Set(compactEntries.map((entry) => entry.track))],
			firstEntries: compactEntries.slice(0, 3),
			lastEntries: compactEntries.slice(-2),
			inspect: TIMELINE_INSPECT_HINT
		};
	}
});

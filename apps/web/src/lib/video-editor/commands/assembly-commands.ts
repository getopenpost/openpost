/*
 * Agent commands that build an edit in bulk: files from the connected folder
 * and a whole timeline from one list of segments.
 */
import { z } from 'zod';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { getWorkspaceRoot } from '@openpost/editor-shared/workspace';
import { m } from '#lib/paraglide/messages.js';
import { toUserMessage } from '#lib/errors.ts';
import { editorSession } from '../editor.svelte';
import {
	findFolderMediaMatches,
	folderErrorMessage,
	importFolderFiles,
	listFolderMedia
} from '../media/folder-media';
import {
	MAX_ORGANIZE_MOVES,
	formatOrganizeProblems,
	organizeFolderFiles
} from '../media/folder-organize';
import { mediaPool } from '../media/pool.svelte';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import {
	ASSEMBLY_POSITIONS,
	assembleTimeline,
	type AssemblyLook,
	type AssemblyMusic,
	type AssemblySegment,
	type AssemblyTimer
} from '../timeline/actions/assemble-timeline';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { DISC_COLORS, TIMER_STYLES } from '../timers/timer';
import { transitionCatalog } from '../transitions/catalog';
import { commandFailure, defineEditorCommand } from './types';

const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must be a #rrggbb colour');
const seconds = z.number().positive().max(43_200);
const position = z.enum(ASSEMBLY_POSITIONS);
const mediaRef = z
	.string()
	.min(1)
	.describe('A media_id, or the file name or folder path of imported media');

const timerOptions = z.strictObject({
	style: z.enum(TIMER_STYLES).optional().describe('Default disc'),
	color: hexColor.optional().describe('Ring colour'),
	position: position.optional(),
	size: z.number().min(40).max(2000).optional().describe('Canvas pixels'),
	beeps: z.boolean().optional().describe('Three beeps in the last three seconds'),
	every: seconds
		.optional()
		.describe('Restart the countdown every this many seconds over one uncut clip')
});
// Shapes used in several places carry an id, so the schema agents read defines each one once.
const timer = z.union([z.boolean(), timerOptions]).meta({ id: 'Timer' });
const text = z
	.union([
		z.string().min(1).max(500),
		z.strictObject({
			text: z.string().min(1).max(500),
			position: position.optional(),
			size: z.number().min(8).max(600).optional(),
			color: hexColor.optional(),
			seconds: seconds.optional().describe('How long it stays; default the whole segment')
		})
	])
	.meta({ id: 'Text' });
const transition = z
	.union([
		z.literal('none'),
		z.strictObject({ type: z.string().min(1), seconds: z.number().min(0.1).max(5).optional() })
	])
	.meta({ id: 'Transition' });
const edge = z.number().min(0).max(0.95).optional();
const crop = z
	.strictObject({ left: edge, right: edge, top: edge, bottom: edge })
	.meta({ id: 'Crop', description: 'Fractions of the picture removed on each side' });
const preview = z
	.strictObject({
		seconds,
		grayscale: z.boolean().optional(),
		timer: timer.optional(),
		text: text.optional(),
		crop: crop.optional(),
		background: z.string().optional().describe('Behind a cropped preview: #rrggbb or an image')
	})
	.meta({ id: 'Preview' });

const segment = z.strictObject({
	name: z.string().min(1).max(120).optional().describe('Chapter and clip name'),
	media: mediaRef.optional(),
	in: z.number().min(0).optional().describe('Start in the source, seconds'),
	seconds: seconds.optional().describe('Length on the timeline'),
	out: z.number().positive().optional().describe('End in the source, instead of seconds'),
	slate: hexColor.optional().describe('A plain colour instead of media'),
	grayscale: z.boolean().optional(),
	crop: crop.optional(),
	background: z.string().optional(),
	preview: z
		.union([z.literal(false), z.number().positive().max(600), preview])
		.optional()
		.describe('Show the opening of this clip first; false turns off the default'),
	timer: timer.optional(),
	text: text.optional(),
	transition: transition.optional().describe('Into this segment'),
	sound: z.number().min(0).max(1).optional().describe('Own sound of the clip'),
	fadeIn: z.number().min(0).max(30).optional(),
	fadeOut: z.number().min(0).max(30).optional()
});

const musicEdge = z
	.union([z.number().min(0), z.string().min(1)])
	.optional()
	.describe('Seconds in the edit or a segment name');
const music = z.strictObject({
	media: z.union([mediaRef, z.array(mediaRef).min(1).max(100)]),
	in: z.number().min(0).optional().describe('Start this far into each file, for long mixes'),
	from: musicEdge.describe('Seconds in the edit or the segment name where it starts; default 0'),
	to: musicEdge.describe('Seconds in the edit or the segment name where it stops; default the end'),
	volume: z.number().min(0).max(1).optional(),
	crossfade: z.number().min(0).max(15).optional(),
	fadeIn: z.number().min(0).max(30).optional(),
	fadeOut: z.number().min(0).max(30).optional()
});

const assembleArgs = z.strictObject({
	segments: z.array(segment).min(1).max(400),
	music: z.array(music).max(20).optional(),
	defaults: z
		.strictObject({
			media: mediaRef.optional(),
			seconds: seconds.optional(),
			preview: z.union([z.number().positive().max(600), preview]).optional(),
			timer: timer.optional(),
			transition: transition.optional(),
			sound: z.number().min(0).max(1).optional()
		})
		.optional()
		.describe('Used by every segment that does not set the field itself'),
	mode: z
		.enum(['new', 'replace', 'append'])
		.optional()
		.describe('new (default) needs an empty sequence')
});
type AssembleArgs = z.infer<typeof assembleArgs>;
type TimerInput = z.infer<typeof timer>;
type TextInput = z.infer<typeof text>;
type TransitionInput = z.infer<typeof transition>;

/** Collects every problem so an agent fixes a long list in one round. */
class PlanProblems {
	readonly list: string[] = [];
	add(where: string, problem: string): void {
		this.list.push(`${where}: ${problem}`);
	}
}

const MAX_REPORTED_PROBLEMS = 12;
const WORK_RING = DISC_COLORS.ring;
const PREVIEW_RING = '#d0233d';
const preparedFolderMatches = new WeakMap<AssembleArgs, Map<string, string[]>>();

function collectMediaReferences(args: AssembleArgs): string[] {
	const references = new Set<string>();
	const addBackground = (value: string | undefined) => {
		if (value && !hexColor.safeParse(value).success) references.add(value);
	};
	if (args.defaults?.media) references.add(args.defaults.media);
	if (args.defaults?.preview instanceof Object) addBackground(args.defaults.preview.background);
	for (const entry of args.segments) {
		if (entry.media) references.add(entry.media);
		addBackground(entry.background);
		if (entry.preview instanceof Object) addBackground(entry.preview.background);
	}
	for (const bed of args.music ?? []) {
		for (const ref of Array.isArray(bed.media) ? bed.media : [bed.media]) references.add(ref);
	}
	return [...references];
}

/** Project media by id, by path in the connected folder, or by file name, which can be shared. */
function projectMedia(reference: string): MediaMetadata[] {
	const direct = mediaPool.get(reference);
	if (direct) return [direct];
	const wanted = reference.normalize('NFC');
	const all = mediaPool.order.flatMap((id) => mediaPool.get(id) ?? []);
	const atPath = all.filter((media) => media.sourcePath?.normalize('NFC') === wanted);
	return atPath.length ? atPath : all.filter((media) => media.fileName.normalize('NFC') === wanted);
}

function resolveMedia(
	reference: string,
	where: string,
	problems: PlanProblems,
	folderMatches?: Map<string, string[]>
): MediaMetadata | null {
	const named = projectMedia(reference);
	if (named.length === 1 && named[0]) return named[0];
	const matchedPaths = folderMatches?.get(reference);
	problems.add(
		where,
		named.length > 1
			? `several files are named "${reference}"; use the media_id or folder path`
			: matchedPaths && matchedPaths.length === 1
				? `"${reference}" is not in the project, but "${matchedPaths[0]}" is in the connected folder; call media.importFolder first`
				: matchedPaths && matchedPaths.length > 1
					? `"${reference}" is not in the project, but matching files exist in the connected folder (${matchedPaths.join(', ')}); call media.importFolder first`
					: `"${reference}" is not in the project; media_library lists it, media.importFolder adds files`
	);
	return null;
}

function timerPlan(input: TimerInput | undefined, ring: string): AssemblyTimer | undefined {
	if (!input) return undefined;
	const options = input === true ? {} : input;
	return {
		settings: {
			style: options.style ?? 'disc',
			direction: 'down',
			format: 'seconds',
			progressColor: options.color ?? ring,
			warningSound: options.beeps ?? true
		},
		size: options.size,
		position: options.position ?? 'bottom-left',
		everySeconds: options.every
	};
}

function textPlan(input: TextInput | undefined, slate: boolean) {
	if (!input) return undefined;
	const options = input instanceof Object ? input : { text: input };
	return {
		text: options.text,
		position: options.position ?? (slate ? ('center' as const) : ('bottom-right' as const)),
		size: options.size ?? Math.round(sequenceStore.activeHeight * (slate ? 0.13 : 0.09)),
		color: options.color ?? '#ffffff',
		seconds: options.seconds
	};
}

function buildSegments(
	args: AssembleArgs,
	problems: PlanProblems,
	folderMatches?: Map<string, string[]>
): AssemblySegment[] {
	const defaults = args.defaults ?? {};
	const planned: AssemblySegment[] = [];
	const catalog = transitionCatalog();
	const knownTransitions = new Set(catalog.all.map((entry) => entry.id));
	const checkTransition = (value: TransitionInput | undefined, where: string): void => {
		if (!value || value === 'none' || knownTransitions.has(value.type)) return;
		const common = catalog.curated.map((entry) => entry.id).join(', ');
		problems.add(where, `unknown transition "${value.type}"; use one of ${common}`);
	};
	checkTransition(defaults.transition, 'defaults');
	args.segments.forEach((entry, index) => {
		const where = `segments[${index}]${entry.name ? ` "${entry.name}"` : ''}`;
		const name = entry.name ?? `${index + 1}`;
		const chosen = entry.transition ?? defaults.transition;
		const joined =
			chosen && chosen !== 'none'
				? { presentation: chosen.type, seconds: chosen.seconds ?? 0.5 }
				: undefined;
		checkTransition(entry.transition, where);

		if (entry.slate) {
			if (entry.media) problems.add(where, 'use media or slate, not both');
			const length = entry.seconds ?? defaults.seconds;
			if (length === undefined) {
				problems.add(where, 'a slate needs seconds');
				return;
			}
			planned.push({
				name,
				source: { color: entry.slate },
				seconds: length,
				look: { grayscale: false },
				sound: 0,
				timer: timerPlan(entry.timer, WORK_RING),
				text: textPlan(entry.text, true),
				transition: joined,
				fadeInSeconds: entry.fadeIn,
				fadeOutSeconds: entry.fadeOut,
				chapter: entry.name !== undefined
			});
			return;
		}

		const reference = entry.media ?? defaults.media;
		if (!reference) {
			problems.add(where, 'needs media (or defaults.media) or slate');
			return;
		}
		const media = resolveMedia(reference, where, problems, folderMatches);
		if (!media) return;
		const inSeconds = entry.in ?? 0;
		const length =
			entry.seconds ?? (entry.out === undefined ? defaults.seconds : entry.out - inSeconds) ?? 0;
		if (length <= 0) {
			problems.add(where, 'needs seconds, or out later than in');
			return;
		}
		if (entry.seconds !== undefined && entry.out !== undefined)
			problems.add(where, 'use seconds or out, not both');
		const still = media.tags.includes('image');
		if (!still && media.duration > 0 && inSeconds + length > media.duration + 0.05)
			problems.add(
				where,
				`ends at ${(inSeconds + length).toFixed(2)} s, past the end of the source (${media.duration.toFixed(2)} s)`
			);

		const lookOf = (options: {
			grayscale?: boolean;
			crop?: z.infer<typeof crop>;
			background?: string;
		}): AssemblyLook => {
			const look: AssemblyLook = { grayscale: options.grayscale ?? false };
			if (options.crop) {
				const { left = 0, right = 0, top = 0, bottom = 0 } = options.crop;
				if (left + right >= 0.95 || top + bottom >= 0.95)
					problems.add(where, 'the crop leaves no picture');
				look.crop = { left, right, top, bottom };
			}
			if (options.background) {
				if (hexColor.safeParse(options.background).success)
					look.background = { color: options.background };
				else {
					const image = resolveMedia(
						options.background,
						`${where} background`,
						problems,
						folderMatches
					);
					if (image) look.background = { media: image };
				}
			}
			return look;
		};

		const wanted = entry.preview ?? defaults.preview;
		const teaser = wanted instanceof Object ? wanted : wanted ? { seconds: wanted } : undefined;
		if (teaser) {
			if (!still && media.duration > 0 && inSeconds + teaser.seconds > media.duration + 0.05)
				problems.add(where, 'the preview runs past the end of the source');
			planned.push({
				name,
				source: { media, inSeconds },
				seconds: teaser.seconds,
				look: lookOf({ ...teaser, grayscale: teaser.grayscale ?? true }),
				sound: 0,
				timer: timerPlan(teaser.timer ?? true, PREVIEW_RING),
				text: textPlan(teaser.text, false),
				transition: joined,
				fadeInSeconds: entry.fadeIn,
				chapter: true
			});
		}
		planned.push({
			name,
			source: { media, inSeconds },
			seconds: length,
			look: lookOf(entry),
			sound: entry.sound ?? defaults.sound ?? 0,
			timer: timerPlan(entry.timer ?? (teaser ? true : defaults.timer), WORK_RING),
			text: textPlan(entry.text, false),
			transition: joined,
			fadeInSeconds: teaser ? undefined : entry.fadeIn,
			fadeOutSeconds: entry.fadeOut,
			chapter: !teaser && entry.name !== undefined
		});
	});
	return planned;
}

function buildMusic(
	args: AssembleArgs,
	segments: AssemblySegment[],
	problems: PlanProblems,
	folderMatches?: Map<string, string[]>
): AssemblyMusic[] {
	const starts: { name: string; at: number }[] = [];
	let total = 0;
	for (const entry of segments) {
		starts.push({ name: entry.name, at: total });
		total += entry.seconds;
	}
	return (args.music ?? []).map((bed, index) => {
		const where = `music[${index}]`;
		const moment = (value: number | string | undefined, fallback: number): number => {
			if (value === undefined) return fallback;
			if (!Number.isNaN(Number(value))) return Math.min(total, Number(value));
			const start = starts.find((entry) => entry.name === value);
			if (!start) problems.add(where, `no segment is named "${value}"`);
			return start?.at ?? fallback;
		};
		const fromSeconds = moment(bed.from, 0);
		const toSeconds = moment(bed.to, total);
		if (toSeconds <= fromSeconds) problems.add(where, 'ends before it starts');
		const references = Array.isArray(bed.media) ? bed.media : [bed.media];
		const inSeconds = bed.in ?? 0;
		return {
			inSeconds,
			media: references.flatMap((reference) => {
				const media = resolveMedia(reference, where, problems, folderMatches);
				if (media && !media.hasAudio && !media.tags.includes('audio'))
					problems.add(where, `"${reference}" has no sound`);
				if (media && inSeconds >= media.duration)
					problems.add(where, `"${reference}" is only ${media.duration.toFixed(1)} s long`);
				return media ? [media] : [];
			}),
			fromSeconds,
			toSeconds,
			volume: bed.volume ?? 1,
			crossfadeSeconds: bed.crossfade ?? 2,
			fadeInSeconds: bed.fadeIn ?? 0,
			fadeOutSeconds: bed.fadeOut ?? 2
		};
	});
}

const assembleCommand = defineEditorCommand({
	id: 'timeline.assemble',
	label: m.video_editor_command_assemble,
	scope: 'timeline',
	description:
		'Build a whole edit from an ordered list of segments in one step: clips cut from sources (in + seconds) or slates, each with an optional preview (the opening of the clip shown first in black and white with its own countdown), timer, text and transition, plus music that repeats until its range is full. Named segments become chapters. The reply lists every segment with its start, and clipSound says whether the recordings themselves are heard. All problems are reported together and nothing changes until the list is valid.',
	args: assembleArgs,
	enabled: (_ctx, args) =>
		args.mode === 'replace' ||
		args.mode === 'append' ||
		timelineStore.items.length === 0 ||
		m.video_editor_command_reason_assemble_mode(),
	prepare: async (args) => {
		if (!getWorkspaceRoot()) return;
		const missing = collectMediaReferences(args).filter((ref) => projectMedia(ref).length === 0);
		if (missing.length === 0) return;
		const matches = await findFolderMediaMatches(missing);
		if (matches.size > 0) preparedFolderMatches.set(args, matches);
	},
	run: (_ctx, args) => {
		const folderMatches = preparedFolderMatches.get(args);
		const problems = new PlanProblems();
		const segments = buildSegments(args, problems, folderMatches);
		const beds = buildMusic(args, segments, problems, folderMatches);
		if (problems.list.length) {
			const shown = problems.list.slice(0, MAX_REPORTED_PROBLEMS);
			const rest = problems.list.length - shown.length;
			return commandFailure(
				'invalid-plan',
				`${shown.join('; ')}${rest > 0 ? `; and ${rest} more` : ''}`
			);
		}
		const receipt = assembleTimeline({
			segments,
			music: beds,
			startFrame: args.mode === 'append' ? timelineStore.maxItemEndFrame : 0,
			replace: args.mode === 'replace'
		});
		return { ok: true as const, changed: true, ...receipt };
	}
});

const listFolderCommand = defineEditorCommand({
	id: 'media.listFolder',
	label: m.video_editor_command_list_folder,
	scope: 'global',
	description:
		'List the files and subfolders of the folder the user connected, including files not imported yet, with kind (video, audio, image, or other), size_mb, modified_at, and media_id when already imported. Set include_other_files true to include non-media files such as documents. Reports truncated when a limit cuts the list. Read only.',
	exclusive: true,
	args: z.strictObject({
		path: z.string().max(500).optional().describe('A subfolder; default the whole folder'),
		include_other_files: z
			.boolean()
			.optional()
			.describe('Also list non-media files such as documents or notes; default false')
	}),
	run: async (_ctx, args) => {
		try {
			const listing = await listFolderMedia(args.path ?? '', {
				includeOtherFiles: args.include_other_files
			});
			return { ok: true as const, ...listing };
		} catch (error) {
			return commandFailure(
				'failed',
				folderErrorMessage(error, m.video_editor_media_import_failed())
			);
		}
	}
});

const importFolderArgs = z
	.strictObject({
		path: z
			.string()
			.max(500)
			.optional()
			.describe('A folder (or file) path relative to the connected folder; "" imports the root'),
		paths: z
			.array(z.string().min(1).max(500))
			.min(1)
			.max(100)
			.optional()
			.describe('File or folder paths relative to the connected folder')
	})
	.refine(
		(value) => value.path !== undefined || (value.paths !== undefined && value.paths.length > 0),
		{ message: 'pass path or paths' }
	);

const importFolderCommand = defineEditorCommand({
	id: 'media.importFolder',
	label: m.video_editor_import_media,
	scope: 'global',
	description:
		'Add media files from the connected folder to the project by file path or folder path (all media in that folder). Files stay where they are and are not copied. Earlier imports are reused. Returns media_id per imported path and lists failed paths separately instead of failing the whole call.',
	exclusive: true,
	args: importFolderArgs,
	enabled: () => editorSession.project !== null || m.video_editor_command_reason_unavailable(),
	run: async (_ctx, args) => {
		const projectId = editorSession.project?.id;
		if (!projectId)
			return commandFailure('unavailable', m.video_editor_command_reason_unavailable());
		try {
			const result = await importFolderFiles(projectId, {
				path: args.path,
				paths: args.paths
			});
			return {
				ok: true as const,
				...result,
				changed: result.imported.length > 0
			};
		} catch (error) {
			return commandFailure(
				'failed',
				folderErrorMessage(error, m.video_editor_media_import_failed())
			);
		}
	}
});

const organizeFolderArgs = z.strictObject({
	moves: z
		.array(
			z.strictObject({
				from: z
					.string()
					.min(1)
					.max(500)
					.describe('Current file path relative to the connected folder'),
				to: z
					.string()
					.min(1)
					.max(500)
					.describe('New file path, or a subfolder path ending in / to keep the file name')
			})
		)
		.min(1)
		.max(MAX_ORGANIZE_MOVES)
});

const organizeFolderCommand = defineEditorCommand({
	id: 'media.organizeFolder',
	label: m.video_editor_command_organize_folder,
	scope: 'global',
	description:
		'Move or rename 1 to 200 files inside the connected folder. Missing subfolders are created; a to ending in / keeps the file name. The whole list is checked before any file moves, and nothing is overwritten or deleted. Clips of every project in this folder keep working. Editor undo does not move files back: send the reverse moves. Refused: folders, hidden paths, the editor folders projects, media and content, a changed extension, a file used by a project outside this folder (used_by_other_projects), a file still being prepared (file_in_use) and any move during an export (export_running). If a move fails midway, the reply has completed false with moved, failed and remaining.',
	exclusive: true,
	args: organizeFolderArgs,
	run: async (_ctx, args) => {
		try {
			const result = await organizeFolderFiles(args.moves);
			if (!result.ok) {
				return commandFailure('invalid-plan', formatOrganizeProblems(result.problems));
			}
			return {
				...result,
				changed: result.updated_media_ids.length > 0
			};
		} catch (error) {
			return commandFailure(
				'failed',
				folderErrorMessage(error, m.video_editor_folder_organize_failed())
			);
		}
	}
});

export const assemblyCommands = [
	assembleCommand,
	listFolderCommand,
	importFolderCommand,
	organizeFolderCommand
];

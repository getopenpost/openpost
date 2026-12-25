/*
 * Camera groups: several recordings of one moment, cut like a live show. The
 * Cameras view, the menus and agents all run these commands.
 */
import { z } from 'zod';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { m } from '#lib/paraglide/messages.js';
import { isAbortError, toUserMessage } from '#lib/errors.ts';
import { runSoundSync } from '../audio/sync/run-sound-sync';
import type { SyncMediaResult } from '../audio/sync/types';
import { editorSelection } from '../editor-selection.svelte';
import { mediaTaskId, mediaTasks } from '../media/media-tasks.svelte';
import { mediaPool } from '../media/pool.svelte';
import { findAngle, windowAt, type GroupAngle } from '../multicam/angles';
import {
	beatsOf,
	channelMicrophonesOf,
	microphonesOf,
	runSeconds,
	runTimes,
	type AutoCutOptions,
	type SpeakerSourceMapping
} from '../multicam/auto-cuts';
import { cutsBySpeaker, cutsInTurn, everySeconds } from '../multicam/auto-switch';
import { camerasView } from '../multicam/cameras-view.svelte';
import { describeCameras, roundSeconds as round } from '../multicam/describe';
import {
	angleHasSound,
	buildCameraGroup,
	cameraPieceAt,
	cameraRun,
	createCameraGroup,
	flattenCameras,
	groupOf,
	piecesAreLocked,
	setCameraCuts,
	setCameraSound,
	switchCamera,
	type CameraFallback,
	type CameraRun,
	type CameraSource
} from '../multicam/multicam-actions';
import type { TimelineItem } from '../project/types';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import {
	commandFailure,
	defineEditorCommand,
	type EditorCommandContext,
	type EditorCommandFailure
} from './types';

export const MAX_ANGLES = 9;

const id = z.string().min(1);
const angleRef = z
	.union([z.number().int().min(1).max(99), z.string().min(1).max(200)])
	.describe('Angle number from 1, its name or its id');
const itemId = id
	.optional()
	.describe('Any clip of the group; default the selected one, then the one at the playhead');

function fileList(names: readonly string[]): string {
	return names.join(', ');
}

/** The run a command acts on: the given clip, the selected one or the one on screen. */
function targetRun(wanted?: string): CameraRun | null {
	if (wanted) return cameraRun(wanted);
	const selected = editorSelection.itemId ? cameraRun(editorSelection.itemId) : null;
	const shown = cameraPieceAt(timelineStore.currentFrame);
	return selected ?? (shown ? cameraRun(shown.id) : null);
}

const noGroup = (): EditorCommandFailure =>
	commandFailure('no-group', m.video_editor_multicam_none(), { tone: 'info' });
const locked = (): EditorCommandFailure =>
	commandFailure('locked', m.video_editor_multicam_locked());
const unknownAngle = (group: { angles: GroupAngle[] }, wanted: string | number) =>
	commandFailure(
		'unknown-angle',
		m.video_editor_multicam_unknown_angle({
			angle: String(wanted),
			angles: fileList(group.angles.map((angle) => `${angle.number} ${angle.name}`))
		})
	);

/** Notice for people, only when something other than the choice is on screen. */
function fallbackNotice(fallbacks: readonly CameraFallback[]) {
	const first = fallbacks[0];
	return first
		? {
				notice: m.video_editor_multicam_fallback({ wanted: first.wanted, used: first.used }),
				tone: 'info' as const
			}
		: {};
}

function roundFallbacks(fallbacks: readonly CameraFallback[]) {
	return fallbacks.map((entry) => ({ ...entry, from: round(entry.from), to: round(entry.to) }));
}

let taskNumber = 0;

async function listening<T>(work: () => Promise<T>): Promise<T | EditorCommandFailure> {
	try {
		return await work();
	} catch (error) {
		return isAbortError(error)
			? commandFailure('cancelled', m.video_editor_multicam_cancelled(), { silent: true })
			: commandFailure('failed', toUserMessage(error, m.video_editor_sync_failed()));
	}
}

/** Long work reports in the status chip, where it can be cancelled. */
async function asTask<T>(
	label: string,
	work: (options: AutoCutOptions) => Promise<T>
): Promise<T | EditorCommandFailure> {
	const controller = new AbortController();
	const taskId = mediaTaskId('multicam', String(++taskNumber));
	const revision = mediaTasks.start({
		id: taskId,
		kind: 'multicam',
		label,
		onCancel: () => controller.abort()
	});
	try {
		return await listening(() =>
			work({
				signal: controller.signal,
				onProgress: (progress) => mediaTasks.update(taskId, { progress }, revision)
			})
		);
	} finally {
		mediaTasks.finish(taskId, revision);
	}
}

function isFailure(value: unknown): value is EditorCommandFailure {
	return value instanceof Object && 'ok' in value && value.ok === false;
}

interface Recording {
	media: MediaMetadata;
	name?: string;
	ranges?: CameraSource['ranges'];
}

const recordable = (media: MediaMetadata) =>
	media.duration > 0 && (media.tags.includes('audio') || media.mimeType.startsWith('video/'));

/** One recording per file. Trimmed clips bring only the part on the timeline. */
function recordingsFromClips(ids: readonly string[], problems: string[]): Recording[] {
	const clips = ids.flatMap((clipId) => {
		const item = timelineStore.itemById.get(clipId);
		if (!item) problems.push(`no clip has the id "${clipId}"`);
		return item ? [item] : [];
	});
	const byMedia = new Map<string, TimelineItem[]>();
	for (const item of clips) {
		if ((item.type !== 'video' && item.type !== 'audio') || !item.mediaId) continue;
		if ((item.speed ?? 1) !== 1 || item.isReversed || item.speedRamp?.length)
			problems.push(`"${item.label}" plays at a changed speed; set it back to normal first`);
		byMedia.set(item.mediaId, [...(byMedia.get(item.mediaId) ?? []), item]);
	}
	return [...byMedia].flatMap(([mediaId, items]) => {
		const media = mediaPool.get(mediaId);
		if (!media) return [];
		// The sound of a video clip is part of the same recording.
		const pictures = items.filter((item) => item.type === 'video');
		const ranges = (pictures.length > 0 ? pictures : items).map((item) => {
			const sourceFps = item.sourceFps || timelineStore.fps;
			const start = (item.sourceStart ?? 0) / sourceFps;
			return { start, end: start + item.durationInFrames / timelineStore.fps };
		});
		return [{ media, ranges }];
	});
}

const createArgs = z.strictObject({
	mediaIds: z
		.array(id)
		.min(2)
		.max(24)
		.optional()
		.describe('Recordings from the library, in angle order. Listing a file twice makes two angles'),
	itemIds: z
		.array(id)
		.min(2)
		.max(200)
		.optional()
		.describe(
			'Timeline clips instead: they are replaced by the group and only their parts are used'
		),
	names: z.array(z.string().min(1).max(80)).max(24).optional().describe('Angle names, in order'),
	sound: id.optional().describe('media_id of the recording to hear; default a sound recorder'),
	offsets: z
		.array(
			z.strictObject({
				media_id: id,
				offset_seconds: z.number().min(-86_400).max(86_400),
				drift_ppm: z.number().min(-1000).max(1000).optional()
			})
		)
		.max(24)
		.optional()
		.describe(
			'Where each file starts on one shared clock. Without it the files are matched by sound'
		),
	place: z.boolean().optional().describe('Put it on the timeline; default true')
});
type CreateArgs = z.infer<typeof createArgs>;

type SoundSync = (mediaIds: string[]) => Promise<SyncMediaResult>;

async function offsetsFor(
	sync: SoundSync,
	args: CreateArgs,
	recordings: readonly Recording[],
	problems: string[]
): Promise<
	| { offsets: Map<string, { seconds: number; ppm: number }>; unsure: string[]; reference?: string }
	| EditorCommandFailure
> {
	const mediaIds = [...new Set(recordings.map(({ media }) => media.id))];
	if (args.offsets) {
		const given = new Map(
			args.offsets.map((entry) => [
				entry.media_id,
				{ seconds: entry.offset_seconds, ppm: entry.drift_ppm ?? 0 }
			])
		);
		for (const { media } of recordings)
			if (!given.has(media.id)) problems.push(`offsets has no entry for "${media.fileName}"`);
		return { offsets: given, unsure: [] };
	}
	if (problems.length > 0) return { offsets: new Map(), unsure: [] };
	if (mediaIds.length === 1)
		return { offsets: new Map([[mediaIds[0]!, { seconds: 0, ppm: 0 }]]), unsure: [] };
	const result = await listening(() => sync(mediaIds));
	if (isFailure(result)) return result;
	const names = (status: 'unsure' | 'unmatched') =>
		result.sources
			.filter((source) => source.status === status)
			.map((source) => mediaPool.get(source.mediaId)?.fileName ?? source.mediaId);
	const unmatched = names('unmatched');
	if (unmatched.length > 0)
		return commandFailure(
			'no-shared-sound',
			m.video_editor_multicam_unmatched({ files: fileList(unmatched) })
		);
	return {
		offsets: new Map(
			result.sources.map((source) => [
				source.mediaId,
				{ seconds: source.offsetSeconds, ppm: source.driftPpm }
			])
		),
		unsure: names('unsure'),
		reference: result.referenceMediaId
	};
}

const createCommand = (sync: SoundSync) =>
	defineEditorCommand({
		id: 'multicam.create',
		label: m.video_editor_multicam_make,
		scope: 'timeline',
		exclusive: true,
		description:
			'Group 2 to 9 recordings of one moment (mediaIds, or itemIds to replace) into a multicam group synced by sound unless offsets are given. Places angle 1 at playhead by default (place: true) with one continuous sound. Returns group_id, item_id, angles and fallbacks.',
		keywords: ['multicam', 'multi camera', 'angles', 'podcast', 'interview', 'concert', 'sync'],
		args: createArgs,
		run: async (ctx, args) => {
			const problems: string[] = [];
			if (args.mediaIds && args.itemIds) problems.push('use mediaIds or itemIds, not both');
			const clipIds = args.mediaIds ? undefined : (args.itemIds ?? editorSelection.itemIds);
			const recordings = clipIds
				? recordingsFromClips(clipIds, problems)
				: (args.mediaIds ?? []).flatMap((mediaId): Recording[] => {
						const media = mediaPool.get(mediaId);
						if (!media) problems.push(`no media has the id "${mediaId}"`);
						return media ? [{ media }] : [];
					});
			for (const { media } of recordings)
				if (!recordable(media)) problems.push(`"${media.fileName}" is not a recording`);
			const named = recordings.map((recording, index) => ({
				...recording,
				name: args.names?.[index]
			}));
			const pictures = named.filter(({ media }) => !media.tags.includes('audio'));
			const sounds = named.filter(({ media }) => media.tags.includes('audio'));
			if (problems.length === 0 && (named.length < 2 || pictures.length < 1))
				return commandFailure('too-few', m.video_editor_multicam_too_few(), { tone: 'info' });
			if (pictures.length > MAX_ANGLES)
				return commandFailure('too-many', m.video_editor_multicam_too_many({ count: MAX_ANGLES }));
			if (clipIds && timelineStore.items.length > 0) {
				const used = clipIds.flatMap((clipId) => timelineStore.itemById.get(clipId) ?? []);
				if (piecesAreLocked(used)) return locked();
			}
			// Pictures first, so the numbers match the keys.
			const ordered = [...pictures, ...sounds];
			if (args.sound && !ordered.some(({ media }) => media.id === args.sound))
				problems.push('sound is not one of the recordings');
			const placedAt = clipIds
				? Math.min(...clipIds.flatMap((clipId) => timelineStore.itemById.get(clipId)?.from ?? []))
				: timelineStore.currentFrame;
			const synced = await offsetsFor(sync, args, ordered, problems);
			if (isFailure(synced)) return synced;
			if (problems.length > 0) return commandFailure('invalid-plan', problems.join('; '));
			if (clipIds?.some((clipId) => !timelineStore.itemById.has(clipId)))
				return commandFailure('changed', m.video_editor_multicam_changed());

			let cameras = 0;
			const sources = ordered.map(({ media, name, ranges }): CameraSource => {
				const offset = synced.offsets.get(media.id)!;
				const isSound = media.tags.includes('audio');
				if (!isSound) cameras++;
				return {
					media,
					ranges,
					name:
						name ??
						(isSound
							? media.fileName.replace(/\.[^.]+$/, '')
							: m.camera_number({ number: String(cameras) })),
					offsetSeconds: offset.seconds,
					driftPpm: offset.ppm
				};
			});
			const audible = (media: MediaMetadata) =>
				media.tags.includes('audio') || media.hasAudio !== false;
			const heard = [
				(media: MediaMetadata) => media.id === args.sound,
				(media: MediaMetadata) => media.tags.includes('audio'),
				(media: MediaMetadata) => media.id === synced.reference && audible(media),
				audible
			]
				.map((wanted) => sources.findIndex(({ media }) => wanted(media)))
				.find((index) => index >= 0);
			const composition = buildCameraGroup(sources, {
				name: m.video_editor_multicam_cameras(),
				soundIndex: heard,
				fps: timelineStore.fps,
				width: sequenceStore.activeWidth,
				height: sequenceStore.activeHeight
			});
			const placement = createCameraGroup(composition, {
				place: args.place !== false,
				from: placedAt,
				replaceItemIds: clipIds
			});
			const first = placement.items.find((item) => item.type === 'video');
			if (first && ctx.source !== 'agent') {
				editorSelection.selectItem(first.id);
				camerasView.open = true;
			}
			return {
				ok: true as const,
				changed: true,
				undoable: true,
				notice: synced.unsure.length
					? m.video_editor_multicam_unsure({ files: fileList(synced.unsure) })
					: m.video_editor_multicam_ready(),
				tone: synced.unsure.length ? ('info' as const) : ('success' as const),
				group_id: composition.id,
				item_ids: placement.items.map((item) => item.id),
				...(first && describeCameras(first.id)),
				unsure: synced.unsure,
				fallbacks: roundFallbacks(placement.fallbacks),
				sound_fallbacks: roundFallbacks(placement.soundFallbacks),
				no_picture: placement.gaps,
				no_sound: placement.silent
			};
		}
	});

const setAnglesCommand = defineEditorCommand({
	id: 'multicam.setAngles',
	label: m.video_editor_multicam_set_angles,
	scope: 'timeline',
	description:
		'Set all camera cuts of a multicam group in one undo step without changing its sound. cuts lists {at, angle} in seconds from the group start and replaces choices from the first cut on. Returns updated angles and fallbacks; use multicam.switch for one cut.',
	keywords: ['camera cuts', 'angles', 'switch', 'edit list', 'multi camera'],
	args: z.strictObject({
		itemId,
		cuts: z
			.array(
				z.strictObject({
					at: z.number().min(0).describe('Seconds from the start of the multicam group'),
					angle: angleRef
				})
			)
			.min(1)
			.max(5000)
	}),
	run: (_ctx, args) => {
		const run = targetRun(args.itemId);
		if (!run) return noGroup();
		if (piecesAreLocked(run.pieces)) return locked();
		const length = runSeconds(run);
		const problems: string[] = [];
		const cuts = args.cuts.flatMap(({ at, angle: wanted }, index) => {
			const angle = findAngle(run.group, wanted);
			if (!angle?.picture)
				problems.push(
					`cuts[${index}]: ${angle ? `"${angle.name}" has no picture` : unknownAngle(run.group, wanted).message}`
				);
			if (at >= length)
				problems.push(`cuts[${index}]: ${at} s is past the end (${round(length)} s)`);
			return angle ? [{ frame: run.from + Math.round(at * timelineStore.fps), angle }] : [];
		});
		if (problems.length > 0)
			return commandFailure(
				'invalid-plan',
				`${problems.slice(0, 12).join('; ')}${problems.length > 12 ? `; and ${problems.length - 12} more` : ''}`
			);
		const first = run.pieces[0]!.id;
		const fallbacks = setCameraCuts(first, cuts);
		return {
			ok: true as const,
			changed: true,
			...describeCameras(first),
			fallbacks: roundFallbacks(fallbacks)
		};
	}
});

const switchCommand = defineEditorCommand({
	id: 'multicam.switch',
	label: m.video_editor_multicam_switch,
	scope: 'timeline',
	description:
		'Switch one multicam shot to another angle from at (seconds from group start, default playhead) to the next cut. Passing itemId without at, or cut: false, changes that whole piece with no new cut. Use multicam.setAngles for many cuts.',
	keywords: ['camera', 'angle', 'cut', 'change', 'multi camera'],
	args: z.strictObject({
		itemId,
		angle: angleRef,
		at: z.number().min(0).optional().describe('Seconds from group start; defaults to playhead'),
		cut: z
			.boolean()
			.optional()
			.describe('Insert a new cut at that moment; default false when itemId is given without at')
	}),
	run: (_ctx, args) => {
		const run = targetRun(args.itemId);
		if (!run) return noGroup();
		if (piecesAreLocked(run.pieces)) return locked();
		const angle = findAngle(run.group, args.angle);
		if (!angle) return unknownAngle(run.group, args.angle);
		const wholePiece = args.itemId !== undefined && args.at === undefined;
		const frame =
			args.at === undefined
				? timelineStore.currentFrame
				: run.from + Math.round(args.at * timelineStore.fps);
		const piece = run.pieces.find((item) =>
			wholePiece
				? item.id === args.itemId
				: frame >= item.from && frame < item.from + item.durationInFrames
		);
		if (!piece) return noGroup();
		const cut = args.cut ?? !wholePiece;
		const shownFrom = cut ? frame : piece.from;
		const time = runTimes(run)((shownFrom - run.from) / timelineStore.fps);
		const available =
			time !== null && (cut ? windowAt(angle, time) : angle.windows.length > 0) !== undefined;
		if (!angle.picture || !available)
			return commandFailure('not-recording', m.video_editor_multicam_off({ name: angle.name }), {
				tone: 'info'
			});
		if (cut || frame === piece.from) camerasView.handOver?.(angle.id);
		const changed = switchCamera(piece.id, angle, cut ? frame : undefined);
		return {
			ok: true as const,
			changed: changed !== null,
			item_id: changed?.itemId ?? piece.id,
			angle: angle.number,
			fallbacks: roundFallbacks(changed?.fallbacks ?? []),
			...fallbackNotice(changed?.fallbacks ?? [])
		};
	}
});

const autoSwitchArgs = z.strictObject({
	itemId,
	mode: z
		.enum(['speaker', 'interval', 'beats'])
		.describe(
			'speaker follows whoever is louder in their own microphone or channel, interval takes turns, beats takes turns on musical beats'
		),
	minSeconds: z
		.number()
		.min(0.5)
		.max(600)
		.optional()
		.describe('Shortest shot, and the interval; default 2 for speaker and beats, 6 for interval'),
	wideAngle: angleRef
		.optional()
		.describe('Shown while several people talk at once or nobody talks; opens the other modes'),
	leadSeconds: z
		.number()
		.min(0.1)
		.max(10)
		.optional()
		.describe('Seconds a new speaker must lead before switching to them; default 0.6'),
	overlapSeconds: z
		.number()
		.min(0.3)
		.max(30)
		.optional()
		.describe('Seconds of overlapping talk before switching to wideAngle'),
	silenceSeconds: z
		.number()
		.min(0.5)
		.max(60)
		.optional()
		.describe('Seconds of silence (nobody talking) before switching to wideAngle'),
	speakers: z
		.array(
			z.strictObject({
				angle: angleRef.describe('Camera angle for this speaker'),
				source: angleRef
					.optional()
					.describe('Audio track or angle carrying this speaker; default angle'),
				channel: z
					.number()
					.int()
					.min(0)
					.max(15)
					.optional()
					.describe('Zero-based audio channel index (e.g. 0 for Left, 1 for Right)')
			})
		)
		.min(2)
		.max(MAX_ANGLES)
		.optional()
		.describe('Optional explicit speaker-to-microphone or stereo/multi-channel mapping')
});

const autoSwitchCommand = defineEditorCommand({
	id: 'multicam.autoSwitch',
	label: m.video_editor_multicam_auto,
	scope: 'timeline',
	exclusive: true,
	description:
		'Automatically cut a multicam group in one undo step by speaker (per-track or per-channel mics, wideAngle on overlap/silence), fixed interval, or beats, replacing earlier cuts. Rejects shared-mic setups without changing cuts. Does not move other clips.',
	keywords: ['auto cut', 'podcast', 'speaker', 'beats', 'interval', 'cameras', 'wide shot'],
	args: autoSwitchArgs,
	run: async (_ctx, args) => {
		const run = targetRun(args.itemId);
		if (!run) return noGroup();
		if (piecesAreLocked(run.pieces)) return locked();
		const { group } = run;
		const wide = args.wideAngle === undefined ? undefined : findAngle(group, args.wideAngle);
		if (args.wideAngle !== undefined && !wide?.picture) return unknownAngle(group, args.wideAngle);
		let speakers: SpeakerSourceMapping[] | undefined;
		if (args.speakers) {
			speakers = [];
			for (const entry of args.speakers) {
				const pictureAngle = findAngle(group, entry.angle);
				if (!pictureAngle?.picture) return unknownAngle(group, entry.angle);
				const sourceAngle =
					entry.source === undefined ? pictureAngle : findAngle(group, entry.source);
				if (!sourceAngle || !angleHasSound(sourceAngle)) {
					return sourceAngle
						? commandFailure(
								'no-sound',
								m.video_editor_multicam_no_sound({ name: sourceAngle.name })
							)
						: unknownAngle(group, entry.source!);
				}
				speakers.push({
					angleId: pictureAngle.id,
					sourceAngleId: sourceAngle.id,
					channel: entry.channel
				});
			}
		}
		const seconds = runSeconds(run);
		const minSeconds = args.minSeconds ?? (args.mode === 'interval' ? 6 : 2);
		const timeAt = runTimes(run);
		const pictures = group.angles.filter((angle) => angle.picture);
		const turns = [...(wide ? [wide] : []), ...pictures.filter((angle) => angle !== wide)];
		const available = (angleId: string, at: number) => {
			const time = timeAt(at);
			const angle = group.angles.find((candidate) => candidate.id === angleId);
			return time !== null && angle !== undefined && windowAt(angle, time) !== undefined;
		};
		const inTurn = (times: Iterable<number>) =>
			cutsInTurn(
				turns.map((angle) => angle.id),
				times,
				{ minSeconds, seconds, available }
			);
		const speakerOptions = {
			minSeconds,
			wide: wide?.id,
			leadSeconds: args.leadSeconds,
			overlapSeconds: args.overlapSeconds,
			silenceSeconds: args.silenceSeconds
		};
		const planned = await asTask(m.video_editor_multicam_auto(), async (options) => {
			if (args.mode === 'interval') return inTurn(everySeconds(minSeconds, seconds));
			if (args.mode === 'beats') {
				const beats = await beatsOf(run, options.signal);
				return beats.length > 0
					? inTurn(beats)
					: commandFailure('no-beats', m.video_editor_beat_none_found(), { tone: 'info' });
			}
			const microphones = await microphonesOf(run, options, { wideId: wide?.id, speakers });
			let cuts = microphones.length > 1 ? cutsBySpeaker(microphones, speakerOptions) : null;
			if (!cuts && !speakers) {
				const channels = await channelMicrophonesOf(run, options, { wideId: wide?.id });
				if (channels.length > 1) cuts = cutsBySpeaker(channels, speakerOptions);
			}
			return (
				cuts ??
				commandFailure('sound-too-similar', m.video_editor_multicam_similar(), { tone: 'info' })
			);
		});
		if (isFailure(planned)) return planned;
		const now = cameraRun(run.pieces[0]!.id);
		if (now?.from !== run.from || now.to !== run.to)
			return commandFailure('changed', m.video_editor_multicam_changed());
		const fallbacks = setCameraCuts(
			run.pieces[0]!.id,
			planned.flatMap(({ at, angleId }) => {
				const angle = group.angles.find((candidate) => candidate.id === angleId);
				return angle ? [{ frame: run.from + Math.round(at * timelineStore.fps), angle }] : [];
			})
		);
		const after = describeCameras(run.pieces[0]!.id);
		return {
			ok: true as const,
			changed: true,
			undoable: true,
			notice: m.video_editor_multicam_auto_done({ count: Math.max(0, planned.length - 1) }),
			...after,
			fallbacks: roundFallbacks(fallbacks)
		};
	}
});

const setSoundCommand = defineEditorCommand({
	id: 'multicam.setSound',
	label: m.video_editor_layout_sound_from,
	scope: 'timeline',
	description:
		'Switch the continuous audio of a multicam group to another recording (angle number, name or id) without changing video cuts. Returns updated angles and sound fallbacks.',
	keywords: ['audio', 'microphone', 'recorder', 'camera sound', 'multi camera'],
	args: z.strictObject({ itemId, sound: angleRef }),
	run: (_ctx, args) => {
		const run = targetRun(args.itemId);
		if (!run) return noGroup();
		const angle = findAngle(run.group, args.sound);
		if (!angle) return unknownAngle(run.group, args.sound);
		if (!angleHasSound(angle))
			return commandFailure('no-sound', m.video_editor_multicam_no_sound({ name: angle.name }));
		const sounds = timelineStore.items.filter(
			(item) => item.type === 'audio' && groupOf(item)?.id === run.group.id
		);
		if (piecesAreLocked(sounds)) return locked();
		const first = run.pieces[0]!.id;
		const fallbacks = setCameraSound(first, angle);
		return {
			ok: true as const,
			changed: true,
			...describeCameras(first),
			fallbacks: roundFallbacks(fallbacks),
			...fallbackNotice(fallbacks)
		};
	}
});

const flattenCommand = defineEditorCommand({
	id: 'multicam.flatten',
	label: m.video_editor_multicam_flatten,
	scope: 'timeline',
	description:
		'Convert a multicam group on the timeline into ordinary independent clips. Cuts, picture, timing and sound stay unchanged; returns item_ids.',
	keywords: ['multicam', 'separate', 'ungroup', 'commit', 'bake'],
	args: z.strictObject({ itemId }),
	run: (_ctx, args) => {
		const run = targetRun(args.itemId);
		if (!run) return noGroup();
		if (piecesAreLocked(run.pieces)) return locked();
		return { ok: true as const, changed: true, item_ids: flattenCameras(run.pieces[0]!.id) };
	}
});

const toggleViewCommand = defineEditorCommand({
	id: 'multicam.toggleView',
	label: m.video_editor_multicam_cameras,
	scope: 'preview',
	run: () => {
		camerasView.open = !camerasView.open;
		return { ok: true as const };
	}
});

export const createMulticamCommands = (sync: SoundSync) => [
	createCommand(sync),
	setAnglesCommand,
	switchCommand,
	autoSwitchCommand,
	setSoundCommand,
	flattenCommand,
	toggleViewCommand
];
export const multicamCommands = createMulticamCommands(runSoundSync);

/** 1 to 9 cut to an angle, Shift changes the current piece. Owned by the open Cameras view. */
export const cameraKeyCommands = Array.from(
	{ length: MAX_ANGLES },
	(_, index) => index + 1
).flatMap((number) =>
	[false, true].map((whole) =>
		defineEditorCommand({
			id: `multicam.${whole ? 'change' : 'cut'}${number}`,
			label: () => m.camera_number({ number: String(number) }),
			scope: 'preview',
			keys: [whole ? `shift+${number}` : String(number)],
			run: (ctx: EditorCommandContext) => switchCommand.run(ctx, { angle: number, cut: !whole })
		})
	)
);

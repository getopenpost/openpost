/** Undoable camera group edits. Pieces stay ordinary clips; see `angles.ts`. */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { mediaPool } from '../media/pool.svelte';
import type { SubComposition, TimelineItem, TimelineTrack } from '../project/types';
import { createDefaultTracks } from '../project/defaults';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { mediaClipItem } from '../timeline/actions/insert-media';
import { ensureOpenTrackForRange } from '../timeline/actions/track-placement';
import { withoutEmptiedTracks } from '../timeline/actions/tracks';
import { pruneInvalidTransitions, transitionsStore } from '../timeline/actions/transitions.svelte';
import { detachTransformChildrenForRemoval } from '../timeline/actions/transform-parenting';
import { execute } from '../timeline/commands/command-store.svelte';
import { joinedTimelineItem } from '../timeline/join-items';
import { hasVariableSpeed } from '../timeline/source-time-map';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { expandSelectionWithLinkedItems } from '../timeline/utils/linked-items';
import { timelineToSourceFrames } from '../timeline/utils/source-calculations';
import { isTrackEffectivelyLocked } from '../timeline/utils/track-groups';
import {
	cameraGroup,
	coverRange,
	fileTimeAt,
	groupTimeAt,
	pieceClock,
	pieceSpeed,
	windowAt,
	type AngleWindow,
	type CameraGroup,
	type CameraStretch,
	type GroupAngle,
	type PieceClock
} from './angles';

/** Seconds from the start of the group on the timeline where another recording had to stand in. */
export interface CameraFallback {
	from: number;
	to: number;
	wanted: string;
	used: string;
}

export interface CameraRun {
	group: CameraGroup;
	pieces: TimelineItem[];
	from: number;
	to: number;
}

export function groupOf(item: TimelineItem | undefined): CameraGroup | null {
	return item?.multicam
		? cameraGroup(sequenceStore.compositionById.get(item.multicam.groupId))
		: null;
}

/** Every piece of the same group that follows without a hole, on the track of `itemId`. */
export function cameraRun(itemId: string): CameraRun | null {
	const anchor = timelineStore.itemById.get(itemId);
	const group = groupOf(anchor);
	if (!anchor || !group) return null;
	const picture =
		anchor.type === 'video'
			? anchor
			: timelineStore.items.find(
					(item) =>
						item.type === 'video' &&
						item.multicam?.groupId === group.id &&
						item.from < anchor.from + anchor.durationInFrames &&
						item.from + item.durationInFrames > anchor.from
				);
	if (!picture) return null;
	const onTrack = (timelineStore.itemsByTrackId.get(picture.trackId) ?? [])
		.filter((item) => item.type === 'video' && item.multicam?.groupId === group.id)
		.toSorted((left, right) => left.from - right.from);
	const index = onTrack.findIndex((item) => item.id === picture.id);
	const joined = (left: TimelineItem, right: TimelineItem) =>
		left.from + left.durationInFrames === right.from;
	let first = index;
	let last = index;
	while (first > 0 && joined(onTrack[first - 1]!, onTrack[first]!)) first--;
	while (last < onTrack.length - 1 && joined(onTrack[last]!, onTrack[last + 1]!)) last++;
	const pieces = onTrack.slice(first, last + 1);
	const end = pieces.at(-1)!;
	return { group, pieces, from: pieces[0]!.from, to: end.from + end.durationInFrames };
}

/** The camera piece on screen at a frame: the topmost visible one. */
export function cameraPieceAt(frame: number): TimelineItem | undefined {
	const order = new Map(timelineStore.tracks.map((track) => [track.id, track]));
	return timelineStore.items
		.filter(
			(item) =>
				item.type === 'video' &&
				frame >= item.from &&
				frame < item.from + item.durationInFrames &&
				order.get(item.trackId)?.visible !== false &&
				groupOf(item) !== null
		)
		.toSorted(
			(left, right) =>
				(order.get(left.trackId)?.order ?? 0) - (order.get(right.trackId)?.order ?? 0)
		)[0];
}

function clockOf(item: TimelineItem, group: CameraGroup): PieceClock | null {
	return pieceClock(
		item,
		group.angles.find((angle) => angle.id === item.multicam?.angleId),
		timelineStore.fps
	);
}

/** Further apart than this, the picture was moved away from the sound on purpose. */
const SOUND_LOCK_SECONDS = 0.25;

/**
 * The moment a piece shows. Its sound is the reference when it plays along, so rounding to whole
 * frames never adds up over many cuts.
 */
export function pieceTiming(piece: TimelineItem, group: CameraGroup): PieceClock | null {
	const own = clockOf(piece, group);
	if (!own || piece.type === 'audio' || piece.isReversed || hasVariableSpeed(piece)) return own;
	for (const sound of timelineStore.items) {
		if (sound.type !== 'audio' || sound.multicam?.groupId !== group.id) continue;
		if (sound.isReversed || hasVariableSpeed(sound)) continue;
		if (piece.from < sound.from || piece.from >= sound.from + sound.durationInFrames) continue;
		const clock = clockOf(sound, group);
		if (!clock || Math.abs(clock.rate - own.rate) > 0.001) continue;
		const start = groupTimeAt(clock, piece.from, timelineStore.fps);
		if (Math.abs(start - own.start) < SOUND_LOCK_SECONDS)
			return { from: piece.from, start, rate: clock.rate };
	}
	return own;
}

/** Keeps the framing someone gave a piece when its picture has another shape. */
function framingFor(piece: TimelineItem, before: TimelineItem | undefined, after: TimelineItem) {
	const patch: Partial<TimelineItem> = {
		sourceWidth: after.sourceWidth,
		sourceHeight: after.sourceHeight
	};
	const scale =
		before?.transform?.width && piece.transform?.width
			? piece.transform.width / before.transform.width
			: 1;
	patch.transform = {
		...piece.transform,
		width: Math.round((after.transform?.width ?? after.sourceWidth ?? 0) * scale),
		height: Math.round((after.transform?.height ?? after.sourceHeight ?? 0) * scale)
	};
	if (piece.crop && piece.sourceWidth && after.sourceWidth) {
		const across = after.sourceWidth / piece.sourceWidth;
		const down = (after.sourceHeight ?? 1) / (piece.sourceHeight || 1);
		patch.crop = {
			...piece.crop,
			left: piece.crop.left * across,
			right: piece.crop.right * across,
			top: piece.crop.top * down,
			bottom: piece.crop.bottom * down
		};
	}
	return patch;
}

/** The same moment of a clip that plays forward at one speed, in another recording. */
function retargeted(
	piece: TimelineItem,
	group: CameraGroup,
	angle: GroupAngle,
	window: AngleWindow,
	clock: PieceClock
): TimelineItem {
	const fps = timelineStore.fps;
	const seconds = piece.durationInFrames / fps;
	const base = switchedFile(piece, group, angle, window);
	const sourceFps = base.sourceFps!;
	const limit = window.item.sourceDuration ?? Number.POSITIVE_INFINITY;
	const time = groupTimeAt(clock, piece.from, fps);
	const speed = pieceSpeed(
		clock.rate * window.rate,
		Math.round(clock.rate * 1000) / 1000,
		seconds,
		fps
	);
	const sourceStart = Math.max(
		0,
		Math.min(limit - 1, Math.round(fileTimeAt(window, time) * sourceFps))
	);
	return {
		...base,
		speed,
		sourceStart,
		sourceEnd: Math.min(
			limit,
			sourceStart + timelineToSourceFrames(piece.durationInFrames, speed, fps, sourceFps)
		)
	};
}

/** Reversed clips and speed ramps keep their exact source range, so the angle must cover it all. */
function retargetedRange(
	piece: TimelineItem,
	group: CameraGroup,
	angle: GroupAngle,
	clock: PieceClock
): TimelineItem | null {
	const sourceFps = piece.sourceFps || timelineStore.fps;
	const previous = angleWindow(group, piece);
	if (!previous) return null;
	const start = piece.sourceStart ?? 0;
	const end = piece.sourceEnd ?? start;
	const window = windowAt(angle, clock.start);
	const endTime = clock.start + (end - start) / sourceFps / previous.rate;
	if (!window || endTime > window.end + 0.5 / sourceFps) return null;
	const base = switchedFile(piece, group, angle, window);
	const toFile = (sourceFrame: number) =>
		Math.round(
			fileTimeAt(window, clock.start + (sourceFrame - start) / sourceFps / previous.rate) *
				base.sourceFps!
		);
	return {
		...base,
		sourceStart: toFile(start),
		sourceEnd: toFile(end),
		speedRamp: piece.speedRamp?.map((point) => ({
			...point,
			sourceFrame: toFile(point.sourceFrame)
		}))
	};
}

function angleWindow(group: CameraGroup, piece: TimelineItem): AngleWindow | undefined {
	return group.angles
		.find((angle) => angle.id === piece.multicam?.angleId)
		?.windows.find(({ item }) => item.mediaId === piece.mediaId);
}

/** Collect hiding that `angle` already has on any piece in the group or on its angle item. */
function cameraHideAreas(
	group: CameraGroup,
	angle: GroupAngle,
	target: TimelineItem,
	excludeId?: string
): TimelineItem['hideAreas'] {
	const seen = new Map<string, NonNullable<TimelineItem['hideAreas']>[number]>();
	for (const item of timelineStore.items) {
		if (item.id === excludeId) continue;
		if (
			item.type === 'video' &&
			item.multicam?.groupId === group.id &&
			item.multicam.angleId === angle.id &&
			item.mediaId === target.mediaId
		) {
			for (const area of item.hideAreas ?? []) {
				if (!seen.has(area.id)) seen.set(area.id, area);
			}
		}
	}
	for (const area of target.hideAreas ?? []) {
		if (!seen.has(area.id)) seen.set(area.id, area);
	}
	return seen.size > 0 ? [...seen.values()] : undefined;
}

/** Remember a piece's hiding on its angle inside the group before switching it to another camera. */
function persistCameraHideAreas(piece: TimelineItem): void {
	if (piece.type !== 'video' || !piece.multicam || !piece.hideAreas?.length) return;
	const composition = sequenceStore.compositionById.get(piece.multicam.groupId);
	if (!composition?.multicam) return;
	const angle = composition.multicam.angles.find((entry) => entry.id === piece.multicam?.angleId);
	if (!angle) return;
	let changed = false;
	const items = composition.items.map((entry) => {
		if (
			entry.type !== 'video' ||
			entry.trackId !== angle.trackId ||
			entry.mediaId !== piece.mediaId
		) {
			return entry;
		}
		if (entry.hideAreas === piece.hideAreas) return entry;
		changed = true;
		return { ...entry, hideAreas: piece.hideAreas };
	});
	if (changed) sequenceStore.updateComposition(composition.id, { items });
}

/** A camera's own effects, such as its colour match, change with it; the piece keeps the others. */
function effectsFor(
	piece: TimelineItem,
	previous: TimelineItem | undefined,
	target: TimelineItem
): TimelineItem['effects'] {
	if (!previous?.effects?.length && !target.effects?.length) return piece.effects;
	const fromCamera = new Set(
		[...(previous?.effects ?? []), ...(target.effects ?? [])].map(({ effectId }) => effectId)
	);
	const kept = (piece.effects ?? []).filter(({ effectId }) => !fromCamera.has(effectId));
	const effects = [...structuredClone(target.effects ?? []), ...kept];
	return effects.length > 0 ? effects : undefined;
}

/** The effects a piece would have on another camera, for showing that camera before a cut. */
export function effectsOnAngle(
	piece: TimelineItem,
	group: CameraGroup,
	angle: GroupAngle,
	target: AngleWindow
): TimelineItem['effects'] {
	if (piece.multicam?.angleId === angle.id) return piece.effects;
	return effectsFor(piece, angleWindow(group, piece)?.item, target.item);
}

function switchedFile(
	piece: TimelineItem,
	group: CameraGroup,
	angle: GroupAngle,
	{ item: target }: AngleWindow
): TimelineItem {
	const previous = angleWindow(group, piece)?.item;
	const sameCamera =
		piece.multicam?.groupId === group.id &&
		piece.multicam.angleId === angle.id &&
		piece.mediaId === target.mediaId;
	let videoMotionPatch: Partial<TimelineItem> | undefined;
	if (piece.type === 'video') {
		if (!sameCamera) persistCameraHideAreas(piece);
		const inheritedHide = sameCamera
			? (piece.hideAreas ?? cameraHideAreas(group, angle, target, piece.id))
			: cameraHideAreas(group, angle, target, piece.id);
		videoMotionPatch = {
			hideAreas: inheritedHide,
			stabilization: sameCamera ? piece.stabilization : undefined
		};
	}
	return {
		...piece,
		mediaId: target.mediaId,
		label: angle.name,
		sourceFps: target.sourceFps || timelineStore.fps,
		sourceDuration: target.sourceDuration,
		audioStreamIndex: target.audioStreamIndex,
		videoStreamIndex: target.videoStreamIndex,
		multicam: { groupId: group.id, angleId: angle.id },
		...(piece.type === 'video' && {
			effects: effectsFor(piece, previous, target),
			...framingFor(piece, previous, target)
		}),
		...videoMotionPatch
	};
}

function marked(item: TimelineItem, standIn: boolean): TimelineItem {
	return standIn && item.multicam ? { ...item, multicam: { ...item.multicam, standIn } } : item;
}

function replaceItems(next: readonly TimelineItem[]): void {
	const byId = new Map(next.map((item) => [item.id, item]));
	timelineStore._setItems(timelineStore.items.map((item) => byId.get(item.id) ?? item));
}

/** Splits like the razor, and keeps a transition out of the clip on its new last part. */
function splitPiece(id: string, frame: number): string | null {
	const result = timelineStore._splitItem(id, frame);
	if (!result) return null;
	const rightId = result.rightItem.id;
	if (transitionsStore.list.some((transition) => transition.fromItemId === id))
		transitionsStore.setAll(
			transitionsStore.list.map((transition) =>
				transition.fromItemId === id ? { ...transition, fromItemId: rightId } : transition
			)
		);
	return rightId;
}

/** Shows or plays `angle` for one piece. Another recording stands in where that one has nothing. */
function assignAngle(
	pieceId: string,
	group: CameraGroup,
	angle: GroupAngle,
	origin: number,
	{ preferred, angles = group.angles }: { preferred?: GroupAngle; angles?: GroupAngle[] } = {}
): CameraFallback[] {
	const piece = timelineStore.itemById.get(pieceId);
	const clock = piece && pieceTiming(piece, group);
	if (!piece || !clock) return [];
	const fps = timelineStore.fps;
	const end = piece.from + piece.durationInFrames;
	const stoodIn = (from: number, to: number, used: string): CameraFallback => ({
		from: (from - origin) / fps,
		to: (to - origin) / fps,
		wanted: angle.name,
		used
	});
	if (piece.isReversed || hasVariableSpeed(piece)) {
		const next = retargetedRange(piece, group, angle, clock);
		if (next) replaceItems([next]);
		return next ? [] : [stoodIn(piece.from, end, piece.label)];
	}
	const stretches = coverRange({
		from: piece.from,
		to: end,
		timeAt: (frame) => groupTimeAt(clock, frame, fps),
		wanted: angle,
		angles: angles.filter((candidate) =>
			piece.type === 'audio' ? angleHasSound(candidate) : candidate.picture
		),
		preferred
	});
	// From the right, so the original id stays on the first part.
	const ids = new Map<number, string>([[piece.from, piece.id]]);
	for (const { from } of stretches.toReversed()) {
		const right = from > piece.from ? splitPiece(piece.id, from) : null;
		if (right) ids.set(from, right);
	}
	replaceItems(
		stretches.flatMap((stretch) => {
			const part = timelineStore.itemById.get(ids.get(stretch.from) ?? '');
			const middle = groupTimeAt(clock, (stretch.from + stretch.to) / 2, fps);
			const window = windowAt(stretch.angle, middle);
			return part && window
				? [marked(retargeted(part, group, stretch.angle, window, clock), stretch.fallback)]
				: [];
		})
	);
	return stretches.flatMap((stretch) =>
		stretch.fallback ? [stoodIn(stretch.from, stretch.to, stretch.angle.name)] : []
	);
}

export function angleHasSound(angle: GroupAngle): boolean {
	return angle.windows.some(({ item }) =>
		item.mediaId ? mediaPool.get(item.mediaId)?.hasAudio !== false : false
	);
}

/** Fields that differ between two pieces of one uncut shot. */
const TIMING_FIELDS = new Set([
	'id',
	'originId',
	'from',
	'durationInFrames',
	'sourceStart',
	'sourceEnd',
	'fadeIn',
	'fadeOut',
	'videoFadeOffsets'
]);

function look(item: TimelineItem): string {
	return JSON.stringify(
		Object.entries(item)
			.filter(([key, value]) => !TIMING_FIELDS.has(key) && value !== undefined)
			.toSorted(([left], [right]) => left.localeCompare(right))
	);
}

/** Joins neighbours that show one uninterrupted shot of the same angle with the same look. */
function joinShots(ids: readonly string[]): void {
	const wanted = new Set(ids);
	const pieces = timelineStore.items
		.filter((item) => wanted.has(item.id))
		.toSorted((left, right) => left.from - right.from);
	const blended = new Set(transitionsStore.list.map(({ toItemId }) => toItemId));
	const joined = new Map<string, TimelineItem>();
	const removed = new Map<string, string>();
	let current: TimelineItem | undefined;
	for (const piece of pieces) {
		const seam = current && Math.abs((current.sourceEnd ?? 0) - (piece.sourceStart ?? 0));
		const merged =
			current &&
			seam !== undefined &&
			seam <= 1 &&
			!current.keyframes &&
			!current.vectorKeyframes &&
			!hasVariableSpeed(current) &&
			!current.isReversed &&
			!current.fadeOut &&
			!piece.fadeIn &&
			!blended.has(piece.id) &&
			look(current) === look(piece)
				? joinedTimelineItem([
						{ ...current, originId: current.originId ?? current.id },
						{
							...piece,
							originId: current.originId ?? current.id,
							sourceStart: current.sourceEnd
						}
					])
				: null;
		if (merged) {
			joined.set(merged.id, merged);
			removed.set(piece.id, merged.id);
			current = merged;
		} else current = piece;
	}
	if (removed.size === 0) return;
	timelineStore._setItems(
		timelineStore.items
			.filter((item) => !removed.has(item.id))
			.map((item) => joined.get(item.id) ?? item)
	);
	transitionsStore.setAll(
		transitionsStore.list.map((transition) => ({
			...transition,
			fromItemId: removed.get(transition.fromItemId) ?? transition.fromItemId
		}))
	);
}

export interface CameraCut {
	/** Timeline frame. */
	frame: number;
	angle: GroupAngle;
}

/** Replaces the camera choices of a run from the first cut on. One undo step. */
export function setCameraCuts(itemId: string, cuts: readonly CameraCut[]): CameraFallback[] {
	return execute('SET_CAMERA_CUTS', () => {
		const run = cameraRun(itemId);
		if (!run) return [];
		const ordered = cuts.toSorted((left, right) => left.frame - right.frame);
		const inRun = () => cameraRun(run.pieces[0]!.id)?.pieces ?? [];
		const pieces = [...run.pieces];
		// Right to left, so a piece keeps its id on the part that still has cuts to come.
		for (const { frame } of ordered.toReversed()) {
			const piece = pieces.find(
				(item) => frame > item.from && frame < item.from + item.durationInFrames
			);
			if (piece) splitPiece(piece.id, frame);
		}
		const fallbacks: CameraFallback[] = [];
		let next = 0;
		let previous: GroupAngle | undefined;
		for (const piece of inRun()) {
			while (next < ordered.length && ordered[next]!.frame <= piece.from) next++;
			const angle = ordered[next - 1]?.angle;
			if (!angle) continue;
			fallbacks.push(...assignAngle(piece.id, run.group, angle, run.from, { preferred: previous }));
			previous = angle;
		}
		joinShots(inRun().map((item) => item.id));
		pruneInvalidTransitions();
		return fallbacks;
	});
}

/**
 * Changes the camera of one piece. With `cutAt` inside the piece, only from that frame to the
 * next chosen cut. Returns the changed piece, or null when it already showed that angle.
 */
export function switchCamera(
	pieceId: string,
	angle: GroupAngle,
	cutAt?: number
): { itemId: string; fallbacks: CameraFallback[] } | null {
	const piece = timelineStore.itemById.get(pieceId);
	const run = cameraRun(pieceId);
	if (!piece || !run) return null;
	if (piece.multicam?.angleId === angle.id && !piece.multicam.standIn) return null;
	return execute('SWITCH_CAMERA', () => {
		const cut = cutAt !== undefined && cutAt > piece.from ? splitPiece(pieceId, cutAt) : null;
		const itemId = cut ?? pieceId;
		const before = run.group.angles.find(({ id }) => id === piece.multicam?.angleId);
		// Stand-ins that follow belong to the old choice, so they are not the next cut.
		const following = run.pieces.slice(run.pieces.findIndex((item) => item.id === pieceId) + 1);
		const nextCut = following.find((item) => !item.multicam?.standIn)?.from ?? run.to;
		const fallbacks = [itemId, ...following.map((item) => item.id)].flatMap((id) => {
			const part = timelineStore.itemById.get(id);
			return part && part.from < nextCut
				? assignAngle(id, run.group, angle, run.from, { preferred: before })
				: [];
		});
		const start = timelineStore.itemById.get(itemId)?.from ?? run.from;
		joinShots(
			(cameraRun(itemId)?.pieces ?? [])
				.filter((item) => item.from >= start && item.from < nextCut)
				.map((item) => item.id)
		);
		pruneInvalidTransitions();
		return { itemId, fallbacks };
	});
}

/** Plays another recording's sound under the whole run. */
export function setCameraSound(itemId: string, angle: GroupAngle): CameraFallback[] {
	return execute('SET_CAMERA_SOUND', () => {
		const anchor = timelineStore.itemById.get(itemId);
		const group = groupOf(anchor);
		const run = cameraRun(itemId);
		if (!group || !run) return [];
		const sounds = () =>
			timelineStore.items.filter(
				(item) =>
					item.type === 'audio' &&
					item.multicam?.groupId === group.id &&
					item.from < run.to &&
					item.from + item.durationInFrames > run.from
			);
		const fallbacks = sounds().flatMap((sound) =>
			assignAngle(sound.id, group, angle, run.from, {
				preferred: group.angles.find(({ id }) => id === sound.multicam?.angleId)
			})
		);
		joinShots(sounds().map((item) => item.id));
		chooseGroupSound(group.id, angle.id);
		return fallbacks;
	});
}

function chooseGroupSound(groupId: string, soundId: string): void {
	const composition = sequenceStore.compositionById.get(groupId);
	if (!composition?.multicam) return;
	const { angles } = composition.multicam;
	const track = angles.find((angle) => angle.id === soundId)?.trackId;
	sequenceStore.updateComposition(groupId, {
		multicam: { angles, soundId },
		items: composition.items.map((item) => silentUnless(item, item.trackId === track))
	});
}

/** Only the chosen recording is heard inside the group. */
function silentUnless(item: TimelineItem, heard: boolean): TimelineItem {
	return item.type === 'video'
		? { ...item, audioDetached: !heard }
		: { ...item, volume: heard ? 1 : 0 };
}

/** Leaves ordinary clips behind. The cuts and the picture stay as they are. */
export function flattenCameras(itemId: string): string[] {
	return execute('FLATTEN_CAMERAS', () => {
		const run = cameraRun(itemId);
		if (!run) return [];
		const ids = new Set(run.pieces.map((item) => item.id));
		const changed = timelineStore.items.filter(
			(item) =>
				ids.has(item.id) ||
				(item.type === 'audio' &&
					item.multicam?.groupId === run.group.id &&
					item.from < run.to &&
					item.from + item.durationInFrames > run.from)
		);
		replaceItems(changed.map((item) => ({ ...item, multicam: undefined })));
		return changed.map((item) => item.id);
	});
}

export interface CameraSource {
	media: MediaMetadata;
	name: string;
	offsetSeconds: number;
	driftPpm: number;
	/** Parts of the file to use, in file seconds. The whole file when absent. */
	ranges?: Array<{ start: number; end: number }>;
}

function groupTrack(name: string, kind: 'video' | 'audio', order: number): TimelineTrack {
	const template = createDefaultTracks().find((track) => track.kind === kind)!;
	return { ...template, id: crypto.randomUUID(), name, order };
}

/** Builds the group: one track per recording, each clip placed on the shared clock. */
export function buildCameraGroup(
	sources: readonly CameraSource[],
	options: {
		name: string;
		soundIndex?: number;
		fps: number;
		width: number;
		height: number;
	}
): SubComposition {
	const { fps, width, height } = options;
	const ranged = sources.map((source) => ({
		...source,
		// shared time = offset + file time * (1 + drift)
		stretch: 1 + source.driftPpm / 1e6,
		ranges: source.ranges ?? [{ start: 0, end: source.media.duration }]
	}));
	const zero = Math.min(
		...ranged.flatMap(({ ranges, offsetSeconds, stretch }) =>
			ranges.map(({ start }) => offsetSeconds + start * stretch)
		)
	);
	const tracks = sources.map(({ name, media }, index) =>
		groupTrack(name, media.tags.includes('audio') ? 'audio' : 'video', index)
	);
	const angles = sources.map(({ name }, index) => ({
		id: crypto.randomUUID(),
		name,
		trackId: tracks[index]!.id
	}));
	const items = ranged.flatMap(({ media, name, offsetSeconds, stretch, ranges }, index) =>
		ranges.flatMap(({ start, end }) => {
			const time = (seconds: number) => offsetSeconds + seconds * stretch - zero;
			const from = Math.max(0, Math.ceil(time(start) * fps - 1e-6));
			const durationInFrames = Math.floor(time(end) * fps + 1e-6) - from;
			if (durationInFrames < 1) return [];
			const clip = mediaClipItem(media, {
				trackId: tracks[index]!.id,
				from,
				durationInFrames,
				fps,
				canvas: { width, height },
				label: name
			});
			const sourceFps = clip.sourceFps ?? fps;
			// Kept between frames, so the exact offset survives.
			const sourceStart = ((from / fps + zero - offsetSeconds) / stretch) * sourceFps;
			return [
				silentUnless(
					{
						...clip,
						speed: 1 / stretch,
						sourceStart,
						sourceEnd: sourceStart + (durationInFrames / fps / stretch) * sourceFps
					},
					index === options.soundIndex
				)
			];
		})
	);
	return {
		id: crypto.randomUUID(),
		name: options.name,
		multicam: {
			angles,
			...(options.soundIndex !== undefined && { soundId: angles[options.soundIndex]!.id })
		},
		tracks,
		items,
		transitions: [],
		fps,
		width,
		height,
		durationInFrames: Math.max(1, ...items.map((item) => item.from + item.durationInFrames)),
		backgroundColor: '#000000'
	};
}

export interface CameraPlacement {
	items: TimelineItem[];
	fallbacks: CameraFallback[];
	/** The same for the sound. */
	soundFallbacks: CameraFallback[];
	/** Seconds on the timeline that no camera recorded. */
	gaps: Array<{ from: number; to: number }>;
	/** Seconds on the timeline that nothing with sound recorded. */
	silent: Array<{ from: number; to: number }>;
}

/** The group as timeline clips: the first angle's picture and the chosen sound, from `from` on. */
export function cameraGroupPieces(
	composition: SubComposition,
	placement: { from: number; videoTrackId?: string; audioTrackId?: string; fps: number }
): CameraPlacement {
	const { from, fps, videoTrackId, audioTrackId } = placement;
	const group = cameraGroup(composition);
	const pictures = group?.angles.filter((angle) => angle.picture) ?? [];
	const wanted = pictures[0];
	const empty = { items: [], fallbacks: [], soundFallbacks: [], gaps: [], silent: [] };
	if (!group || !wanted) return empty;
	const windows = pictures.flatMap((angle) => angle.windows);
	const clock: PieceClock = {
		from,
		start: Math.min(...windows.map((window) => window.start)),
		rate: 1
	};
	const to = from + Math.round((Math.max(...windows.map(({ end }) => end)) - clock.start) * fps);
	const timeAt = (frame: number) => groupTimeAt(clock, frame, fps);
	const piecesOf = (angle: GroupAngle, angles: GroupAngle[], trackId: string) => {
		const stretches = coverRange({ from, to, timeAt, wanted: angle, angles });
		const items = stretches.flatMap((stretch) => {
			const window = windowAt(stretch.angle, timeAt((stretch.from + stretch.to) / 2));
			if (!window) return [];
			const id = crypto.randomUUID();
			const { audioDetached: _heard, volume: _volume, ...source } = window.item;
			const piece: TimelineItem = {
				...source,
				id,
				originId: id,
				trackId,
				from: stretch.from,
				durationInFrames: stretch.to - stretch.from
			};
			return [marked(retargeted(piece, group, stretch.angle, window, clock), stretch.fallback)];
		});
		return { stretches, items };
	};
	const seconds = (frame: number) => (frame - from) / fps;
	const holes = (stretches: readonly { from: number; to: number }[]) =>
		[...stretches, { from: to, to }].flatMap((stretch, index, all) => {
			const start = index === 0 ? from : all[index - 1]!.to;
			return stretch.from > start ? [{ from: seconds(start), to: seconds(stretch.from) }] : [];
		});
	const stoodIn = (chosen: GroupAngle, stretches: readonly CameraStretch[]) =>
		stretches.flatMap((stretch) =>
			stretch.fallback
				? [
						{
							from: seconds(stretch.from),
							to: seconds(stretch.to),
							wanted: chosen.name,
							used: stretch.angle.name
						}
					]
				: []
		);
	const picture = videoTrackId ? piecesOf(wanted, pictures, videoTrackId) : null;
	const soundAngle = group.angles.find((angle) => angle.id === group.soundId);
	const sound =
		soundAngle && audioTrackId
			? piecesOf(soundAngle, group.angles.filter(angleHasSound), audioTrackId)
			: null;
	return {
		items: [
			...(picture?.items ?? []).map((item) => ({ ...item, audioDetached: true })),
			...(sound?.items ?? []).map((item) => ({
				...item,
				type: 'audio' as const,
				sourceWidth: undefined,
				sourceHeight: undefined,
				transform: undefined
			}))
		],
		fallbacks: picture ? stoodIn(wanted, picture.stretches) : [],
		soundFallbacks: sound && soundAngle ? stoodIn(soundAngle, sound.stretches) : [],
		gaps: picture ? holes(picture.stretches) : [],
		silent: sound ? holes(sound.stretches) : []
	};
}

/** Adds the group to the project and, unless told not to, to the timeline. One undo step. */
export function createCameraGroup(
	composition: SubComposition,
	options: { place: boolean; from: number; replaceItemIds?: readonly string[] }
): CameraPlacement {
	return execute('CREATE_CAMERA_GROUP', () => {
		sequenceStore.addComposition(composition);
		if (!options.place)
			return { items: [], fallbacks: [], soundFallbacks: [], gaps: [], silent: [] };
		return withoutEmptiedTracks(() => {
			const replaced = new Set(
				expandSelectionWithLinkedItems(timelineStore.items, [...(options.replaceItemIds ?? [])])
			);
			if (replaced.size > 0) {
				detachTransformChildrenForRemoval([...replaced]);
				timelineStore._removeItems([...replaced]);
			}
			const range = { from: options.from, durationInFrames: composition.durationInFrames };
			const video = ensureOpenTrackForRange({ kind: 'video', itemType: 'video', ...range });
			const audio = composition.multicam?.soundId
				? ensureOpenTrackForRange({ kind: 'audio', itemType: 'audio', ...range })
				: undefined;
			const placement = cameraGroupPieces(composition, {
				from: options.from,
				videoTrackId: video.id,
				audioTrackId: audio?.id,
				fps: timelineStore.fps
			});
			timelineStore._setItems([...timelineStore.items, ...placement.items]);
			pruneInvalidTransitions();
			return placement;
		});
	});
}

export function piecesAreLocked(pieces: readonly TimelineItem[]): boolean {
	return pieces.some((item) => isTrackEffectivelyLocked(item.trackId, timelineStore.tracks));
}

/**
 * Gives every piece of the open timeline that uses a file about to be deleted another camera or
 * another sound. Runs outside undo, like the deletion it belongs to.
 */
export function moveCamerasOffMedia(mediaIds: ReadonlySet<string>): void {
	const affected = timelineStore.items.filter(
		(item) => item.multicam && mediaIds.has(item.mediaId ?? '')
	);
	for (const piece of affected) {
		const group = groupOf(piece);
		const clock = group && pieceTiming(piece, group);
		if (!group || !clock) continue;
		const angles = group.angles
			.map((angle) => ({
				...angle,
				windows: angle.windows.filter(({ item }) => !mediaIds.has(item.mediaId ?? ''))
			}))
			.filter((angle) =>
				piece.type === 'audio' ? angleHasSound(angle) : angle.picture && angle.windows.length > 0
			);
		const next = angles.find((angle) => windowAt(angle, clock.start)) ?? angles[0];
		if (next) assignAngle(piece.id, group, next, piece.from, { angles });
	}
}

/** Drops the angles of deleted files. A group nobody can cut any more becomes ordinary clips. */
export function forgetCameraMedia(mediaIds: ReadonlySet<string>): void {
	for (const composition of sequenceStore.compositions) {
		if (!composition.multicam) continue;
		const used = new Set(
			composition.items
				.filter((item) => !mediaIds.has(item.mediaId ?? ''))
				.map((item) => item.trackId)
		);
		const angles = composition.multicam.angles.filter((angle) => used.has(angle.trackId));
		if (angles.length === composition.multicam.angles.length) continue;
		const { soundId } = composition.multicam;
		const heard = angles.some((angle) => angle.id === soundId) ? soundId : undefined;
		sequenceStore.updateComposition(composition.id, {
			multicam: { angles, soundId: heard }
		});
	}
}

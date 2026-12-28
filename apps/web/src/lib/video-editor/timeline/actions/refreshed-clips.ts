/**
 * Brings clips in line with a linked file that was saved again. The file on disk already changed,
 * so this is no edit: every state undo can return to gets it too, and locked tracks do not stop it.
 */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { ProjectTimeline, SubComposition, TimelineItem } from '../../project/types';
import {
	sequenceStore,
	type SequenceRegistrySnapshot
} from '../../sequences/sequence-store.svelte';
import { commandHistory } from '../commands/command-store.svelte';
import { captureSnapshot } from '../commands/snapshot.svelte';
import type { TimelineSnapshot } from '../commands/types';
import {
	anchorSpeedRampBoundaries,
	hasVariableSpeed,
	variableSpeedDurationInFrames
} from '../source-time-map';
import { availableFrames, fittedTransform, scaledCrop, scaledCropKeyframes } from './fit-media';

const ASPECT_RATIO_EPSILON = 1e-3;

/** What a clip knows about the file it was made from. */
interface FileShape {
	width: number;
	height: number;
	fps: number;
	seconds: number;
}

type ShapeBefore = (item: TimelineItem, file: MediaMetadata, sequenceFps: number) => FileShape;

function sizePatch(
	item: TimelineItem,
	before: FileShape,
	file: MediaMetadata
): Partial<TimelineItem> {
	if (item.type !== 'video' && item.type !== 'image' && item.type !== 'lottie') return {};
	const { width, height } = file;
	if (!width || !height || (width === before.width && height === before.height)) return {};
	const patch: Partial<TimelineItem> = { sourceWidth: width, sourceHeight: height };
	if (!before.width || !before.height) return patch;
	const [scaleX, scaleY] = [width / before.width, height / before.height];
	if (item.crop) patch.crop = scaledCrop(item.crop, scaleX, scaleY);
	const keyframes = scaledCropKeyframes(item.keyframes, scaleX, scaleY);
	if (keyframes !== item.keyframes) patch.keyframes = keyframes;
	if (Math.abs(before.width / before.height - width / height) > ASPECT_RATIO_EPSILON) {
		const transform = fittedTransform(item.transform, width, height);
		if (transform) patch.transform = transform;
	}
	return patch;
}

/** The rate a clip counts its source frames in. */
function clipSourceFps(item: TimelineItem, sequenceFps: number): number {
	return item.sourceFps && item.sourceFps > 0 ? item.sourceFps : sequenceFps;
}

function framesOf(seconds: number, fps: number): number {
	return Math.max(1, Math.round(Math.max(seconds, 1 / fps) * fps));
}

/** Timeline frames that play from a source frame to the end of the file. */
function framesToEnd(
	{ seconds, fps }: Pick<FileShape, 'seconds' | 'fps'>,
	sourceStart: number,
	speed: number,
	sequenceFps: number
): number {
	const left = seconds - sourceStart / fps;
	return Math.min(
		availableFrames(framesOf(seconds, fps) - sourceStart, fps, sequenceFps, speed),
		Math.max(1, Math.round((left / speed) * sequenceFps))
	);
}

/** Space a clip can grow into before the next one on its track. */
function framesToNextClip(item: TimelineItem, items: readonly TimelineItem[]): number {
	const end = item.from + item.durationInFrames;
	return items.reduce(
		(room, other) =>
			other.id !== item.id && other.trackId === item.trackId && other.from >= end
				? Math.min(room, other.from - item.from)
				: room,
		Number.POSITIVE_INFINITY
	);
}

function timingPatch(
	item: TimelineItem,
	before: FileShape,
	file: MediaMetadata,
	sequenceFps: number,
	items: readonly TimelineItem[]
): Partial<TimelineItem> {
	if (item.type === 'image') return {};
	const fps = file.fps > 0 ? file.fps : before.fps;
	const seconds = file.duration;
	const lottie: Partial<TimelineItem> =
		item.type === 'lottie'
			? {
					lottieTotalFrames: file.lottieTotalFrames ?? 1,
					lottieFrameRate: file.fps || 30,
					lottieMarkers: file.lottieMarkers
				}
			: {};
	// Half a source frame: containers round their length to milliseconds.
	const sameLength = Math.abs(seconds - before.seconds) <= 0.5 / fps + 1e-3;
	if (sameLength && Math.abs(fps - before.fps) < 1e-3) return lottie;

	const scale = fps / before.fps;
	const sourceDuration = framesOf(seconds, fps);
	const sourceStart = Math.min(Math.round((item.sourceStart ?? 0) * scale), sourceDuration - 1);
	const sourceEnd = item.sourceEnd === undefined ? undefined : Math.round(item.sourceEnd * scale);
	const patch: Partial<TimelineItem> = {
		...lottie,
		sourceFps: fps,
		sourceDuration,
		sourceStart,
		...(sourceEnd !== undefined && { sourceEnd: Math.min(sourceEnd, sourceDuration) })
	};
	if (item.type === 'lottie' && item.lottieLoop !== false) return patch;

	if (hasVariableSpeed(item)) {
		const speedRamp = anchorSpeedRampBoundaries(item, sequenceFps)?.map((point) => ({
			...point,
			sourceFrame: point.sourceFrame * scale
		}));
		const fits = sameLength || sourceEnd === undefined || sourceEnd <= sourceDuration;
		if (fits && scale === 1) return patch;
		const next = { ...item, ...patch, speedRamp };
		return fits
			? { ...patch, speedRamp }
			: {
					...patch,
					speedRamp,
					durationInFrames: Math.max(
						1,
						Math.min(
							item.durationInFrames,
							Math.floor(variableSpeedDurationInFrames(next, sequenceFps) + 1e-6)
						)
					)
				};
	}

	if (sameLength) return patch;
	const speed = item.speed && item.speed > 0 ? item.speed : 1;
	const playable = framesToEnd({ seconds, fps }, sourceStart, speed, sequenceFps);
	// A clip that played to the end of its file still does, as far as the next clip lets it.
	const playedToEnd =
		item.durationInFrames >= framesToEnd(before, item.sourceStart ?? 0, speed, sequenceFps);
	const durationInFrames =
		item.durationInFrames > playable
			? playable
			: playedToEnd
				? Math.max(item.durationInFrames, Math.min(playable, framesToNextClip(item, items)))
				: item.durationInFrames;
	if (durationInFrames === item.durationInFrames) return patch;
	return {
		...patch,
		durationInFrames,
		sourceEnd:
			durationInFrames === playable
				? sourceDuration
				: Math.min(
						sourceDuration,
						sourceStart + Math.max(1, Math.round((durationInFrames / sequenceFps) * speed * fps))
					)
	};
}

function memo<T extends object>(change: (value: T) => T): (value: T) => T {
	const done = new Map<T, T>();
	return (value) => {
		let next = done.get(value);
		if (!next) {
			next = change(value);
			done.set(value, next);
		}
		return next;
	};
}

/**
 * Fits the clips of changed files wherever a document keeps them. Parts without such clips, and
 * parts that several undo states share, stay the same objects.
 */
function createRefit(files: ReadonlyMap<string, MediaMetadata>, shapeBefore: ShapeBefore) {
	const lists = new Map<readonly TimelineItem[], TimelineItem[]>();
	function items(list: TimelineItem[], fps: number): TimelineItem[] {
		const done = lists.get(list);
		if (done) return done;
		let changed = false;
		const next = list.map((item) => {
			const file = item.mediaId ? files.get(item.mediaId) : undefined;
			if (!file) return item;
			const before = shapeBefore(item, file, fps);
			const patch = {
				...sizePatch(item, before, file),
				...timingPatch(item, before, file, fps, list)
			};
			// SAFETY: the patch is a Partial<TimelineItem>, so its keys are item fields.
			const keys = Object.keys(patch) as (keyof TimelineItem)[];
			if (keys.every((key) => JSON.stringify(item[key]) === JSON.stringify(patch[key])))
				return item;
			changed = true;
			return { ...item, ...patch };
		});
		const result = changed ? next : list;
		lists.set(list, result);
		return result;
	}
	const composition = memo((entry: SubComposition): SubComposition => {
		const next = items(entry.items, entry.fps);
		if (next === entry.items) return entry;
		const durationInFrames = next.reduce(
			(end, item) => Math.max(end, item.from + item.durationInFrames),
			0
		);
		return { ...entry, items: next, durationInFrames };
	});
	const compositions = memo((list: SubComposition[]): SubComposition[] => {
		const next = list.map(composition);
		return next.some((entry, index) => entry !== list[index]) ? next : list;
	});
	const roots = new Map<ProjectTimeline, ProjectTimeline>();
	function root(timeline: ProjectTimeline, fps: number): ProjectTimeline {
		let next = roots.get(timeline);
		if (!next) {
			const list = items(timeline.items, fps);
			next = list === timeline.items ? timeline : { ...timeline, items: list };
			roots.set(timeline, next);
		}
		return next;
	}
	const registry = memo((entry: SequenceRegistrySnapshot): SequenceRegistrySnapshot => {
		const next = {
			...entry,
			compositions: compositions(entry.compositions),
			rootTimeline: root(entry.rootTimeline, entry.rootResolution.fps)
		};
		return next.compositions === entry.compositions && next.rootTimeline === entry.rootTimeline
			? entry
			: next;
	});
	const snapshot = memo((entry: TimelineSnapshot): TimelineSnapshot => {
		const next = {
			...entry,
			items: items(entry.items, entry.fps),
			sequenceRegistry: registry(entry.sequenceRegistry)
		};
		return next.items === entry.items && next.sequenceRegistry === entry.sequenceRegistry
			? entry
			: next;
	});
	return { items, snapshot };
}

export interface RefreshedMediaChange {
	oldMedia: MediaMetadata;
	newMedia: MediaMetadata;
}

export interface RefreshedMediaClipStats {
	clipIds: string[];
	shortenedClipIds: string[];
}

/** Every sequence of the open project, each clip list once. */
function openItemLists(): Array<{ items: TimelineItem[]; fps: number }> {
	const { items, fps, sequenceRegistry } = captureSnapshot();
	const active = sequenceStore.activeSequenceId;
	return [
		{ items, fps },
		...(active === null
			? []
			: [
					{
						items: sequenceRegistry.rootTimeline.items,
						fps: sequenceRegistry.rootResolution.fps
					}
				]),
		...sequenceRegistry.compositions.filter((composition) => composition.id !== active)
	];
}

/** Media the open project plays, in any of its sequences. */
export function usedMediaIds(): Set<string> {
	return new Set(
		openItemLists().flatMap(({ items }) =>
			items.flatMap((item) => (item.mediaId ? [item.mediaId] : []))
		)
	);
}

/** Updates every clip of files that were just read again. */
export function applyRefreshedMediaToSequences(
	changes: readonly RefreshedMediaChange[]
): Map<string, RefreshedMediaClipStats> {
	const before = new Map(changes.map(({ oldMedia, newMedia }) => [newMedia.id, oldMedia]));
	const refit = createRefit(
		new Map(changes.map(({ newMedia }) => [newMedia.id, newMedia])),
		(item, file, sequenceFps) => ({
			width: item.sourceWidth || before.get(file.id)?.width || 0,
			height: item.sourceHeight || before.get(file.id)?.height || 0,
			fps: clipSourceFps(item, sequenceFps),
			seconds: before.get(file.id)?.duration ?? file.duration
		})
	);
	const stats = new Map<string, RefreshedMediaClipStats>(
		changes.map(({ newMedia }) => [newMedia.id, { clipIds: [], shortenedClipIds: [] }])
	);
	for (const { items, fps } of openItemLists())
		refit.items(items, fps).forEach((next, index) => {
			const entry = next.mediaId ? stats.get(next.mediaId) : undefined;
			entry?.clipIds.push(next.id);
			if (next.durationInFrames < items[index]!.durationInFrames)
				entry?.shortenedClipIds.push(next.id);
		});
	commandHistory.rebase(refit.snapshot);
	return stats;
}

/**
 * Catches up a project that was closed, or is a copy of one, while a file it uses was saved again
 * in another project. Returns whether a clip changed.
 */
export function fitClipsToRefreshedFiles(media: readonly MediaMetadata[]): boolean {
	const files = new Map(
		media.flatMap((entry) => (entry.fileRefreshedAt === undefined ? [] : [[entry.id, entry]]))
	);
	if (files.size === 0) return false;
	const refit = createRefit(files, (item, file, sequenceFps) => {
		const fps = clipSourceFps(item, sequenceFps);
		return {
			width: item.sourceWidth || file.width,
			height: item.sourceHeight || file.height,
			fps,
			seconds: item.sourceDuration ? item.sourceDuration / fps : file.duration
		};
	});
	return commandHistory.rebase(refit.snapshot);
}

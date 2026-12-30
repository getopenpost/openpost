/*
 * Bulk exact placement of 1 to 400 clips in one undo step.
 * Validates every entry (media, source range, target time, track, overlap and
 * properties) before changing anything, reporting all problems with their
 * entry index.
 */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { dbToLinearGain } from '../../media/clip-fades';
import { mediaDurationInFrames } from '../../media/media-drop-placement';
import { resolveProjectMediaRef } from '../../media/resolve-media-ref';
import type { ItemTransform, TimelineItem, TimelineTrack } from '../../project/types';
import { sequenceStore } from '../../sequences/sequence-store.svelte';
import { execute } from '../commands/command-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import { trackTargets } from '../stores/track-target-store.svelte';
import { DEFAULT_AUDIO_TRACK_HEIGHT, DEFAULT_VIDEO_TRACK_HEIGHT } from '../track-resize';
import {
	effectiveMediaTracks,
	isAudioTrack,
	isTrackGroup,
	stackedMediaTracks,
	trackBadges
} from '../utils/track-groups';
import { mediaClipItem } from './insert-media';
import { nextTrackName } from './track-placement';

export const MAX_PLACE_ENTRIES = 2000;
export const MAX_AUTO_TRACK_NUMBER = 24;

export type PlaceOverlapMode = 'error' | 'above';
export type PlaceFillMode = 'fit' | 'fill' | 'cover' | 'contain';

export type PlaceAtSpec =
	| number
	| 'after'
	| string
	| { seconds: number }
	| { frames: number }
	| { after: number | string; gap_seconds?: number; gap_frames?: number };

export interface PlaceTransformInput {
	x?: number;
	y?: number;
	width?: number;
	height?: number;
	scale?: number;
	scaleX?: number;
	scaleY?: number;
	rotation?: number;
	opacity?: number;
}

export interface PlaceEntryInput {
	ref?: string;
	media: string;
	in?: number;
	out?: number;
	seconds?: number;
	at?: PlaceAtSpec;
	track?: string;
	rate?: number;
	volume_db?: number;
	fade_in?: number;
	fade_out?: number;
	transform?: PlaceTransformInput;
	fill?: PlaceFillMode;
	name?: string;
	sound?: boolean;
	overlap?: PlaceOverlapMode;
}

export interface PlaceProblem {
	index: number;
	message: string;
}

export interface PlacedEntryReceipt {
	index: number;
	id: string;
	name: string;
	start: number;
	end: number;
	start_frame: number;
	end_frame: number;
	track: string;
	track_id: string;
}

export type PlaceTimelineResult =
	| {
			ok: true;
			count: number;
			itemIds: string[];
			entries: PlacedEntryReceipt[];
	  }
	| {
			ok: false;
			problems: PlaceProblem[];
	  };

interface PlannedEntry {
	index: number;
	ref?: string;
	name: string;
	media: MediaMetadata;
	itemType: TimelineItem['type'];
	trackKind: 'video' | 'audio';
	from: number;
	durationInFrames: number;
	sourceStart?: number;
	sourceEnd?: number;
	sourceDuration?: number;
	sourceFps?: number;
	trackId: string;
	rate: number;
	volume: number;
	fadeIn?: number;
	fadeOut?: number;
	fill?: PlaceFillMode;
	transform?: PlaceTransformInput;
}

interface SimulatedItem {
	id: string;
	trackId: string;
	from: number;
	durationInFrames: number;
	type: TimelineItem['type'];
	label: string;
}

const NLE_BADGE_PATTERN = /^([va])(\d+)$/i;

function roundSeconds(frames: number, fps: number): number {
	return Math.round((frames / fps) * 1000) / 1000;
}

function itemKindForMedia(media: MediaMetadata): TimelineItem['type'] {
	if (media.tags.includes('audio')) return 'audio';
	if (media.tags.includes('lottie')) return 'lottie';
	if (media.tags.includes('image')) return 'image';
	return 'video';
}

function makeVirtualTrack(
	tracks: readonly TimelineTrack[],
	kind: 'video' | 'audio',
	id: string
): TimelineTrack {
	const orders = tracks.map((track) => track.order);
	const minOrder = orders.length > 0 ? Math.min(...orders) : 0;
	const maxOrder = orders.length > 0 ? Math.max(...orders) : -1;
	return {
		id,
		name: nextTrackName(tracks, kind),
		kind,
		height: kind === 'video' ? DEFAULT_VIDEO_TRACK_HEIGHT : DEFAULT_AUDIO_TRACK_HEIGHT,
		locked: false,
		syncLock: true,
		visible: true,
		muted: false,
		solo: false,
		volume: 1,
		order: kind === 'video' ? minOrder - 1 : maxOrder + 1
	};
}

/** Ensure NLE track number N exists for kind ('video' -> V1..VN, 'audio' -> A1..AN). */
function ensureNleTrack(
	simTracks: TimelineTrack[],
	createdTracks: TimelineTrack[],
	kind: 'video' | 'audio',
	targetNumber: number
): TimelineTrack | null {
	const sameKind = (): TimelineTrack[] => {
		const stacked = stackedMediaTracks(simTracks).filter(
			(track) => isAudioTrack(track) === (kind === 'audio')
		);
		return kind === 'audio' ? stacked : stacked.toReversed();
	};
	let list = sameKind();
	while (list.length < targetNumber) {
		const created = makeVirtualTrack(simTracks, kind, crypto.randomUUID());
		simTracks.push(created);
		createdTracks.push(created);
		list = sameKind();
	}
	return list[targetNumber - 1] ?? null;
}

/** Per-track sorted interval index for O(log N) collision checks and auto-track placement. */
class SimTrackIndex {
	private readonly exclusiveByTrack = new Map<
		string,
		{ items: SimulatedItem[]; maxDuration: number }
	>();
	private readonly audioByTrack = new Map<
		string,
		{ items: SimulatedItem[]; maxDuration: number }
	>();

	constructor(initial: readonly SimulatedItem[]) {
		for (let i = 0; i < initial.length; i++) {
			this.add(initial[i]!, false);
		}
		for (const bucket of this.exclusiveByTrack.values())
			bucket.items.sort((a, b) => a.from - b.from);
		for (const bucket of this.audioByTrack.values()) bucket.items.sort((a, b) => a.from - b.from);
	}

	private bucketFor(
		trackId: string,
		kind: 'video' | 'audio'
	): { items: SimulatedItem[]; maxDuration: number } | undefined {
		return kind === 'audio' ? this.audioByTrack.get(trackId) : this.exclusiveByTrack.get(trackId);
	}

	add(item: SimulatedItem, keepSorted = true): void {
		if (item.type === 'adjustment' || item.type === 'controller') return;
		const map = item.type === 'audio' ? this.audioByTrack : this.exclusiveByTrack;
		const bucket = map.get(item.trackId);
		if (!bucket) {
			map.set(item.trackId, { items: [item], maxDuration: item.durationInFrames });
			return;
		}
		if (item.durationInFrames > bucket.maxDuration) bucket.maxDuration = item.durationInFrames;
		const list = bucket.items;
		if (!keepSorted || list.length === 0 || list[list.length - 1]!.from <= item.from) {
			list.push(item);
			return;
		}
		// Binary insertion keeps the track list sorted by `from`.
		let lo = 0;
		let hi = list.length;
		while (lo < hi) {
			const mid = (lo + hi) >>> 1;
			if (list[mid]!.from <= item.from) lo = mid + 1;
			else hi = mid;
		}
		list.splice(lo, 0, item);
	}

	findCollision(
		trackId: string,
		from: number,
		durationInFrames: number,
		trackKind: 'video' | 'audio'
	): SimulatedItem | undefined {
		const bucket = this.bucketFor(trackId, trackKind);
		if (!bucket || bucket.items.length === 0 || durationInFrames <= 0) return undefined;
		const list = bucket.items;
		const end = from + durationInFrames;
		// First item with item.from >= end; scan backwards bounded by maxDuration on this track.
		let lo = 0;
		let hi = list.length;
		while (lo < hi) {
			const mid = (lo + hi) >>> 1;
			if (list[mid]!.from < end) lo = mid + 1;
			else hi = mid;
		}
		const floor = from - bucket.maxDuration;
		for (let i = lo - 1; i >= 0; i--) {
			const item = list[i]!;
			if (item.from + item.durationInFrames > from) return item;
			if (item.from <= floor) break;
		}
		return undefined;
	}
}

interface OpenTrackPlan {
	track: TimelineTrack;
	created: boolean;
}

function planOpenTrackIndexed(options: {
	tracks: readonly TimelineTrack[];
	index: SimTrackIndex;
	kind: 'video' | 'audio';
	from: number;
	durationInFrames: number;
	label: string;
	preferredTrackId?: string;
	createId: () => string;
}): OpenTrackPlan {
	const sameKind = stackedMediaTracks(options.tracks).filter(
		(track) => (track.kind === 'audio') === (options.kind === 'audio')
	);
	const outward = options.kind === 'audio' ? sameKind : sameKind.toReversed();
	const preferredIndex = options.preferredTrackId
		? outward.findIndex((track) => track.id === options.preferredTrackId)
		: -1;
	const startIndex = Math.max(0, preferredIndex);
	const candidates = outward
		.slice(startIndex)
		.filter(
			(track) => !track.locked && (track.visible !== false || track.id === options.preferredTrackId)
		);
	const open = candidates.find(
		(track) =>
			!options.index.findCollision(track.id, options.from, options.durationInFrames, options.kind)
	);
	if (open) return { track: open, created: false };
	const orders = options.tracks.map((track) => track.order);
	return {
		created: true,
		track: {
			id: options.createId(),
			name: options.label,
			kind: options.kind,
			height: options.kind === 'video' ? DEFAULT_VIDEO_TRACK_HEIGHT : DEFAULT_AUDIO_TRACK_HEIGHT,
			locked: false,
			syncLock: true,
			visible: true,
			muted: false,
			solo: false,
			volume: 1,
			order:
				options.kind === 'video'
					? (orders.length > 0 ? Math.min(...orders) : 0) - 1
					: (orders.length > 0 ? Math.max(...orders) : -1) + 1
		}
	};
}

function resolveNamedTrack(
	raw: string,
	trackKind: 'video' | 'audio',
	simTracks: TimelineTrack[],
	createdTracks: TimelineTrack[]
): { track: TimelineTrack; problem?: undefined } | { track: null; problem: string } {
	const trimmed = raw.trim();
	const badgeMatch = NLE_BADGE_PATTERN.exec(trimmed);
	if (badgeMatch) {
		const prefix = badgeMatch[1]!.toUpperCase();
		const number = Number(badgeMatch[2]);
		const requestedKind: 'video' | 'audio' = prefix === 'A' ? 'audio' : 'video';
		if (requestedKind !== trackKind) {
			return {
				track: null,
				problem: `cannot place ${trackKind} media on ${requestedKind} track "${trimmed.toUpperCase()}"`
			};
		}
		if (!Number.isSafeInteger(number) || number < 1 || number > MAX_AUTO_TRACK_NUMBER) {
			return {
				track: null,
				problem: `track "${trimmed}" number must be between 1 and ${MAX_AUTO_TRACK_NUMBER}`
			};
		}
		const target = ensureNleTrack(simTracks, createdTracks, trackKind, number);
		if (!target) return { track: null, problem: `track "${trimmed}" could not be resolved` };
		return { track: target };
	}

	const byId = simTracks.find((track) => track.id === trimmed && !isTrackGroup(track));
	if (byId) {
		if ((isAudioTrack(byId) ? 'audio' : 'video') !== trackKind) {
			return {
				track: null,
				problem: `cannot place ${trackKind} media on ${isAudioTrack(byId) ? 'audio' : 'video'} track "${trimmed}"`
			};
		}
		return { track: byId };
	}

	const byName = simTracks.filter(
		(track) => !isTrackGroup(track) && track.name.toLowerCase() === trimmed.toLowerCase()
	);
	if (byName.length === 1 && byName[0]) {
		const found = byName[0];
		if ((isAudioTrack(found) ? 'audio' : 'video') !== trackKind) {
			return {
				track: null,
				problem: `cannot place ${trackKind} media on ${isAudioTrack(found) ? 'audio' : 'video'} track "${found.name}"`
			};
		}
		return { track: found };
	}
	if (byName.length > 1) {
		return {
			track: null,
			problem: `several tracks are named "${trimmed}"; use a track label (such as V1) or track id`
		};
	}

	return {
		track: null,
		problem: `unknown track "${trimmed}"; use a label such as V1, V2, A1, a track id, or "auto"`
	};
}

function resolveStartFrame(
	at: PlaceAtSpec | undefined,
	index: number,
	fps: number,
	placedByIndex: ReadonlyMap<number, { from: number; end: number }>,
	placedByKey: ReadonlyMap<string, { from: number; end: number }>
): { frame: number; problem?: undefined } | { frame: null; problem: string } {
	const lookupAfter = (
		target: number | string,
		gapFrames: number
	): { frame: number; problem?: undefined } | { frame: null; problem: string } => {
		let anchor: { from: number; end: number } | undefined;
		if (Number.isFinite(target)) {
			const numeric = Number(target);
			if (!Number.isInteger(numeric) || numeric < 0 || numeric >= index) {
				return {
					frame: null,
					problem: `after index ${target} must refer to an earlier entry (0..${Math.max(0, index - 1)})`
				};
			}
			anchor = placedByIndex.get(numeric);
		} else {
			anchor = placedByKey.get(String(target));
		}
		if (!anchor) {
			return {
				frame: null,
				problem: `cannot place after "${target}": no earlier entry has that ref, name or index`
			};
		}
		const frame = anchor.end + gapFrames;
		if (frame < 0) return { frame: null, problem: 'computed start time is before frame 0' };
		return { frame };
	};

	if (at === undefined) {
		if (index === 0) return { frame: 0 };
		return lookupAfter(index - 1, 0);
	}
	if (at === 'after') {
		if (index === 0) {
			return { frame: null, problem: 'first entry cannot use at: "after"' };
		}
		return lookupAfter(index - 1, 0);
	}
	if (at instanceof Object) {
		if ('frames' in at) {
			if (!Number.isInteger(at.frames) || at.frames < 0) {
				return { frame: null, problem: 'at.frames must be a non-negative integer' };
			}
			return { frame: at.frames };
		}
		if ('seconds' in at) {
			if (!Number.isFinite(at.seconds) || at.seconds < 0) {
				return { frame: null, problem: 'at.seconds must be a non-negative finite number' };
			}
			return { frame: Math.round(at.seconds * fps) };
		}
		const gapFrames =
			at.gap_frames !== undefined
				? at.gap_frames
				: at.gap_seconds !== undefined
					? Math.round(at.gap_seconds * fps)
					: 0;
		return lookupAfter(at.after, gapFrames);
	}
	if (Number.isFinite(at)) {
		const seconds = Number(at);
		if (seconds < 0) {
			return { frame: null, problem: 'at seconds must be a non-negative finite number' };
		}
		return { frame: Math.round(seconds * fps) };
	}
	const text = String(at);
	if (text.startsWith('after:')) {
		const target = text.slice('after:'.length).trim();
		if (!target) return { frame: null, problem: 'after: needs an entry ref, name or index' };
		return lookupAfter(target, 0);
	}
	return { frame: null, problem: `invalid at value "${text}"` };
}

function computeClipTransform(
	media: MediaMetadata,
	base: ItemTransform | undefined,
	canvas: { width: number; height: number },
	fill: PlaceFillMode | undefined,
	patch: PlaceTransformInput | undefined
): ItemTransform | undefined {
	if (!base && !patch) return undefined;
	const sourceWidth = media.width || canvas.width;
	const sourceHeight = media.height || canvas.height;
	let transform: ItemTransform = {
		...(base ?? { x: 0, y: 0, width: canvas.width, height: canvas.height, rotation: 0 })
	};
	if (fill) {
		const mode = fill === 'fill' || fill === 'cover' ? 'fill' : 'fit';
		const scale = (mode === 'fit' ? Math.min : Math.max)(
			canvas.width / sourceWidth,
			canvas.height / sourceHeight
		);
		transform = {
			...transform,
			x: 0,
			y: 0,
			width: Math.round(sourceWidth * scale),
			height: Math.round(sourceHeight * scale)
		};
	}
	if (patch) {
		const baseWidth = transform.width ?? sourceWidth;
		const baseHeight = transform.height ?? sourceHeight;
		if (patch.scale !== undefined) {
			transform.width = Math.round(baseWidth * patch.scale);
			transform.height = Math.round(baseHeight * patch.scale);
		}
		if (patch.width !== undefined) transform.width = Math.round(patch.width);
		if (patch.height !== undefined) transform.height = Math.round(patch.height);
		if (patch.x !== undefined) transform.x = patch.x;
		if (patch.y !== undefined) transform.y = patch.y;
		if (patch.scaleX !== undefined) transform.scaleX = patch.scaleX;
		if (patch.scaleY !== undefined) transform.scaleY = patch.scaleY;
		if (patch.rotation !== undefined) transform.rotation = patch.rotation;
		if (patch.opacity !== undefined) transform.opacity = patch.opacity;
	}
	return transform;
}

/**
 * Validate and place 1 to 400 media entries in one atomic undoable command.
 * All validation errors across the whole list are reported together, and the
 * timeline is untouched if any entry is invalid.
 */
export function placeTimeline(options: {
	entries: readonly PlaceEntryInput[];
	overlap?: PlaceOverlapMode;
	folderMatches?: ReadonlyMap<string, string[]>;
}): PlaceTimelineResult {
	const { entries, folderMatches } = options;
	const defaultOverlap: PlaceOverlapMode = options.overlap ?? 'error';
	const fps = timelineStore.fps;
	const canvas = { width: sequenceStore.activeWidth, height: sequenceStore.activeHeight };
	const problems: PlaceProblem[] = [];

	// Work on a pure simulation of tracks and items so nothing mutates before validation succeeds.
	const simTracks: TimelineTrack[] = timelineStore.tracks.map((track) => ({ ...track }));
	const createdTracks: TimelineTrack[] = [];
	const simIndex = new SimTrackIndex(
		timelineStore.items.map((item) => ({
			id: item.id,
			trackId: item.trackId,
			from: item.from,
			durationInFrames: item.durationInFrames,
			type: item.type,
			label: item.label
		}))
	);

	const placedByIndex = new Map<number, { from: number; end: number }>();
	const placedByKey = new Map<string, { from: number; end: number }>();
	const planned: PlannedEntry[] = [];

	for (let index = 0; index < entries.length; index++) {
		const entry = entries[index]!;
		const entryProblemsStart = problems.length;
		const addProblem = (message: string) => problems.push({ index, message });

		const resolvedMedia = resolveProjectMediaRef(entry.media, folderMatches);
		if (!resolvedMedia.media) {
			addProblem(resolvedMedia.problem);
			continue;
		}
		const media = resolvedMedia.media;
		const itemType = itemKindForMedia(media);
		const trackKind: 'video' | 'audio' = itemType === 'audio' ? 'audio' : 'video';
		const isStill = itemType === 'image';

		const rate = entry.rate ?? 1;
		if (!Number.isFinite(rate) || rate < 0.1 || rate > 16) {
			addProblem('rate must be between 0.1 and 16');
		}

		if (entry.sound === false && entry.volume_db !== undefined) {
			addProblem('use sound: false or volume_db, not both');
		}
		if (entry.out !== undefined && entry.seconds !== undefined) {
			addProblem('use out or seconds, not both');
		}

		const inSeconds = entry.in ?? 0;
		if (!Number.isFinite(inSeconds) || inSeconds < 0) {
			addProblem('in must be a non-negative number of seconds');
		}

		let durationInFrames = 0;
		const sourceStartSeconds = inSeconds;
		let sourceEndSeconds = inSeconds;

		if (entry.out !== undefined) {
			if (entry.out <= inSeconds) {
				addProblem(`out (${entry.out}s) must be greater than in (${inSeconds}s)`);
			} else {
				const sourceSpan = entry.out - inSeconds;
				durationInFrames = Math.max(1, Math.round((sourceSpan / rate) * fps));
				sourceEndSeconds = entry.out;
			}
		} else if (entry.seconds !== undefined) {
			durationInFrames = Math.max(1, Math.round(entry.seconds * fps));
			sourceEndSeconds = inSeconds + entry.seconds * rate;
		} else if (isStill) {
			durationInFrames = mediaDurationInFrames(media, fps);
			sourceEndSeconds = durationInFrames / fps;
		} else if (media.duration > inSeconds) {
			const sourceSpan = media.duration - inSeconds;
			durationInFrames = Math.max(1, Math.round((sourceSpan / rate) * fps));
			sourceEndSeconds = media.duration;
		} else {
			addProblem(
				`in (${inSeconds.toFixed(2)}s) is at or past the end of "${media.fileName}" (${media.duration.toFixed(2)}s)`
			);
		}

		if (!isStill && media.duration > 0 && sourceEndSeconds > media.duration + 0.05) {
			addProblem(
				`source range ends at ${sourceEndSeconds.toFixed(2)}s, past the end of "${media.fileName}" (${media.duration.toFixed(2)}s)`
			);
		}

		if (durationInFrames > 0) {
			const clipSec = durationInFrames / fps;
			const fadeIn = entry.fade_in ?? 0;
			const fadeOut = entry.fade_out ?? 0;
			if (fadeIn > clipSec || fadeOut > clipSec) {
				addProblem(`fade duration exceeds clip length (${clipSec.toFixed(2)}s)`);
			} else if (fadeIn > 0 && fadeOut > 0 && fadeIn + fadeOut > clipSec) {
				addProblem(
					`fade_in + fade_out (${(fadeIn + fadeOut).toFixed(2)}s) exceeds clip length (${clipSec.toFixed(2)}s)`
				);
			}
		}

		const start = resolveStartFrame(entry.at, index, fps, placedByIndex, placedByKey);
		if (start.frame === null) {
			addProblem(start.problem);
		}

		if (problems.length > entryProblemsStart || start.frame === null || durationInFrames < 1) {
			continue;
		}

		const from = start.frame;
		const overlapMode: PlaceOverlapMode = entry.overlap ?? defaultOverlap;
		const requestedTrack = entry.track?.trim();
		const isAutoTrack = !requestedTrack || requestedTrack.toLowerCase() === 'auto';

		let chosenTrack: TimelineTrack | null = null;
		if (isAutoTrack) {
			const preferredTrackId = trackTargets.resolve(simTracks, trackKind);
			const plan = planOpenTrackIndexed({
				kind: trackKind,
				from,
				durationInFrames,
				label: nextTrackName(simTracks, trackKind),
				preferredTrackId,
				tracks: effectiveMediaTracks(simTracks),
				index: simIndex,
				createId: () => crypto.randomUUID()
			});
			if (plan.created) {
				simTracks.push(plan.track);
				createdTracks.push(plan.track);
			}
			chosenTrack = plan.track;
		} else {
			const resolvedTrack = resolveNamedTrack(requestedTrack, trackKind, simTracks, createdTracks);
			if (!resolvedTrack.track) {
				addProblem(resolvedTrack.problem);
				continue;
			}
			const effective = effectiveMediaTracks(simTracks).find(
				(track) => track.id === resolvedTrack.track.id
			);
			if (effective?.locked) {
				addProblem(`track "${requestedTrack}" is locked`);
				continue;
			}
			const collision = simIndex.findCollision(
				resolvedTrack.track.id,
				from,
				durationInFrames,
				trackKind
			);
			if (collision) {
				if (overlapMode === 'above') {
					const plan = planOpenTrackIndexed({
						kind: trackKind,
						from,
						durationInFrames,
						label: nextTrackName(simTracks, trackKind),
						preferredTrackId: resolvedTrack.track.id,
						tracks: effectiveMediaTracks(simTracks),
						index: simIndex,
						createId: () => crypto.randomUUID()
					});
					if (plan.created) {
						simTracks.push(plan.track);
						createdTracks.push(plan.track);
					}
					chosenTrack = plan.track;
				} else {
					const badge =
						trackBadges(simTracks).get(resolvedTrack.track.id) ?? resolvedTrack.track.name;
					addProblem(
						`overlaps "${collision.label}" on ${badge} (${roundSeconds(collision.from, fps)}s-${roundSeconds(collision.from + collision.durationInFrames, fps)}s); pass overlap: "above" to move to the next free track`
					);
					continue;
				}
			} else {
				chosenTrack = resolvedTrack.track;
			}
		}

		const sourceFps = isStill ? undefined : media.fps > 0 ? media.fps : fps;
		const sourceDuration = isStill
			? durationInFrames
			: Math.max(
					1,
					Math.round(Math.max(media.duration, 1 / (sourceFps ?? fps)) * (sourceFps ?? fps))
				);
		const sourceStart = isStill ? 0 : Math.round(sourceStartSeconds * (sourceFps ?? fps));
		const sourceEnd = isStill
			? undefined
			: Math.min(sourceDuration, Math.round(sourceEndSeconds * (sourceFps ?? fps)));

		const volume =
			entry.sound === false
				? 0
				: entry.volume_db !== undefined
					? dbToLinearGain(entry.volume_db)
					: 1;
		const name = entry.name ?? media.fileName;

		const simId = `planned-${index}`;
		simIndex.add({
			id: simId,
			trackId: chosenTrack.id,
			from,
			durationInFrames,
			type: itemType,
			label: name
		});

		const span = { from, end: from + durationInFrames };
		placedByIndex.set(index, span);
		if (entry.ref) placedByKey.set(entry.ref, span);
		if (entry.name) placedByKey.set(entry.name, span);

		planned.push({
			index,
			ref: entry.ref,
			name,
			media,
			itemType,
			trackKind,
			from,
			durationInFrames,
			sourceStart,
			sourceEnd,
			sourceDuration,
			sourceFps,
			trackId: chosenTrack.id,
			rate,
			volume,
			fadeIn: entry.fade_in,
			fadeOut: entry.fade_out,
			fill: entry.fill,
			transform: entry.transform
		});
	}

	if (problems.length > 0) {
		return { ok: false, problems };
	}

	return execute('PLACE_TIMELINE', () => {
		if (createdTracks.length > 0) {
			timelineStore._setTracks([...timelineStore.tracks, ...createdTracks]);
		}
		const badges = trackBadges(timelineStore.tracks);
		const receipts: PlacedEntryReceipt[] = [];
		const itemIds: string[] = [];
		const newItems: TimelineItem[] = [];

		for (const plan of planned) {
			const base = mediaClipItem(plan.media, {
				trackId: plan.trackId,
				from: plan.from,
				durationInFrames: plan.durationInFrames,
				fps,
				canvas,
				label: plan.name
			});
			const item: TimelineItem = {
				...base,
				volume: plan.volume
			};
			if (plan.rate !== 1) item.speed = plan.rate;
			if (plan.sourceStart !== undefined) item.sourceStart = plan.sourceStart;
			if (plan.sourceEnd !== undefined) item.sourceEnd = plan.sourceEnd;
			if (plan.sourceDuration !== undefined) item.sourceDuration = plan.sourceDuration;
			if (plan.sourceFps !== undefined) item.sourceFps = plan.sourceFps;
			if (plan.trackKind === 'video') {
				item.transform = computeClipTransform(
					plan.media,
					base.transform,
					canvas,
					plan.fill,
					plan.transform
				);
			}
			if (plan.fadeIn !== undefined && plan.fadeIn > 0) {
				if (plan.trackKind === 'video') item.fadeIn = plan.fadeIn;
				if (plan.trackKind === 'audio' || (plan.media.hasAudio !== false && plan.volume > 0)) {
					item.audioFadeIn = plan.fadeIn;
				}
			}
			if (plan.fadeOut !== undefined && plan.fadeOut > 0) {
				if (plan.trackKind === 'video') item.fadeOut = plan.fadeOut;
				if (plan.trackKind === 'audio' || (plan.media.hasAudio !== false && plan.volume > 0)) {
					item.audioFadeOut = plan.fadeOut;
				}
			}

			newItems.push(item);
			itemIds.push(item.id);
			const endFrame = item.from + item.durationInFrames;
			receipts.push({
				index: plan.index,
				id: item.id,
				name: item.label,
				start: roundSeconds(item.from, fps),
				end: roundSeconds(endFrame, fps),
				start_frame: item.from,
				end_frame: endFrame,
				track: badges.get(item.trackId) ?? item.trackId,
				track_id: item.trackId
			});
		}

		if (newItems.length > 0) {
			timelineStore._setItems([...timelineStore.items, ...newItems]);
		}

		return {
			ok: true as const,
			count: receipts.length,
			itemIds,
			entries: receipts
		};
	});
}

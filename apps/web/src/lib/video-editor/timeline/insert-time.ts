/*
 * Add time to a sequence without stopping it. Everything after a pause moves later on all
 * tracks, and what plays through it carries on: a recording shows quiet moments of itself,
 * music keeps playing, and graphics stay on screen until what comes next.
 * Pure: `actions/insert-time` reads the stores and commits the result as one edit.
 */
import { cloneSubCompositionDocument } from '../project/project-clone';
import type {
	SubComposition,
	TimelineItem,
	TimelineMarker,
	TimelineTrack,
	TimelineTransition
} from '../project/types';
import { synchronizeTranscriptCaptionsAfterSplit } from '../transcript/split-transcript-captions';
import { resolveAnimatedItemLocalAt } from './animated-properties';
import { holdAnimation, isStillAt, mapAnimationFrames, shiftAnimation } from './local-animation';
import { pauseFootage, type PauseFootage } from './pause-footage';
import type { SourceRange } from './source-range';
import { hasVariableSpeed } from './source-time-map';
import { splitTimelineItem, type SplitHalves } from './split-item';
import { getMediaSourceFps } from './utils/media-item-frames';
import { MIN_SPEED } from './utils/source-calculations';
import { effectiveMediaTracks } from './utils/track-groups';
import { isTrackSyncLockEnabled } from './utils/track-sync-lock';

export interface Pause {
	/** Timeline frame the pause starts at, before any of them are added. */
	frame: number;
	frames: number;
}

export interface InsertTimeInput {
	items: readonly TimelineItem[];
	tracks: readonly TimelineTrack[];
	transitions: readonly TimelineTransition[];
	markers: readonly TimelineMarker[];
	compositions: readonly SubComposition[];
	fps: number;
	pauses: readonly Pause[];
	/** Quiet moments of a recording with words, or undefined for music, footage and graphics. */
	quiet: (mediaId: string) => readonly SourceRange[] | undefined;
}

/** What the recording shows in a pause. */
export type PausePicture = 'continues' | 'quiet moment' | 'slows down' | 'nothing';

export interface AddedPause {
	/** Timeline frame the pause starts at once all of them are added. */
	frame: number;
	frames: number;
	/** Absent when no recording plays there. */
	recording?: PausePicture;
	/** Clips that stay on screen or keep playing through the pause. */
	carried: string[];
	/** Video clips that play slower through the pause. */
	slowed: string[];
}

export interface InsertedTime {
	items: TimelineItem[];
	transitions: TimelineTransition[];
	markers: TimelineMarker[];
	/** Copies of nested sequences that got longer. */
	compositions: SubComposition[];
	pauses: AddedPause[];
}

const end = (item: TimelineItem) => item.from + item.durationInFrames;
const isMedia = (item: TimelineItem) => item.type === 'video' || item.type === 'audio';

/**
 * The frame near `at` where the picture can best wait: nothing is moving and the most is
 * visible, so a pause neither freezes an entrance halfway nor waits on an empty screen.
 */
function waitFrame(items: readonly TimelineItem[], duration: number, at: number, fps: number) {
	const visible = (frame: number) => {
		const shown = items.filter(
			(item) => item.type !== 'audio' && item.from < frame && end(item) >= frame
		);
		if (!shown.every((item) => isStillAt(item, frame - item.from))) return -1;
		return shown.reduce(
			(sum, item) => sum + (resolveAnimatedItemLocalAt(item, frame).transform?.opacity ?? 1),
			0
		);
	};
	let best = { frame: at, visible: visible(at) };
	for (let distance = 1; distance <= fps; distance += 1)
		for (const frame of [at + distance, at - distance]) {
			if (frame <= 0 || frame > duration) continue;
			const score = visible(frame);
			if (score > best.visible + 1e-6) best = { frame, visible: score };
		}
	return best.frame;
}

/** Play a stretch of a silent video slower, so it moves through the pause and is back in time after. */
function slowThrough(item: TimelineItem, at: number, frames: number, fps: number): TimelineItem[] {
	const speed = item.speed ?? 1;
	const stretch = Math.min(frames, item.durationInFrames - at);
	const left = at > 0 ? splitTimelineItem(item, at, fps) : null;
	const rest = left?.right ?? item;
	const right = stretch < rest.durationInFrames ? splitTimelineItem(rest, stretch, fps) : null;
	const middle = right?.left ?? rest;
	const slowed = Math.max(MIN_SPEED, (speed * stretch) / (stretch + frames));
	const duration = Math.min(stretch + frames, Math.round((stretch * speed) / slowed));
	return [
		...(left ? [left.left] : []),
		{
			...middle,
			durationInFrames: duration,
			speed: slowed,
			audioDetached: true,
			...mapAnimationFrames(middle, (frame) => Math.round((frame * duration) / stretch))
		},
		...(right ? [{ ...right.right, from: right.right.from + frames }] : [])
	];
}

/** What follows a clip in its source, slow enough to last a pause. */
function slowTail(item: TimelineItem, frames: number, fps: number): TimelineItem | null {
	const speed = item.speed ?? 1;
	const perFrame = (speed * getMediaSourceFps(item, fps)) / fps;
	const start = item.sourceEnd ?? (item.sourceStart ?? 0) + item.durationInFrames * perFrame;
	const source = Math.ceil((frames * perFrame * MIN_SPEED) / speed);
	if (item.sourceDuration === undefined || start + source > item.sourceDuration) return null;
	const piece: TimelineItem = {
		...item,
		id: crypto.randomUUID(),
		originId: item.originId ?? item.id,
		from: end(item),
		durationInFrames: frames,
		sourceStart: start,
		sourceEnd: start + source,
		speed: MIN_SPEED,
		audioDetached: true,
		...shiftAnimation(item, item.durationInFrames)
	};
	for (const key of FADES) delete piece[key];
	return piece;
}

/** Let a sound run on into the source it has left. */
function playOn(item: TimelineItem, at: number, frames: number, fps: number): TimelineItem {
	if (item.isReversed || hasVariableSpeed(item) || item.sourceEnd === undefined) return item;
	const perFrame = ((item.speed ?? 1) * getMediaSourceFps(item, fps)) / fps;
	const more = Math.min(
		frames,
		Math.floor(((item.sourceDuration ?? item.sourceEnd) - item.sourceEnd) / perFrame)
	);
	if (more <= 0) return item;
	return {
		...item,
		durationInFrames: item.durationInFrames + more,
		sourceEnd: item.sourceEnd + Math.round(more * perFrame),
		...mapAnimationFrames(item, (frame) => (frame >= at ? frame + more : frame))
	};
}

/** Imported subtitles keep their cues in sequence frames. */
function laterCues(item: TimelineItem, at: number, frames: number): Pick<TimelineItem, 'cues'> {
	if (item.type !== 'subtitle' || !item.cues || item.captionSource?.type === 'transcript')
		return {};
	const later = (frame: number) => (frame >= at ? frame + frames : frame);
	return {
		cues: item.cues.map((cue) => ({
			...cue,
			startFrame: later(cue.startFrame),
			endFrame: later(cue.endFrame),
			...(cue.words && {
				words: cue.words.map((word) => ({
					...word,
					startFrame: later(word.startFrame),
					endFrame: later(word.endFrame)
				}))
			})
		}))
	};
}

const FADES = [
	'fadeIn',
	'fadeOut',
	'audioFadeIn',
	'audioFadeOut',
	'videoFadeOffsets',
	'audioFadeOffsets'
] as const;

/** Copies of nested sequences this edit already made longer, by id. */
type Copies = Map<string, SubComposition>;

interface Context {
	fps: number;
	compositions: ReadonlyMap<string, SubComposition>;
	copies: Copies;
}

function longerComposition(
	id: string,
	at: number,
	frames: number,
	context: Context,
	shared: Map<string, SubComposition>
): SubComposition | null {
	const known = shared.get(id);
	if (known) return known;
	const source = context.copies.get(id) ?? context.compositions.get(id);
	if (!source || frames <= 0) return null;
	const copy = context.copies.has(id)
		? source
		: cloneSubCompositionDocument(source, { name: source.name });
	const wait = waitFrame(copy.items, source.durationInFrames, at, source.fps);
	const inner: Context = { ...context, fps: source.fps };
	const hold = copy.reusableHold;
	const longer: SubComposition = {
		...copy,
		items: copy.items.flatMap((item) => carryThrough(item, wait, frames, inner, shared).items),
		durationInFrames: source.durationInFrames + frames,
		...(hold && {
			reusableHold: {
				start: hold.start >= wait ? hold.start + frames : hold.start,
				end: hold.end >= wait ? hold.end + frames : hold.end
			}
		})
	};
	context.copies.set(longer.id, longer);
	shared.set(id, longer);
	return longer;
}

interface CarriedItems {
	items: TimelineItem[];
	change: 'moved' | 'kept' | 'carried' | 'slowed';
}

/** One clip with `frames` added at sequence frame `at`; a clip that is over by then is unchanged. */
function carryThrough(
	item: TimelineItem,
	at: number,
	frames: number,
	context: Context,
	shared: Map<string, SubComposition>
): CarriedItems {
	const { fps } = context;
	if (item.from >= at)
		return {
			items: [{ ...item, from: item.from + frames, ...laterCues(item, at, frames) }],
			change: 'moved'
		};
	const local = at - item.from;
	if (local > item.durationInFrames) return { items: [item], change: 'kept' };
	if (item.compositionId) {
		const source =
			context.copies.get(item.compositionId) ?? context.compositions.get(item.compositionId);
		if (source && !item.isReversed && !hasVariableSpeed(item) && (item.speed ?? 1) === 1) {
			const scale = source.fps / fps;
			const added = Math.round(frames * scale);
			const longer = longerComposition(
				item.compositionId,
				Math.round((item.sourceStart ?? 0) + local * scale),
				added,
				context,
				shared
			);
			if (longer) {
				const wait = waitFrame([{ ...item, from: 0 }], item.durationInFrames, local, fps);
				return {
					items: [
						{
							...item,
							compositionId: longer.id,
							durationInFrames: item.durationInFrames + frames,
							...(item.sourceEnd !== undefined && { sourceEnd: item.sourceEnd + added }),
							sourceDuration: longer.durationInFrames,
							...holdAnimation(item, wait, frames)
						}
					],
					change: 'carried'
				};
			}
		}
	}
	if (local === item.durationInFrames && isMedia(item)) return { items: [item], change: 'kept' };
	if (item.type === 'audio') {
		const longer = playOn(item, local, frames, fps);
		return { items: [longer], change: longer === item ? 'kept' : 'carried' };
	}
	if (item.type === 'video' || item.type === 'composition')
		return hasVariableSpeed(item)
			? { items: [item], change: 'kept' }
			: { items: slowThrough(item, local, frames, fps), change: 'slowed' };
	const wait = waitFrame([{ ...item, from: 0 }], item.durationInFrames, local, fps);
	return {
		items: [
			{
				...item,
				durationInFrames: item.durationInFrames + frames,
				...holdAnimation(item, wait, frames),
				...laterCues(item, at, frames)
			}
		],
		change: 'carried'
	};
}

interface RecordingPlan {
	/** The clip whose words stop at the pause. */
	clip: TimelineItem;
	/** Source seconds of the clip where the pause starts and where the next one picks up. */
	stop: number;
	resume?: number;
	footage: PauseFootage;
}

/** A clip that can show other moments of its source. */
const playsForward = (item: TimelineItem) =>
	isMedia(item) && !item.isReversed && !hasVariableSpeed(item);
const sourceSeconds = (item: TimelineItem, local: number, fps: number) =>
	(item.sourceStart ?? 0) / getMediaSourceFps(item, fps) + (local * (item.speed ?? 1)) / fps;

/** Add one pause. Later pauses are already in place, so earlier frames still mean the same. */
function addPause(
	state: Omit<InsertedTime, 'compositions' | 'pauses'>,
	pause: Pause,
	input: InsertTimeInput,
	context: Context,
	used: Map<string, SourceRange[]>,
	tracks: readonly TimelineTrack[],
	locked: ReadonlySet<string>,
	syncLockedTracks: ReadonlySet<string>
): Omit<InsertedTime, 'compositions' | 'pauses'> & { pause: AddedPause } {
	const { frame: at, frames } = pause;
	const { fps } = input;
	const heard = (item: TimelineItem) =>
		isMedia(item) && !item.disabled && !(item.type === 'video' && item.audioDetached);

	// Single O(N) pass to find items touching `at`, items starting at `at`, and captions.
	const touching: TimelineItem[] = [];
	const speaking: TimelineItem[] = [];
	const speakingIds = new Set<string>();
	const startingAtByTrack = new Map<string, TimelineItem[]>();
	const tracksStartingAt = new Set<string>();
	let captions: TimelineItem[] = [];
	for (let i = 0; i < state.items.length; i++) {
		const item = state.items[i]!;
		if (item.from === at) tracksStartingAt.add(item.trackId);
		if (item.captionSource?.type === 'transcript') {
			captions.push(item);
			continue;
		}
		if (item.from === at) {
			const list = startingAtByTrack.get(item.trackId);
			if (list) list.push(item);
			else startingAtByTrack.set(item.trackId, [item]);
		}
		if (item.from < at && end(item) >= at) {
			touching.push(item);
			if (
				heard(item) &&
				!locked.has(item.trackId) &&
				item.mediaId !== undefined &&
				input.quiet(item.mediaId) !== undefined
			) {
				speaking.push(item);
				speakingIds.add(item.id);
			}
		}
	}

	const startsAt = (left: TimelineItem) => {
		const list = startingAtByTrack.get(left.trackId);
		if (!list) return undefined;
		for (let i = 0; i < list.length; i++) {
			const item = list[i]!;
			if (
				item.mediaId === left.mediaId &&
				(item.speed ?? 1) === (left.speed ?? 1) &&
				playsForward(item)
			) {
				return item;
			}
		}
		return undefined;
	};

	const plans: RecordingPlan[] = speaking.filter(playsForward).map((clip) => {
		const mediaId = clip.mediaId!;
		const shown = used.get(mediaId) ?? [];
		used.set(mediaId, shown);
		const inside = end(clip) > at;
		const stop = sourceSeconds(clip, at - clip.from, fps);
		const next = inside ? undefined : startsAt(clip);
		const resume = inside ? stop : next && sourceSeconds(next, 0, fps);
		return {
			clip,
			stop,
			resume,
			footage: pauseFootage({
				quiet: input.quiet(mediaId)!,
				at: stop,
				resume,
				frames,
				secondsPerFrame: (clip.speed ?? 1) / fps,
				used: shown
			})
		};
	});

	/** Pictures and sound recorded together follow the clip whose words stop (only among touching items). */
	const planByItemId = new Map<string, RecordingPlan>();
	const rippling = new Set<string>(syncLockedTracks);
	if (plans.length > 0) {
		for (let i = 0; i < touching.length; i++) {
			const item = touching[i]!;
			if (!playsForward(item) || locked.has(item.trackId)) continue;
			const matched = plans.find(
				({ clip }) =>
					clip.id === item.id ||
					((clip.speed ?? 1) === (item.speed ?? 1) &&
						((clip.linkedGroupId !== undefined && clip.linkedGroupId === item.linkedGroupId) ||
							(clip.multicam !== undefined && clip.multicam.groupId === item.multicam?.groupId) ||
							(clip.mediaId === item.mediaId && end(clip) === end(item))))
			);
			if (matched) {
				planByItemId.set(item.id, matched);
				rippling.add(item.trackId);
			}
		}
	}

	const shared = new Map<string, SubComposition>();
	const carried: string[] = [];
	const slowed: string[] = [];
	const lastPiece = new Map<string, string>();
	const heads = new Map<string, number>();
	let items: TimelineItem[] = [];

	const splitCaptions = (halves: SplitHalves | null) => {
		if (halves && captions.length > 0)
			captions = synchronizeTranscriptCaptionsAfterSplit(
				captions,
				halves.left,
				halves.right,
				at,
				fps,
				locked
			);
	};

	for (let i = 0; i < state.items.length; i++) {
		const item = state.items[i]!;
		if (item.captionSource?.type === 'transcript') continue;
		if (!rippling.has(item.trackId) || locked.has(item.trackId) || item.sequenceColorGrade) {
			items.push(item);
			continue;
		}
		// Fast path: clips strictly before or strictly at/after `at` never touch the pause boundary.
		if (item.from >= at) {
			items.push({ ...item, from: item.from + frames, ...laterCues(item, at, frames) });
			continue;
		}
		if (end(item) < at) {
			items.push(item);
			continue;
		}

		const plan = planByItemId.get(item.id);
		const local = at - item.from;
		if (!plan || plan.footage.missing > 0) {
			if (speakingIds.has(item.id)) {
				// No quiet moment to show: the picture creeps on without sound and no word is lost.
				const halves = splitTimelineItem(item, local, fps);
				splitCaptions(halves);
				const left = halves?.left ?? item;
				const creep = playsForward(item) && item.type === 'video' && slowTail(left, frames, fps);
				items.push(left, ...(creep ? [creep] : []));
				if (creep) slowed.push(item.id);
				if (creep || halves) lastPiece.set(item.id, creep ? creep.id : left.id);
				if (halves) {
					items.push({ ...halves.right, from: at + frames });
					lastPiece.set(item.id, halves.right.id);
				}
				continue;
			}
			// A graphic that hands over to the next one right here waits with it; others are over.
			const over = end(item) === at && (isMedia(item) || !tracksStartingAt.has(item.trackId));
			const result = over
				? { items: [item], change: 'kept' as const }
				: carryThrough(item, at, frames, context, shared);
			items.push(...result.items);
			if (result.items.length > 1) lastPiece.set(item.id, result.items.at(-1)!.id);
			if (result.change === 'carried') carried.push(item.id);
			if (result.change === 'slowed') slowed.push(item.id);
			continue;
		}
		const halves = splitTimelineItem(item, local, fps);
		splitCaptions(halves);
		const left = halves?.left ?? item;
		// One animation runs over every piece, so a slow zoom does not jump back after the pause.
		const wait = halves
			? waitFrame([{ ...item, from: 0 }], item.durationInFrames, local, fps)
			: local;
		const motion = { ...item, ...holdAnimation(item, wait, frames) };
		const { tail, fillers, head } = plan.footage;
		const sourceFps = getMediaSourceFps(item, fps);
		const perFrame = ((item.speed ?? 1) * sourceFps) / fps;
		const sourceEnd = left.sourceEnd ?? (left.sourceStart ?? 0) + left.durationInFrames * perFrame;
		// A companion's source runs on its own clock, a fixed distance from the speaking clip's.
		const offset = sourceSeconds(item, local, fps) - plan.stop;
		const next = halves?.right ?? startsAt(item);
		items.push({
			...left,
			...shiftAnimation(motion, 0),
			durationInFrames: left.durationInFrames + tail,
			...(tail > 0 && { sourceEnd: Math.round(sourceEnd + tail * perFrame) })
		});
		let from = at + tail;
		const pieces = [...fillers];
		if (head > 0 && next) heads.set(next.id, head);
		else if (head > 0)
			pieces.push({
				start: plan.resume! - (head * (item.speed ?? 1)) / fps,
				frames: head
			});
		for (const piece of pieces) {
			const start = Math.max(0, Math.round((piece.start + offset) * sourceFps));
			const filler: TimelineItem = {
				...left,
				id: crypto.randomUUID(),
				originId: left.originId ?? left.id,
				from,
				durationInFrames: piece.frames,
				sourceStart: start,
				sourceEnd: start + Math.round(piece.frames * perFrame),
				...shiftAnimation(motion, from - item.from)
			};
			for (const key of FADES) delete filler[key];
			items.push(filler);
			lastPiece.set(item.id, filler.id);
			from += piece.frames;
		}
		if (halves) {
			items.push({
				...halves.right,
				from: at + frames,
				...shiftAnimation(motion, at + frames - item.from)
			});
			lastPiece.set(item.id, halves.right.id);
		}
	}

	// The clip after a pause starts earlier in its source by the quiet that leads into it.
	if (heads.size > 0) {
		items = items.map((item) => {
			const head = heads.get(item.id);
			if (!head) return item;
			const perFrame = ((item.speed ?? 1) * getMediaSourceFps(item, fps)) / fps;
			return {
				...item,
				from: item.from - head,
				durationInFrames: item.durationInFrames + head,
				sourceStart: Math.max(0, Math.round((item.sourceStart ?? 0) - head * perFrame)),
				...shiftAnimation(item, -head)
			};
		});
	}

	if (captions.length > 0) {
		const owners = new Map(items.map((item) => [item.id, item]));
		for (const caption of captions) {
			const owner = owners.get(caption.captionSource!.clipId);
			const follows =
				caption.from >= at &&
				!locked.has(caption.trackId) &&
				(owner ? rippling.has(owner.trackId) : rippling.has(caption.trackId));
			items.push(follows ? { ...caption, from: caption.from + frames } : caption);
		}
	}

	const recording = plans.some((plan) => plan.footage.missing === 0)
		? plans.some((plan) => plan.footage.missing === 0 && plan.footage.fillers.length > 0)
			? 'quiet moment'
			: 'continues'
		: speaking.length === 0
			? undefined
			: speaking.some((item) => slowed.includes(item.id))
				? 'slows down'
				: 'nothing';
	return {
		items,
		transitions:
			lastPiece.size > 0 && state.transitions.length > 0
				? state.transitions.map((transition) => {
						const last = lastPiece.get(transition.fromItemId);
						return last ? { ...transition, fromItemId: last } : transition;
					})
				: state.transitions,
		markers:
			state.markers.length > 0
				? state.markers.map((marker) =>
						marker.frame >= at ? { ...marker, frame: marker.frame + frames } : marker
					)
				: state.markers,
		pause: { frame: at, frames, ...(recording && { recording }), carried, slowed }
	};
}

export function insertTime(input: InsertTimeInput): InsertedTime {
	const context: Context = {
		fps: input.fps,
		compositions: new Map(input.compositions.map((composition) => [composition.id, composition])),
		copies: new Map()
	};
	const used = new Map<string, SourceRange[]>();
	const tracks = effectiveMediaTracks(input.tracks);
	const locked = new Set(tracks.filter((track) => track.locked).map((track) => track.id));
	const syncLockedTracks = new Set(
		tracks.filter((track) => isTrackSyncLockEnabled(track)).map((track) => track.id)
	);
	const pauses = input.pauses
		.filter((pause) => pause.frames > 0)
		.toSorted((left, right) => right.frame - left.frame);
	let state: Omit<InsertedTime, 'compositions' | 'pauses'> = {
		items: [...input.items],
		transitions: [...input.transitions],
		markers: [...input.markers]
	};
	const added: AddedPause[] = [];
	for (const pause of pauses) {
		const { pause: result, ...next } = addPause(
			state,
			pause,
			input,
			context,
			used,
			tracks,
			locked,
			syncLockedTracks
		);
		state = next;
		for (const later of added) later.frame += pause.frames;
		added.unshift(result);
	}
	return { ...state, compositions: [...context.copies.values()], pauses: added };
}

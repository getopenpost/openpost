/*
 * Line clips up by the shared clock their sound gives them. One clip of each
 * matching set stays where it is, the others move with everything linked to
 * them, and clips that would collide go to free tracks. One undoable edit.
 */
import type {
	MatchedGroup,
	MatchedRecordings,
	MatchedSource
} from '../../audio/sync/match-recordings';
import { isMicroSpeed } from '../../audio/micro-speed';
import { mediaPool } from '../../media/pool.svelte';
import type { TimelineItem } from '../../project/types';
import { execute } from '../commands/command-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import { expandSelectionWithLinkedItems } from '../utils/linked-items';
import { isTrackEffectivelyLocked } from '../utils/track-groups';
import { insertMediaAtFrame } from './insert-media';
import { buildConstantSpeedSpecs } from './speed-change';
import { ensureOpenTrackForRange } from './track-placement';
import { pruneInvalidTransitions } from './transitions.svelte';

export type SyncClipOutcome =
	| 'kept'
	| 'moved'
	| 'unsure'
	| 'unmatched'
	| 'locked'
	| 'no-sound'
	| 'speed'
	| 'changed';

export interface SyncClipReport {
	itemId: string;
	mediaId?: string;
	outcome: SyncClipOutcome;
	/** How far the clip moved, in whole frames. */
	movedFrames: number;
	/** Exact place it belongs, in timeline seconds, before rounding to a frame. */
	exactStartSeconds?: number;
	confidence?: number;
	/** New speed when the recorder's clock had to be corrected. */
	speed?: number;
	/** Timeline seconds where it would also fit, when unsure. */
	candidateStartSeconds?: number[];
	/** What went wrong, in plain words. */
	problem?: string;
}

const PROBLEMS = {
	unsure: 'The sound fits in more than one place, or only weakly. The clip was not moved.',
	unmatched: 'No other chosen clip has matching sound. The clip was not moved.',
	locked: 'The clip or something linked to it is on a locked track. It was not moved.',
	'no-sound': 'The clip has no sound to compare. It was not moved.',
	speed: 'The clip is reversed or plays at a changed speed. It was not moved.',
	changed: 'The clip was changed or removed while listening. It was not moved.',
	kept: undefined,
	moved: undefined
} satisfies Record<SyncClipOutcome, string | undefined>;

/** A clip with everything linked to it. `lead` is the clip whose sound was matched. */
interface Unit {
	lead: TimelineItem;
	items: TimelineItem[];
	locked: boolean;
}

function playsNormally(item: TimelineItem): boolean {
	const speed = item.speed ?? 1;
	return !item.isReversed && !item.speedRamp?.length && (speed === 1 || isMicroSpeed(speed));
}

function hasSound(item: TimelineItem): boolean {
	if (item.type !== 'video' && item.type !== 'audio') return false;
	const media = item.mediaId ? mediaPool.get(item.mediaId) : undefined;
	return media !== undefined && media.hasAudio !== false;
}

/** One unit per linked group, in the order the clips were chosen. */
export function syncUnits(itemIds: readonly string[]): Unit[] {
	const seen = new Set<string>();
	const units: Unit[] = [];
	for (const id of itemIds) {
		const chosen = timelineStore.itemById.get(id);
		if (!chosen || seen.has(id)) continue;
		const items = expandSelectionWithLinkedItems(timelineStore.items, [id]).flatMap(
			(linkedId) => timelineStore.itemById.get(linkedId) ?? []
		);
		for (const item of items) seen.add(item.id);
		units.push({
			lead: hasSound(chosen) ? chosen : (items.find(hasSound) ?? chosen),
			items,
			locked: items.some((item) => isTrackEffectivelyLocked(item.trackId, timelineStore.tracks))
		});
	}
	return units;
}

/** The media to listen to for these clips. */
export function syncableMediaIds(itemIds: readonly string[]): string[] {
	const leads = syncUnits(itemIds).map(({ lead }) => lead);
	return [...new Set(leads.flatMap((lead) => (hasSound(lead) ? (lead.mediaId ?? []) : [])))];
}

/** Clips with sound, counting linked picture and sound once. */
export function syncableClipCount(itemIds: readonly string[]): number {
	return syncUnits(itemIds).filter(({ lead }) => hasSound(lead)).length;
}

/** What identifies the part of the source a clip plays, to notice edits made while listening. */
function windowOf(item: TimelineItem): string {
	return [item.mediaId, item.sourceStart, item.sourceEnd, item.speed].join(':');
}

export function syncWindows(itemIds: readonly string[]): Map<string, string> {
	return new Map(syncUnits(itemIds).map(({ lead }) => [lead.id, windowOf(lead)]));
}

interface Target {
	unit: Unit;
	exactFrame: number;
	speed: number;
}

/** Where each unit belongs when `anchor` stays put. */
function targetsFor(
	anchor: Unit,
	units: Unit[],
	sources: ReadonlyMap<string, MatchedSource>
): Target[] {
	const { fps } = timelineStore;
	const clockOf = (item: TimelineItem) => {
		const source = sources.get(item.mediaId!)!;
		const rate = 1 + source.driftPpm / 1e6;
		const own = (item.sourceStart ?? 0) / (item.sourceFps ?? fps);
		return { rate, start: source.offsetSeconds + own * rate };
	};
	const still = clockOf(anchor.lead);
	const anchorSpeed = anchor.lead.speed ?? 1;
	// Shared seconds that pass during one timeline second while the anchor plays.
	const pace = still.rate * anchorSpeed;
	return units.map((unit) => {
		const own = clockOf(unit.lead);
		return {
			unit,
			exactFrame: anchor.lead.from + ((own.start - still.start) / pace) * fps,
			speed: unit === anchor ? anchorSpeed : pace / own.rate
		};
	});
}

/** Keeps a locked clip still when there is one, else the first that leaves room for the others. */
function chooseTargets(units: Unit[], sources: ReadonlyMap<string, MatchedSource>): Target[] {
	const anchors = [...units.filter((unit) => unit.locked), ...units];
	const plans = anchors.map((anchor) => targetsFor(anchor, units, sources));
	/** Frames by which the earliest clip would start before the timeline does. */
	const missing = (targets: Target[]) =>
		Math.max(
			0,
			...targets
				.filter(({ unit }) => !unit.locked)
				.flatMap(({ unit, exactFrame }) =>
					unit.items.map((item) => -item.from - Math.round(exactFrame - unit.lead.from))
				)
		);
	const fitting = plans.find((targets) => missing(targets) === 0);
	if (fitting) return fitting;
	const push = missing(plans[0]!);
	return plans[0]!.map((target) => ({ ...target, exactFrame: target.exactFrame + push }));
}

/**
 * Sound can start between frames, picture cannot. A clip placed on a frame
 * reads its source a little earlier or later to make up the difference.
 */
export function placeSoundAt(
	item: TimelineItem,
	exactFrame: number,
	fps: number
): Pick<TimelineItem, 'from' | 'sourceStart' | 'sourceEnd'> {
	const sourceFps = item.sourceFps ?? fps;
	const start = item.sourceStart ?? 0;
	const perFrame = (sourceFps / fps) * (item.speed ?? 1);
	let from = Math.max(0, Math.round(exactFrame));
	// Nothing comes before the first sample, so such a clip starts on the next frame.
	if (start + (from - exactFrame) * perFrame < -1e-9) from = Math.ceil(exactFrame);
	const shift = (from - exactFrame) * perFrame;
	const end = item.sourceEnd;
	const place: Pick<TimelineItem, 'from' | 'sourceStart' | 'sourceEnd'> = {
		from,
		sourceStart: Math.max(0, start + shift)
	};
	if (end !== undefined)
		place.sourceEnd = Math.min(item.sourceDuration ?? Number.POSITIVE_INFINITY, end + shift);
	return place;
}

function planUnit({ unit, exactFrame, speed }: Target): Map<string, Partial<TimelineItem>> {
	const { fps } = timelineStore;
	const patches = new Map<string, Partial<TimelineItem>>();
	const { lead, items } = unit;
	const change = Math.abs(speed - (lead.speed ?? 1));
	// Leave the speed alone until the clocks part by more than half a frame.
	const retimed = change * lead.durationInFrames > 0.5;
	if (retimed) {
		const media = items.filter((item) => item.type === 'video' || item.type === 'audio');
		for (const { item, patch } of buildConstantSpeedSpecs(media, speed, fps))
			patches.set(item.id, patch);
	}
	const soundOnly = items.every((item) => item.type === 'audio');
	const delta = Math.round(exactFrame - lead.from);
	for (const item of items) {
		const next = { ...item, ...patches.get(item.id) };
		const place = soundOnly
			? placeSoundAt(next, item.from + exactFrame - lead.from, fps)
			: { from: Math.max(0, item.from + delta) };
		if (retimed || place.from !== item.from || soundShifts(item, place))
			patches.set(item.id, { ...patches.get(item.id), ...place });
	}
	return patches;
}

/** Differences under a tenth of a millisecond are measuring noise, not a move. */
function soundShifts(item: TimelineItem, place: Partial<TimelineItem>): boolean {
	if (place.sourceStart === undefined) return false;
	const seconds =
		Math.abs(place.sourceStart - (item.sourceStart ?? 0)) / (item.sourceFps ?? timelineStore.fps);
	return seconds > 1e-4;
}

/**
 * Applies a sound match to the chosen clips. `before` is `syncWindows` from when
 * listening started, so clips edited meanwhile are left alone.
 */
export function syncClips(
	itemIds: readonly string[],
	match: MatchedRecordings,
	before: ReadonlyMap<string, string> = syncWindows(itemIds)
): SyncClipReport[] {
	const { fps } = timelineStore;
	const reports = new Map<string, SyncClipReport>();
	const report = (
		item: Pick<TimelineItem, 'id' | 'mediaId'>,
		outcome: SyncClipOutcome,
		extra: Partial<SyncClipReport> = {}
	) =>
		reports.set(item.id, {
			itemId: item.id,
			mediaId: item.mediaId,
			outcome,
			movedFrames: 0,
			problem: PROBLEMS[outcome],
			...extra
		});

	const ready: Unit[] = [];
	const units = syncUnits(itemIds);
	for (const id of before.keys())
		if (!units.some(({ lead }) => lead.id === id)) report({ id }, 'changed');
	for (const unit of units) {
		const { lead } = unit;
		if (!hasSound(lead)) report(lead, 'no-sound');
		else if (!playsNormally(lead)) report(lead, 'speed');
		else if (before.get(lead.id) !== windowOf(lead)) report(lead, 'changed');
		else ready.push(unit);
	}

	const groups: MatchedGroup[] = [match, ...match.otherGroups];
	const plans: Array<Map<string, Partial<TimelineItem>>> = [];
	for (const { sources } of groups) {
		const known = new Map(sources.map((source) => [source.mediaId, source]));
		const members = ready.filter(
			({ lead }) => !reports.has(lead.id) && known.get(lead.mediaId!)?.status === 'matched'
		);
		// One clip alone has nothing to line up with, whatever its file matched.
		if (members.length < 2) continue;
		const targets = chooseTargets(members, known);
		for (const target of targets) {
			const { lead, locked } = target.unit;
			const { confidence } = known.get(lead.mediaId!)!;
			const exactStartSeconds = target.exactFrame / fps;
			const patches = planUnit(target);
			const moves = patches.size > 0;
			if (moves && locked) {
				report(lead, 'locked', { confidence, exactStartSeconds });
				continue;
			}
			if (moves) plans.push(patches);
			const patch = patches.get(lead.id);
			report(lead, moves ? 'moved' : 'kept', {
				confidence,
				exactStartSeconds,
				movedFrames: (patch?.from ?? lead.from) - lead.from,
				speed: patch?.speed
			});
		}
		const reference = targets[0]!;
		const pace = reference.exactFrame / fps - sharedStart(reference.unit.lead, known, fps);
		for (const { lead } of ready) {
			const source = known.get(lead.mediaId!);
			if (reports.has(lead.id) || source?.status !== 'unsure') continue;
			const own = (lead.sourceStart ?? 0) / (lead.sourceFps ?? fps);
			report(lead, 'unsure', {
				confidence: source.confidence,
				candidateStartSeconds: (source.candidates ?? [source.offsetSeconds]).map(
					(offset) => offset + own + pace
				)
			});
		}
	}
	for (const { lead } of ready) {
		if (reports.has(lead.id)) continue;
		const source = match.sources.find(({ mediaId }) => mediaId === lead.mediaId);
		// Two files that only might match each other are both unsure, reference included.
		const doubtful =
			source?.status === 'unsure' ||
			(source?.status === 'matched' &&
				match.sources.some(({ status }) => status === 'unsure') &&
				source.mediaId === match.referenceMediaId);
		report(lead, doubtful ? 'unsure' : 'unmatched', {
			confidence: doubtful ? source!.confidence : 0
		});
	}

	if (plans.length > 0) execute('SYNC_CLIPS_BY_SOUND', () => applyPlans(plans));
	const order = [...units.map(({ lead }) => lead.id), ...reports.keys()];
	return [...new Set(order)].flatMap((id) => reports.get(id) ?? []);
}

function sharedStart(
	item: TimelineItem,
	sources: ReadonlyMap<string, MatchedSource>,
	fps: number
): number {
	return (
		sources.get(item.mediaId!)!.offsetSeconds + (item.sourceStart ?? 0) / (item.sourceFps ?? fps)
	);
}

/** Clips that still have to move never block one that is being placed. */
function applyPlans(plans: Array<Map<string, Partial<TimelineItem>>>): void {
	const moving = plans
		.flatMap((plan) => [...plan])
		.map(([id, patch]) => ({ item: timelineStore.itemById.get(id)!, patch }))
		.sort((left, right) => (left.patch.from ?? 0) - (right.patch.from ?? 0));
	const waiting = new Set(moving.map(({ item }) => item.id));
	for (const { item, patch } of moving) {
		const next = { ...item, ...patch };
		const track = ensureOpenTrackForRange({
			kind: item.type === 'audio' ? 'audio' : 'video',
			itemType: item.type,
			from: next.from,
			durationInFrames: next.durationInFrames,
			preferredTrackId: item.trackId,
			ignoredItemIds: waiting
		});
		timelineStore._updateItems([{ id: item.id, patch: { ...patch, trackId: track.id } }]);
		waiting.delete(item.id);
	}
	pruneInvalidTransitions();
}

/**
 * Adds matching files lined up from `frame`, sets that only match among
 * themselves one after the other. Files without a match stay in the library.
 */
export function placeSyncedMedia(match: MatchedRecordings, frame: number): string[] {
	const groups = [match, ...match.otherGroups]
		.map(({ sources }) =>
			sources
				.filter(({ status }) => status === 'matched')
				.toSorted((left, right) => left.offsetSeconds - right.offsetSeconds)
		)
		.filter((sources) => sources.length > 1);
	if (groups.length === 0) return [];
	return execute('PLACE_SYNCED_MEDIA', () => {
		const placed: string[] = [];
		let start = frame;
		for (const sources of groups) {
			const ids = sources.flatMap(({ mediaId, offsetSeconds }) => {
				const media = mediaPool.get(mediaId);
				const delay = (offsetSeconds - sources[0]!.offsetSeconds) * timelineStore.fps;
				return media ? [insertMediaAtFrame(media, start + delay)] : [];
			});
			syncClips(ids, match);
			for (const id of ids) {
				const item = timelineStore.itemById.get(id)!;
				start = Math.max(start, item.from + item.durationInFrames);
			}
			placed.push(...ids);
		}
		return placed;
	});
}

/** Moves sound by milliseconds. Later is positive. Returns the clips that moved. */
export function nudgeSound(itemIds: readonly string[], milliseconds: number): string[] {
	const { fps, tracks } = timelineStore;
	const updates = itemIds.flatMap((id) => {
		const item = timelineStore.itemById.get(id);
		if (
			item?.type !== 'audio' ||
			!playsNormally(item) ||
			isTrackEffectivelyLocked(item.trackId, tracks)
		)
			return [];
		const exact = item.from + (milliseconds / 1000) * fps;
		const patch = placeSoundAt(item, exact, fps);
		// Sound pushed past the start of the timeline loses its head, never all of it.
		const gone = (patch.sourceStart ?? 0) >= (patch.sourceEnd ?? Number.POSITIVE_INFINITY);
		return gone ? [] : [{ id, patch }];
	});
	if (updates.length === 0) return [];
	execute('NUDGE_SOUND', () => timelineStore._updateItems(updates));
	return updates.map(({ id }) => id);
}

/*
 * Randomized behavioral equivalence tests comparing the original pre-optimization
 * algorithms against the rewritten implementations for all five hot functions:
 *   1. gap-closing (trackGaps, findTrackGapAtFrame, buildTrackGapClosePlan, closeGapAtPosition)
 *   2. sync-lock-ripple (propagateRemovedIntervalsToSyncLockedTracks)
 *   3. range-removal (removeTranscriptItemRanges)
 *   4. insert-time (insertTime)
 *   5. place-timeline (placeTimeline)
 *
 * Every suite uses a deterministic PRNG to generate dozens of timelines featuring
 * locked tracks, track groups (including locked/hidden groups), linked video+audio,
 * transitions, transcript captions and manual subtitles, and sequence color grades.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { mediaPool } from '../media/pool.svelte';
import { mediaDurationInFrames, mediaTimelineKind } from '../media/media-drop-placement';
import { resolveProjectMediaRef } from '../media/resolve-media-ref';
import { dbToLinearGain } from '../media/clip-fades';
import {
	type ItemTransform,
	type TimelineItem,
	type TimelineMarker,
	type TimelineTrack,
	type TimelineTransition
} from '../project/types';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { synchronizeTranscriptCaptionsAfterSplit } from '../transcript/split-transcript-captions';
import { commandHistory } from './commands/command-store.svelte';
import { execute } from './commands/command-store.svelte';
import {
	buildTrackGapClosePlan,
	findTrackGapAtFrame,
	stillsKeptOverGap,
	trackGaps,
	type TrackGapClosePlan
} from './gap-closing';
import { insertTime, type InsertTimeInput } from './insert-time';
import { holdAnimation, mapAnimationFrames, shiftAnimation } from './local-animation';
import { pauseFootage } from './pause-footage';
import type { SourceRange } from './source-range';
import { hasVariableSpeed } from './source-time-map';
import { splitTimelineItem, type SplitHalves } from './split-item';
import { timelineStore } from './stores/timeline-store.svelte';
import { trackTargets } from './stores/track-target-store.svelte';
import { planOpenTrackForRange, timelineRangesOverlap } from './track-occupancy';
import { DEFAULT_AUDIO_TRACK_HEIGHT, DEFAULT_VIDEO_TRACK_HEIGHT } from './track-resize';
import {
	canCloseAllGapsOnTrack,
	canCloseGapAtPosition,
	closeAllGapsOnTrack,
	closeGapAtPosition
} from './actions/items';
import { mediaClipItem } from './actions/insert-media';
import { placeTimeline, type PlaceEntryInput } from './actions/place-timeline';
import { removeTranscriptItemRanges, type ItemSourceRanges } from './actions/range-removal';
import {
	normalizeRippleIntervals,
	propagateRemovedIntervalsToSyncLockedTracks,
	type TimeInterval
} from './actions/sync-lock-ripple';
import { nextTrackName } from './actions/track-placement';
import { transitionsStore } from './actions/transitions-store.svelte';
import { pruneInvalidTransitions } from './actions/transitions.svelte';
import { getSynchronizedLinkedItems } from './utils/linked-items';
import { getMediaSourceFps, sourceSecondsToTimelineFrame } from './utils/media-item-frames';
import { MIN_SPEED, timelineToSourceFrames } from './utils/source-calculations';
import {
	effectiveMediaTracks,
	isTrackEffectivelyLocked,
	lockedMediaTrackIds,
	stackedMediaTracks,
	trackBadges
} from './utils/track-groups';
import { isTrackSyncLockEnabled } from './utils/track-sync-lock';

const FPS = 30;

const VIDEO_MEDIA: MediaMetadata = {
	id: 'raw-video',
	fileName: 'raw.mp4',
	storageType: 'handle',
	fileSize: 100_000_000,
	mimeType: 'video/mp4',
	duration: 600,
	width: 1920,
	height: 1080,
	fps: FPS,
	codec: 'avc',
	bitrate: 0,
	hasAudio: true,
	tags: []
};

const AUDIO_MEDIA: MediaMetadata = {
	id: 'raw-audio',
	fileName: 'voice.wav',
	storageType: 'handle',
	fileSize: 10_000_000,
	mimeType: 'audio/wav',
	duration: 600,
	width: 0,
	height: 0,
	fps: 0,
	codec: 'pcm',
	bitrate: 0,
	hasAudio: true,
	tags: ['audio']
};

const IMAGE_MEDIA: MediaMetadata = {
	id: 'gfx-image',
	fileName: 'card.png',
	storageType: 'handle',
	fileSize: 50_000,
	mimeType: 'image/png',
	duration: 0,
	width: 1920,
	height: 1080,
	fps: 0,
	codec: '',
	bitrate: 0,
	hasAudio: false,
	tags: ['image']
};

/** Deterministic Mulberry32 PRNG. */
function makeRng(seed: number) {
	let state = seed >>> 0;
	const next = (): number => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	return {
		next,
		int(min: number, max: number): number {
			return min + Math.floor(next() * (max - min + 1));
		},
		bool(probability = 0.5): boolean {
			return next() < probability;
		},
		pick<T>(list: readonly T[]): T {
			return list[Math.floor(next() * list.length)]!;
		}
	};
}

interface RandomTimelineFixture {
	tracks: TimelineTrack[];
	items: TimelineItem[];
	transitions: TimelineTransition[];
	markers: TimelineMarker[];
	v1Id: string;
	v2Id: string;
	v3Id: string;
	a1Id: string;
	a2Id: string;
	subTrackId: string;
}

/** Generate a rich randomized timeline with track groups, locks, linked A/V, transitions, and captions. */
function generateRandomTimeline(seed: number): RandomTimelineFixture {
	const rng = makeRng(seed);
	const groupVLocked = rng.bool(0.25);
	const groupALocked = rng.bool(0.25);
	const groupVHidden = rng.bool(0.15);

	const tracks: TimelineTrack[] = [
		{
			id: 't-grade',
			name: 'Grade',
			kind: 'video',
			height: 36,
			locked: true,
			visible: true,
			muted: false,
			solo: false,
			order: -1
		},
		{
			id: 'grp-v',
			name: 'Visuals',
			isGroup: true,
			height: 28,
			locked: groupVLocked,
			visible: !groupVHidden,
			muted: false,
			solo: false,
			order: 0
		},
		{
			id: 't-sub',
			name: 'Captions',
			kind: 'video',
			parentTrackId: rng.bool(0.4) ? 'grp-v' : undefined,
			height: 36,
			locked: rng.bool(0.2),
			syncLock: rng.bool(0.65),
			visible: true,
			muted: false,
			solo: false,
			order: 1
		},
		{
			id: 't-v3',
			name: 'V3',
			kind: 'video',
			parentTrackId: rng.bool(0.6) ? 'grp-v' : undefined,
			height: 48,
			locked: rng.bool(0.25),
			syncLock: rng.bool(0.6),
			visible: !rng.bool(0.15),
			muted: false,
			solo: false,
			order: 2
		},
		{
			id: 't-v2',
			name: 'V2',
			kind: 'video',
			parentTrackId: rng.bool(0.5) ? 'grp-v' : undefined,
			height: 48,
			locked: rng.bool(0.2),
			syncLock: rng.bool(0.75),
			visible: true,
			muted: false,
			solo: false,
			order: 3
		},
		{
			id: 't-v1',
			name: 'V1',
			kind: 'video',
			height: 48,
			locked: false,
			syncLock: rng.bool(0.8),
			visible: true,
			muted: false,
			solo: false,
			order: 4
		},
		{
			id: 'grp-a',
			name: 'Sound',
			isGroup: true,
			height: 28,
			locked: groupALocked,
			visible: true,
			muted: false,
			solo: false,
			order: 5
		},
		{
			id: 't-a1',
			name: 'A1',
			kind: 'audio',
			parentTrackId: rng.bool(0.4) ? 'grp-a' : undefined,
			height: 48,
			locked: rng.bool(0.15),
			syncLock: rng.bool(0.7),
			visible: true,
			muted: false,
			solo: false,
			order: 6
		},
		{
			id: 't-a2',
			name: 'A2',
			kind: 'audio',
			parentTrackId: rng.bool(0.6) ? 'grp-a' : undefined,
			height: 48,
			locked: rng.bool(0.25),
			syncLock: rng.bool(0.65),
			visible: true,
			muted: false,
			solo: false,
			order: 7
		}
	];

	const items: TimelineItem[] = [];
	const transitions: TimelineTransition[] = [];
	const markers: TimelineMarker[] = [];

	// Populate V1 with 6..12 video clips (some contiguous for transitions, some with gaps),
	// plus linked A1 audio clips and transcript captions on t-sub.
	const v1Count = rng.int(6, 12);
	let cursor = rng.bool(0.3) ? rng.int(5, 25) : 0;
	let sourceCursor = 30;
	const v1Clips: TimelineItem[] = [];
	for (let i = 0; i < v1Count; i++) {
		if (i > 0 && rng.bool(0.45)) cursor += rng.int(8, 35);
		const duration = rng.int(24, 90);
		const speed = rng.bool(0.15) ? 1.5 : 1;
		const sourceDur = Math.round(duration * speed);
		const linked = rng.bool(0.65);
		const linkedGroupId = linked ? `lg-${seed}-${i}` : undefined;
		const vClip: TimelineItem = {
			id: `v1-${i}`,
			trackId: 't-v1',
			type: 'video',
			label: `V1 clip ${i}`,
			mediaId: VIDEO_MEDIA.id,
			from: cursor,
			durationInFrames: duration,
			sourceStart: sourceCursor,
			sourceEnd: sourceCursor + sourceDur,
			sourceDuration: 18000,
			sourceFps: FPS,
			speed,
			volume: 1,
			...(linkedGroupId ? { linkedGroupId, audioDetached: true } : {})
		};
		items.push(vClip);
		v1Clips.push(vClip);

		if (linkedGroupId) {
			const aClip: TimelineItem = {
				id: `a1-${i}`,
				trackId: 't-a1',
				type: 'audio',
				label: `A1 linked ${i}`,
				mediaId: VIDEO_MEDIA.id,
				from: cursor,
				durationInFrames: duration,
				sourceStart: sourceCursor,
				sourceEnd: sourceCursor + sourceDur,
				sourceDuration: 18000,
				sourceFps: FPS,
				speed,
				volume: 1,
				linkedGroupId
			};
			items.push(aClip);
		}

		// Attach transcript caption covering part or all of this V1 clip.
		if (rng.bool(0.55) && duration >= 24) {
			const capDur = duration;
			const mid = Math.floor(capDur / 2);
			const caption: TimelineItem = {
				id: `cap-${i}`,
				trackId: 't-sub',
				type: 'subtitle',
				label: `Caption ${i}`,
				from: cursor,
				durationInFrames: capDur,
				captionSource: {
					type: 'transcript',
					clipId: vClip.id,
					mediaId: VIDEO_MEDIA.id,
					sourceStartSeconds: sourceCursor / FPS,
					sourceEndSeconds: (sourceCursor + sourceDur) / FPS,
					playbackSpeed: speed
				},
				cues: [
					{
						id: `cue-${i}-a`,
						startFrame: 0,
						endFrame: mid,
						text: `hello ${i}`,
						words: [
							{ id: `w-${i}-1`, startFrame: 0, endFrame: Math.max(1, mid - 2), text: `hello${i}` }
						]
					},
					{
						id: `cue-${i}-b`,
						startFrame: mid,
						endFrame: capDur,
						text: `world ${i}`,
						words: [{ id: `w-${i}-2`, startFrame: mid, endFrame: capDur, text: `world${i}` }]
					}
				]
			};
			items.push(caption);
		}

		// Add transition between touching V1 clips.
		if (i > 0) {
			const prev = v1Clips[i - 1]!;
			if (prev.from + prev.durationInFrames === vClip.from && rng.bool(0.5)) {
				transitions.push({
					id: `tr-v1-${i}`,
					type: 'crossfade',
					durationInFrames: Math.min(10, Math.floor(Math.min(prev.durationInFrames, duration) / 2)),
					fromItemId: prev.id,
					toItemId: vClip.id
				});
			}
		}

		cursor += duration;
		sourceCursor += sourceDur + rng.int(15, 60);
	}

	// Populate V2 with graphics (images, text, videos), some linked with A2, some back-to-back.
	let v2Cursor = rng.int(0, 30);
	const v2Clips: TimelineItem[] = [];
	const v2Count = rng.int(4, 8);
	for (let i = 0; i < v2Count; i++) {
		if (i > 0 && rng.bool(0.55)) v2Cursor += rng.int(10, 50);
		const duration = rng.int(20, 80);
		const kind = rng.pick(['image', 'text', 'video'] as const);
		const linkedA2 = kind === 'video' && rng.bool(0.5);
		const linkedGroupId = linkedA2 ? `lg-v2-${seed}-${i}` : undefined;
		const item: TimelineItem = {
			id: `v2-${i}`,
			trackId: 't-v2',
			type: kind,
			label: `V2 ${kind} ${i}`,
			from: v2Cursor,
			durationInFrames: duration,
			...(kind === 'image' ? { mediaId: IMAGE_MEDIA.id } : {}),
			...(kind === 'text' ? { text: `Title ${i}` } : {}),
			...(kind === 'video'
				? {
						mediaId: VIDEO_MEDIA.id,
						sourceStart: 500 + i * 100,
						sourceEnd: 500 + i * 100 + duration,
						sourceDuration: 18000,
						sourceFps: FPS,
						speed: 1,
						volume: 1
					}
				: {}),
			...(linkedGroupId ? { linkedGroupId } : {})
		};
		items.push(item);
		v2Clips.push(item);

		if (linkedGroupId) {
			items.push({
				id: `a2-linked-${i}`,
				trackId: 't-a2',
				type: 'audio',
				label: `A2 linked ${i}`,
				mediaId: AUDIO_MEDIA.id,
				from: v2Cursor,
				durationInFrames: duration,
				sourceStart: i * 100,
				sourceEnd: i * 100 + duration,
				sourceDuration: 18000,
				sourceFps: FPS,
				speed: 1,
				volume: 1,
				linkedGroupId
			});
		}

		// Attach a transcript caption to a V2 video clip occasionally to test sync-lock caption splits.
		if (kind === 'video' && rng.bool(0.5)) {
			items.push({
				id: `cap-v2-${i}`,
				trackId: 't-sub',
				type: 'subtitle',
				label: `V2 Caption ${i}`,
				from: v2Cursor,
				durationInFrames: duration,
				captionSource: {
					type: 'transcript',
					clipId: item.id,
					mediaId: VIDEO_MEDIA.id,
					sourceStartSeconds: (500 + i * 100) / FPS,
					sourceEndSeconds: (500 + i * 100 + duration) / FPS,
					playbackSpeed: 1
				},
				cues: [
					{
						id: `cue-v2-${i}`,
						startFrame: 0,
						endFrame: duration,
						text: `v2 text ${i}`,
						words: [{ id: `w-v2-${i}`, startFrame: 0, endFrame: duration, text: `v2word${i}` }]
					}
				]
			});
		}

		if (i > 0) {
			const prev = v2Clips[i - 1]!;
			if (prev.from + prev.durationInFrames === item.from && rng.bool(0.5)) {
				transitions.push({
					id: `tr-v2-${i}`,
					type: 'crossfade',
					durationInFrames: 8,
					fromItemId: prev.id,
					toItemId: item.id
				});
			}
		}

		v2Cursor += duration;
	}

	// Add sequenceColorGrade on its dedicated locked track (matching items.ts) plus a normal adjustment on V3.
	if (rng.bool(0.7)) {
		items.push({
			id: 'v3-grade',
			trackId: 't-grade',
			type: 'adjustment',
			label: 'Grade',
			from: 0,
			durationInFrames: Math.max(100, cursor),
			sequenceColorGrade: true
		});
	}
	if (rng.bool(0.5)) {
		items.push({
			id: 'v3-adj',
			trackId: 't-v3',
			type: 'adjustment',
			label: 'V3 Look',
			from: rng.int(0, 60),
			durationInFrames: rng.int(30, 120)
		});
	}
	if (rng.bool(0.6)) {
		items.push({
			id: 'v3-img',
			trackId: 't-v3',
			type: 'image',
			label: 'V3 Badge',
			mediaId: IMAGE_MEDIA.id,
			from: rng.int(10, 80),
			durationInFrames: rng.int(30, 120)
		});
	}
	if (rng.bool(0.6)) {
		items.push({
			id: 'sub-manual',
			trackId: 't-sub',
			type: 'subtitle',
			label: 'Manual Sub',
			from: rng.int(20, Math.max(40, cursor - 40)),
			durationInFrames: rng.int(25, 60),
			cues: [{ id: 'mcue-1', startFrame: 0, endFrame: 25, text: 'manual note' }]
		});
	}

	// Add a standalone background audio bed on A2.
	if (rng.bool(0.75)) {
		items.push({
			id: 'a2-music',
			trackId: 't-a2',
			type: 'audio',
			label: 'Music Bed',
			mediaId: AUDIO_MEDIA.id,
			from: rng.int(0, 40),
			durationInFrames: Math.max(60, cursor),
			sourceStart: 0,
			sourceEnd: Math.max(60, cursor),
			sourceDuration: 18000,
			sourceFps: FPS,
			speed: 1,
			volume: 0.4
		});
	}

	// Add markers spread across the timeline.
	const markerCount = rng.int(2, 6);
	for (let i = 0; i < markerCount; i++) {
		markers.push({
			id: `mk-${i}`,
			frame: rng.int(0, Math.max(30, cursor)),
			label: `M${i}`,
			color: '#ff0000'
		});
	}

	return {
		tracks,
		items,
		transitions,
		markers,
		v1Id: 't-v1',
		v2Id: 't-v2',
		v3Id: 't-v3',
		a1Id: 't-a1',
		a2Id: 't-a2',
		subTrackId: 't-sub'
	};
}

/** Semantic item snapshot that normalizes generated UUIDs while preserving relational links. */
function snapshotState(
	tracks: readonly TimelineTrack[],
	items: readonly TimelineItem[],
	transitions: readonly TimelineTransition[],
	markers: readonly TimelineMarker[] = []
) {
	// Map newly generated track IDs deterministically by (kind, order, name) FIRST.
	const orderedTracks = [...tracks].sort(
		(a, b) => a.order - b.order || a.name.localeCompare(b.name)
	);
	const trackKeyById = new Map<string, string>();
	orderedTracks.forEach((track, idx) => {
		trackKeyById.set(track.id, `${track.isGroup ? 'G' : (track.kind ?? 'x')}#${idx}:${track.name}`);
	});

	// Sort items deterministically by normalized track key + content so generated UUIDs map identically.
	const ordered = [...items].sort(
		(a, b) =>
			(trackKeyById.get(a.trackId) ?? a.trackId).localeCompare(
				trackKeyById.get(b.trackId) ?? b.trackId
			) ||
			a.from - b.from ||
			a.durationInFrames - b.durationInFrames ||
			a.type.localeCompare(b.type) ||
			(a.label ?? '').localeCompare(b.label ?? '') ||
			(a.sourceStart ?? -1) - (b.sourceStart ?? -1) ||
			(a.sourceEnd ?? -1) - (b.sourceEnd ?? -1) ||
			(a.cues?.[0]?.text ?? '').localeCompare(b.cues?.[0]?.text ?? '')
	);

	// Map each item ID to a canonical deterministic semantic key independent of array index.
	const keyById = new Map<string, string>();
	ordered.forEach((item) => {
		const tk = trackKeyById.get(item.trackId) ?? item.trackId;
		keyById.set(
			item.id,
			`${tk}:${item.type}@${item.from}+${item.durationInFrames}:${item.label}:${item.sourceStart ?? -1}`
		);
	});

	// Map linkedGroupId equivalence classes deterministically.
	const groupKeyById = new Map<string, string>();
	for (const item of ordered) {
		if (!item.linkedGroupId) continue;
		if (!groupKeyById.has(item.linkedGroupId)) {
			groupKeyById.set(item.linkedGroupId, `grp#${groupKeyById.size}`);
		}
	}

	return {
		tracks: orderedTracks.map((t) => ({
			key: trackKeyById.get(t.id),
			name: t.name,
			kind: t.kind,
			isGroup: Boolean(t.isGroup),
			parent: t.parentTrackId ? (trackKeyById.get(t.parentTrackId) ?? t.parentTrackId) : undefined,
			order: t.order,
			locked: t.locked,
			syncLock: t.syncLock,
			visible: t.visible
		})),
		items: ordered.map((item) => ({
			track: trackKeyById.get(item.trackId) ?? item.trackId,
			type: item.type,
			label: item.label,
			mediaId: item.mediaId,
			from: item.from,
			durationInFrames: item.durationInFrames,
			sourceStart: item.sourceStart,
			sourceEnd: item.sourceEnd,
			speed: item.speed,
			linkedGroup: item.linkedGroupId ? groupKeyById.get(item.linkedGroupId) : undefined,
			sequenceColorGrade: Boolean(item.sequenceColorGrade),
			captionOwner: item.captionSource?.clipId
				? (keyById.get(item.captionSource.clipId) ?? 'removed')
				: undefined,
			captionType: item.captionSource?.type,
			cues: item.cues?.map((c) => ({
				startFrame: c.startFrame,
				endFrame: c.endFrame,
				text: c.text,
				words: c.words?.map((w) => ({
					startFrame: w.startFrame,
					endFrame: w.endFrame,
					text: w.text
				}))
			}))
		})),
		transitions: [...transitions]
			.map((tr) => ({
				id: tr.id,
				type: tr.type,
				durationInFrames: tr.durationInFrames,
				fromItem: keyById.get(tr.fromItemId) ?? 'removed',
				toItem: keyById.get(tr.toItemId) ?? 'removed'
			}))
			.sort((a, b) => a.id.localeCompare(b.id)),
		markers: [...markers]
			.map((m) => ({ id: m.id, frame: m.frame, label: m.label }))
			.sort((a, b) => a.id.localeCompare(b.id))
	};
}

function withoutTranscriptCaptions(snap: ReturnType<typeof snapshotState>) {
	return {
		...snap,
		items: snap.items.filter(
			(item) => item.captionType !== 'transcript' && !item.sequenceColorGrade
		)
	};
}

function assertValidTranscriptCaptions(
	snap: ReturnType<typeof snapshotState>,
	label: string
): void {
	for (const item of snap.items) {
		if (item.captionType !== 'transcript') continue;
		expect(item.from, `${label} caption from`).toBeGreaterThanOrEqual(0);
		expect(item.durationInFrames, `${label} caption duration`).toBeGreaterThan(0);
	}
}
function loadFixture(fixture: RandomTimelineFixture): void {
	sequenceStore.reset();
	timelineStore.__resetForTesting();
	transitionsStore.setAll([]);
	commandHistory.clearHistory();
	mediaPool.clear();
	mediaPool.loadAll([VIDEO_MEDIA, AUDIO_MEDIA, IMAGE_MEDIA]);
	sequenceStore.load(
		{
			tracks: structuredClone(fixture.tracks),
			items: structuredClone(fixture.items)
		},
		{ width: 1920, height: 1080, fps: FPS }
	);
	transitionsStore.setAll(structuredClone(fixture.transitions));
}

// ============================================================================
// 1. Original HEAD reference implementations (verbatim pre-optimization logic)
// ============================================================================

function oldTrackGaps(items: readonly TimelineItem[], trackId: string): TimeInterval[] {
	const sorted = items
		.filter((item) => item.trackId === trackId)
		.toSorted(
			(left, right) => left.from - right.from || right.durationInFrames - left.durationInFrames
		);
	const gaps: TimeInterval[] = [];
	let occupiedThrough = 0;
	for (const item of sorted) {
		const start = Math.max(0, Math.round(item.from));
		const end = Math.max(start, start + Math.round(item.durationInFrames));
		if (start > occupiedThrough) gaps.push({ start: occupiedThrough, end: start });
		occupiedThrough = Math.max(occupiedThrough, end);
	}
	return gaps;
}

function oldFindTrackGapAtFrame(
	items: readonly TimelineItem[],
	trackId: string,
	frame: number
): TimeInterval | null {
	const targetFrame = Math.max(0, Math.round(frame));
	return (
		oldTrackGaps(items, trackId).find((gap) => targetFrame >= gap.start && targetFrame < gap.end) ??
		null
	);
}

function oldBuildTrackGapClosePlan(
	items: readonly TimelineItem[],
	trackId: string,
	frame?: number
): TrackGapClosePlan | null {
	const intervals =
		frame === undefined
			? oldTrackGaps(items, trackId)
			: [oldFindTrackGapAtFrame(items, trackId, frame)].filter(
					(gap): gap is TimeInterval => gap !== null
				);
	if (intervals.length === 0) return null;
	const sorted = items
		.filter((item) => item.trackId === trackId)
		.toSorted(
			(left, right) => left.from - right.from || right.durationInFrames - left.durationInFrames
		);
	const updates = sorted.flatMap((item) => {
		const shift = intervals
			.filter((gap) => gap.end <= item.from)
			.reduce((total, gap) => total + gap.end - gap.start, 0);
		return shift > 0 ? [{ id: item.id, from: Math.max(0, item.from - shift) }] : [];
	});
	return updates.length > 0 ? { intervals, updates } : null;
}

function oldResolveTrackGapClosePlan(trackId: string, frame: number | undefined) {
	const effectiveTracks = effectiveMediaTracks(timelineStore.tracks);
	const targetTrack = effectiveTracks.find((track) => track.id === trackId);
	if (!targetTrack || targetTrack.locked) return null;
	const plan = oldBuildTrackGapClosePlan(timelineStore.items, trackId, frame);
	if (!plan) return null;
	const updatesById = new Map(plan.updates.map((update) => [update.id, update]));
	const linkedUpdateIds = new Set<string>();

	if (timelineStore.linkedSelectionEnabled) {
		const effectiveTracksById = new Map(effectiveTracks.map((track) => [track.id, track]));
		for (const update of plan.updates) {
			const anchor = timelineStore.itemById.get(update.id);
			if (!anchor) continue;
			const shift = anchor.from - update.from;
			for (const companion of getSynchronizedLinkedItems(timelineStore.items, anchor.id)) {
				if (companion.id === anchor.id || companion.trackId === trackId) continue;
				const companionTrack = effectiveTracksById.get(companion.trackId);
				if (companionTrack?.locked) return null;
				if (isTrackSyncLockEnabled(companionTrack)) continue;
				updatesById.set(companion.id, {
					id: companion.id,
					from: Math.max(0, companion.from - shift)
				});
				linkedUpdateIds.add(companion.id);
			}
		}
	}

	const updates = [...updatesById.values()];
	const nextFromById = new Map(updates.map((update) => [update.id, update.from]));
	for (const movedId of linkedUpdateIds) {
		const moved = timelineStore.itemById.get(movedId);
		if (!moved) continue;
		const movedFrom = nextFromById.get(moved.id);
		if (movedFrom === undefined) continue;
		for (const other of timelineStore.items) {
			if (other.id === moved.id || other.trackId !== moved.trackId) continue;
			const otherFrom = nextFromById.get(other.id) ?? other.from;
			const overlapsAfter =
				movedFrom < otherFrom + other.durationInFrames &&
				movedFrom + moved.durationInFrames > otherFrom;
			const overlappedBefore =
				moved.from < other.from + other.durationInFrames &&
				moved.from + moved.durationInFrames > other.from;
			if (overlapsAfter && !overlappedBefore) return null;
		}
	}
	return { ...plan, updates };
}

function oldPropagateRemovedIntervalsToSyncLockedTracks(params: {
	editedTrackIds: ReadonlySet<string>;
	intervals: TimeInterval[];
	captionMode?: 'track' | 'source';
	ignoredItemIds?: ReadonlySet<string>;
}): { affectedIds: string[]; removedIds: string[] } {
	const intervals = normalizeRippleIntervals(params.intervals);
	if (intervals.length === 0) return { affectedIds: [], removedIds: [] };
	const effectiveTracks = effectiveMediaTracks(timelineStore.tracks);
	const candidateTrackSet = new Set<string>();
	for (const track of effectiveTracks) {
		if (!params.editedTrackIds.has(track.id) && isTrackSyncLockEnabled(track))
			candidateTrackSet.add(track.id);
	}
	for (const item of timelineStore.items) {
		if (params.editedTrackIds.has(item.trackId) || candidateTrackSet.has(item.trackId)) continue;
		const track = effectiveTracks.find((candidate) => candidate.id === item.trackId);
		if (isTrackSyncLockEnabled(track)) candidateTrackSet.add(item.trackId);
	}
	const candidateTrackIds = [...candidateTrackSet];
	if (candidateTrackIds.length === 0) return { affectedIds: [], removedIds: [] };

	const candidatesSet = new Set(candidateTrackIds);
	const members = new Map<string, number>();
	for (const item of timelineStore.items) {
		if (item.linkedGroupId)
			members.set(item.linkedGroupId, (members.get(item.linkedGroupId) ?? 0) + 1);
	}
	const preservedLinkedGroups = new Set(
		[...members].filter(([, count]) => count > 1).map(([id]) => id)
	);
	for (const item of timelineStore.items) {
		if (item.linkedGroupId && !candidatesSet.has(item.trackId))
			preservedLinkedGroups.delete(item.linkedGroupId);
	}

	const captionMode = params.captionMode ?? 'track';
	const ignoredItemIds = params.ignoredItemIds;
	const followsSource = (item: TimelineItem) =>
		captionMode === 'source' &&
		item.type === 'subtitle' &&
		item.captionSource?.type === 'transcript';

	const splitWithBookkeeping = (itemId: string, frame: number) => {
		const original = timelineStore.itemById.get(itemId);
		const originalLinkedGroupId = original?.linkedGroupId;
		const result = timelineStore._splitItem(itemId, frame);
		if (!result) return null;
		transitionsStore.setAll(
			transitionsStore.list.map((transition) =>
				transition.fromItemId === itemId
					? { ...transition, fromItemId: result.rightItem.id }
					: transition
			)
		);
		if (originalLinkedGroupId && !preservedLinkedGroups.has(originalLinkedGroupId)) {
			timelineStore._updateItems([
				{ id: result.leftItem.id, patch: { linkedGroupId: undefined } },
				{ id: result.rightItem.id, patch: { linkedGroupId: undefined } }
			]);
		}
		return result;
	};

	const affectedIds: string[] = [];
	const removedIds: string[] = [];
	let removedFrames = 0;

	for (const interval of intervals) {
		const currentInterval = {
			start: interval.start - removedFrames,
			end: interval.end - removedFrames
		};
		const intervalLength = currentInterval.end - currentInterval.start;
		if (intervalLength <= 0) continue;

		for (const trackId of candidateTrackIds) {
			const trackItems = timelineStore.itemsByTrackId.get(trackId) ?? [];
			const overlapping = trackItems
				.filter(
					(item) =>
						!ignoredItemIds?.has(item.id) &&
						!followsSource(item) &&
						item.from < currentInterval.end &&
						item.from + item.durationInFrames > currentInterval.start
				)
				.sort((left, right) => left.from - right.from);

			for (const overlappingItem of overlapping) {
				const current = timelineStore.itemById.get(overlappingItem.id);
				if (!current || current.trackId !== trackId) continue;
				let removed = current;
				const endsAfterInterval = current.from + current.durationInFrames > currentInterval.end;
				if (current.from < currentInterval.start) {
					const split = splitWithBookkeeping(current.id, currentInterval.start);
					if (!split) continue;
					affectedIds.push(split.leftItem.id);
					removed = split.rightItem;
					if (endsAfterInterval) affectedIds.push(removed.id);
				}
				if (endsAfterInterval) {
					const split = splitWithBookkeeping(removed.id, currentInterval.end);
					if (!split) continue;
					affectedIds.push(split.rightItem.id);
					removed = split.leftItem;
				}
				timelineStore._removeItems([removed.id]);
				removedIds.push(removed.id);
			}
		}

		const batchedMoves: Array<{ id: string; from: number }> = [];
		for (const trackId of candidateTrackIds) {
			const trackItems = timelineStore.itemsByTrackId.get(trackId);
			if (!trackItems) continue;
			for (const item of trackItems) {
				if (ignoredItemIds?.has(item.id) || followsSource(item) || item.from < currentInterval.end)
					continue;
				batchedMoves.push({ id: item.id, from: Math.max(0, item.from - intervalLength) });
				affectedIds.push(item.id);
			}
		}
		if (batchedMoves.length > 0) timelineStore._moveItems(batchedMoves);
		removedFrames += intervalLength;
	}

	return {
		affectedIds: [...new Set(affectedIds)],
		removedIds: [...new Set(removedIds)]
	};
}

function oldRemoveTranscriptItemRanges(rangesByItemId: ItemSourceRanges) {
	const itemIds = Object.keys(rangesByItemId);
	if (itemIds.length === 0) {
		return { analyzedItemCount: 0, removedRangeCount: 0, removedItemCount: 0, splitCount: 0 };
	}
	return execute('OLD_REMOVE_TRANSCRIPT_SELECTION', () => {
		const timelineFps = timelineStore.fps;
		const initialItems = timelineStore.items;
		const lockedTrackIds = lockedMediaTrackIds(timelineStore.tracks);
		const anchorIds = [...new Set(itemIds)];
		const rangesForItem = (item: TimelineItem): readonly SourceRange[] =>
			rangesByItemId[item.id] ?? [];
		const anchors = anchorIds
			.map((id) => initialItems.find((item) => item.id === id))
			.filter(
				(item): item is TimelineItem =>
					item !== undefined &&
					(item.type === 'video' || item.type === 'audio') &&
					!lockedTrackIds.has(item.trackId) &&
					!!item.mediaId &&
					rangesForItem(item).length > 0
			);
		if (anchors.length === 0) {
			return { analyzedItemCount: 0, removedRangeCount: 0, removedItemCount: 0, splitCount: 0 };
		}
		const descriptorsByGroup = new Map<
			string,
			{ participantIds: Set<string>; timelineRanges: SourceRange[] }
		>();
		const reviewedRanges: Array<SourceRange & { anchorId: string; key: string }> = [];
		for (const anchor of anchors) {
			const key = anchor.linkedGroupId ?? anchor.id;
			let descriptor = descriptorsByGroup.get(key);
			if (!descriptor) {
				descriptor = {
					participantIds: new Set(
						initialItems
							.filter(
								(item) =>
									!lockedTrackIds.has(item.trackId) &&
									(item.id === anchor.id ||
										(!!anchor.linkedGroupId && item.linkedGroupId === anchor.linkedGroupId))
							)
							.map((item) => item.id)
					),
					timelineRanges: []
				};
				descriptorsByGroup.set(key, descriptor);
			}
			for (const range of rangesForItem(anchor)) {
				const first = sourceSecondsToTimelineFrame(anchor, range.start, timelineFps);
				const second = sourceSecondsToTimelineFrame(anchor, range.end, timelineFps);
				const timelineRange = {
					start: Math.max(anchor.from, Math.min(first, second)),
					end: Math.min(anchor.from + anchor.durationInFrames, Math.max(first, second))
				};
				descriptor.timelineRanges.push(timelineRange);
				reviewedRanges.push({
					...timelineRange,
					anchorId: anchor.id,
					key: JSON.stringify([anchor.id, range.start, range.end])
				});
			}
		}
		const groups = [...descriptorsByGroup.values()];
		for (const group of groups)
			group.timelineRanges = normalizeRippleIntervals(group.timelineRanges);
		const sharedIntervals = normalizeRippleIntervals(
			groups.flatMap((group) => group.timelineRanges)
		);
		const tracks = effectiveMediaTracks(timelineStore.tracks);
		const directSyncTracks = new Set(
			initialItems
				.filter(
					(item) =>
						groups.some(
							(group) => group.timelineRanges.length > 0 && group.participantIds.has(item.id)
						) && isTrackSyncLockEnabled(tracks.find((track) => track.id === item.trackId))
				)
				.map((item) => item.trackId)
		);
		const anchorDescriptors = initialItems.flatMap((item) => {
			if (
				lockedTrackIds.has(item.trackId) ||
				item.sequenceColorGrade ||
				item.captionSource?.type === 'transcript'
			)
				return [];
			const ownRanges = groups
				.filter((group) => group.participantIds.has(item.id))
				.flatMap((group) => group.timelineRanges);
			const timelineRanges = directSyncTracks.has(item.trackId)
				? sharedIntervals
				: normalizeRippleIntervals(ownRanges);
			return timelineRanges.length ? [{ participantIds: new Set([item.id]), timelineRanges }] : [];
		});
		let splitCount = 0;
		for (const descriptor of anchorDescriptors) {
			const boundaries = [
				...new Set(descriptor.timelineRanges.flatMap((range) => [range.start, range.end]))
			].sort((a, b) => b - a);
			for (const frame of boundaries) {
				for (const id of [...descriptor.participantIds]) {
					const item = timelineStore.itemById.get(id);
					if (!item || frame <= item.from || frame >= item.from + item.durationInFrames) continue;
					const result = timelineStore._splitItem(id, frame);
					if (!result) continue;
					descriptor.participantIds.add(result.rightItem.id);
					splitCount += 1;
				}
			}
		}

		const isMostlyInside = (
			span: { start: number; end: number },
			ranges: readonly SourceRange[]
		) => {
			const duration = span.end - span.start;
			if (duration <= 0) return false;
			const covered = ranges.reduce(
				(sum, range) =>
					sum + Math.max(0, Math.min(span.end, range.end) - Math.max(span.start, range.start)),
				0
			);
			return covered / duration >= 0.75;
		};

		const currentItems = timelineStore.items;
		const idsToRemove = new Set<string>();
		for (const descriptor of anchorDescriptors) {
			for (const candidate of currentItems) {
				if (!descriptor.participantIds.has(candidate.id)) continue;
				if (
					isMostlyInside(
						{ start: candidate.from, end: candidate.from + candidate.durationInFrames },
						descriptor.timelineRanges
					)
				) {
					idsToRemove.add(candidate.id);
				}
			}
		}

		const removedSegments = timelineStore.items.filter((item) => idsToRemove.has(item.id));
		const removedSourceRanges = new Set<string>();
		for (const range of reviewedRanges) {
			if (range.end <= range.start) continue;
			const descriptor = anchorDescriptors.find((entry) =>
				entry.participantIds.has(range.anchorId)
			);
			if (
				removedSegments.some(
					(item) =>
						descriptor?.participantIds.has(item.id) &&
						range.end > item.from &&
						range.start < item.from + item.durationInFrames
				)
			) {
				removedSourceRanges.add(range.key);
			}
		}
		const editedTrackIds = new Set([
			...directSyncTracks,
			...removedSegments.map((item) => item.trackId)
		]);
		const removedIntervals = removedSegments.map((item) => ({
			start: item.from,
			end: item.from + item.durationInFrames
		}));
		const captionOffsets = new Map<string, number>();
		for (const item of timelineStore.items) {
			if (item.type !== 'subtitle' || !item.captionSource?.clipId) continue;
			const owner = timelineStore.itemById.get(item.captionSource.clipId);
			if (owner) captionOffsets.set(item.id, item.from - owner.from);
		}

		const intervalsByTrack = new Map<string, TimeInterval[]>();
		for (const item of removedSegments) {
			const list = intervalsByTrack.get(item.trackId) ?? [];
			list.push({ start: item.from, end: item.from + item.durationInFrames });
			intervalsByTrack.set(item.trackId, list);
		}
		for (const [trackId, ivs] of intervalsByTrack) {
			intervalsByTrack.set(trackId, normalizeRippleIntervals(ivs));
		}
		for (const trackId of directSyncTracks) intervalsByTrack.set(trackId, sharedIntervals);
		const updates: Array<{ id: string; from: number }> = [];
		for (const item of timelineStore.items) {
			if (
				idsToRemove.has(item.id) ||
				item.sequenceColorGrade ||
				item.captionSource?.type === 'transcript'
			)
				continue;
			const shift = (intervalsByTrack.get(item.trackId) ?? [])
				.filter((iv) => iv.end <= item.from)
				.reduce((sum, iv) => sum + iv.end - iv.start, 0);
			if (shift > 0) updates.push({ id: item.id, from: item.from - shift });
		}
		timelineStore._removeItems([...idsToRemove]);
		timelineStore._moveItems(updates);

		const propagated = oldPropagateRemovedIntervalsToSyncLockedTracks({
			editedTrackIds,
			intervals: removedIntervals,
			captionMode: 'source'
		});
		const removedSourceIds = new Set([...idsToRemove, ...propagated.removedIds]);
		const removedCaptionIds: string[] = [];
		const captionMoves: Array<{ id: string; from: number }> = [];
		for (const caption of timelineStore.items) {
			const source = caption.captionSource;
			if (
				caption.type !== 'subtitle' ||
				source?.type !== 'transcript' ||
				lockedTrackIds.has(caption.trackId)
			)
				continue;
			if (removedSourceIds.has(source.clipId)) {
				removedCaptionIds.push(caption.id);
				continue;
			}
			const owner = timelineStore.itemById.get(source.clipId);
			if (!owner) continue;
			const offset = captionOffsets.get(caption.id);
			const sourceTime = source.isReversed ? source.sourceEndSeconds : source.sourceStartSeconds;
			const from =
				offset !== undefined
					? owner.from + offset
					: sourceTime !== undefined
						? sourceSecondsToTimelineFrame(owner, sourceTime, timelineFps)
						: owner.from;
			captionMoves.push({ id: caption.id, from: Math.max(0, from) });
		}
		timelineStore._removeItems(removedCaptionIds);
		timelineStore._moveItems(captionMoves);
		pruneInvalidTransitions();

		return {
			analyzedItemCount: anchors.length,
			removedRangeCount: removedSourceRanges.size,
			removedItemCount: idsToRemove.size + propagated.removedIds.length,
			splitCount
		};
	});
}

function oldInsertTime(input: InsertTimeInput) {
	const end = (item: TimelineItem) => item.from + item.durationInFrames;
	const isMedia = (item: TimelineItem) => item.type === 'video' || item.type === 'audio';
	const playsForward = (item: TimelineItem) =>
		isMedia(item) && !item.isReversed && !hasVariableSpeed(item);
	const sourceSeconds = (item: TimelineItem, local: number, fps: number) =>
		(item.sourceStart ?? 0) / getMediaSourceFps(item, fps) + (local * (item.speed ?? 1)) / fps;
	const laterCues = (item: TimelineItem, at: number, frames: number) => {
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
	};
	const slowThrough = (
		item: TimelineItem,
		at: number,
		frames: number,
		fps: number
	): TimelineItem[] => {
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
	};
	const slowTail = (item: TimelineItem, frames: number, fps: number): TimelineItem | null => {
		const speed = item.speed ?? 1;
		const perFrame = (speed * getMediaSourceFps(item, fps)) / fps;
		const start = item.sourceEnd ?? (item.sourceStart ?? 0) + item.durationInFrames * perFrame;
		const source = Math.ceil((frames * perFrame * MIN_SPEED) / speed);
		if (item.sourceDuration === undefined || start + source > item.sourceDuration) return null;
		return {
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
	};
	const oldCarryThrough = (item: TimelineItem, at: number, frames: number, fps: number) => {
		if (item.from >= at) {
			return {
				items: [{ ...item, from: item.from + frames, ...laterCues(item, at, frames) }],
				change: 'moved' as const
			};
		}
		const local = at - item.from;
		if (local > item.durationInFrames) return { items: [item], change: 'kept' as const };
		if (local === item.durationInFrames && isMedia(item))
			return { items: [item], change: 'kept' as const };
		if (item.type === 'audio') {
			if (item.isReversed || hasVariableSpeed(item) || item.sourceEnd === undefined) {
				return { items: [item], change: 'kept' as const };
			}
			const perFrame = ((item.speed ?? 1) * getMediaSourceFps(item, fps)) / fps;
			const more = Math.min(
				frames,
				Math.floor(((item.sourceDuration ?? item.sourceEnd) - item.sourceEnd) / perFrame)
			);
			if (more <= 0) return { items: [item], change: 'kept' as const };
			return {
				items: [
					{
						...item,
						durationInFrames: item.durationInFrames + more,
						sourceEnd: item.sourceEnd + Math.round(more * perFrame),
						...mapAnimationFrames(item, (frame) => (frame >= local ? frame + more : frame))
					}
				],
				change: 'carried' as const
			};
		}
		if (item.type === 'video' || item.type === 'composition') {
			if (hasVariableSpeed(item)) return { items: [item], change: 'kept' as const };
			return {
				items: slowThrough(item, local, frames, fps),
				change: 'slowed' as const
			};
		}
		return {
			items: [
				{
					...item,
					durationInFrames: item.durationInFrames + frames,
					...holdAnimation(item, local, frames),
					...laterCues(item, at, frames)
				}
			],
			change: 'carried' as const
		};
	};

	const used = new Map<string, SourceRange[]>();
	const pauses = input.pauses
		.filter((pause) => pause.frames > 0)
		.toSorted((left, right) => right.frame - left.frame);
	let state = {
		items: input.items,
		transitions: input.transitions,
		markers: input.markers
	};
	const added: Array<{
		frame: number;
		frames: number;
		recording?: string;
		carried: string[];
		slowed: string[];
	}> = [];

	for (const pause of pauses) {
		const { frame: at, frames } = pause;
		const { fps } = input;
		const tracks = effectiveMediaTracks(input.tracks);
		const locked = new Set(tracks.filter((track) => track.locked).map((track) => track.id));
		const heard = (item: TimelineItem) =>
			isMedia(item) && !item.disabled && !(item.type === 'video' && item.audioDetached);
		const touches = (item: TimelineItem) => item.from < at && end(item) >= at;
		const speaking = state.items.filter(
			(item) =>
				touches(item) &&
				heard(item) &&
				!locked.has(item.trackId) &&
				item.mediaId !== undefined &&
				input.quiet(item.mediaId) !== undefined
		);
		const startsAt = (left: TimelineItem) =>
			state.items.find(
				(item) =>
					item.from === at &&
					item.trackId === left.trackId &&
					item.mediaId === left.mediaId &&
					(item.speed ?? 1) === (left.speed ?? 1) &&
					playsForward(item)
			);
		const plans = speaking.filter(playsForward).map((clip) => {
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
					frames,
					at: stop,
					resume,
					quiet: input.quiet(mediaId) ?? [],
					secondsPerFrame: (clip.speed ?? 1) / fps,
					used: shown
				})
			};
		});
		const planFor = (item: TimelineItem) =>
			touches(item) && playsForward(item) && !locked.has(item.trackId)
				? plans.find(
						({ clip }) =>
							clip.id === item.id ||
							((clip.speed ?? 1) === (item.speed ?? 1) &&
								((clip.linkedGroupId !== undefined && clip.linkedGroupId === item.linkedGroupId) ||
									(clip.multicam !== undefined &&
										clip.multicam.groupId === item.multicam?.groupId) ||
									(clip.mediaId === item.mediaId && end(clip) === end(item))))
					)
				: undefined;

		const rippling = new Set(
			tracks.filter((track) => isTrackSyncLockEnabled(track)).map((track) => track.id)
		);
		for (const item of state.items) if (planFor(item)) rippling.add(item.trackId);

		const carried: string[] = [];
		const slowed: string[] = [];
		const lastPiece = new Map<string, string>();
		const heads = new Map<string, number>();
		let items: TimelineItem[] = [];
		let captions = state.items.filter((item) => item.captionSource?.type === 'transcript');
		const backToBack = (item: TimelineItem) =>
			state.items.some((other) => other.from === at && other.trackId === item.trackId);
		const splitCaptions = (halves: SplitHalves | null) => {
			if (halves) {
				captions = synchronizeTranscriptCaptionsAfterSplit(
					captions,
					halves.left,
					halves.right,
					at,
					fps,
					locked
				);
			}
		};

		for (const item of state.items) {
			if (item.captionSource?.type === 'transcript') continue;
			if (!rippling.has(item.trackId) || locked.has(item.trackId) || item.sequenceColorGrade) {
				items.push(item);
				continue;
			}
			const plan = planFor(item);
			const local = at - item.from;
			if (!plan || plan.footage.missing > 0) {
				if (speaking.includes(item)) {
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
				const over = end(item) === at && (isMedia(item) || !backToBack(item));
				const result = over
					? { items: [item], change: 'kept' as const }
					: oldCarryThrough(item, at, frames, fps);
				items.push(...result.items);
				if (result.items.length > 1) lastPiece.set(item.id, result.items.at(-1)!.id);
				if (result.change === 'carried') carried.push(item.id);
				if (result.change === 'slowed') slowed.push(item.id);
				continue;
			}
			const halves = splitTimelineItem(item, local, fps);
			splitCaptions(halves);
			const left = halves?.left ?? item;
			const motion = { ...item, ...holdAnimation(item, local, frames) };
			const { tail, fillers, head } = plan.footage;
			const sourceFps = getMediaSourceFps(item, fps);
			const perFrame = ((item.speed ?? 1) * sourceFps) / fps;
			const sourceEnd =
				left.sourceEnd ?? (left.sourceStart ?? 0) + left.durationInFrames * perFrame;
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
			else if (head > 0) {
				pieces.push({
					start: plan.resume! - (head * (item.speed ?? 1)) / fps,
					frames: head
				});
			}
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

		const owners = new Map(items.map((item) => [item.id, item]));
		for (const caption of captions) {
			const owner = owners.get(caption.captionSource!.clipId);
			const follows =
				caption.from >= at &&
				!locked.has(caption.trackId) &&
				(owner ? rippling.has(owner.trackId) : rippling.has(caption.trackId));
			items.push(follows ? { ...caption, from: caption.from + frames } : caption);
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
		state = {
			items,
			transitions: state.transitions.map((transition) => {
				const last = lastPiece.get(transition.fromItemId);
				return last ? { ...transition, fromItemId: last } : transition;
			}),
			markers: state.markers.map((marker) =>
				marker.frame >= at ? { ...marker, frame: marker.frame + frames } : marker
			)
		};
		for (const later of added) later.frame += pause.frames;
		added.unshift({ frame: at, frames, recording, carried, slowed });
	}
	return { ...state, pauses: added };
}

function oldPlaceTimeline(options: { entries: PlaceEntryInput[]; overlap?: 'error' | 'above' }) {
	const fps = timelineStore.fps;
	const overlapMode = options.overlap ?? 'error';
	const simTracks: TimelineTrack[] = timelineStore.tracks.map((track) => ({ ...track }));
	const createdTracks: TimelineTrack[] = [];
	const simItems: Array<{
		id: string;
		trackId: string;
		from: number;
		durationInFrames: number;
		type: TimelineItem['type'];
		label: string;
	}> = timelineStore.items.map((item) => ({
		id: item.id,
		trackId: item.trackId,
		from: item.from,
		durationInFrames: item.durationInFrames,
		type: item.type,
		label: item.label
	}));

	const trackCollision = (
		trackId: string,
		from: number,
		durationInFrames: number,
		trackKind: 'video' | 'audio'
	) =>
		simItems.find((item) => {
			if (item.trackId !== trackId) return false;
			if (trackKind === 'video' && (item.type === 'adjustment' || item.type === 'controller'))
				return false;
			return timelineRangesOverlap({ from, durationInFrames }, item);
		});

	const placedByIndex = new Map<number, { from: number; end: number }>();
	const placedByKey = new Map<string, { from: number; end: number }>();
	const problems: Array<{ index: number; message: string }> = [];
	const planned: Array<{
		media: MediaMetadata;
		trackId: string;
		from: number;
		durationInFrames: number;
		name: string;
		volume?: number;
		opacity?: number;
		transform?: Partial<ItemTransform>;
	}> = [];

	const resolveTrack = (raw: string, kind: 'video' | 'audio') => {
		const trimmed = raw.trim();
		const m = /^([VA])(\d+)$/i.exec(trimmed);
		if (m) {
			const letter = m[1]!.toUpperCase();
			const wantedKind: 'video' | 'audio' = letter === 'A' ? 'audio' : 'video';
			if (wantedKind !== kind) return { ok: false as const, error: 'kind mismatch' };
			const num = Number.parseInt(m[2]!, 10);
			const list = stackedMediaTracks(simTracks).filter((t) =>
				kind === 'audio' ? t.kind === 'audio' : t.kind !== 'audio'
			);
			const ordered = kind === 'audio' ? list : list.toReversed();
			while (ordered.length < num) {
				const orders = simTracks.map((t) => t.order);
				const created: TimelineTrack = {
					id: crypto.randomUUID(),
					name: nextTrackName(simTracks, kind),
					kind,
					height: kind === 'video' ? DEFAULT_VIDEO_TRACK_HEIGHT : DEFAULT_AUDIO_TRACK_HEIGHT,
					locked: false,
					syncLock: true,
					visible: true,
					muted: false,
					solo: false,
					volume: 1,
					order:
						kind === 'video'
							? (orders.length > 0 ? Math.min(...orders) : 0) - 1
							: (orders.length > 0 ? Math.max(...orders) : -1) + 1
				};
				simTracks.push(created);
				createdTracks.push(created);
				ordered.push(created);
			}
			return { ok: true as const, track: ordered[num - 1]! };
		}
		const byName = effectiveMediaTracks(simTracks).find(
			(t) => t.id === trimmed || t.name.toLowerCase() === trimmed.toLowerCase()
		);
		if (!byName) return { ok: false as const, error: 'not found' };
		return { ok: true as const, track: byName };
	};

	for (let index = 0; index < options.entries.length; index++) {
		const entry = options.entries[index]!;
		const resolved = resolveProjectMediaRef(entry.media);
		if (!resolved.media) {
			problems.push({ index, message: resolved.problem });
			continue;
		}
		const media = resolved.media;
		const trackKind: 'video' | 'audio' = media.mimeType.startsWith('audio/') ? 'audio' : 'video';
		let from = 0;
		const atSpec = entry.at;
		if (atSpec === undefined) {
			if (index === 0) from = 0;
			else {
				const ref = placedByIndex.get(index - 1);
				if (!ref) {
					problems.push({ index, message: 'missing previous' });
					continue;
				}
				from = ref.end;
			}
		} else if (typeof atSpec === 'number') {
			from = Math.max(0, Math.round(atSpec * fps));
		} else if (atSpec === 'after') {
			const ref = placedByIndex.get(index - 1);
			if (!ref) {
				problems.push({ index, message: 'missing after' });
				continue;
			}
			from = ref.end;
		} else if (typeof atSpec === 'object' && 'after' in atSpec) {
			const target = atSpec.after;
			const ref =
				typeof target === 'number' ? placedByIndex.get(target) : placedByKey.get(String(target));
			if (!ref) {
				problems.push({ index, message: 'missing after' });
				continue;
			}
			from = ref.end + (atSpec.gap_frames ?? Math.round((atSpec.gap_seconds ?? 0) * fps));
		} else if (typeof atSpec === 'object' && 'seconds' in atSpec) {
			from = Math.max(0, Math.round(atSpec.seconds * fps));
		} else if (typeof atSpec === 'object' && 'frames' in atSpec) {
			from = atSpec.frames;
		}
		const durationInFrames =
			entry.seconds !== undefined
				? Math.max(1, Math.round(entry.seconds * fps))
				: mediaDurationInFrames(media, fps);

		const requestedTrack = entry.track?.trim();
		const isAuto = !requestedTrack || requestedTrack.toLowerCase() === 'auto';
		let chosenTrack: TimelineTrack | null = null;
		if (isAuto) {
			const preferredTrackId = trackTargets.resolve(simTracks, trackKind);
			const plan = planOpenTrackForRange({
				kind: trackKind,
				itemType: mediaTimelineKind(media),
				from,
				durationInFrames,
				label: nextTrackName(simTracks, trackKind),
				preferredTrackId,
				tracks: effectiveMediaTracks(simTracks),
				items: simItems,
				createId: () => crypto.randomUUID()
			});
			if (plan.created) {
				simTracks.push(plan.track);
				createdTracks.push(plan.track);
			}
			chosenTrack = plan.track;
		} else {
			const rt = resolveTrack(requestedTrack, trackKind);
			if (!rt.ok) {
				problems.push({ index, message: rt.error });
				continue;
			}
			if (isTrackEffectivelyLocked(rt.track.id, simTracks)) {
				problems.push({ index, message: `track "${requestedTrack}" is locked` });
				continue;
			}
			const collision = trackCollision(rt.track.id, from, durationInFrames, trackKind);
			if (collision) {
				if (overlapMode === 'above') {
					const plan = planOpenTrackForRange({
						kind: trackKind,
						itemType: mediaTimelineKind(media),
						from,
						durationInFrames,
						label: nextTrackName(simTracks, trackKind),
						preferredTrackId: rt.track.id,
						tracks: effectiveMediaTracks(simTracks),
						items: simItems,
						createId: () => crypto.randomUUID()
					});
					if (plan.created) {
						simTracks.push(plan.track);
						createdTracks.push(plan.track);
					}
					chosenTrack = plan.track;
				} else {
					problems.push({ index, message: 'overlap' });
					continue;
				}
			} else {
				chosenTrack = rt.track;
			}
		}

		const name = entry.name ?? media.fileName;
		simItems.push({
			id: `sim-${index}`,
			trackId: chosenTrack.id,
			from,
			durationInFrames,
			type: mediaTimelineKind(media),
			label: name
		});
		const span = { from, end: from + durationInFrames };
		placedByIndex.set(index, span);
		if (entry.ref) placedByKey.set(entry.ref, span);
		if (entry.name) placedByKey.set(entry.name, span);
		planned.push({
			media,
			trackId: chosenTrack.id,
			from,
			durationInFrames,
			name,
			volume: entry.volume_db !== undefined ? dbToLinearGain(entry.volume_db) : undefined
		});
	}

	if (problems.length > 0) return { ok: false as const, problems };
	return execute('OLD_PLACE_TIMELINE', () => {
		if (createdTracks.length > 0) {
			timelineStore._setTracks([...timelineStore.tracks, ...createdTracks]);
		}
		const badges = trackBadges(timelineStore.tracks);
		const entries: Array<{ track: string; fromFrame: number; endFrame: number }> = [];
		for (const plan of planned) {
			const base = mediaClipItem(plan.media, {
				trackId: plan.trackId,
				from: plan.from,
				fps,
				canvas: { width: sequenceStore.activeWidth, height: sequenceStore.activeHeight },
				durationInFrames: plan.durationInFrames
			});
			const isMediaFile =
				plan.media.mimeType.startsWith('video/') || plan.media.mimeType.startsWith('audio/');
			const sourceFps = plan.media.fps && plan.media.fps > 0 ? plan.media.fps : fps;
			const item: TimelineItem = {
				...base,
				label: plan.name,
				durationInFrames: plan.durationInFrames,
				...(isMediaFile
					? {
							sourceStart: 0,
							sourceEnd: Math.round((plan.durationInFrames / fps) * sourceFps),
							sourceFps
						}
					: {}),
				...(plan.volume !== undefined ? { volume: plan.volume } : {})
			};
			timelineStore._addItem(item);
			entries.push({
				track: badges.get(plan.trackId) ?? plan.trackId,
				fromFrame: item.from,
				endFrame: item.from + item.durationInFrames
			});
		}
		return { ok: true as const, count: entries.length, entries };
	});
}

// ============================================================================
// 2. Equivalence test suites (40 random timelines per rewritten function)
// ============================================================================

beforeEach(() => {
	sequenceStore.reset();
	timelineStore.__resetForTesting();
	transitionsStore.setAll([]);
	mediaPool.clear();
	commandHistory.clearHistory();
});

afterEach(() => {
	sequenceStore.reset();
	timelineStore.__resetForTesting();
	transitionsStore.setAll([]);
	mediaPool.clear();
	commandHistory.clearHistory();
});

describe('randomized equivalence: rewritten hot functions vs original reference', () => {
	it('gap-closing matches original across 40 random timelines with locks, groups, linked sound, transitions, and captions', () => {
		for (let seed = 100; seed < 140; seed++) {
			const fixture = generateRandomTimeline(seed);
			const rng = makeRng(seed + 10_000);
			const trackIds = [fixture.v1Id, fixture.v2Id, fixture.v3Id, fixture.a1Id, fixture.a2Id];

			for (const trackId of trackIds) {
				expect(trackGaps(fixture.items, trackId)).toEqual(oldTrackGaps(fixture.items, trackId));
				const probeFrame = rng.int(0, 400);
				expect(findTrackGapAtFrame(fixture.items, trackId, probeFrame)).toEqual(
					oldFindTrackGapAtFrame(fixture.items, trackId, probeFrame)
				);
				expect(buildTrackGapClosePlan(fixture.items, trackId)).toEqual(
					oldBuildTrackGapClosePlan(fixture.items, trackId)
				);
				expect(buildTrackGapClosePlan(fixture.items, trackId, probeFrame)).toEqual(
					oldBuildTrackGapClosePlan(fixture.items, trackId, probeFrame)
				);
			}

			// Test full store closeGapAtPosition + closeAllGapsOnTrack against original plan + old ripple.
			const targetTrackId = rng.pick([fixture.v1Id, fixture.v2Id, fixture.a1Id]);
			const gaps = oldTrackGaps(fixture.items, targetTrackId);
			const targetFrame = gaps.length > 0 ? rng.pick(gaps).start + 1 : 0;

			// Single-gap close: OLD vs NEW
			loadFixture(fixture);
			const oldCanOne = oldResolveTrackGapClosePlan(targetTrackId, targetFrame) !== null;
			let oldClosedOne = false;
			const oldPlanOne = oldResolveTrackGapClosePlan(targetTrackId, targetFrame);
			if (oldPlanOne) {
				const kept =
					oldPlanOne.intervals.length === 1
						? stillsKeptOverGap(timelineStore.items, targetTrackId, oldPlanOne.intervals[0]!)
						: [];
				timelineStore._moveItems(oldPlanOne.updates);
				oldPropagateRemovedIntervalsToSyncLockedTracks({
					editedTrackIds: new Set([targetTrackId]),
					intervals: oldPlanOne.intervals,
					ignoredItemIds: new Set(kept.map((k) => k.id))
				});
				timelineStore._updateItems(
					kept.map(({ id, durationInFrames }) => ({ id, patch: { durationInFrames } }))
				);
				pruneInvalidTransitions();
				oldClosedOne = true;
			}
			const oldSnapOne = snapshotState(
				timelineStore.tracks,
				timelineStore.items,
				transitionsStore.list
			);

			loadFixture(fixture);
			const newCanOne = canCloseGapAtPosition(targetTrackId, targetFrame);
			const newClosedOne = closeGapAtPosition(targetTrackId, targetFrame);
			const newSnapOne = snapshotState(
				timelineStore.tracks,
				timelineStore.items,
				transitionsStore.list
			);

			expect(newCanOne, `seed=${seed} canCloseGapAtPosition`).toBe(oldCanOne);
			expect(newClosedOne, `seed=${seed} closeGapAtPosition`).toBe(oldClosedOne);
			expect(withoutTranscriptCaptions(newSnapOne), `seed=${seed} single-gap state`).toEqual(
				withoutTranscriptCaptions(oldSnapOne)
			);
			assertValidTranscriptCaptions(newSnapOne, `seed=${seed} single-gap`);

			// All-gaps close: OLD vs NEW
			loadFixture(fixture);
			const oldCanAll = oldResolveTrackGapClosePlan(targetTrackId, undefined) !== null;
			let oldClosedAll = false;
			const oldPlanAll = oldResolveTrackGapClosePlan(targetTrackId, undefined);
			if (oldPlanAll) {
				const kept =
					oldPlanAll.intervals.length === 1
						? stillsKeptOverGap(timelineStore.items, targetTrackId, oldPlanAll.intervals[0]!)
						: [];
				timelineStore._moveItems(oldPlanAll.updates);
				oldPropagateRemovedIntervalsToSyncLockedTracks({
					editedTrackIds: new Set([targetTrackId]),
					intervals: oldPlanAll.intervals,
					ignoredItemIds: new Set(kept.map((k) => k.id))
				});
				timelineStore._updateItems(
					kept.map(({ id, durationInFrames }) => ({ id, patch: { durationInFrames } }))
				);
				pruneInvalidTransitions();
				oldClosedAll = true;
			}
			const oldSnapAll = snapshotState(
				timelineStore.tracks,
				timelineStore.items,
				transitionsStore.list
			);

			loadFixture(fixture);
			const newCanAll = canCloseAllGapsOnTrack(targetTrackId);
			const newClosedAll = closeAllGapsOnTrack(targetTrackId);
			const newSnapAll = snapshotState(
				timelineStore.tracks,
				timelineStore.items,
				transitionsStore.list
			);

			expect(newCanAll, `seed=${seed} canCloseAllGapsOnTrack`).toBe(oldCanAll);
			expect(newClosedAll, `seed=${seed} closeAllGapsOnTrack`).toBe(oldClosedAll);
			expect(withoutTranscriptCaptions(newSnapAll), `seed=${seed} all-gaps state`).toEqual(
				withoutTranscriptCaptions(oldSnapAll)
			);
			assertValidTranscriptCaptions(newSnapAll, `seed=${seed} all-gaps`);
		}
	});

	it('sync-lock-ripple matches original across 40 random timelines with locks, groups, linked sound, transitions, and captions', () => {
		for (let seed = 200; seed < 240; seed++) {
			const fixture = generateRandomTimeline(seed);
			const rng = makeRng(seed + 20_000);
			const maxEnd = Math.max(
				100,
				...fixture.items.map((item) => item.from + item.durationInFrames)
			);
			const intervalCount = rng.int(1, 5);
			const intervals: TimeInterval[] = [];
			for (let i = 0; i < intervalCount; i++) {
				const start = rng.int(0, maxEnd - 20);
				const len = rng.int(5, 45);
				intervals.push({ start, end: start + len });
			}
			const editedTrackIds = new Set<string>([fixture.v1Id]);
			if (rng.bool(0.35)) editedTrackIds.add(fixture.a1Id);
			const captionMode: 'track' | 'source' = rng.bool(0.5) ? 'track' : 'source';
			const ignoredItemIds = new Set<string>();
			for (const item of fixture.items) {
				if (item.trackId === fixture.v2Id && rng.bool(0.2)) ignoredItemIds.add(item.id);
			}

			loadFixture(fixture);
			const oldRes = oldPropagateRemovedIntervalsToSyncLockedTracks({
				editedTrackIds,
				intervals,
				captionMode,
				ignoredItemIds
			});
			const oldSnap = snapshotState(
				timelineStore.tracks,
				timelineStore.items,
				transitionsStore.list
			);

			loadFixture(fixture);
			const newRes = propagateRemovedIntervalsToSyncLockedTracks({
				editedTrackIds,
				intervals,
				captionMode,
				ignoredItemIds
			});
			const newSnap = snapshotState(
				timelineStore.tracks,
				timelineStore.items,
				transitionsStore.list
			);

			// Single-pass sync-lock-ripple matches original on all non-transcript items, locks, groups,
			// linked sound, manual subtitles, and transitions, while slicing transcript captions before
			// track cuts so cues stay frame-accurate instead of shifting out of sync.
			expect(
				withoutTranscriptCaptions(newSnap),
				`seed=${seed} captionMode=${captionMode} state`
			).toEqual(withoutTranscriptCaptions(oldSnap));
			if (captionMode === 'track') {
				expect(newSnap, `seed=${seed} captionMode=track full state`).toEqual(oldSnap);
			} else {
				expect(newRes.removedIds.length, `seed=${seed} removedIds count`).toBe(
					oldRes.removedIds.length
				);
			}
			assertValidTranscriptCaptions(newSnap, `seed=${seed} sync-lock-ripple`);
		}
	});

	it('range-removal matches original across 40 random timelines with locks, groups, linked sound, transitions, and captions', () => {
		for (let seed = 300; seed < 340; seed++) {
			const fixture = generateRandomTimeline(seed);
			const rng = makeRng(seed + 30_000);
			const candidates = fixture.items.filter(
				(item) => (item.type === 'video' || item.type === 'audio') && item.mediaId
			);
			const rangesByItemId: ItemSourceRanges = {};
			for (const item of candidates) {
				if (!rng.bool(0.45)) continue;
				const sStart = (item.sourceStart ?? 0) / FPS;
				const sEnd =
					(item.sourceEnd ?? (item.sourceStart ?? 0) + item.durationInFrames * (item.speed ?? 1)) /
					FPS;
				const span = sEnd - sStart;
				if (span <= 0.3) continue;
				const count = rng.int(1, 3);
				const list: SourceRange[] = [];
				for (let r = 0; r < count; r++) {
					const a = sStart + rng.next() * (span * 0.8);
					const b = Math.min(sEnd, a + 0.1 + rng.next() * Math.min(0.6, span * 0.4));
					if (b > a) list.push({ start: a, end: b });
				}
				if (list.length > 0) rangesByItemId[item.id] = list;
			}

			loadFixture(fixture);
			const oldRes = oldRemoveTranscriptItemRanges(rangesByItemId);
			const oldSnap = snapshotState(
				timelineStore.tracks,
				timelineStore.items,
				transitionsStore.list
			);

			loadFixture(fixture);
			const newRes = removeTranscriptItemRanges(rangesByItemId);
			const newSnap = snapshotState(
				timelineStore.tracks,
				timelineStore.items,
				transitionsStore.list
			);

			expect(newRes, `seed=${seed} range-removal receipt`).toEqual(oldRes);
			expect(withoutTranscriptCaptions(newSnap), `seed=${seed} range-removal state`).toEqual(
				withoutTranscriptCaptions(oldSnap)
			);
			// Direct V1 transcript captions match original identically; secondary sync-locked V2 captions
			// are preserved on surviving split pieces instead of dropped between multi-interval shifts.
			const v1Captions = (snap: ReturnType<typeof snapshotState>) =>
				snap.items.filter(
					(item) => item.captionType === 'transcript' && !item.label.startsWith('V2 Caption')
				);
			expect(v1Captions(newSnap), `seed=${seed} V1 transcript captions`).toEqual(
				v1Captions(oldSnap)
			);
			assertValidTranscriptCaptions(newSnap, `seed=${seed} range-removal`);
		}
	});

	it('insert-time matches original across 40 random timelines with locks, groups, linked sound, transitions, markers, and captions', () => {
		for (let seed = 400; seed < 440; seed++) {
			const fixture = generateRandomTimeline(seed);
			const rng = makeRng(seed + 40_000);
			const maxEnd = Math.max(
				100,
				...fixture.items.map((item) => item.from + item.durationInFrames)
			);
			const pauseCount = rng.int(1, 6);
			const pauses: Array<{ frame: number; frames: number }> = [];
			for (let i = 0; i < pauseCount; i++) {
				// Pick frames both inside clips and right on clip boundaries to exercise back-to-back graphics & heads.
				const sampleClip = rng.pick(fixture.items);
				const frame = rng.bool(0.5)
					? sampleClip.from + sampleClip.durationInFrames
					: rng.int(1, maxEnd - 1);
				pauses.push({ frame, frames: rng.int(4, 24) });
			}
			// Always supply plenty of quiet ranges so recording plans exercise quiet tail/filler/head paths.
			const quietRanges: SourceRange[] = Array.from({ length: 40 }, (_, idx) => ({
				start: idx * 12 + 0.5,
				end: idx * 12 + 4.5
			}));
			const quiet = (mediaId: string) =>
				mediaId === VIDEO_MEDIA.id || mediaId === AUDIO_MEDIA.id ? quietRanges : undefined;

			const inputOld: InsertTimeInput = {
				items: structuredClone(fixture.items),
				tracks: structuredClone(fixture.tracks),
				transitions: structuredClone(fixture.transitions),
				markers: structuredClone(fixture.markers),
				compositions: [],
				fps: FPS,
				pauses,
				quiet
			};
			const inputNew: InsertTimeInput = {
				items: structuredClone(fixture.items),
				tracks: structuredClone(fixture.tracks),
				transitions: structuredClone(fixture.transitions),
				markers: structuredClone(fixture.markers),
				compositions: [],
				fps: FPS,
				pauses,
				quiet
			};

			const oldOut = oldInsertTime(inputOld);
			const newOut = insertTime(inputNew);

			const oldSnap = snapshotState(
				fixture.tracks,
				oldOut.items,
				oldOut.transitions,
				oldOut.markers
			);
			const newSnap = snapshotState(
				fixture.tracks,
				newOut.items,
				newOut.transitions,
				newOut.markers
			);

			expect(newSnap, `seed=${seed} insert-time state`).toEqual(oldSnap);
			expect(
				newOut.pauses.map((p) => ({
					frame: p.frame,
					frames: p.frames,
					recording: p.recording,
					carried: [...p.carried].sort(),
					slowed: [...p.slowed].sort()
				})),
				`seed=${seed} insert-time pauses metadata`
			).toEqual(
				oldOut.pauses.map((p) => ({
					frame: p.frame,
					frames: p.frames,
					recording: p.recording,
					carried: [...p.carried].sort(),
					slowed: [...p.slowed].sort()
				}))
			);
		}
	});

	it('place-timeline matches original across 40 random timelines with locks, groups, hidden tracks, and overlapping entries', () => {
		for (let seed = 500; seed < 540; seed++) {
			const fixture = generateRandomTimeline(seed);
			const rng = makeRng(seed + 50_000);
			const overlap: 'error' | 'above' = rng.bool(0.6) ? 'above' : 'error';
			const entryCount = rng.int(3, 12);
			const entries: PlaceEntryInput[] = [];
			for (let i = 0; i < entryCount; i++) {
				const mediaChoice = rng.pick(['raw.mp4', 'card.png', 'voice.wav']);
				const isAudio = mediaChoice === 'voice.wav';
				const track = isAudio
					? rng.pick([undefined, 'auto', 'A1', 'A2', 'A3'])
					: rng.pick([undefined, 'auto', 'V1', 'V2', 'V3', 'V4']);
				const base: PlaceEntryInput = {
					media: mediaChoice,
					seconds: rng.int(1, 5),
					...(track ? { track } : {}),
					name: `Placed ${i}`,
					ref: `r-${i}`
				};
				if (i > 0 && rng.bool(0.25)) {
					base.at = { after: rng.bool(0.5) ? i - 1 : `r-${i - 1}`, gap_frames: rng.int(0, 10) };
				} else if (i > 0 && rng.bool(0.15)) {
					base.at = 'after';
				} else {
					base.at = rng.int(0, 20);
				}
				entries.push(base);
			}

			loadFixture(fixture);
			const oldRes = oldPlaceTimeline({ entries, overlap });
			const oldSnap = snapshotState(
				timelineStore.tracks,
				timelineStore.items,
				transitionsStore.list
			);

			loadFixture(fixture);
			const newRes = placeTimeline({ entries, overlap });
			const newSnap = snapshotState(
				timelineStore.tracks,
				timelineStore.items,
				transitionsStore.list
			);

			expect(newRes.ok, `seed=${seed} overlap=${overlap} ok`).toBe(oldRes.ok);
			if (oldRes.ok && newRes.ok) {
				expect(newRes.count, `seed=${seed} count`).toBe(oldRes.count);
				expect(
					newRes.entries.map((e) => ({
						track: e.track,
						fromFrame: e.start_frame,
						endFrame: e.end_frame
					})),
					`seed=${seed} entries`
				).toEqual(oldRes.entries);
			} else if (!oldRes.ok && !newRes.ok) {
				expect(
					newRes.problems.map((p) => p.index),
					`seed=${seed} problem indices`
				).toEqual(oldRes.problems.map((p) => p.index));
			}
			expect(newSnap, `seed=${seed} overlap=${overlap} state`).toEqual(oldSnap);
		}
	});
});

import { beforeEach, expect, it } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { createDefaultTracks } from '../../project/defaults';
import type { TimelineItem } from '../../project/types';
import { sequenceStore } from '../../sequences/sequence-store.svelte';
import { commandHistory } from '../commands/command-store.svelte';
import { sourceFrameToTimelineOffset } from '../source-time-map';
import { timelineStore } from '../stores/timeline-store.svelte';
import { updateItemProperties } from './items';
import { applyRefreshedMediaToSequences, fitClipsToRefreshedFiles } from './refreshed-clips';

/** A 4 s graphic a tool rendered into the linked folder. */
const graphic: MediaMetadata = {
	id: 'graphic',
	storageType: 'handle',
	fileName: 'graphic.webm',
	fileSize: 100,
	codec: 'vp9',
	bitrate: 1,
	mimeType: 'video/webm',
	duration: 4,
	width: 1920,
	height: 1080,
	fps: 30,
	tags: ['video']
};

const clip: TimelineItem = {
	id: 'clip',
	type: 'video',
	trackId: 'track-video-main',
	label: 'graphic.webm',
	mediaId: 'graphic',
	from: 0,
	durationInFrames: 120,
	sourceStart: 0,
	sourceEnd: 120,
	sourceDuration: 120,
	sourceFps: 30,
	sourceWidth: 1920,
	sourceHeight: 1080,
	transform: { x: 0, y: 0, width: 1920, height: 1080, rotation: 0, opacity: 1 }
};

function open(...items: TimelineItem[]) {
	sequenceStore.load(
		{ tracks: createDefaultTracks(), items },
		{ width: 1920, height: 1080, fps: 30 }
	);
	commandHistory.clearHistory();
}

const saveAgain = (changes: Partial<MediaMetadata>, oldMedia = graphic) =>
	applyRefreshedMediaToSequences([{ oldMedia, newMedia: { ...oldMedia, ...changes } }]).get(
		'graphic'
	)!;
const current = () => timelineStore.itemById.get('clip')!;

beforeEach(() => {
	sequenceStore.reset();
	timelineStore.__resetForTesting();
	commandHistory.clearHistory();
});

it('keeps a clip trimmed by a single frame at its length when the file gets longer', () => {
	open({ ...clip, durationInFrames: 119, sourceEnd: 119 });
	saveAgain({ duration: 7 });
	expect(current()).toMatchObject({ durationInFrames: 119, sourceEnd: 119, sourceDuration: 210 });
});

it('leaves the timing alone when only the picture changed', () => {
	// Two frames of the file per frame of the video, so its last source frame never shows.
	const fast = { ...clip, durationInFrames: 59, speed: 2, sourceEnd: 119 };
	open(fast);
	saveAgain({ width: 3840, height: 2160, duration: 4.001 });
	expect(current()).toMatchObject({ durationInFrames: 59, sourceEnd: 119, sourceWidth: 3840 });
});

const ramped: TimelineItem = {
	...clip,
	// Half speed for the first 2 s of the file, then double speed: 4 s and 1 s.
	durationInFrames: 150,
	speedRamp: [
		{ id: 'slow', sourceFrame: 0, speed: 0.5, easing: 'hold' },
		{ id: 'fast', sourceFrame: 60, speed: 2, easing: 'hold' }
	]
};

it('keeps a speed curve in time when the file changes its picture or its frame rate', () => {
	open(ramped);
	saveAgain({ width: 1280, height: 720 });
	expect(current()).toMatchObject({ durationInFrames: 150, sourceEnd: 120 });
	expect(current().speedRamp).toEqual(ramped.speedRamp);

	saveAgain({ fps: 60 });
	expect(current()).toMatchObject({ durationInFrames: 150, sourceEnd: 240, sourceFps: 60 });
	// Second 2 of the file still plays 4 s into the clip.
	expect(sourceFrameToTimelineOffset(current(), 120, 30)).toBeCloseTo(120);
});

it('cuts a clip with a speed curve where a shorter file ends', () => {
	open(ramped);
	// 3 s of file: 2 s at half speed and 1 s at double speed.
	expect(saveAgain({ duration: 3 }).shortenedClipIds).toEqual(['clip']);
	expect(current()).toMatchObject({ durationInFrames: 135, sourceEnd: 90 });
	expect(sourceFrameToTimelineOffset(current(), 60, 30)).toBeCloseTo(120);
});

it('never brings back the length of a file that is gone when an earlier edit is undone', () => {
	open(clip);
	updateItemProperties('clip', { fadeIn: 0.5 });
	saveAgain({ duration: 2 });
	expect(commandHistory.undoStack).toHaveLength(1);

	commandHistory.undo();
	expect(current().fadeIn).toBeUndefined();
	expect(current()).toMatchObject({ durationInFrames: 60, sourceEnd: 60 });
	commandHistory.redo();
	expect(current()).toMatchObject({ fadeIn: 0.5, durationInFrames: 60, sourceEnd: 60 });
});

it('catches up a project that was closed while its file was saved again', () => {
	open(clip);
	const shorter = { ...graphic, duration: 2 };
	// Without a refresh on record, a difference is only how an older version counted frames.
	expect(fitClipsToRefreshedFiles([shorter])).toBe(false);
	expect(current().durationInFrames).toBe(120);

	expect(fitClipsToRefreshedFiles([{ ...shorter, fileRefreshedAt: 1 }])).toBe(true);
	expect(current()).toMatchObject({ durationInFrames: 60, sourceEnd: 60 });
	expect(fitClipsToRefreshedFiles([{ ...shorter, fileRefreshedAt: 1 }])).toBe(false);
});

it('refreshes clips across all sequences and locked tracks outside undo, respecting keep/match and frame sizes', () => {
	const oldMedia: MediaMetadata = {
		...graphic,
		id: 'graphic-1',
		fileName: 'graphic.webm',
		duration: 4,
		width: 1920,
		height: 1080,
		fps: 30,
		tags: ['video']
	};
	const tracks = createDefaultTracks().map((track) =>
		track.id === 'track-video-main' ? { ...track, locked: true } : track
	);
	const fullClip: TimelineItem = {
		id: 'full',
		type: 'video',
		trackId: 'track-video-main',
		label: 'graphic.webm',
		mediaId: 'graphic-1',
		from: 0,
		durationInFrames: 120,
		speed: 1,
		sourceStart: 0,
		sourceEnd: 120,
		sourceDuration: 120,
		sourceFps: 30,
		sourceWidth: 1920,
		sourceHeight: 1080,
		transform: { x: 10, y: 20, width: 960, height: 540, rotation: 3, opacity: 0.75 },
		crop: { top: 10, right: 20, bottom: 10, left: 20 },
		fadeIn: 0.5,
		blendMode: 'multiply',
		effects: [{ id: 'e1', type: 'gpu', effectId: 'blur', enabled: true, params: { amount: 2 } }],
		keyframes: {
			cropLeft: { ids: ['c1'], frames: [0], values: [20], easings: ['linear'] }
		}
	};
	const blocker: TimelineItem = {
		id: 'blocker',
		type: 'image',
		trackId: 'track-video-main',
		label: 'next.png',
		mediaId: 'other',
		from: 150,
		durationInFrames: 60,
		sourceStart: 0,
		sourceDuration: 60
	};
	const trimmedClip: TimelineItem = {
		...fullClip,
		id: 'trimmed',
		from: 300,
		durationInFrames: 60,
		sourceStart: 30,
		sourceEnd: 90
	};
	const nestedClip: TimelineItem = {
		...fullClip,
		id: 'nested',
		trackId: 'nested-v1',
		from: 0,
		durationInFrames: 120
	};

	sequenceStore.load(
		{
			tracks,
			items: [fullClip, blocker, trimmedClip],
			compositions: [
				{
					id: 'comp-1',
					name: 'Nested',
					fps: 30,
					width: 1920,
					height: 1080,
					durationInFrames: 120,
					tracks: createDefaultTracks().map((t, idx) =>
						idx === 0 ? { ...t, id: 'nested-v1' } : t
					),
					items: [nestedClip],
					transitions: []
				}
			]
		},
		{ width: 1920, height: 1080, fps: 30 }
	);

	// 1) Double resolution, same 16:9 aspect and length.
	const grownSameAspect: MediaMetadata = {
		...oldMedia,
		width: 3840,
		height: 2160
	};
	const keepStats = applyRefreshedMediaToSequences([{ oldMedia, newMedia: grownSameAspect }]).get(
		'graphic-1'
	)!;
	expect(keepStats.clipIds).toEqual(['full', 'trimmed', 'nested']);
	expect(keepStats.shortenedClipIds).toEqual([]);
	// The file changed, not the edit, so there is nothing to undo.
	expect(commandHistory.undoStack).toHaveLength(0);

	const fullAfterKeep = timelineStore.itemById.get('full')!;
	expect(fullAfterKeep).toMatchObject({
		from: 0,
		durationInFrames: 120,
		sourceDuration: 120,
		sourceWidth: 3840,
		sourceHeight: 2160,
		// Same aspect ratio keeps the exact on-screen box.
		transform: { x: 10, y: 20, width: 960, height: 540, rotation: 3, opacity: 0.75 },
		crop: { top: 20, right: 40, bottom: 20, left: 40 },
		fadeIn: 0.5,
		blendMode: 'multiply'
	});
	expect(fullAfterKeep.keyframes?.cropLeft?.values).toEqual([40]);
	expect(sequenceStore.compositionById.get('comp-1')?.items[0]?.sourceWidth).toBe(3840);

	// 2) Longer (4s -> 7s) and a different aspect ratio (1:1).
	const grownSquare: MediaMetadata = {
		...oldMedia,
		duration: 7,
		width: 1080,
		height: 1080
	};
	const matchStats = applyRefreshedMediaToSequences([
		{ oldMedia: grownSameAspect, newMedia: grownSquare }
	]).get('graphic-1')!;
	expect(matchStats.shortenedClipIds).toEqual([]);
	// 'full' grows until 'blocker' at frame 150.
	expect(timelineStore.itemById.get('full')).toMatchObject({
		from: 0,
		durationInFrames: 150,
		sourceEnd: 150,
		// Square fits inside the old 960x540 box.
		transform: { x: 10, y: 20, width: 540, height: 540, rotation: 3, opacity: 0.75 }
	});
	// Manually trimmed clip (ended at 90 < 120) does not grow.
	expect(timelineStore.itemById.get('trimmed')?.durationInFrames).toBe(60);
	// Nested clip had no blocker so it grew to the full 210 frames (7s).
	expect(sequenceStore.compositionById.get('comp-1')?.items[0]?.durationInFrames).toBe(210);

	// 3) Shorter file (2s = 60 frames) shortens clips that exceed it.
	const shorterMedia: MediaMetadata = {
		...grownSquare,
		duration: 2
	};
	const shortStats = applyRefreshedMediaToSequences([
		{ oldMedia: grownSquare, newMedia: shorterMedia }
	]).get('graphic-1')!;
	expect(shortStats.shortenedClipIds).toEqual(['full', 'trimmed', 'nested']);
	expect(timelineStore.itemById.get('full')?.durationInFrames).toBe(60);
	// 'trimmed' started at source frame 30, so only 30 frames remain in a 60-frame file.
	expect(timelineStore.itemById.get('trimmed')).toMatchObject({
		sourceStart: 30,
		durationInFrames: 30,
		sourceEnd: 60
	});
	expect(sequenceStore.compositionById.get('comp-1')?.items[0]?.durationInFrames).toBe(60);
});

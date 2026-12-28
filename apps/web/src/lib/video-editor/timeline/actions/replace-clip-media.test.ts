import { beforeEach, expect, it } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { createDefaultTracks } from '../../project/defaults';
import type { TimelineItem } from '../../project/types';
import { sequenceStore } from '../../sequences/sequence-store.svelte';
import { commandHistory } from '../commands/command-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import { applyRefreshedMediaToSequences, replaceClipMedia } from './replace-clip-media';

const recording: MediaMetadata = {
	id: 'next',
	storageType: 'workspace',
	fileName: 'next.mp4',
	fileSize: 1,
	codec: 'avc1',
	bitrate: 1,
	mimeType: 'video/mp4',
	duration: 60,
	width: 1440,
	height: 1080,
	fps: 60,
	tags: ['video']
};

const clip: TimelineItem = {
	id: 'screen',
	type: 'video',
	trackId: 'track-video-main',
	label: 'screen.mp4',
	mediaId: 'old',
	from: 30,
	durationInFrames: 300,
	speed: 2,
	sourceStart: 90,
	sourceEnd: 690,
	sourceDuration: 1200,
	sourceFps: 30,
	sourceWidth: 1920,
	sourceHeight: 1080,
	transform: { x: 40, y: 10, width: 960, height: 540, rotation: 0, opacity: 0.8 }
};

beforeEach(() => {
	sequenceStore.reset();
	timelineStore.__resetForTesting();
	commandHistory.clearHistory();
	timelineStore.setAll({ fps: 30, tracks: createDefaultTracks(), items: [clip] });
});

it('plays the next recording from its start in the same place', () => {
	expect(replaceClipMedia('screen', recording)).toEqual(['screen']);
	expect(timelineStore.itemById.get('screen')).toMatchObject({
		mediaId: 'next',
		label: 'next.mp4',
		from: 30,
		// 10 s at double speed uses the first 20 s: 1200 frames at 60 fps.
		durationInFrames: 300,
		sourceStart: 0,
		sourceEnd: 1200,
		sourceDuration: 3600,
		// The narrower picture fits inside the old box, around the same centre.
		transform: { x: 40, y: 10, width: 720, height: 540, opacity: 0.8 }
	});
	commandHistory.undo();
	expect(timelineStore.itemById.get('screen')).toMatchObject({ mediaId: 'old', sourceStart: 90 });
});

it('gets shorter only when the new media is', () => {
	replaceClipMedia('screen', { ...recording, duration: 8 });
	expect(timelineStore.itemById.get('screen')).toMatchObject({
		from: 30,
		durationInFrames: 120,
		sourceEnd: 480
	});
});

it('keeps every frame when a file rounds its length down to milliseconds', () => {
	timelineStore.setAll({
		fps: 30,
		tracks: createDefaultTracks(),
		items: [{ ...clip, speed: 1, durationInFrames: 190 }]
	});
	// A 190 frame WebM: 6.3333 s, stored as 6.333. One frame less flashes what is underneath.
	replaceClipMedia('screen', { ...recording, fps: 30, duration: 6.333 });
	expect(timelineStore.itemById.get('screen')).toMatchObject({
		durationInFrames: 190,
		sourceEnd: 190,
		sourceDuration: 190
	});
});

it('refuses audio for a visual clip and refuses visual for an audio clip', () => {
	expect(replaceClipMedia('screen', { ...recording, tags: ['audio'] })).toBeNull();
	expect(timelineStore.itemById.get('screen')?.mediaId).toBe('old');

	timelineStore.setAll({
		fps: 30,
		tracks: createDefaultTracks(),
		items: [
			{
				id: 'narration',
				type: 'audio',
				trackId: 'track-audio-main',
				label: 'voice.wav',
				mediaId: 'old-audio',
				from: 0,
				durationInFrames: 120,
				sourceStart: 0,
				sourceEnd: 120,
				sourceDuration: 120,
				sourceFps: 30
			}
		]
	});
	expect(replaceClipMedia('narration', recording)).toBeNull();
	expect(replaceClipMedia('narration', { ...recording, tags: ['image'], duration: 0 })).toBeNull();
	expect(timelineStore.itemById.get('narration')?.mediaId).toBe('old-audio');
});

it('refuses multicam clips even when media kind is visual', () => {
	timelineStore.setAll({
		fps: 30,
		tracks: createDefaultTracks(),
		items: [{ ...clip, multicam: { groupId: 'g1', angleId: 'a1' } }]
	});
	expect(replaceClipMedia('screen', recording)).toBeNull();
	expect(replaceClipMedia('screen', { ...recording, tags: ['image'], duration: 0 })).toBeNull();
});

it('swaps an image clip to video and back while keeping edits and resetting kind-specific fields', () => {
	const imageMedia: MediaMetadata = {
		id: 'still-1',
		storageType: 'workspace',
		fileName: 'card.png',
		fileSize: 500,
		codec: '',
		bitrate: 1,
		mimeType: 'image/png',
		duration: 0,
		width: 1920,
		height: 1080,
		fps: 0,
		tags: ['image']
	};
	const stillItem: TimelineItem = {
		id: 'card',
		type: 'image',
		trackId: 'track-video-main',
		label: 'card.png',
		mediaId: 'still-1',
		from: 45,
		durationInFrames: 180,
		sourceStart: 0,
		sourceDuration: 180,
		sourceWidth: 1920,
		sourceHeight: 1080,
		transform: { x: 120, y: -30, width: 960, height: 540, rotation: 5, opacity: 0.9 },
		crop: { top: 20, right: 40, bottom: 20, left: 40 },
		fadeIn: 0.5,
		fadeOut: 0.25,
		blendMode: 'screen',
		effects: [{ id: 'fx-1', type: 'gpu', effectId: 'blur', enabled: true, params: { amount: 4 } }],
		keyframes: {
			opacity: {
				ids: ['k1', 'k2'],
				frames: [0, 30],
				values: [0, 0.9],
				easings: ['linear', 'linear']
			}
		}
	};
	timelineStore.setAll({ fps: 30, tracks: createDefaultTracks(), items: [stillItem] });

	// Image -> shorter video: keeps place and edits, starts at 0, shortens to video length, sets video fields.
	const shortVideo: MediaMetadata = {
		...recording,
		id: 'anim-1',
		fileName: 'card.webm',
		mimeType: 'video/webm',
		duration: 4,
		width: 1920,
		height: 1080,
		fps: 30,
		tags: ['video']
	};
	expect(replaceClipMedia('card', shortVideo)).toEqual(['card']);
	const asVideo = timelineStore.itemById.get('card')!;
	expect(asVideo).toMatchObject({
		type: 'video',
		mediaId: 'anim-1',
		label: 'card.webm',
		from: 45,
		durationInFrames: 120,
		sourceStart: 0,
		sourceEnd: 120,
		sourceDuration: 120,
		sourceFps: 30,
		sourceWidth: 1920,
		sourceHeight: 1080,
		transform: { x: 120, y: -30, width: 960, height: 540, rotation: 5, opacity: 0.9 },
		crop: { top: 20, right: 40, bottom: 20, left: 40 },
		fadeIn: 0.5,
		fadeOut: 0.25,
		blendMode: 'screen'
	});
	expect(asVideo.effects).toEqual(stillItem.effects);
	expect(asVideo.keyframes?.opacity).toEqual(stillItem.keyframes?.opacity);

	// Video (with video-only fields) -> image: clears video-only fields and keeps edits & duration.
	timelineStore._updateItems([
		{
			id: 'card',
			patch: {
				speed: 1.5,
				isReversed: true,
				audioDetached: true,
				volume: 0.5,
				videoStreamIndex: 1,
				audioStreamIndex: 0
			}
		}
	]);
	expect(replaceClipMedia('card', imageMedia)).toEqual(['card']);
	const backToImage = timelineStore.itemById.get('card')!;
	expect(backToImage).toMatchObject({
		type: 'image',
		mediaId: 'still-1',
		label: 'card.png',
		from: 45,
		durationInFrames: 120,
		sourceStart: 0,
		sourceDuration: 120,
		transform: { x: 120, y: -30, width: 960, height: 540, rotation: 5, opacity: 0.9 },
		fadeIn: 0.5,
		fadeOut: 0.25,
		blendMode: 'screen'
	});
	expect(backToImage.sourceEnd).toBeUndefined();
	expect(backToImage.sourceFps).toBeUndefined();
	expect(backToImage.speed).toBeUndefined();
	expect(backToImage.isReversed).toBeUndefined();
	expect(backToImage.audioDetached).toBeUndefined();
	expect(backToImage.volume).toBeUndefined();
	expect(backToImage.videoStreamIndex).toBeUndefined();
	expect(backToImage.audioStreamIndex).toBeUndefined();

	// Image -> lottie -> video also works.
	const lottieMedia: MediaMetadata = {
		id: 'lot-1',
		storageType: 'workspace',
		fileName: 'badge.json',
		fileSize: 200,
		codec: 'lottie',
		bitrate: 1,
		mimeType: 'application/json',
		duration: 2,
		width: 512,
		height: 512,
		fps: 60,
		lottieTotalFrames: 120,
		tags: ['lottie']
	};
	expect(replaceClipMedia('card', lottieMedia)).toEqual(['card']);
	const asLottie = timelineStore.itemById.get('card')!;
	expect(asLottie).toMatchObject({
		type: 'lottie',
		mediaId: 'lot-1',
		lottieTotalFrames: 120,
		lottieFrameRate: 60,
		lottieLoop: true,
		sourceWidth: 512,
		sourceHeight: 512,
		transform: { x: 120, y: -30, width: 540, height: 540, rotation: 5, opacity: 0.9 }
	});
	expect(replaceClipMedia('card', shortVideo)).toEqual(['card']);
	const backToVideo = timelineStore.itemById.get('card')!;
	expect(backToVideo.type).toBe('video');
	expect(backToVideo.lottieTotalFrames).toBeUndefined();
	expect(backToVideo.lottieLoop).toBeUndefined();
});

it('hides the same part of the clip and drops the movement measured in the old file', () => {
	const box = { x: 0.1, y: 0.1, width: 0.2, height: 0.1 };
	timelineStore.setAll({
		fps: 30,
		tracks: createDefaultTracks(),
		items: [
			{
				...clip,
				stabilization: { enabled: true, strength: 1, lock: false },
				hideAreas: [
					// The clip shows seconds 3 to 23 of the old file.
					{ id: 'all', mode: 'blur', box, start: 3, end: 23 },
					{ id: 'part', mode: 'blur', box, start: 8, end: 13 },
					{ id: 'open', mode: 'blur', box, follow: true, path: [{ ...box, time: 5 }] }
				]
			}
		]
	});
	replaceClipMedia('screen', recording);
	const next = timelineStore.itemById.get('screen');
	expect(next?.stabilization).toBeUndefined();
	expect(next?.hideAreas).toEqual([
		{ id: 'all', mode: 'blur', box },
		{ id: 'part', mode: 'blur', box, start: 5, end: 10 },
		{ id: 'open', mode: 'blur', box }
	]);
});

it('refreshes clips across all sequences and locked tracks in one undo entry, respecting keep/match and frame sizes', () => {
	const oldMedia: MediaMetadata = {
		...recording,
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
	expect(commandHistory.undoStack).toHaveLength(1);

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

	// Single undo reverts BOTH the active timeline and the nested composition.
	commandHistory.undo();
	expect(timelineStore.itemById.get('full')?.sourceWidth).toBe(1920);
	expect(sequenceStore.compositionById.get('comp-1')?.items[0]?.sourceWidth).toBe(1920);

	// 2) Longer (4s -> 7s) and a different aspect ratio (1:1).
	const grownSquare: MediaMetadata = {
		...oldMedia,
		duration: 7,
		width: 1080,
		height: 1080
	};
	const matchStats = applyRefreshedMediaToSequences([{ oldMedia, newMedia: grownSquare }]).get(
		'graphic-1'
	)!;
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

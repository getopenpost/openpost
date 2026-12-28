import { beforeEach, expect, it } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { createDefaultTracks } from '../../project/defaults';
import type { TimelineItem } from '../../project/types';
import { sequenceStore } from '../../sequences/sequence-store.svelte';
import { commandHistory } from '../commands/command-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import { replaceClipMedia } from './replace-clip-media';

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

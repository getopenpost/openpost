import { beforeEach, expect, it } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { createDefaultTracks } from '../../project/defaults';
import type { TimelineItem } from '../../project/types';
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

it('refuses another kind of file', () => {
	expect(replaceClipMedia('screen', { ...recording, tags: ['audio'] })).toBeNull();
	expect(timelineStore.itemById.get('screen')?.mediaId).toBe('old');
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

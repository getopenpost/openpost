import { beforeEach, describe, expect, it } from 'vitest';
import { commandHistory } from '../commands/command-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { insertMediaAtFrame, insertMediaAtSequenceEnd } from './insert-media';
import { createDefaultTracks } from '../../project/defaults';
import { trackTargets } from '../stores/track-target-store.svelte';
import { stackedMediaTracks, trackBadges } from '../utils/track-groups';

const image = {
	id: 'sticker',
	storageType: 'workspace',
	fileName: 'party-popper.png',
	fileSize: 10,
	mimeType: 'image/png',
	duration: 0,
	width: 1024,
	height: 1024,
	fps: 0,
	codec: 'png',
	bitrate: 0,
	tags: ['image', 'sticker']
} satisfies MediaMetadata;

describe('insertMediaAtFrame', () => {
	beforeEach(() => {
		commandHistory.clearHistory();
		timelineStore.setAll({
			fps: 30,
			currentFrame: 0,
			tracks: [
				{
					id: 'video-1',
					name: 'Video',
					kind: 'video',
					height: 96,
					locked: false,
					visible: true,
					muted: false,
					solo: false,
					order: 0
				}
			],
			items: []
		});
	});

	it('creates an overlay track when the playhead range is occupied and undoes atomically', () => {
		timelineStore._addItem({
			id: 'existing',
			trackId: 'video-1',
			from: 0,
			durationInFrames: 300,
			label: 'Background',
			type: 'image',
			mediaId: 'background'
		});
		const id = insertMediaAtFrame(image, 60);
		const inserted = timelineStore.itemById.get(id)!;
		expect(inserted.trackId).not.toBe('video-1');
		expect(timelineStore.tracks).toHaveLength(2);
		commandHistory.undo();
		expect(timelineStore.itemById.has(id)).toBe(false);
		expect(timelineStore.tracks.map((track) => track.id)).toEqual(['video-1']);
	});

	it('rejects an occupied exact track without adding an item, track, or undo entry', () => {
		timelineStore._addItem({
			id: 'existing',
			trackId: 'video-1',
			from: 0,
			durationInFrames: 300,
			label: 'Background',
			type: 'image',
			mediaId: 'background'
		});
		commandHistory.clearHistory();

		expect(() => insertMediaAtFrame(image, 60, { exactTrackId: 'video-1' })).toThrow('collision');
		expect(timelineStore.items.map((item) => item.id)).toEqual(['existing']);
		expect(timelineStore.tracks.map((track) => track.id)).toEqual(['video-1']);
		expect(commandHistory.canUndo).toBe(false);
	});
});

it('appends after the entire sequence without moving existing clips and undoes once', () => {
	const existing = {
		id: 'tail',
		trackId: 'video-1',
		from: 210,
		durationInFrames: 60,
		type: 'image' as const,
		label: 'Tail'
	};
	timelineStore._setItems([existing]);
	timelineStore._setCurrentFrame(12);
	commandHistory.clearHistory();
	const id = insertMediaAtSequenceEnd(image);
	expect(timelineStore.itemById.get(id)).toMatchObject({
		from: 270,
		durationInFrames: 90
	});
	expect(timelineStore.itemById.get('tail')).toEqual(existing);
	expect(timelineStore.currentFrame).toBe(12);
	commandHistory.undo();
	expect(timelineStore.items).toEqual([existing]);
	expect(commandHistory.canUndo).toBe(false);
});

const talk = {
	...image,
	id: 'talk',
	fileName: 'talk.mp4',
	mimeType: 'video/mp4',
	duration: 10,
	width: 1920,
	height: 1080,
	fps: 30,
	codec: 'avc1',
	audioCodec: 'aac',
	tags: ['video']
} satisfies MediaMetadata;
const music = {
	...image,
	id: 'music',
	fileName: 'music.wav',
	mimeType: 'audio/wav',
	duration: 20,
	width: 0,
	height: 0,
	codec: 'pcm',
	tags: ['audio']
} satisfies MediaMetadata;

describe('the placement rule', () => {
	beforeEach(() => {
		commandHistory.clearHistory();
		trackTargets.reset();
		timelineStore.setAll({ fps: 30, currentFrame: 0, tracks: createDefaultTracks(), items: [] });
	});

	function badgeOf(itemId: string): string | undefined {
		return trackBadges(timelineStore.tracks).get(timelineStore.itemById.get(itemId)!.trackId);
	}

	it('starts a new project with V1 above A1 and puts the first clip on V1', () => {
		expect(stackedMediaTracks(timelineStore.tracks).map((track) => track.kind)).toEqual([
			'video',
			'audio'
		]);
		const id = insertMediaAtFrame(talk, 0);
		expect(badgeOf(id)).toBe('V1');
		expect(timelineStore.itemById.get(id)?.audioDetached).toBeUndefined();
	});

	it('stacks b-roll above the talking head instead of hiding it underneath', () => {
		const talkId = insertMediaAtFrame(talk, 0);
		const brollId = insertMediaAtFrame(image, 60);
		expect(badgeOf(talkId)).toBe('V1');
		expect(badgeOf(brollId)).toBe('V2');
		const [top] = stackedMediaTracks(timelineStore.tracks);
		expect(top?.id).toBe(timelineStore.itemById.get(brollId)?.trackId);
	});

	it('places on the targeted track and stacks upward from it', () => {
		insertMediaAtFrame(talk, 0);
		const overlayId = insertMediaAtFrame(image, 0);
		const overlayTrack = timelineStore.itemById.get(overlayId)!.trackId;
		trackTargets.set('video', overlayTrack);
		const next = insertMediaAtFrame(image, 400);
		expect(timelineStore.itemById.get(next)?.trackId).toBe(overlayTrack);
		const stacked = insertMediaAtFrame(image, 0);
		expect(badgeOf(stacked)).toBe('V3');
	});

	it('puts audio on A1 and moves to a new audio track below when A1 is taken', () => {
		const first = insertMediaAtFrame(music, 0);
		const second = insertMediaAtFrame(music, 30);
		expect(badgeOf(first)).toBe('A1');
		expect(badgeOf(second)).toBe('A2');
	});
});

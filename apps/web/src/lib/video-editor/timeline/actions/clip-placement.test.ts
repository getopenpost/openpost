import { beforeEach, describe, expect, it } from 'vitest';
import { commandHistory } from '../commands/command-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import {
	insertAllMediaInOrder,
	insertMediaAtFrame,
	insertMediaAtSequenceEnd,
	insertMediaInOrder
} from './insert-media';
import { createDefaultTracks } from '../../project/defaults';
import { trackTargets } from '../stores/track-target-store.svelte';
import { stackedMediaTracks, trackBadges } from '../utils/track-groups';
import type { TimelineItem, TimelineTrack } from '../../project/types';
import { layeredTestTracks } from '../layered-tracks.fixture';
import { repeatItems } from './repeat';
import { transitionsStore } from './transitions.svelte';
import { planOpenTrackForRange } from '../track-occupancy';

describe('placing media', () => {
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

	it('adds clips in a row one after another, and stacks only over the middle of a clip', () => {
		timelineStore._setItems([]);
		timelineStore._setCurrentFrame(0);
		const [first, second] = [insertMediaInOrder(image), insertMediaInOrder(image)];
		expect(timelineStore.itemById.get(first)).toMatchObject({ trackId: 'video-1', from: 0 });
		expect(timelineStore.itemById.get(second)).toMatchObject({ trackId: 'video-1', from: 90 });
		timelineStore._setCurrentFrame(120);
		const overlay = insertMediaInOrder(image);
		expect(timelineStore.itemById.get(overlay)?.from).toBe(120);
		expect(timelineStore.itemById.get(overlay)?.trackId).not.toBe('video-1');
	});

	it('places several files one after another and undoes them together', () => {
		timelineStore._setItems([]);
		timelineStore._setCurrentFrame(0);
		commandHistory.clearHistory();
		const placed = insertAllMediaInOrder([image, image, image]);
		expect(placed.map((id) => timelineStore.itemById.get(id)?.from)).toEqual([0, 90, 180]);
		commandHistory.undo();
		expect(timelineStore.items).toEqual([]);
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
});

describe('repeating clips', () => {
	function clip(id: string, from: number, patch: Partial<TimelineItem> = {}): TimelineItem {
		return {
			id,
			type: 'text',
			text: id,
			label: id,
			trackId: 'track-video-main',
			from,
			durationInFrames: 30,
			...patch
		};
	}

	describe('repeat selection', () => {
		beforeEach(() => {
			commandHistory.clearHistory();
			transitionsStore.setAll([]);
			timelineStore.setAll({ fps: 30, tracks: layeredTestTracks(), items: [] });
		});

		it('places copies back to back after the selection with the gap, as one undoable edit', () => {
			timelineStore._setItems([clip('a', 0), clip('b', 30)]);
			transitionsStore.setAll([
				{ id: 't', type: 'crossfade', fromItemId: 'a', toItemId: 'b', durationInFrames: 10 }
			]);
			const added = repeatItems({ itemIds: ['a', 'b'], copies: 2, gapSeconds: 1 });

			expect(added).toHaveLength(4);
			const froms = timelineStore.items.map((item) => item.from).toSorted((x, y) => x - y);
			expect(froms).toEqual([0, 30, 90, 120, 180, 210]);
			expect(transitionsStore.list).toHaveLength(3);
			commandHistory.undo();
			expect(timelineStore.items.map((item) => item.id)).toEqual(['a', 'b']);
			expect(transitionsStore.list).toHaveLength(1);
		});

		it('repeats linked companions and refuses copies past the end boundary or onto clips', () => {
			timelineStore._setItems([
				clip('v', 0, { linkedGroupId: 'g' }),
				clip('a', 0, { type: 'audio', trackId: 'track-audio', linkedGroupId: 'g' }),
				clip('later', 100)
			]);
			expect(repeatItems({ itemIds: ['v'], copies: 1, gapSeconds: 0, endSeconds: 1 })).toBeNull();
			expect(repeatItems({ itemIds: ['v'], copies: 4, gapSeconds: 0 })).toBeNull();
			const added = repeatItems({ itemIds: ['v'], copies: 2, gapSeconds: 0 })!;
			expect(added).toHaveLength(4);
			const copies = added.map((id) => timelineStore.itemById.get(id)!);
			expect(new Set(copies.map((item) => item.linkedGroupId)).size).toBe(2);
			expect(copies.every((item) => item.linkedGroupId !== 'g')).toBe(true);
		});
	});
});

describe('background placement', () => {
	const tracks: TimelineTrack[] = [
		{
			id: 'visual-top',
			name: 'Visual 2',
			kind: 'video',
			height: 96,
			locked: false,
			visible: true,
			muted: false,
			solo: false,
			volume: 1,
			order: 0
		},
		{
			id: 'visual-bottom',
			name: 'Visual 1',
			kind: 'video',
			height: 96,
			locked: false,
			visible: true,
			muted: false,
			solo: false,
			volume: 1,
			order: 1
		}
	];

	describe('background track placement', () => {
		it('uses the lowest open visual layer', () => {
			const plan = planOpenTrackForRange({
				tracks,
				items: [],
				kind: 'video',
				itemType: 'background',
				from: 0,
				durationInFrames: 90,
				label: 'Sunset mesh',
				stacking: 'bottom',
				createId: () => 'created'
			});

			expect(plan).toMatchObject({ created: false, track: { id: 'visual-bottom' } });
		});

		it('creates a new bottom layer when every visual track is occupied', () => {
			const plan = planOpenTrackForRange({
				tracks,
				items: tracks.map((track) => ({
					id: `item-${track.id}`,
					trackId: track.id,
					from: 0,
					durationInFrames: 90,
					type: 'text' as const
				})),
				kind: 'video',
				itemType: 'background',
				from: 0,
				durationInFrames: 90,
				label: 'Sunset mesh',
				stacking: 'bottom',
				createId: () => 'created'
			});

			expect(plan).toMatchObject({ created: true, track: { id: 'created', order: 2 } });
		});
	});
});

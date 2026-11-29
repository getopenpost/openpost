import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sequenceStore } from '../../sequences/sequence-store.svelte';
import { commandHistory } from '../commands/command-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import { crossesOrientation, reframeItems } from './reframe';

describe('reframeItems', () => {
	beforeEach(() => {
		commandHistory.clearHistory();
		sequenceStore._setRootResolution({ width: 1080, height: 1920, fps: 30 });
		timelineStore.setAll({
			fps: 30,
			currentFrame: 0,
			tracks: [
				{
					id: 'v1',
					name: 'Visual 1',
					kind: 'video',
					height: 64,
					locked: false,
					visible: true,
					muted: false,
					solo: false,
					order: 0
				}
			],
			items: [
				{
					id: 'talk',
					type: 'video',
					trackId: 'v1',
					from: 0,
					durationInFrames: 300,
					label: 'Talk',
					mediaId: 'talk',
					sourceWidth: 1920,
					sourceHeight: 1080,
					transform: { x: 120, y: -40, width: 960, height: 540 }
				},
				{
					id: 'title',
					type: 'text',
					trackId: 'v1',
					from: 300,
					durationInFrames: 90,
					label: 'Title',
					text: 'Clean'
				}
			]
		});
	});

	afterEach(() => sequenceStore._setRootResolution({ width: 1920, height: 1080, fps: 30 }));

	it('fills a vertical canvas with a landscape talk, centred, in one undo step', () => {
		expect(reframeItems('fill')).toBe(1);
		expect(timelineStore.itemById.get('talk')?.transform).toMatchObject({
			x: 0,
			y: 0,
			width: 3413,
			height: 1920
		});
		expect(timelineStore.itemById.get('title')?.transform).toBeUndefined();
		commandHistory.undo();
		expect(timelineStore.itemById.get('talk')?.transform).toMatchObject({ x: 120, width: 960 });
	});

	it('keeps the whole video inside the frame', () => {
		expect(reframeItems('fit', ['talk'])).toBe(1);
		expect(timelineStore.itemById.get('talk')?.transform).toMatchObject({
			width: 1080,
			height: 608
		});
	});

	it('fits with a muted blurred fill backdrop on a lower track in one undo step', () => {
		expect(reframeItems('fit-blur', ['talk'])).toBe(1);
		const talk = timelineStore.itemById.get('talk')!;
		expect(talk.transform).toMatchObject({ x: 0, y: 0, width: 1080, height: 608 });
		const backdrop = timelineStore.items.find(
			(item) => item.id !== 'talk' && item.mediaId === 'talk'
		);
		expect(backdrop).toBeDefined();
		expect(backdrop?.transform).toMatchObject({ x: 0, y: 0, width: 3413, height: 1920 });
		expect(backdrop?.audioDetached).toBe(true);
		expect(
			backdrop?.effects?.some(
				(effect) => effect.type === 'gpu' && effect.effectId === 'gpu-gaussian-blur'
			)
		).toBe(true);
		const talkTrack = timelineStore.tracks.find((track) => track.id === talk.trackId)!;
		const backdropTrack = timelineStore.tracks.find((track) => track.id === backdrop!.trackId)!;
		expect(backdropTrack.order).toBeGreaterThan(talkTrack.order);
		reframeItems('fit-blur', ['talk']);
		expect(timelineStore.items.filter((item) => item.mediaId === 'talk')).toHaveLength(2);
		commandHistory.undo();
		expect(timelineStore.items.filter((item) => item.mediaId === 'talk')).toHaveLength(1);
	});
});

describe('crossesOrientation', () => {
	it('flags landscape footage in a vertical frame and the reverse, but not near-square sources', () => {
		const vertical = { width: 1080, height: 1920 };
		const landscape = { width: 1920, height: 1080 };
		expect(crossesOrientation(landscape, vertical)).toBe(true);
		expect(crossesOrientation(vertical, landscape)).toBe(true);
		expect(crossesOrientation(landscape, landscape)).toBe(false);
		expect(crossesOrientation({ width: 1080, height: 1080 }, vertical)).toBe(false);
		expect(crossesOrientation({ width: 1080, height: 1350 }, landscape)).toBe(true);
	});
});

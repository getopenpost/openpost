import { beforeEach, expect, it } from 'vitest';
import { editorCommands } from '../../commands/registry';
import { pinPictures } from './pin-picture';
import { pinPictureCommands } from '../../commands/pin-picture-commands';
import { createDefaultTracks } from '../../project/defaults';
import type { TimelineItem } from '../../project/types';
import { sequenceStore } from '../../sequences/sequence-store.svelte';
import { commandHistory } from '../commands/command-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import {
	duplicateSequence,
	switchSequence,
	updateSequenceCanvas
} from '../../sequences/sequence-actions';
import { reframeItems } from './reframe';
import { transitionsStore } from './transitions-store.svelte';

function item(overrides: Partial<TimelineItem>): TimelineItem {
	return {
		id: 'video',
		trackId: 'track-video-main',
		from: 0,
		durationInFrames: 600,
		label: 'Clip',
		type: 'video',
		...overrides
	};
}

const logo = (id: string, from: number) =>
	item({
		id,
		type: 'image',
		from,
		durationInFrames: 90,
		mediaId: id,
		sourceWidth: 400,
		sourceHeight: 200
	});

beforeEach(() => {
	timelineStore.__resetForTesting();
	commandHistory.clearHistory();
	sequenceStore.reset();
	transitionsStore.clear();
	timelineStore._setTracks(createDefaultTracks());
	timelineStore._setItems([item({}), logo('logo', 600), logo('second', 690)]);
	return editorCommands.register(pinPictureCommands);
});

it('keeps two logos in a corner for the whole video on tracks of their own, in one step', async () => {
	transitionsStore.setAll([
		{
			id: 't',
			type: 'crossfade',
			fromItemId: 'video',
			toItemId: 'logo',
			durationInFrames: 10
		}
	]);

	const reply = await editorCommands.invoke('item.pinToCorner', {
		itemIds: ['logo', 'second', 'video'],
		corner: 'top-right'
	});

	expect(reply).toMatchObject({ ok: true, itemIds: ['logo', 'second'] });
	const first = timelineStore.itemById.get('logo')!;
	const second = timelineStore.itemById.get('second')!;
	for (const pinned of [first, second])
		expect(pinned).toMatchObject({ from: 0, durationInFrames: 600 });
	expect(new Set(['track-video-main', first.trackId, second.trackId]).size).toBe(3);
	// Twice as wide as high, small, and inside the top right of the frame.
	const { x, y, width, height } = first.transform!;
	expect(width! / height!).toBeCloseTo(2, 1);
	expect(width!).toBeLessThan(sequenceStore.activeHeight / 4);
	const right = sequenceStore.activeWidth / 2 - (x! + width! / 2);
	const top = sequenceStore.activeHeight / 2 + (y! - height! / 2);
	expect(right).toBeCloseTo(top, -1);
	expect(right).toBeGreaterThan(20);
	expect(transitionsStore.list).toEqual([]);

	commandHistory.undo();
	expect(timelineStore.itemById.get('logo')).toMatchObject({
		from: 600,
		trackId: 'track-video-main'
	});
	expect(timelineStore.itemById.get('second')).toMatchObject({ from: 690 });
});

it('says why when there is no image to keep', async () => {
	const before = timelineStore.items;
	const reply = await editorCommands.invoke('item.pinToCorner', {
		itemIds: ['video'],
		corner: 'top-left'
	});
	expect(reply.ok).toBe(false);
	expect(timelineStore.items).toBe(before);
});

it('stays small and in its corner in a vertical copy of the main sequence', () => {
	timelineStore._updateItems([
		{
			id: 'video',
			patch: { mediaId: 'talk', sourceWidth: 1920, sourceHeight: 1080 }
		}
	]);
	pinPictures({ itemIds: ['logo'], corner: 'bottom-right' });
	const margins = (frame: { width: number; height: number }, box: TimelineItem['transform']) => [
		frame.width / 2 - (box!.x! + box!.width! / 2),
		frame.height / 2 - (box!.y! + box!.height! / 2)
	];
	const wide = margins(
		{ width: 1920, height: 1080 },
		timelineStore.itemById.get('logo')!.transform
	);
	const copy = duplicateSequence(null, 'Vertical')!;
	expect(switchSequence(copy)).toBe(true);
	expect(updateSequenceCanvas(copy, { width: 1080, height: 1920 })).toBe(true);
	reframeItems('fill');

	const find = (label: string) => timelineStore.items.find((entry) => entry.mediaId === label)!;
	expect(find('talk').transform!.height).toBe(1920);
	const pinned = find('logo').transform!;
	expect(pinned.width!).toBeLessThan(270);
	expect(margins({ width: 1080, height: 1920 }, pinned)).toEqual(wide);

	switchSequence(null);
	expect(timelineStore.itemById.get('video')?.transform).toBeUndefined();
	expect([sequenceStore.activeWidth, sequenceStore.activeHeight]).toEqual([1920, 1080]);
});

it('leaves a picture that moves on its own where its keys put it in a new frame', () => {
	pinPictures({ itemIds: ['logo'], corner: 'bottom-right' });
	const still = timelineStore.itemById.get('logo')!.transform!;
	timelineStore._updateItems([
		{ id: 'logo', patch: { keyframes: { x: { frames: [0, 60], values: [0, still.x!] } } } }
	]);
	const copy = duplicateSequence(null, 'Vertical')!;
	expect(switchSequence(copy)).toBe(true);
	expect(updateSequenceCanvas(copy, { width: 1080, height: 1920 })).toBe(true);

	const moved = timelineStore.items.find((entry) => entry.mediaId === 'logo')!;
	expect(moved.transform).toMatchObject({ x: still.x, y: still.y });
});

it('keeps a camera recording over another clip in a corner, with its times, track and crossfade', async () => {
	const base = createDefaultTracks().find((track) => track.id === 'track-video-main')!;
	timelineStore._setTracks([{ ...base, id: 'over', order: -1 }, ...createDefaultTracks()]);
	const camera = (id: string, from: number) =>
		item({ id, trackId: 'over', from, durationInFrames: 90, sourceWidth: 720, sourceHeight: 1280 });
	timelineStore._setItems([
		item({}),
		camera('camera', 30),
		camera('next', 120),
		camera('late', 900)
	]);
	const fade = {
		id: 't',
		type: 'crossfade' as const,
		fromItemId: 'camera',
		toItemId: 'next',
		durationInFrames: 10
	};
	transitionsStore.setAll([fade]);

	const reply = await editorCommands.invoke('item.pinToCorner', {
		itemIds: ['camera', 'late', 'video'],
		corner: 'bottom-left'
	});

	// "late" plays after the clip below has ended, and "video" has nothing under it.
	expect(reply).toMatchObject({ ok: true, itemIds: ['camera'] });
	const pinned = timelineStore.itemById.get('camera')!;
	expect(pinned).toMatchObject({ trackId: 'over', from: 30, durationInFrames: 90 });
	// Upright like its source, 432 of 1080 px high, 54 px from the left and the bottom.
	expect(pinned.transform).toMatchObject({ width: 243, height: 432, x: -785, y: 270 });
	expect(transitionsStore.list).toEqual([fade]);
	commandHistory.undo();
	expect(timelineStore.itemById.get('camera')!.transform).toBeUndefined();
});

import { beforeEach, describe, expect, it } from 'vitest';
import type { TimelineItem } from '../../project/types';
import { commandHistory } from '../commands/command-store.svelte';
import { layeredTestTracks } from '../layered-tracks.fixture';
import { timelineStore } from '../stores/timeline-store.svelte';
import { repeatItems } from './repeat';
import { transitionsStore } from './transitions.svelte';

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

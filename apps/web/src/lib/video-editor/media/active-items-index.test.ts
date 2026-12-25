import { describe, expect, it } from 'vitest';
import type { TimelineItem } from '../project/types';
import { ActiveItemsIndex } from './active-items-index';
import { isVisibleAtFrame } from './render-plan';

function makeItem(
	id: string,
	from: number,
	durationInFrames: number,
	extra: Partial<TimelineItem> = {}
): TimelineItem {
	// SAFETY: test fixtures provide the fields read by ActiveItemsIndex and isVisibleAtFrame.
	return {
		id,
		type: 'text',
		trackId: 'v1',
		label: id,
		from,
		durationInFrames,
		...extra
	} as TimelineItem;
}

describe('ActiveItemsIndex', () => {
	it('matches linear scan in exact paint order across sequential frames, jumps, and rewinds', () => {
		const ordered: TimelineItem[] = [
			makeItem('bg', 0, 500, { type: 'video' }),
			makeItem('clip1', 0, 200, { type: 'video' }),
			makeItem('clip2', 200, 300, { type: 'video' }),
			makeItem('mask1', 50, 100, { type: 'shape', isMask: true }),
			...Array.from({ length: 20 }, (_, i) => makeItem(`cap-${i}`, i * 25, 22))
		];
		const index = new ActiveItemsIndex(ordered);

		const frames = [0, 1, 24, 25, 50, 149, 150, 199, 200, 350, 499, 500, 10, 75, 210, 0];
		for (const frame of frames) {
			const expectedVisible = ordered.filter(
				(item) => !(item.type === 'shape' && item.isMask === true) && isVisibleAtFrame(item, frame)
			);
			const expectedMasks = ordered.filter(
				(item) => item.type === 'shape' && item.isMask === true && isVisibleAtFrame(item, frame)
			);
			expect(index.visibleAt(frame).map((i) => i.id)).toEqual(expectedVisible.map((i) => i.id));
			expect(index.masksAt(frame).map((i) => i.id)).toEqual(expectedMasks.map((i) => i.id));

			for (const clipId of ['clip1', 'clip2', 'missing']) {
				const clipIdx = ordered.findIndex((item) => item.id === clipId);
				const expectedAbove = ordered
					.slice(clipIdx + 1)
					.filter(
						(item) =>
							!(item.type === 'shape' && item.isMask === true) && isVisibleAtFrame(item, frame)
					);
				expect(index.visibleAbove(frame, clipId).map((i) => i.id)).toEqual(
					expectedAbove.map((i) => i.id)
				);
			}
		}
	});
});

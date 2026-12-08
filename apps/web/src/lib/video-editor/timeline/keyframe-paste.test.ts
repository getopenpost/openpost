import { describe, expect, it } from 'vitest';
import type { TimelineItem } from '#lib/video-editor/project/types.ts';
import { buildKeyframePastePlan } from './keyframe-paste';
import type { KeyframeClipboard } from './stores/keyframe-selection-store.svelte';

// SAFETY: paste planning reads only the item's id and duration.
const item = { id: 'clip', durationInFrames: 50 } as TimelineItem;

function clipboard(overrides: Partial<KeyframeClipboard> = {}): KeyframeClipboard {
	return {
		keyframes: [
			{ property: 'x', frame: 0, value: 1, easing: 'linear' },
			{ property: 'volume', frame: 5, value: 2, easing: 'linear' },
			{ property: 'opacity', frame: 30, value: 3, easing: 'linear' }
		],
		sourceItemId: 'other',
		originFrame: 0,
		sourceRefs: [],
		...overrides
	};
}

describe('buildKeyframePastePlan', () => {
	it('offsets keys from the anchor and clamps them to the clip', () => {
		const plan = buildKeyframePastePlan({
			clipboard: clipboard(),
			item,
			anchorFrame: 30,
			availableProperties: ['x', 'volume', 'opacity'],
			blockedRanges: []
		});
		expect(plan.inserts.map(({ property, frame }) => [property, frame])).toEqual([
			['x', 30],
			['volume', 35],
			['opacity', 49]
		]);
	});

	it('counts unsupported properties and keys inside blocked ranges as skipped', () => {
		const plan = buildKeyframePastePlan({
			clipboard: clipboard(),
			item,
			anchorFrame: 0,
			availableProperties: ['x', 'opacity'],
			blockedRanges: [{ start: 25, end: 50 }]
		});
		expect(plan.inserts.map((insert) => insert.property)).toEqual(['x']);
		expect(plan.skippedUnsupported).toBe(1);
		expect(plan.skippedBlocked).toBe(1);
	});

	it('copies easing configs so pasted keys do not share the clipboard objects', () => {
		const bezier = { x1: 0.1, y1: 0.2, x2: 0.3, y2: 0.4 };
		const source = clipboard({
			keyframes: [
				{
					property: 'x',
					frame: 0,
					value: 1,
					easing: 'cubic-bezier',
					easingConfig: { type: 'cubic-bezier', bezier }
				}
			]
		});
		const [insert] = buildKeyframePastePlan({
			clipboard: source,
			item,
			anchorFrame: 0,
			availableProperties: ['x'],
			blockedRanges: []
		}).inserts;
		expect(insert?.easingConfig?.bezier).toEqual(bezier);
		expect(insert?.easingConfig?.bezier).not.toBe(bezier);
	});

	it('keeps the scale base only for same-clip size pastes', () => {
		const sized = {
			keyframes: [
				{
					property: 'width' as const,
					frame: 0,
					value: 100,
					easing: 'linear' as const,
					vectorGroupId: 'g'
				}
			],
			scaleBase: { width: 100, height: 50 }
		};
		const plan = (sourceItemId: string) =>
			buildKeyframePastePlan({
				clipboard: clipboard({ ...sized, sourceItemId }),
				item,
				anchorFrame: 0,
				availableProperties: ['width'],
				blockedRanges: []
			});
		expect(plan('clip').scaleBase).toEqual({ width: 100, height: 50 });
		expect(plan('other').scaleBase).toBeUndefined();
	});
});

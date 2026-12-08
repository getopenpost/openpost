import { describe, expect, it } from 'vitest';
import type { EditorKeyframe } from './keyframe-editor';
import { buildScaleRetimePreview, buildTranslateRetimePreview } from './keyframe-retime';

function keyframe(property: 'x' | 'opacity', frame: number, id: string): EditorKeyframe {
	return { property, frame, id, index: 0, value: 0, easing: 'linear' };
}

describe('buildScaleRetimePreview', () => {
	it('keeps the minimum one-frame gap to unselected neighbors', () => {
		const keyframes = [keyframe('x', 10, 'a'), keyframe('x', 12, 'b'), keyframe('x', 13, 'c')];
		const preview = buildScaleRetimePreview({
			keyframes,
			selectionIds: new Set(['a', 'b']),
			lockedProperties: new Set(),
			anchorFrame: 10,
			requestedScale: 3,
			totalFrames: 100,
			blockedRanges: []
		});
		const b = preview.frames.get('b') ?? 0;
		expect(b).toBeLessThan(13);
		expect(b).toBeGreaterThan(10);
	});

	it('rejects frames that land inside blocked ranges', () => {
		const keyframes = [keyframe('x', 0, 'a'), keyframe('x', 10, 'b')];
		const preview = buildScaleRetimePreview({
			keyframes,
			selectionIds: new Set(['a', 'b']),
			lockedProperties: new Set(),
			anchorFrame: 0,
			requestedScale: 2,
			totalFrames: 100,
			blockedRanges: [{ start: 20, end: 30 }]
		});
		expect(preview.frames.get('b')).toBe(19);
	});
});

describe('buildTranslateRetimePreview', () => {
	const translate = (
		keyframes: EditorKeyframe[],
		selected: string[],
		requestedDeltaFrames: number,
		options: {
			locked?: Array<'x' | 'opacity'>;
			blockedRanges?: Array<{ start: number; end: number }>;
		} = {}
	) =>
		buildTranslateRetimePreview({
			keyframes,
			selectionIds: new Set(selected),
			lockedProperties: new Set(options.locked ?? []),
			requestedDeltaFrames,
			totalFrames: 100,
			blockedRanges: options.blockedRanges ?? []
		});

	it('moves every selected key by the same delta', () => {
		const preview = translate(
			[keyframe('x', 10, 'a'), keyframe('opacity', 20, 'b')],
			['a', 'b'],
			5
		);
		expect(preview.appliedDeltaFrames).toBe(5);
		expect([...preview.frames]).toEqual([
			['a', 15],
			['b', 25]
		]);
	});

	it('stops one frame before an unselected neighbour in the same lane', () => {
		const preview = translate([keyframe('x', 10, 'a'), keyframe('x', 14, 'b')], ['a'], 10);
		expect(preview.appliedDeltaFrames).toBe(3);
		expect(preview.frames.get('a')).toBe(13);
	});

	it('clamps to the clip edges', () => {
		expect(translate([keyframe('x', 3, 'a')], ['a'], -10).frames.get('a')).toBe(0);
		expect(translate([keyframe('x', 95, 'a')], ['a'], 10).frames.get('a')).toBe(99);
	});

	it('keeps locked properties in place', () => {
		const preview = translate(
			[keyframe('x', 10, 'a'), keyframe('opacity', 10, 'b')],
			['a', 'b'],
			4,
			{
				locked: ['opacity']
			}
		);
		expect([...preview.frames]).toEqual([['a', 14]]);
	});

	it('stops outside a blocked range ahead of the selection', () => {
		const preview = translate([keyframe('x', 10, 'a')], ['a'], 20, {
			blockedRanges: [{ start: 20, end: 40 }]
		});
		expect(preview.frames.get('a')).toBe(19);
		expect(preview.appliedDeltaFrames).toBe(9);
	});
});

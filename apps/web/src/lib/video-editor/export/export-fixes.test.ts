import { describe, expect, it } from 'vitest';
import type { InstantBlocker, InstantPlan } from './instant-plan';
import { exportReasons, keyframeCutsDeltaSeconds } from './export-fixes';

function plan(blockers: InstantBlocker[]): InstantPlan {
	return {
		kind: 'render',
		format: 'mp4',
		parts: [],
		audioPlan: { mode: 'none', reasons: [] },
		blockers,
		startFrame: 0,
		endFrame: 300,
		durationSeconds: 10,
		frameRate: 30,
		rotation: 0,
		subtitleMode: 'none',
		reencodedSeconds: 10,
		estimatedBytes: 0
	};
}

function keyframe(itemId: string, previous: number, next: number): InstantBlocker {
	return {
		code: 'keyframe',
		itemIds: [itemId],
		frame: 0,
		fix: {
			kind: 'snap-cut',
			itemId,
			edge: 'start',
			previous: { sourceSeconds: 0, deltaFrames: -previous * 30, deltaSeconds: -previous },
			next: { sourceSeconds: 0, deltaFrames: next * 30, deltaSeconds: next }
		}
	};
}

describe('exportReasons', () => {
	it('collapses every off-keyframe cut into one snap to the nearer keyframe', () => {
		const [reason] = exportReasons(plan([keyframe('a', 1, 1.5), keyframe('b', 0.6, 0.2)]));
		expect(reason).toMatchObject({ kind: 'cuts', itemIds: ['a', 'b'] });
		if (reason?.kind !== 'cuts') throw new Error('expected a cut reason');
		expect(reason.cuts.map((cut) => cut.deltaSeconds)).toEqual([-1, 0.2]);
		// Moving a start earlier adds material; moving it later removes some.
		expect(reason.deltaSeconds).toBeCloseTo(0.8);
		expect(keyframeCutsDeltaSeconds(reason.cuts)).toBeCloseTo(0.8);
	});

	it('lists actionable reasons first and stops at three', () => {
		const reasons = exportReasons(
			plan([
				{
					code: 'overlay',
					itemIds: ['text'],
					fix: { kind: 'show-on-timeline', itemIds: ['text'] }
				},
				{ code: 'source-mismatch', itemIds: ['c'], detail: 'size' },
				keyframe('a', 1, 2),
				{
					code: 'gap',
					itemIds: [],
					frame: 90,
					fix: { kind: 'close-gap', frame: 90, durationInFrames: 15 }
				},
				{
					code: 'output-size',
					itemIds: [],
					fix: { kind: 'use-source-size', width: 1920, height: 1080 }
				}
			])
		);
		expect(
			reasons.map((reason) => (reason.kind === 'cuts' ? 'cuts' : reason.blocker.code))
		).toEqual(['gap', 'output-size', 'cuts']);
	});

	it('has no reasons when the export is instant', () => {
		expect(exportReasons({ ...plan([]), kind: 'instant' })).toEqual([]);
	});
});

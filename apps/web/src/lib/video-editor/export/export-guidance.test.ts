import { describe, expect, it, afterEach, beforeEach, vi } from 'vitest';
import type { InstantBlocker, InstantPlan } from './instant-plan';
import {
	estimateExportSeconds,
	exportFixesReachInstant,
	exportReasons,
	exportReasonsWithSplices,
	keyframeCutsDeltaSeconds
} from './export-fixes';
import type { SpliceDiagnosis } from './splice-reasons';
import { exportSpeedFactor, recordExportSpeed } from './export-speed';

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
			reasons.map((reason) =>
				reason.kind === 'cuts'
					? 'cuts'
					: reason.kind === 'blocker'
						? reason.blocker.code
						: reason.refusal.code
			)
		).toEqual(['gap', 'output-size', 'cuts']);
	});
});

describe('exportFixesReachInstant', () => {
	it('offers fixes when applying them all makes the export instant', () => {
		expect(exportFixesReachInstant(plan([keyframe('a', 1, 1.5)]))).toBe(true);
		expect(
			exportFixesReachInstant(
				plan([
					keyframe('a', 1, 1.5),
					{ code: 'captions-burn', itemIds: [], fix: { kind: 'use-sidecar-captions' } }
				])
			)
		).toBe(true);
	});

	it('withholds them when a title or a frame rate forces a render anyway', () => {
		const overlay: InstantBlocker = {
			code: 'overlay',
			itemIds: ['title'],
			fix: { kind: 'show-on-timeline', itemIds: ['title'] }
		};
		expect(exportFixesReachInstant(plan([keyframe('a', 1, 1.5), overlay]))).toBe(false);
		expect(
			exportFixesReachInstant(plan([keyframe('a', 1, 1.5), { code: 'frame-rate', itemIds: [] }]))
		).toBe(false);
	});

	it('withholds them when a reason has no fix the dialog can apply', () => {
		// A 16:9 source in a 9:16 project: the canvas fix has no button, so moving
		// cuts and switching captions to SRT would still leave a full render.
		const canvas: InstantBlocker = {
			code: 'canvas-size',
			itemIds: [],
			fix: { kind: 'set-canvas-size', width: 1920, height: 1080 }
		};
		const captions: InstantBlocker = {
			code: 'captions-burn',
			itemIds: [],
			fix: { kind: 'use-sidecar-captions' }
		};
		expect(exportFixesReachInstant(plan([keyframe('a', 1, 1.5), captions, canvas]))).toBe(false);
	});

	it('keeps a cut with no clean cut to move to as its own reason, without a fix', () => {
		const stuck: InstantBlocker = {
			code: 'keyframe',
			itemIds: ['b'],
			frame: 60,
			fix: { kind: 'snap-cut', itemId: 'b', edge: 'start' }
		};
		const reasons = exportReasons(plan([keyframe('a', 1, 1.5), stuck]));
		expect(reasons).toMatchObject([
			{ kind: 'cuts', itemIds: ['a'] },
			{ kind: 'blocker', blocker: { code: 'keyframe', itemIds: ['b'], fix: undefined } }
		]);
		expect(exportFixesReachInstant(plan([keyframe('a', 1, 1.5), stuck]))).toBe(false);
	});
});

describe('export speed', () => {
	beforeEach(() => {
		const values = new Map<string, string>();
		vi.stubGlobal('localStorage', {
			getItem: (key: string) => values.get(key) ?? null,
			setItem: (key: string, value: string) => values.set(key, value)
		});
	});

	afterEach(() => vi.unstubAllGlobals());

	it('follows the model until an export of that kind finishes', () => {
		expect(exportSpeedFactor('instant')).toBe(1);
		recordExportSpeed('instant', 0.4, 5.6);
		expect(exportSpeedFactor('instant')).toBeCloseTo(14);
		expect(exportSpeedFactor('render')).toBe(1);
	});
});

describe('exportReasonsWithSplices', () => {
	it('surfaces actionable splice setting fixes ahead of non-fixable instant blockers', () => {
		const overlay: InstantBlocker = {
			code: 'overlay',
			itemIds: ['title'],
			fix: { kind: 'show-on-timeline', itemIds: ['title'] }
		};
		const splice: SpliceDiagnosis = {
			totalFrames: 300,
			keptFrames: 0,
			keptShare: 0,
			refusals: [
				{ code: 'draft-quality', itemIds: [], fix: { kind: 'use-standard-quality' } },
				{ code: 'source-hdr', itemIds: ['c1'], detail: 'pq' }
			]
		};
		const merged = exportReasonsWithSplices(plan([overlay]), splice);
		expect(merged[0]).toMatchObject({
			kind: 'splice',
			refusal: { code: 'draft-quality', fix: { kind: 'use-standard-quality' } }
		});
		expect(merged[1]).toMatchObject({ kind: 'blocker', blocker: { code: 'overlay' } });
		expect(merged[2]).toMatchObject({ kind: 'splice', refusal: { code: 'source-hdr' } });
	});

	it('promotes an actionable splice output-size fix over an unclickable instant blocker', () => {
		const overlay: InstantBlocker = {
			code: 'overlay',
			itemIds: ['title'],
			fix: { kind: 'show-on-timeline', itemIds: ['title'] }
		};
		const sizeBlocker: InstantBlocker = {
			code: 'output-size',
			itemIds: [],
			fix: { kind: 'use-source-size', width: 1920, height: 1080 }
		};
		const splice: SpliceDiagnosis = {
			totalFrames: 300,
			keptFrames: 0,
			keptShare: 0,
			refusals: [
				{
					code: 'output-size',
					itemIds: [],
					detail: '1280x720',
					fix: { kind: 'use-source-size', width: 1920, height: 1080 }
				}
			]
		};
		const merged = exportReasonsWithSplices(plan([overlay, sizeBlocker]), splice);
		expect(merged).toHaveLength(2);
		expect(merged[0]).toMatchObject({
			kind: 'splice',
			refusal: { code: 'output-size', fix: { kind: 'use-source-size' } }
		});
		expect(merged[1]).toMatchObject({ kind: 'blocker', blocker: { code: 'overlay' } });
	});

	it('scales estimated export time down when source pictures are kept', () => {
		const full = estimateExportSeconds({
			kind: 'render',
			estimatedBytes: 12_000_000,
			durationSeconds: 30,
			width: 1920,
			height: 1080,
			fps: 30,
			keptShare: 0
		});
		const kept = estimateExportSeconds({
			kind: 'render',
			estimatedBytes: 12_000_000,
			durationSeconds: 30,
			width: 1920,
			height: 1080,
			fps: 30,
			keptShare: 1
		});
		expect(kept).toBeLessThan(full * 0.4);
	});
});

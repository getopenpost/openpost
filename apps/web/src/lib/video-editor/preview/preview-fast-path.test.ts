import { afterEach, describe, expect, it, vi } from 'vitest';
import { createVideoScrubber } from './video-scrubber';
import { FrameWindowCache, resolvePreviewItemAt } from './fast-resolve';
import { planEffectPasses } from '../effects/gpu/color-batch';
import type { TimelineItem } from '../project/types';

function makeFakeVideo(initialReadyState = 4) {
	const listeners = new Map<string, Set<() => void>>();
	const writes: number[] = [];
	let currentTime = 0;
	let seeking = false;
	const video = {
		duration: 1800,
		readyState: initialReadyState,
		get seeking() {
			return seeking;
		},
		get currentTime() {
			return currentTime;
		},
		set currentTime(value: number) {
			writes.push(value);
			currentTime = value;
			seeking = true;
		},
		addEventListener(event: string, listener: () => void) {
			let set = listeners.get(event);
			if (!set) {
				set = new Set();
				listeners.set(event, set);
			}
			set.add(listener);
		},
		removeEventListener(event: string, listener: () => void) {
			listeners.get(event)?.delete(listener);
		},
		completeSeek() {
			seeking = false;
			for (const listener of listeners.get('seeked') ?? []) listener();
		},
		loadMetadata() {
			video.readyState = 1;
			for (const listener of listeners.get('loadedmetadata') ?? []) listener();
		},
		writes
	};
	return video;
}

describe('createVideoScrubber', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	it('keeps only the newest target while a seek is in flight', () => {
		const video = makeFakeVideo(4);
		const scrubber = createVideoScrubber(video);
		scrubber.seek(12);
		scrubber.seek(40);
		scrubber.seek(95);
		expect(video.writes).toEqual([12]);

		video.completeSeek();
		expect(video.writes).toEqual([12, 95]);
		scrubber.destroy();
	});

	it('holds an initial seek until loadedmetadata when readyState is 0', () => {
		const video = makeFakeVideo(0);
		const scrubber = createVideoScrubber(video);
		scrubber.seek(835);
		expect(video.writes).toEqual([]);
		expect(scrubber.pending).toBe(true);

		video.loadMetadata();
		expect(video.writes).toEqual([835]);
		scrubber.destroy();
	});

	it('waits for paint before launching the next queued scrub seek', () => {
		vi.useFakeTimers();
		const rafCallbacks: FrameRequestCallback[] = [];
		vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
			rafCallbacks.push(callback);
			return rafCallbacks.length;
		});
		vi.stubGlobal('cancelAnimationFrame', () => {});

		const video = makeFakeVideo(4);
		const scrubber = createVideoScrubber(video);
		scrubber.seek(10);
		scrubber.seek(20);
		scrubber.seek(30);
		expect(video.writes).toEqual([10]);

		video.completeSeek();
		// Frame stays settled for the current paint turn before advancing.
		expect(video.writes).toEqual([10]);
		expect(rafCallbacks.length).toBe(1);

		rafCallbacks.shift()?.(16);
		expect(video.writes).toEqual([10]);
		vi.runAllTimers();
		expect(video.writes).toEqual([10, 30]);
		scrubber.destroy();
	});
});

describe('preview fast-resolve helpers', () => {
	it('returns un-keyframed items without cloning', () => {
		const item: TimelineItem = {
			id: 'clip-1',
			type: 'video',
			label: 'Clip',
			trackId: 'v1',
			from: 0,
			durationInFrames: 90
		};
		expect(resolvePreviewItemAt(item, 42)).toBe(item);
	});

	it('reuses cached interval slices within a frame window and updates across cuts', () => {
		const cache = new FrameWindowCache<string>();
		const entries = [
			{ start: 0, end: 90, value: 'a' },
			{ start: 90, end: 180, value: 'b' },
			{ start: 0, end: 180, value: 'overlay' }
		];
		const frame10 = cache.query(entries, 10);
		const frame50 = cache.query(entries, 50);
		expect(frame10).toEqual(['a', 'overlay']);
		expect(frame50).toBe(frame10);

		const frame90 = cache.query(entries, 90);
		expect(frame90).toEqual(['b', 'overlay']);
		expect(cache.query(entries, 120)).toBe(frame90);
	});
});

describe('color batch planning with curves', () => {
	it('fuses gpu-grayscale and gpu-curves into a single batch pass', () => {
		const passes = planEffectPasses(
			[
				{ effectId: 'gpu-grayscale', params: { amount: 1 } },
				{ effectId: 'gpu-curves', params: { curveMaster: '0,0;0.5,0.6;1,1' } }
			],
			true
		);
		expect(passes).toHaveLength(1);
		expect(passes[0]?.kind).toBe('color-batch');
	});

	it('splits batches when a second gpu-curves effect needs its own LUT texture', () => {
		const passes = planEffectPasses(
			[
				{ effectId: 'gpu-grayscale', params: { amount: 1 } },
				{ effectId: 'gpu-curves', params: { curveMaster: '0,0;0.5,0.6;1,1' } },
				{ effectId: 'gpu-curves', params: { curveMaster: '0,0;0.5,0.4;1,1' } }
			],
			true
		);
		expect(passes).toHaveLength(2);
		expect(passes[0]?.kind).toBe('color-batch');
		expect(passes[1]?.kind).toBe('single');
	});
});

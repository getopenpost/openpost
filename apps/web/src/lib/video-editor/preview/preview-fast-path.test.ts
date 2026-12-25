import { afterEach, describe, expect, it, vi } from 'vitest';
import { createVideoScrubber } from './video-scrubber';
import { FrameWindowCache, resolvePreviewItemAt } from './fast-resolve';
import { planEffectPasses } from '../effects/gpu/color-batch';
import { planMixdown, selectCuesAtFrame } from '../media/render-plan';
import type { SubtitleCue, TimelineItem, TimelineTrack } from '../project/types';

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

describe('render-plan mixdown and subtitle fast paths', () => {
	const audioTrack: TimelineTrack = {
		id: 'a1',
		name: 'A1',
		kind: 'audio',
		height: 48,
		locked: false,
		visible: true,
		muted: false,
		solo: false,
		volume: 1,
		order: 1
	};
	const videoTrack: TimelineTrack = {
		id: 'v1',
		name: 'V1',
		kind: 'video',
		height: 64,
		locked: false,
		visible: true,
		muted: false,
		solo: false,
		order: 0
	};

	it('volumeGainPoints emits only fade edges across a 2-hour faded clip instead of 216,000 frames', () => {
		const item: TimelineItem = {
			id: 'long-bed',
			type: 'audio',
			label: 'Music',
			trackId: 'a1',
			from: 0,
			durationInFrames: 216_000,
			mediaId: 'm1',
			audioFadeIn: 0.5,
			audioFadeOut: 0.5,
			volume: 0.8
		};
		const entries = planMixdown([item], [audioTrack], 30);
		expect(entries).toHaveLength(1);
		const points = entries[0]!.gainPoints;
		// 16 fade-in points (frames 0..15) + 16 fade-out points (frames 215985..216000) = 32 points.
		expect(points.length).toBeLessThanOrEqual(40);
		expect(points[0]!.whenSeconds).toBe(0);
		expect(points[0]!.value).toBeCloseTo(0, 5);
		expect(points[15]!.value).toBeCloseTo(0.8, 5);
		expect(points[16]!.whenSeconds).toBeCloseTo(215_985 / 30, 5);
		expect(points[16]!.value).toBeCloseTo(0.8, 5);
		expect(points.at(-1)!.whenSeconds).toBeCloseTo(216_000 / 30, 5);
		expect(points.at(-1)!.value).toBeCloseTo(0, 5);
	});

	it('planMixdown deduplicates 200 linked video/audio pairs cleanly', () => {
		const items: TimelineItem[] = [];
		for (let i = 0; i < 200; i += 1) {
			const group = `link-${i}`;
			items.push(
				{
					id: `v-${i}`,
					type: 'video',
					label: `V${i}`,
					trackId: 'v1',
					from: i * 100,
					durationInFrames: 100,
					mediaId: 'm1',
					sourceStart: i * 100,
					sourceEnd: (i + 1) * 100,
					linkedGroupId: group
				},
				{
					id: `a-${i}`,
					type: 'audio',
					label: `A${i}`,
					trackId: 'a1',
					from: i * 100,
					durationInFrames: 100,
					mediaId: 'm1',
					sourceStart: i * 100,
					sourceEnd: (i + 1) * 100,
					linkedGroupId: group
				}
			);
		}
		const entries = planMixdown(items, [videoTrack, audioTrack], 30);
		expect(entries).toHaveLength(200);
		expect(entries.every((entry) => entry.itemId.startsWith('a-'))).toBe(true);
	});

	it('selectCuesAtFrame binary-searches sorted cues in O(log C) per frame', () => {
		const rawCues: SubtitleCue[] = Array.from({ length: 1500 }, (_, i) => ({
			id: `cue-${i}`,
			startFrame: i * 90,
			endFrame: i * 90 + 80,
			text: `Line ${i}`
		}));
		let reads = 0;
		const cues: SubtitleCue[] = new Array<SubtitleCue>(rawCues.length);
		for (let i = 0; i < rawCues.length; i += 1) {
			const cue = rawCues[i]!;
			Object.defineProperty(cues, i, {
				enumerable: true,
				get() {
					reads += 1;
					return cue;
				}
			});
		}
		// First call indexes the cues once; subsequent playback frames only do binary search.
		expect(selectCuesAtFrame(cues, 0)[0]?.id).toBe('cue-0');
		reads = 0;
		for (let f = 0; f < 300; f += 1) {
			const hit = selectCuesAtFrame(cues, 45_000 + f);
			expect(hit.length).toBeLessThanOrEqual(1);
		}
		// 300 frames * ~2-4 array accesses (vs 300 * 1500 = 450,000 linear accesses).
		expect(reads).toBeLessThan(2000);
	});
});

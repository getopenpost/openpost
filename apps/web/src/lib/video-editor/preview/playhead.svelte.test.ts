import { flushSync } from 'svelte';
import { afterEach, expect, it } from 'vitest';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { PARKED_INTERVAL_MS, playhead } from './playhead.svelte';

let dispose: (() => void) | null = null;
afterEach(() => {
	dispose?.();
	dispose = null;
	playhead.set(0);
});

function watch(read: () => number): number[] {
	const seen: number[] = [];
	dispose = $effect.root(() => {
		$effect(() => {
			seen.push(read());
		});
	});
	flushSync();
	return seen;
}

it('keeps parked readers at a few updates per second while playing, with exact reads', () => {
	playhead.set(0, false, 0);
	const parked = watch(() => timelineStore.currentFrame);
	// One second of 60 fps playback.
	for (let frame = 1; frame <= 60; frame++) {
		playhead.set(frame, true, (frame * 1000) / 60);
		flushSync();
	}
	expect(parked.length).toBeLessThanOrEqual(1 + Math.ceil(1000 / PARKED_INTERVAL_MS));
	expect(timelineStore.currentFrame).toBe(60);
	expect(playhead.frame).toBe(60);
	playhead.park(1000);
	flushSync();
	expect(parked.at(-1)).toBe(60);
});

it('moves parked readers on every paused seek', () => {
	playhead.set(0, false, 0);
	const parked = watch(() => timelineStore.currentFrame);
	for (const frame of [12, 40, 7]) {
		playhead.set(frame, false, 5);
		flushSync();
	}
	expect(parked).toEqual([0, 12, 40, 7]);
});

it('updates the fast signal on every frame', () => {
	playhead.set(0, false, 0);
	const fast = watch(() => playhead.frame);
	for (let frame = 1; frame <= 10; frame++) {
		playhead.set(frame, true, frame * 16);
		flushSync();
	}
	expect(fast).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
});

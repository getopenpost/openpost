import { beforeEach, expect, it } from 'vitest';
import { createDefaultTracks } from '../../project/defaults';
import { commandHistory } from '../commands/command-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import { animationKeyframeApplications, retimeAnimationApplication } from './keyframes';
import { applyMotionPreset } from './motion-presets';

const FPS = 30;

beforeEach(() => {
	timelineStore.__resetForTesting();
	commandHistory.clearHistory();
	timelineStore.setAll({
		fps: FPS,
		tracks: createDefaultTracks(),
		items: [
			{
				id: 'title',
				type: 'text',
				trackId: 'track-video-main',
				label: 'Title',
				text: 'Hello',
				from: 0,
				durationInFrames: 90,
				transform: { x: 0, y: 0, width: 800, height: 200, rotation: 0, opacity: 1 }
			}
		]
	});
});

function applied() {
	const item = timelineStore.itemById.get('title')!;
	return animationKeyframeApplications([item]);
}

it('changes the curve and length of an applied entrance in one undoable edit', () => {
	expect(
		applyMotionPreset({
			itemIds: ['title'],
			presetId: 'slide-in-left',
			mode: 'replace',
			frameWidth: 1920,
			frameHeight: 1080,
			fps: FPS
		}).ok
	).toBe(true);
	const [before] = applied();
	expect(before?.firstFrame).toBe(0);
	expect(before?.segmentCount).toBeGreaterThan(0);

	expect(
		retimeAnimationApplication(['title'], before!.applicationId, {
			easing: { type: 'overshoot' },
			durationFrames: 24
		})
	).toBe(true);
	const [after] = applied();
	// The entrance still starts at the in point and now lasts 24 frames.
	expect(after).toMatchObject({ firstFrame: 0, lastFrame: 24, easing: 'overshoot' });
	expect(after?.mixedEasing).toBe(false);

	commandHistory.undo();
	expect(applied()[0]).toMatchObject({
		firstFrame: before!.firstFrame,
		lastFrame: before!.lastFrame,
		easing: before!.easing
	});
});

it('names a fresh slide entrance by its motion curve, not Mixed', () => {
	applyMotionPreset({
		itemIds: ['title'],
		presetId: 'slide-in-right',
		mode: 'replace',
		frameWidth: 1920,
		frameHeight: 1080,
		fps: FPS
	});
	// The preset moves on a snappy spring and fades opacity on a plain snappy curve.
	expect(applied()[0]).toMatchObject({ easing: 'snappy-spring', mixedEasing: false });
});

it('keeps an exit ending at the out point when it gets longer', () => {
	applyMotionPreset({
		itemIds: ['title'],
		presetId: 'fade-out',
		mode: 'replace',
		frameWidth: 1920,
		frameHeight: 1080,
		fps: FPS
	});
	const [exit] = applied();
	expect(exit?.lastFrame).toBe(89);
	retimeAnimationApplication(['title'], exit!.applicationId, { durationFrames: 30 });
	expect(applied()[0]).toMatchObject({ firstFrame: 59, lastFrame: 89 });
});

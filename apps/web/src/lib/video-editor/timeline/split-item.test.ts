import { describe, expect, it } from 'vitest';
import type { TimelineItem } from '../project/types';
import { resolveAnimatedItemAt } from './animated-properties';
import { applyMotionAnimationLayers } from './motion-layer-eval';
import { splitTimelineItem } from './split-item';

const clip: TimelineItem = {
	id: 'clip',
	trackId: 'V1',
	from: 100,
	durationInFrames: 200,
	label: 'clip',
	type: 'video',
	mediaId: 'media',
	sourceStart: 0,
	sourceEnd: 200,
	sourceDuration: 200,
	sourceFps: 30,
	transform: { x: 0, y: 0, width: 100, height: 100 }
};

/** The half that plays at a frame, resolved there. */
function playing(item: TimelineItem, cut: number, frame: number): TimelineItem {
	const halves = splitTimelineItem(item, cut - item.from, 30)!;
	return resolveAnimatedItemAt(frame < cut ? halves.left : halves.right, frame);
}

describe('splitTimelineItem', () => {
	it('leaves a zoom running across the cut where it was', () => {
		const zoom: TimelineItem = {
			...clip,
			keyframes: {
				x: {
					frames: [0, 100],
					values: [0, 100],
					easings: ['ease-in', 'linear']
				}
			}
		};
		for (const frame of [100, 149, 150, 170, 199, 260])
			expect(playing(zoom, 150, frame).transform?.x).toBeCloseTo(
				resolveAnimatedItemAt(zoom, frame).transform!.x!
			);
	});

	it('leaves a path and an added motion where they were', () => {
		const moving: TimelineItem = {
			...clip,
			vectorKeyframes: {
				position: [
					{ id: 'a', frame: 20, value: { x: 0, y: 0 }, easing: 'linear' },
					{ id: 'b', frame: 80, value: { x: 60, y: 30 }, easing: 'linear' }
				]
			},
			motionLayers: [
				{
					id: 'layer',
					name: 'Drift',
					enabled: true,
					source: 'built-in-preset',
					sourcePresetId: 'drift',
					tracks: [
						{
							property: 'rotation',
							blend: 'add',
							keyframes: [
								{ id: 'c', frame: 0, value: 0, easing: 'linear' },
								{ id: 'd', frame: 100, value: 50, easing: 'linear' }
							]
						}
					]
				}
			]
		};
		const right = splitTimelineItem(moving, 50, 30)!.right;
		expect(resolveAnimatedItemAt(right, 170).transform).toMatchObject({
			x: 50,
			y: 25
		});
		const base = {
			x: 0,
			y: 0,
			width: 1,
			height: 1,
			scaleX: 1,
			scaleY: 1,
			rotation: 0,
			opacity: 1
		};
		expect(applyMotionAnimationLayers(base, right.motionLayers!, 20).rotation).toBeCloseTo(35);
	});

	it('plays the entrance of a title once, and its exit once', () => {
		const motion = {
			unit: 'word',
			durationFrames: 10,
			staggerFrames: 2,
			intensity: 1,
			order: 'forward',
			easing: 'ease-out',
			seed: 0
		} as const;
		const title: TimelineItem = {
			...clip,
			type: 'text',
			text: 'Title',
			textMotion: {
				in: {
					...motion,
					presetId: 'fade-up'
				},
				out: {
					...motion,
					presetId: 'fade-down'
				}
			}
		};
		const { left, right } = splitTimelineItem(title, 50, 30)!;
		expect(left.textMotion).toEqual({ in: title.textMotion!.in });
		expect(right.textMotion).toEqual({ out: title.textMotion!.out });
	});
});

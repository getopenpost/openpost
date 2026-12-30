import { describe, expect, it } from 'vitest';
import type { TimelineItem } from '../project/types';
import { heardPause } from './heard-pause';

const FPS = 30;
const clip = (from: number, sourceStart: number, frames: number, speed = 1): TimelineItem => ({
	id: `clip-${from}`,
	label: 'Talk',
	type: 'audio',
	trackId: 'a',
	mediaId: 'talk',
	sourceFps: FPS,
	from,
	durationInFrames: frames,
	sourceStart,
	speed
});
/** Nobody speaks from second 2 to 3 and from second 6 to 7 of the recording. */
const quiet = () => [
	{ start: 2, end: 3 },
	{ start: 6, end: 7 }
];
const heard = (clips: TimelineItem[], frame: number) =>
	heardPause({ clips, quiet, frame, fps: FPS });

describe('heardPause', () => {
	it('is the quiet around a place inside one clip', () => {
		expect(heard([clip(0, 0, 300)], 70)).toBeCloseTo(30);
		expect(heard([clip(0, 0, 300)], 40)).toBe(0);
	});

	it('goes on over a cut and a gap', () => {
		// Half a second is left on both sides of the cut at frame 75.
		expect(heard([clip(0, 0, 75), clip(75, 195, 100)], 75)).toBeCloseTo(30);
		expect(heard([clip(0, 0, 75), clip(90, 195, 100)], 80)).toBeCloseTo(45);
	});

	it('goes on over a whole quiet clip', () => {
		const clips = [clip(0, 0, 75), clip(75, 62, 20), clip(95, 195, 100)];
		expect(heard(clips, 85)).toBeCloseTo(50);
	});

	it('is shorter in a clip that plays faster', () => {
		expect(heard([clip(0, 0, 150, 2)], 35)).toBeCloseTo(15);
	});
});

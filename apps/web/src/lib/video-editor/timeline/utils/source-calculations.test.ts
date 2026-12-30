import { expect, it } from 'vitest';
import { sourceToTimelineFrames } from './source-calculations';

it('maps whole source frames to the same timeline frames at equal rates', () => {
	for (const fps of [24, 25, 30, 60])
		for (let frame = 0; frame <= 5000; frame += 1)
			expect(sourceToTimelineFrames(frame, 1, fps, fps)).toBe(frame);
});

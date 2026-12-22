import { expect, it } from 'vitest';
import { visualClipFadeOpacityAtFrame } from './clip-fades';

const clip = { type: 'video', from: 100, durationInFrames: 60 } as const;

it('keeps a clip visible where a transition draws it past its own edges', () => {
	for (const frame of [93, 100, 159, 160, 167])
		expect(visualClipFadeOpacityAtFrame(clip, frame, 30)).toBe(1);
});

it('keeps a faded edge dark past the end of the clip', () => {
	const faded = { ...clip, fadeIn: 1, fadeOut: 1 };
	expect(visualClipFadeOpacityAtFrame(faded, 95, 30)).toBeLessThan(0.05);
	expect(visualClipFadeOpacityAtFrame(faded, 130, 30)).toBe(1);
	expect(visualClipFadeOpacityAtFrame(faded, 165, 30)).toBeLessThan(0.05);
});

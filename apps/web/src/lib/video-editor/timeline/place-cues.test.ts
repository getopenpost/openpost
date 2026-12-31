import { describe, expect, it } from 'vitest';
import { cueParts, type CuePart } from './place-cues.ts';

const FPS = 30;

/** The second of the file on screen at a timeline frame. */
function shownAt(parts: readonly CuePart[], frame: number): number | undefined {
	const part = parts.findLast(({ from }) => from <= frame);
	return part && part.in + ((frame - part.from) / FPS) * part.rate;
}

describe('fitting a graphic to speech', () => {
	it('lands every moment on its frame, without gaps, for any spacing', () => {
		// A fixed sequence, so a failure repeats.
		let seed = 7;
		const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
		let checked = 0;
		for (let round = 0; round < 500; round++) {
			let seconds = random();
			let frame = 30 + Math.round(random() * 60);
			const cues = Array.from({ length: 1 + Math.floor(random() * 6) }, () => {
				const cue = { seconds, frame };
				const step = 0.05 + random() * 4;
				seconds += step;
				// From a third of the file's pace to nine times slower.
				frame += Math.max(1, Math.ceil(step * FPS * (0.34 + random() * 9)));
				return cue;
			});
			const last = cues.at(-1)!;
			const range = { from: cues[0]!.frame - 20, to: last.frame + 1 + Math.round(random() * 300) };
			const out = last.seconds + 0.1 + random() * 5;
			const fit = cueParts({ cues, in: 0, out, range, fps: FPS });
			if (!fit.ok) throw new Error(fit.message);
			for (const cue of cues) {
				expect(shownAt(fit.parts, cue.frame)).toBeCloseTo(cue.seconds, 6);
				checked += 1;
			}
			let end = range.from;
			for (const part of fit.parts) {
				expect(part.from).toBe(end);
				expect(Number.isInteger(part.durationInFrames) && part.durationInFrames > 0).toBe(true);
				end = part.from + part.durationInFrames;
				// Nothing reads past the end of the file.
				expect(part.in + ((part.durationInFrames - 1) / FPS) * part.rate).toBeLessThan(out + 0.001);
			}
			expect(end).toBe(range.to);
		}
		expect(checked).toBeGreaterThan(500);
	});

	it('changes the pace a little, and waits instead of playing in slow motion', () => {
		const between = (frames: number) => {
			const fit = cueParts({
				cues: [
					{ seconds: 0, frame: 0 },
					{ seconds: 2, frame: frames }
				],
				in: 0,
				out: 3,
				fps: FPS
			});
			if (!fit.ok) throw new Error(fit.message);
			return fit.parts.slice(0, -1).map(({ rate, waits }) => ({ rate, waits }));
		};
		expect(between(60)).toEqual([{ rate: 1, waits: false }]);
		expect(between(40)).toEqual([{ rate: 1.5, waits: false }]);
		expect(between(70)[0]!.rate).toBeCloseTo(60 / 70, 6);
		const slow = between(300);
		expect(slow[0]!.waits).toBe(false);
		expect(slow.slice(1).every(({ waits }) => waits)).toBe(true);
		expect(slow[0]!.rate).toBeGreaterThan(0.75);
	});
});

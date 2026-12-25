import { expect, it } from 'vitest';
import { decodeBudget, liveAngles } from './live-angles.ts';

const fullHd = (id: string) => ({ id, pixelRate: 1920 * 1080 * 30 });
const nine = Array.from({ length: 9 }, (_, index) => fullHd(String(index + 1)));

it('plays as many angles as the machine can decode, in order', () => {
	expect([...liveAngles(nine, decodeBudget(4), new Set())]).toEqual(['1', '2', '3', '4']);
	expect(liveAngles(nine, decodeBudget(16), new Set()).size).toBe(8);
});

it('gives the place of an angle that fell behind to the next one', () => {
	expect([...liveAngles(nine, decodeBudget(4), new Set(['2']))]).toEqual(['1', '3', '4', '5']);
});
